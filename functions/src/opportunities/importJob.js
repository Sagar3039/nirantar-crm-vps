/**
 * Opportunity CSV imports run on the server, so closing the tab, going offline or switching sub-accounts never stops
 * one (src/components/pipeline/manage/importRunner.js used to write every contact and opportunity from the browser).
 *
 * The browser still reads the file, maps the columns and plans each row (importModel.planImport: which contact, which
 * existing opportunity a duplicate updates, rows of the same file folded together) - the review screen shows that plan.
 * Then it sends only the work:
 *   bulkJobs({ action: "opp_import_start", accountId, fileName, rows, decided, params })
 *       rows = lines that will be sent; decided = { skipped, failed, sample } (rows the plan already rejected).
 *       Checks: Opportunities "create" ("edit" too when duplicates update), Contacts "create" + "Import contacts from
 *       CSV" when rows make new contacts (firestore.rules Contact create for created_source "import"), not locked.
 *   bulkJobs({ action: "opp_import_rows", accountId, actionId, part, rows })   items, see cleanItem
 *   bulkJobs({ action: "opp_import_commit", accountId, actionId, parts })      the job goes live
 *   bulkJobs({ action: "opp_import_results", accountId, actionId })            [{ line, outcome, reason }] (the report)
 *
 * One chunk (runChunk): the contacts its rows create (ids made from the job and the plan's contact key, so rows of
 * other chunks sharing that contact find it, and a retried chunk writes the same ones), the opportunities (ids made
 * from the job and the line), the chunk's results, its "done" mark and the counters - in ONE write batch. A batch the
 * database refuses is saved one row at a time (a bad row only fails itself).
 * The firestore.rules checks a browser write met are made per row: "only assigned data" people own what they create
 * and update only opportunities they own or follow; created_by is the person who started it; an update never sets
 * created_by / skip_automation / import_batch_id; the pipeline is one of this sub-account's.
 */
const crypto = require("node:crypto");
const { HttpsError } = require("firebase-functions/v2/https");
const { FieldValue } = require("firebase-admin/firestore");
const { db } = require("../lib/admin");
const guard = require("../lib/guard");
const rec = require("../lib/bulkActionRecord");
const upload = require("../lib/rowUpload");
const { stampFields } = require("../audit/model");
const dealModel = require("../lib/dealModel");
const dealJobs = require("./dealJobs");

const TYPE = "opportunities_import";
const MAX_ROWS = 20000;
const DUPLICATE_MODES = ["skip", "update", "create"];
let PACE_PER_SECOND = 40;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();
const str = (v, max = 200) => (v === null || v === undefined ? "" : String(v).trim().slice(0, max));

function setPace(perSecond) {
  PACE_PER_SECOND = perSecond;
}

const hashId = (prefix, key) => `${prefix}${crypto.createHash("sha1").update(key).digest("base64url").replace(/[^A-Za-z0-9]/g, "x").slice(0, 22)}`;
/** The new contact made for the plan's contact `key` by this job. */
const contactIdFor = (jobId, key) => hashId("ic", `${jobId}:contact:${key}`);
/** The new opportunity made from line `line` by this job. */
const dealIdFor = (jobId, line) => hashId("io", `${jobId}:row:${line}`);

// ---- the rows the browser sends ---------------------------------------------------------------------------------

/** Deal fields a row may set (everything else - tenant keys, created_by, workflow markers - is the server's). */
const PATCH_KEYS = [
  "title", "value", "pipeline_id", "stage_id", "stage", "status", "probability", "close_date", "owner_id", "owner_name",
  "follower_ids", "follower_names", "lost_reason", "lost_note", "source", "tags", "custom_fields", "contact_id",
  "contact_name", "contact_email", "contact_phone", "contact_company",
];

function cleanValue(v, depth = 0) {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") return v.slice(0, 5000);
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "boolean") return v;
  if (Array.isArray(v)) return v.slice(0, 200).map((x) => cleanValue(x, depth + 1)).filter((x) => x !== null && typeof x !== "object");
  if (typeof v === "object" && depth === 0) {
    const out = {};
    for (const [k, x] of Object.entries(v).slice(0, 200)) if (k && !k.includes("/") && !k.startsWith("__")) out[String(k).slice(0, 128)] = cleanValue(x, depth + 1);
    return out;
  }
  return null;
}

function cleanPatch(raw) {
  const out = {};
  for (const k of PATCH_KEYS) {
    if (!(k in (raw || {}))) continue;
    const v = cleanValue(raw[k], k === "custom_fields" ? 0 : 1);
    if (k === "custom_fields") out[k] = v && typeof v === "object" && !Array.isArray(v) ? v : {};
    else if (v === null || typeof v !== "object" || Array.isArray(v)) out[k] = v;
  }
  return out;
}

/**
 * One planned row: { _row, title, kind: create | update, deal_id? (update), patch, contact: { id } | { key, data } |
 * null, merged: [lines folded into it], warnings: [] }. Returns null for anything else.
 */
function cleanItem(raw) {
  if (!raw || typeof raw !== "object") return null;
  const kind = raw.kind === "update" ? "update" : raw.kind === "create" ? "create" : null;
  const line = Math.floor(Number(raw._row));
  if (!kind || !Number.isFinite(line)) return null;
  const item = { _row: line, title: str(raw.title, 200), kind, patch: cleanPatch(raw.patch) };
  if (kind === "update") {
    item.deal_id = str(raw.deal_id, 128);
    if (!item.deal_id || item.deal_id.includes("/")) return null;
  }
  const c = raw.contact;
  if (c && typeof c === "object") {
    if (c.id && !String(c.id).includes("/")) item.contact = { id: str(c.id, 128) };
    else if (c.key) {
      const d = c.data || {};
      item.contact = { key: str(c.key, 64), data: { name: str(d.name, 200), email: str(d.email, 254), phone: str(d.phone, 40), company: str(d.company, 200) } };
    }
  }
  item.merged = (Array.isArray(raw.merged) ? raw.merged : []).map((n) => Math.floor(Number(n))).filter(Number.isFinite).slice(0, 1000);
  item.warnings = (Array.isArray(raw.warnings) ? raw.warnings : []).map((w) => str(w, 300)).filter(Boolean).slice(0, 20);
  return item;
}

// ---- starting -------------------------------------------------------------------------------------------------

async function startImport(request, data) {
  const accountId = await guard.requireAccountAccess(request, data.accountId);
  const raw = data.params || {};
  const params = {
    op: "opp_import",
    duplicate_mode: DUPLICATE_MODES.includes(raw.duplicate_mode) ? raw.duplicate_mode : "skip",
    skip_automation: raw.skip_automation === true,
    create_contacts: raw.create_contacts === true,
    import_batch_id: str(raw.import_batch_id, 64) || `imp_${Date.now().toString(36)}`,
  };
  const caller = await guard.requirePermission(request, accountId, "opportunities", "create");
  const sub = await guard.loadSubAccount(accountId);
  const profile = { ...caller.profile, uid: caller.uid };
  if (params.duplicate_mode === "update") await guard.requirePermission(request, accountId, "opportunities", "edit");
  if (params.create_contacts) {
    await guard.requirePermission(request, accountId, "contacts", "create");
    guard.assertStaffCan(profile, accountId, "contacts", "import", "import contacts", sub);
  }
  await require("../billing/hooks").checkNotLocked(accountId);
  await require("../lib/rateLimit").enforceRateLimit("bulk_jobs", caller.uid, 30);
  const fileName = str(data.fileName, 200) || "opportunities.csv";
  params.file_name = fileName;
  params.restricted_uid = dealJobs.isRestricted(profile, accountId, sub, guard) ? caller.uid : null;
  params.currency = dealModel.currencyFor(sub || {});
  return upload.createUploadRecord({
    accountId, sub, actor: rec.actorOf(caller, request.auth?.token?.email || ""), type: TYPE, title: `Import ${fileName}`,
    module: "opportunities", params, extraStats: { created: 0, updated: 0, contacts_created: 0 }, rows: data.rows,
    decided: data.decided || {}, fileName, maxRows: MAX_ROWS,
  });
}

const weight = (item) => 1 + (item.merged?.length || 0);
const addRows = (request, data) => upload.addRows(request, data, { type: TYPE, clean: cleanItem, weight });
const commitImport = (request, data) => upload.commitRows(request, data, { type: TYPE });

/** Per-row results of an import (the report the import screen offers), for the person who started it. */
async function importResults(request, data) {
  const accountId = await guard.requireAccountAccess(request, data.accountId);
  const actionId = guard.requireString(data.actionId, "actionId");
  const snap = await db.collection("BulkAction").doc(actionId).get();
  const a = snap.exists ? snap.data() : null;
  if (!a || a.sub_account_id !== accountId || a.type !== TYPE) throw new HttpsError("not-found", "Import not found.");
  if (a.created_by_uid !== request.auth?.uid) await guard.requirePermission(request, accountId, "opportunities", "view");
  const chunks = await db.collection("BulkActionChunk").where("bulk_action_id", "==", actionId).get();
  const results = [];
  for (const d of chunks.docs) for (const r of d.data().results || []) results.push(r);
  results.sort((x, y) => x.line - y.line);
  return { success: true, status: a.status, results };
}

// ---- processing -----------------------------------------------------------------------------------------------

/** Before each run: the sub-account must still be open for its users. -> { blocked? } */
async function prepareRun(job) {
  try {
    await require("../billing/hooks").checkNotLocked(job.sub_account_id);
  } catch (err) {
    return { blocked: `The sub-account is locked or paused (${String(err?.message || "billing").replace(/\.$/, "")}), so the import stopped.` };
  }
  return {};
}

/** The new Contact for a row with no matching contact (importModel.contactDocFor, made on the server). */
function contactDoc(data, job, now, stamp) {
  const p = job.params || {};
  const parts = String(data?.name || "").trim().split(/\s+/).filter(Boolean);
  const first = parts.shift() || (data?.email ? data.email.split("@")[0] : "") || data?.company || data?.phone || "Imported contact";
  const out = {
    first_name: first, last_name: parts.join(" "), status: "lead", source: "Opportunity import", tags: [],
    created_source: "import", created_by_name: "CSV import", created_by_id: job.created_by_uid || null,
    import_file: p.file_name || "", import_batch_id: p.import_batch_id, skip_automation: Boolean(p.skip_automation),
    sub_account_id: job.sub_account_id, agency_id: job.agency_id || null, created_date: now, created_at: now, updated_at: now,
    created_bulk_action_id: job.id, ...stamp,
  };
  if (data?.email) out.email = data.email.trim().toLowerCase();
  if (data?.phone) out.phone = data.phone.trim();
  if (data?.company) out.company = data.company.trim();
  return out;
}

const TRANSIENT = new Set([4, 8, 10, 13, 14, "deadline-exceeded", "resource-exhausted", "aborted", "internal", "unavailable"]);
const isTransient = (err) => TRANSIENT.has(err?.code) || /deadline|unavailable|ECONNRESET|socket hang up/i.test(String(err?.message || ""));
function writeError(err) {
  const code = String(err?.code ?? "");
  if (code === "3" || code === "invalid-argument") return "A value in this row can't be saved";
  if (code === "7" || code === "permission-denied") return "You don't have permission to save this";
  return "Could not be saved";
}

/** Runs one import chunk (see the file comment). Returns { counts }. */
async function runChunk(job, chunkSnap, ctx) {
  const started = Date.now();
  const chunk = chunkSnap.data();
  const items = JSON.parse(chunk.rows_json || "[]");
  const p = job.params || {};
  const accountId = job.sub_account_id;
  const now = nowIso();
  const stamp = stampFields({
    ...(job.created_by_uid
      ? { type: "user", id: job.created_by_uid, name: job.created_by?.name || "Team member", email: job.created_by?.email || null }
      : { type: "system", id: "system", name: "Bulk action" }),
    source: "bulk_action", ref: job.id,
  });
  if (!ctx.pipelines) ctx.pipelines = new Map();
  const pipelineOf = async (id) => {
    if (!id) return null;
    if (!ctx.pipelines.has(id)) {
      const s = await db.collection("Pipeline").doc(String(id)).get().catch(() => null);
      ctx.pipelines.set(id, s && s.exists && s.data().sub_account_id === accountId ? { id: s.id, ...s.data() } : null);
    }
    return ctx.pipelines.get(id);
  };

  // The contacts these rows make (they may exist already: an earlier chunk of this job made them).
  const keys = [...new Set(items.map((i) => i.contact?.key).filter(Boolean))];
  const contactIds = new Map(keys.map((k) => [k, contactIdFor(job.id, k)]));
  const existingContacts = new Set();
  await Promise.all(keys.map(async (k) => {
    const s = await db.collection("Contact").doc(contactIds.get(k)).get();
    if (s.exists) existingContacts.add(k);
  }));
  // The opportunities duplicate rows update, as they are now.
  const targets = new Map();
  await Promise.all([...new Set(items.filter((i) => i.kind === "update").map((i) => i.deal_id))].map(async (id) => {
    const s = await db.collection("Deal").doc(id).get();
    if (s.exists && s.data().sub_account_id === accountId) targets.set(id, { id: s.id, ...s.data() });
  }));
  for (const i of items) if (i.kind === "create") await pipelineOf(i.patch.pipeline_id);
  for (const d of targets.values()) await pipelineOf(d.pipeline_id);

  // Plan every row: [{ item, contact?: { id, key, data }, deal: { ref, kind, data } } | { item, fail }]
  const plans = [];
  for (const item of items) {
    const newContact = item.contact?.key ? { key: item.contact.key, id: contactIds.get(item.contact.key), data: item.contact.data } : null;
    const contactId = item.contact?.id || newContact?.id || null;
    const patch = { ...item.patch };
    const warnings = [...item.warnings];
    if (item.kind === "create") {
      const pipeline = await pipelineOf(patch.pipeline_id);
      if (!pipeline) { plans.push({ item, fail: "The pipeline doesn't exist any more" }); continue; }
      if (p.restricted_uid && patch.owner_id !== p.restricted_uid) {
        if (patch.owner_id) warnings.push("Owner set to you (you can only add opportunities you own)");
        patch.owner_id = p.restricted_uid;
        patch.owner_name = job.created_by?.name || null;
      }
      const data = dealModel.dealWriteFields(null, {
        ...patch, contact_id: contactId, sub_account_id: accountId, agency_id: job.agency_id || null,
        created_by: job.created_by_uid || null, import_batch_id: p.import_batch_id, skip_automation: Boolean(p.skip_automation),
      }, pipeline, { now, currency: p.currency || "INR" });
      plans.push({ item, warnings, contact: newContact, deal: { ref: db.collection("Deal").doc(dealIdFor(job.id, item._row)), kind: "create", data: { ...data, ...stamp } } });
    } else {
      const existing = targets.get(item.deal_id);
      if (!existing) { plans.push({ item, fail: "That opportunity no longer exists (someone may have deleted it)" }); continue; }
      if (!dealJobs.canSee(existing, p.restricted_uid)) { plans.push({ item, fail: dealJobs.NOT_YOURS }); continue; }
      if (!existing.contact_id && contactId) patch.contact_id = contactId;
      if (patch.pipeline_id && patch.pipeline_id !== existing.pipeline_id) delete patch.pipeline_id; // an import never moves a deal
      const pipeline = await pipelineOf(existing.pipeline_id);
      const data = dealJobs.updatable(dealModel.dealWriteFields(existing, patch, pipeline, { now }));
      plans.push({ item, warnings, contact: newContact, deal: { ref: db.collection("Deal").doc(existing.id), kind: "update", data: { ...data, ...stamp } } });
    }
  }

  const failures = new Map(); // plan -> reason
  const made = new Set(); // contact keys made by this chunk
  const writePlan = (target, plan, makeContact) => {
    if (plan.contact && makeContact) target.set(db.collection("Contact").doc(plan.contact.id), contactDoc(plan.contact.data, job, now, stamp));
    if (plan.deal.kind === "create") target.set(plan.deal.ref, plan.deal.data);
    else target.update(plan.deal.ref, plan.deal.data);
  };
  const writing = plans.filter((x) => x.deal);
  const finish = (target) => {
    const results = [];
    const problems = [];
    const counts = { processed: 0, succeeded: 0, failed: 0, skipped: 0, created: 0, updated: 0, contacts_created: made.size, warnings: 0 };
    for (const plan of plans) {
      const { item } = plan;
      const fail = plan.fail || failures.get(plan);
      const label = item.title || "";
      if (fail) {
        for (const line of [item._row, ...item.merged]) {
          results.push({ line, outcome: "failed", reason: line === item._row ? fail : `${fail} (merged into the opportunity from row ${item._row})` });
          counts.failed++;
        }
        problems.push({ row: item._row, label, reason: fail, outcome: "failed" });
        continue;
      }
      const outcome = plan.deal.kind === "create" ? "created" : "updated";
      results.push({ line: item._row, outcome, reason: plan.warnings.join("; ") || null });
      counts[outcome]++;
      for (const line of item.merged) {
        results.push({ line, outcome: "updated", reason: `Merged into the opportunity from row ${item._row}` });
        counts.updated++;
      }
      if (plan.warnings.length) {
        counts.warnings++;
        for (const w of plan.warnings) problems.push({ row: item._row, label, reason: w, outcome: "warning" });
      }
    }
    counts.succeeded = counts.created + counts.updated;
    counts.processed = counts.succeeded + counts.failed;
    if (problems.length) ctx.errors = rec.capErrors(ctx.errors, problems);
    const inc = (n) => FieldValue.increment(n);
    target.update(chunkSnap.ref, { status: "done", done_at: nowIso(), rows_json: FieldValue.delete(), results, counts });
    target.update(db.collection("BulkAction").doc(job.id), {
      ...Object.fromEntries(Object.entries(counts).filter(([, v]) => v).map(([k, v]) => [`stats.${k}`, inc(v)])),
      ...(problems.length ? { errors: ctx.errors, error_count: inc(problems.length) } : {}),
      updated_at: nowIso(),
    });
    return counts;
  };

  let counts = null;
  const errorsBefore = ctx.errors;
  try {
    const batch = db.batch();
    for (const plan of writing) {
      const k = plan.contact?.key;
      const makeContact = Boolean(k && !existingContacts.has(k) && !made.has(k));
      if (makeContact) made.add(k);
      writePlan(batch, plan, makeContact);
    }
    counts = finish(batch);
    await batch.commit();
  } catch (err) {
    ctx.errors = errorsBefore;
    if (isTransient(err)) throw err;
    console.warn(`[oppImport] ${job.id} chunk ${chunkSnap.id}: batch refused (${err?.message}); saving one row at a time.`);
    made.clear();
    for (const plan of writing) {
      const k = plan.contact?.key;
      try {
        if (k && !existingContacts.has(k) && !made.has(k)) {
          await db.collection("Contact").doc(plan.contact.id).set(contactDoc(plan.contact.data, job, now, stamp));
          made.add(k);
        }
        if (plan.deal.kind === "create") await plan.deal.ref.set(plan.deal.data);
        else await plan.deal.ref.update(plan.deal.data);
      } catch (e) {
        if (isTransient(e)) throw e;
        failures.set(plan, writeError(e));
      }
    }
    const batch = db.batch();
    counts = finish(batch);
    await batch.commit();
  }
  if (PACE_PER_SECOND > 0) {
    const wait = Math.ceil(((writing.length + made.size) * 1000) / PACE_PER_SECOND) - (Date.now() - started);
    if (wait > 0) await sleep(wait);
  }
  return { counts };
}

module.exports = {
  TYPE, startImport, addRows, commitImport, importResults, prepareRun, runChunk, cleanItem, contactIdFor, dealIdFor, setPace, MAX_ROWS,
};
