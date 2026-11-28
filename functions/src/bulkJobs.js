/**
 * Bulk jobs run on the server: contacts delete, add / remove tags, set a field (company, owner, Do Not Disturb), add
 * to a workflow and CSV imports (contacts/importJob.js: bulkJobs actions import_start / import_rows / import_commit,
 * then processJob runs it like the others); opportunity bulk status / stage / pipeline / owner / tags / delete and
 * Contacts > "Create opportunities" (opportunities/dealJobs.js, OPS deals_*); opportunity CSV imports
 * (opportunities/importJob.js, opp_import_*) and company CSV imports (contacts/companyImport.js, company_import_*).
 * The selection jobs below take up to MAX_JOB_ITEMS selected contacts / opportunities.
 *
 * Why on the server: the browser used to loop over the contacts itself, so closing the tab stopped a delete half-way,
 * nothing recorded it, and a large selection could time out. Now:
 *   bulkJobs({ action: "start", accountId, op, contactIds, params, origin? })
 *     checks the permission (delete: My Staff > Contacts "delete"; everything: "Perform bulk contact operations"),
 *     writes the BulkAction record (lib/bulkActionRecord.js) and the contact ids in BulkActionChunk documents of
 *     CHUNK_SIZE, writes the "started" audit entry and returns { actionId } at once.
 *   processJob(actionId)  (bulkActionOnReady starts it right away; the minute scheduler continues / resumes it)
 *     takes a lease, then one chunk at a time: reads the contacts, saves a version-history snapshot of the ones it
 *     changes (delete / tags / fields), applies the change, marks the chunk done and adds to the counters - all in ONE
 *     write batch, so a worker that dies mid-way never applies a chunk twice and never loses a count. A run stops at its
 *     time budget and the next one carries on. Cancel (controlBulkAction op "cancel") is honoured between chunks.
 *   bulkJobs({ action: "audit", accountId, actionId })
 *     browser-run operations (older records; nothing starts one any more) called it when they started and finished.
 *     The scheduler writes any entry such a tab could not (closed, offline).
 *
 * BulkActionChunk   { bulk_action_id, sub_account_id, seq, ids, status: pending | done | failed | cancelled, attempts,
 *                   batch?, sweep? } server-only work lists, deleted with the sub-account (billing/lifecycle.js).
 *
 * Sweep jobs (BulkAction.sweep: true) do not list their items up front, because that would mean reading them all:
 * Recycle Bin "Undo bulk delete" / "Empty" (recycleBin/binJob.js) and tag rename / delete across contacts
 * (contacts/tagJob.js). Their first chunk is { sweep: { ...cursor } }; each chunk reads one page, does it and writes the
 * next sweep chunk in the same batch that marks it done. Their total is a count taken at the start, corrected to what
 * was really done when they finish. Recycle Bin restore / delete forever of selected contacts list their ids as usual.
 *   bulkJobs({ action: "recycle_bin_job", op: restore | restore_bulk_action | purge | empty, ... })   binJob.js
 *   bulkJobs({ action: "tag_job", op: rename | delete, ... })                                         tagJob.js
 *   bulkJobs({ action: "conversation_delete_job", conversations: [...] })      conversations/deleteJob.js (one sweep
 *       chunk per conversation, at seq conv * SEQ_STRIDE so its next pages never meet the next conversation's chunk)
 *   bulkJobs({ action: "pipeline_job", op: stage_changes | move_pipeline, ... })  opportunities/stageJob.js (pipeline
 *       editor: deals of deleted stages, renamed stages; pipeline delete: move every deal, then delete the pipeline)
 * Memberships CSV imports upload their rows like the other file imports: members_import_start / _rows / _commit
 * (growth/memberImport.js).
 *
 * Schedule (GoHighLevel offers it for these too): add / remove tags and add to workflow may run at a scheduled time or
 * in drip mode (BulkAction.schedule, lib/bulkSchedule.js - batch quantity, repeat after, weekdays, daily window, all in
 * the sub-account's time zone). A drip job's chunks carry their batch number (a batch is split into chunks of
 * CHUNK_SIZE); each run does the chunks of one batch, then waits for the next slot. Such jobs can be paused, resumed,
 * run early and have their timing edited while paused (controlScheduledJob). Delete and field updates run at once.
 */
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { FieldValue } = require("firebase-admin/firestore");
const { db } = require("./lib/admin");
const guard = require("./lib/guard");
const rec = require("./lib/bulkActionRecord");
const { addAuditToBatch } = require("./lib/audit");
const { stampFields } = require("./audit/model");
const auditEvents = require("./audit/events");
const schedule = require("./lib/bulkSchedule");
const importJob = require("./contacts/importJob");
const binJob = require("./recycleBin/binJob");
const tagJob = require("./contacts/tagJob");
const dealJobs = require("./opportunities/dealJobs");
const oppImport = require("./opportunities/importJob");
const companyImport = require("./contacts/companyImport");
const conversationDelete = require("./conversations/deleteJob");
const stageJob = require("./opportunities/stageJob");
const memberImport = require("./growth/memberImport");

const MAX_JOB_ITEMS = 200000;
const CHUNK_SIZE = 200; // contacts per write batch: 200 changes + snapshot + chunk + counters stays well under 500
const RUN_BUDGET_MS = 6.5 * 60 * 1000;
const LEASE_MS = 9 * 60 * 1000;
const STALE_BROWSER_MS = 10 * 60 * 1000; // a browser-run job with no progress for this long lost its tab
const BROWSER_CANCEL_AFTER_MS = 2 * 60 * 1000; // ...and may be closed by hand once it has been silent this long
const AUDIT_GRACE_MS = 60 * 1000; // the browser normally asks for its own audit entries; the scheduler waits this long
const MAX_CHUNK_ATTEMPTS = 3;
const SNAPSHOT_MAX_BYTES = 900 * 1000; // a Firestore document holds 1 MiB

const MISSING = "Contact no longer exists (deleted, or not in this sub-account)";
/** Contacts jobs that may wait for a time or drip in batches (as in HighLevel). */
const SCHEDULABLE = ["add_tags", "remove_tags", "add_to_workflow"];
const iso = (ms) => new Date(ms).toISOString();
let _bin = null;
/** Recycle Bin service (recycleBin/service.js) on this module's db. */
const recycleBin = () => {
  if (!_bin) _bin = require("./recycleBin/service").createRecycleBin({ db });
  return _bin;
};

const FIELDS = {
  company: {
    label: "Company",
    normalize: (v) => {
      const s = String(v ?? "").trim();
      if (!s) throw new HttpsError("invalid-argument", "Enter a company name.");
      return s.slice(0, 200);
    },
    patch: (v) => ({ company: v }),
    same: (c, v) => String(c.company || "") === v,
    title: (v) => `Set company to "${v}"`,
  },
  assigned_to: {
    label: "Contact owner",
    normalize: (v) => (v === null || v === undefined || v === "" ? null : String(v).trim().slice(0, 128)),
    patch: (v) => ({ assigned_to: v }),
    same: (c, v) => (c.assigned_to || null) === v,
    title: (v, p) => (v ? `Assign to ${p.value_label || "a team member"}` : "Remove contact owner"),
  },
  dnd: {
    label: "Do Not Disturb",
    normalize: (v) => v === true || v === "true" || v === "on",
    patch: (v) => ({ "dnd_settings.all": v }),
    same: (c, v) => Boolean(c.dnd_settings?.all) === v,
    title: (v) => (v ? "Turn on Do Not Disturb (all channels)" : "Turn off Do Not Disturb (all channels)"),
  },
};

/**
 * `module`: whose permission the job needs (My Staff > Contacts / Opportunities). Opportunity jobs
 * (opportunities/dealJobs.js) take deal ids, except create_opportunities (Contacts > "Create opportunities"), which
 * takes contact ids and is listed with the contacts' bulk actions (`listIn`).
 */
const OPS = {
  delete: { type: "contacts_delete", permission: "delete", snapshot: true, extra: { deleted: 0 } },
  add_tags: { type: "contacts_add_tags", permission: "edit", snapshot: true, extra: { changed: 0 } },
  remove_tags: { type: "contacts_remove_tags", permission: "edit", snapshot: true, extra: { changed: 0 } },
  set_field: { type: "contacts_update_field", permission: "edit", snapshot: true, extra: { changed: 0 } },
  add_to_workflow: { type: "contacts_add_to_workflow", permission: "edit", snapshot: false, extra: { enrolled: 0 } },
  deals_update: { type: "opportunities_update", module: "opportunities", ids: "deals", permission: "edit", snapshot: false, extra: { changed: 0, unchanged: 0 } },
  deals_delete: { type: "opportunities_delete", module: "opportunities", ids: "deals", permission: "delete", snapshot: false, extra: { deleted: 0 } },
  create_opportunities: { type: "opportunities_create", module: "opportunities", ids: "contacts", listIn: "contacts", permission: "create", snapshot: false, extra: { created: 0 } },
};
const isDealOp = (op) => OPS[op]?.module === "opportunities";
/** File imports whose rows travel in BulkActionChunk.rows_json. */
const ROW_IMPORTS = ["import", "opp_import", "company_import", "members_import"];

const lower = (t) => String(t).trim().toLowerCase();
const nameOf = (c) => `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.email || c.phone || c.id;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function cleanTags(input) {
  const out = [];
  for (const t of Array.isArray(input) ? input : []) {
    const s = String(t ?? "").trim().slice(0, 100);
    if (s && !out.some((x) => lower(x) === lower(s))) out.push(s);
  }
  if (!out.length) throw new HttpsError("invalid-argument", "Pick at least one tag.");
  if (out.length > 50) throw new HttpsError("invalid-argument", "At most 50 tags at a time.");
  return out;
}

/** Checks and normalises what the job was asked to do. Returns { params, title }. */
async function prepareParams(op, raw, accountId, count, extra = {}) {
  if (isDealOp(op)) return dealJobs.prepareParams(op, raw, accountId, count, extra);
  const p = raw || {};
  const who = plural(count, "contact", "contacts");
  if (op === "delete") return { params: null, title: `Delete ${who}` };
  if (op === "add_tags" || op === "remove_tags") {
    const tags = cleanTags(p.tags);
    const list = tags.join(", ").slice(0, 120);
    return { params: { tags }, title: `${op === "add_tags" ? "Add" : "Remove"} tags: ${list} (${who})` };
  }
  if (op === "set_field") {
    const def = FIELDS[p.field];
    if (!def) throw new HttpsError("invalid-argument", `field must be one of: ${Object.keys(FIELDS).join(", ")}.`);
    const value = def.normalize(p.value);
    const valueLabel = p.value_label ? String(p.value_label).slice(0, 120) : null;
    return { params: { field: p.field, value, ...(valueLabel ? { value_label: valueLabel } : {}) }, title: `${def.title(value, { value_label: valueLabel })} (${who})` };
  }
  if (op === "add_to_workflow") {
    const automationId = guard.requireString(p.automationId, "automationId");
    const snap = await db.collection("Automation").doc(automationId).get();
    if (!snap.exists) throw new HttpsError("not-found", "Workflow not found.");
    const automation = { id: snap.id, ...snap.data() };
    if (automation.sub_account_id !== accountId) throw new HttpsError("permission-denied", "Workflow does not belong to this sub-account.");
    if (automation.deleted_at || automation.status !== "active") throw new HttpsError("failed-precondition", "Publish the workflow before adding contacts to it.");
    const engine = require("./automation/engine");
    try {
      if (!engine.compileProgram(engine.getSteps(automation)).startId) throw new Error("It has no steps yet.");
    } catch (err) {
      throw new HttpsError("failed-precondition", `This workflow can't run: ${err.message} Open it in the builder and fix the steps first.`);
    }
    const source = ["contacts", "pipeline"].includes(p.source) ? p.source : "contacts";
    return { params: { automationId, workflowName: automation.name || "", source }, title: `Add to workflow "${automation.name || "Workflow"}" (${who})` };
  }
  throw new HttpsError("invalid-argument", `op must be one of: ${Object.keys(OPS).join(", ")}.`);
}

/** Splits contacts into groups whose JSON stays under maxBytes (one version-history snapshot each). */
function splitForSnapshot(contacts, maxBytes = SNAPSHOT_MAX_BYTES) {
  const parts = [];
  let cur = [];
  let size = 0;
  for (const c of contacts) {
    const n = JSON.stringify(c).length + 1;
    if (cur.length && size + n > maxBytes) { parts.push(cur); cur = []; size = 0; }
    cur.push(c);
    size += n;
  }
  if (cur.length) parts.push(cur);
  return parts;
}

// ---- starting a job -------------------------------------------------------------------------------------------

/** The schedule asked for (null = at once), in the sub-account's time zone. */
function scheduleOfRequest(op, raw, sub, { now = Date.now(), editing = false } = {}) {
  if (!raw || !raw.mode || raw.mode === "now") return null;
  if (!SCHEDULABLE.includes(op)) throw new HttpsError("invalid-argument", "Only adding or removing tags and adding to a workflow can be scheduled or sent in drip mode.");
  try {
    return schedule.normalizeSchedule(raw, { tz: schedule.resolveTimeZone(sub?.timezone, sub?.time_zone, raw.tz), now, editing });
  } catch (err) {
    if (err instanceof schedule.ScheduleError) throw new HttpsError("invalid-argument", err.message);
    throw err;
  }
}

async function startJob({ accountId, caller, data, tokenEmail = "", subAccount = null }) {
  const d = data || {};
  const op = OPS[d.op] ? d.op : null;
  if (!op) throw new HttpsError("invalid-argument", `op must be one of: ${Object.keys(OPS).join(", ")}.`);
  const byDeal = OPS[op].ids === "deals";
  const noun = byDeal ? "opportunities" : "contacts";
  const raw = byDeal ? d.dealIds : d.contactIds;
  const ids = Array.from(new Set((Array.isArray(raw) ? raw : []).map((x) => String(x || "").trim()).filter(Boolean)));
  if (!ids.length) throw new HttpsError("invalid-argument", `Select at least one ${byDeal ? "opportunity" : "contact"}.`);
  if (ids.length > MAX_JOB_ITEMS) throw new HttpsError("invalid-argument", `A bulk action can include at most ${MAX_JOB_ITEMS.toLocaleString("en-US")} ${noun}. Split the list.`);
  const sub = subAccount || (await guard.loadSubAccount(accountId));
  // "Only assigned data": an opportunity job for such a person touches only what they own or follow (dealJobs.canSee).
  const restrictedUid = isDealOp(op) && dealJobs.isRestricted({ ...(caller.profile || {}), uid: caller.uid }, accountId, sub, guard) ? caller.uid : null;
  const { params, title } = await prepareParams(op, d.params, accountId, ids.length, { restrictedUid, subAccount: sub });
  const sched = scheduleOfRequest(op, d.schedule, sub);

  // The work list: CHUNK_SIZE ids per document; a drip job's batches are split into chunks that carry the batch number.
  const groups = [];
  if (sched?.mode === "drip") {
    for (let i = 0, b = 1; i < ids.length; i += sched.batch_size, b++) {
      const part = ids.slice(i, i + sched.batch_size);
      for (let j = 0; j < part.length; j += CHUNK_SIZE) groups.push({ ids: part.slice(j, j + CHUNK_SIZE), batch: b });
    }
  }
  const out = await launchJob({
    accountId, sub, caller, tokenEmail, type: OPS[op].type, title, total: ids.length,
    params: { op, ...(params || {}), ...(sched ? { schedule: schedule.describeSchedule(sched) } : {}) },
    module: OPS[op].listIn || OPS[op].module || (d.origin === "opportunities" ? "opportunities" : "contacts"), extraStats: OPS[op].extra,
    ids: sched?.mode === "drip" ? null : ids, groups: sched?.mode === "drip" ? groups : null, sched,
  });
  return {
    ...out,
    ...(sched ? { timezone: sched.tz, batches: sched.mode === "drip" ? schedule.batchCount(ids.length, sched.batch_size) : 1 } : {}),
  };
}

/**
 * Writes a server job: the BulkAction record (status "preparing"), its work list, then lets it go live (queued, or
 * scheduled when its schedule is not due yet), and writes the "started" audit entry. The work list is `ids` (CHUNK_SIZE
 * per chunk), `groups` ([{ ids, batch?, seq?, sweep? }], drip jobs, one sweep per item) or one `sweep` chunk (see the
 * header); `sweep` (an object, or true with sweep groups) marks the record as a sweep job.
 */
async function launchJob({
  accountId, sub = null, caller, tokenEmail = "", type, title, total, params, module = "contacts", extraStats = {},
  ids = null, groups = null, sweep = null, sched = null,
}) {
  const actor = rec.actorOf(caller, tokenEmail);
  const now = new Date().toISOString();
  let work = groups;
  if (!work && ids) {
    work = [];
    for (let j = 0; j < ids.length; j += CHUNK_SIZE) work.push({ ids: ids.slice(j, j + CHUNK_SIZE) });
  }
  if (!work) work = [{ ids: [], sweep: sweep || {} }];

  const ref = db.collection("BulkAction").doc();
  const record = rec.newRecord({
    accountId, agencyId: sub?.agency_id || null, type, title, runner: "server", total, actor, params, status: "preparing",
    module, extraStats, now,
  });
  await ref.set({
    ...record, chunk_count: work.length, next_run_at: null, lease_until: null,
    ...(sweep ? { sweep: true } : {}),
    ...(sched ? { schedule: sched, mode: sched.mode } : {}),
    ...(sched?.mode === "drip" ? { batch_progress: { current: 0, total: schedule.batchCount(total, sched.batch_size), open: false } } : {}),
  });

  // Written before the job goes live, so the worker sees all of it.
  for (let i = 0, seq = 0; i < work.length; i += 400) {
    const batch = db.batch();
    for (const g of work.slice(i, i + 400)) {
      const at = Number.isInteger(g.seq) ? g.seq : seq; // a sweep chunk per item leaves room for its next pages
      batch.set(chunkRef(ref.id, at), {
        bulk_action_id: ref.id, sub_account_id: accountId, seq: at, ids: g.ids || [], status: "pending", attempts: 0, created_at: now,
        ...(g.batch ? { batch: g.batch } : {}),
        ...(g.sweep ? { sweep: g.sweep } : {}),
      });
      seq++;
    }
    await batch.commit();
  }
  // Going live (preparing -> queued) starts it at once (bulkActionOnReady); a schedule that is not due yet waits as
  // "scheduled" for the minute scheduler.
  const firstAt = sched ? schedule.firstRunAt(sched) : Date.now();
  const status = sched && firstAt > Date.now() + 5000 ? "scheduled" : "queued";
  await ref.update({ status, next_run_at: iso(firstAt), updated_at: new Date().toISOString() });
  await rec.recordAudit(ref.id, { actor: { uid: caller.uid, email: actor.email || null } });
  return { success: true, actionId: ref.id, total, status, title, next_run_at: iso(firstAt) };
}

const chunkRef = (actionId, seq) => db.collection("BulkActionChunk").doc(`${actionId}_${String(seq).padStart(5, "0")}`);

// ---- processing -----------------------------------------------------------------------------------------------

async function claim(actionId, now = Date.now()) {
  const ref = db.collection("BulkAction").doc(actionId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const a = snap.data();
    if (a.runner !== "server" || !["queued", "in_progress", "scheduled"].includes(a.status)) return null;
    if (a.lease_until && Date.parse(a.lease_until) > now) return null; // another worker has it
    if (a.next_run_at && Date.parse(a.next_run_at) > now) return null;
    const nowIso = new Date(now).toISOString();
    const startedAt = a.started_at || nowIso;
    tx.update(ref, { status: "in_progress", lease_until: new Date(now + LEASE_MS).toISOString(), started_at: startedAt, updated_at: nowIso });
    return { id: snap.id, ...a, started_at: startedAt };
  });
}

/** The person who started a bulk action, as the audit log's actor ("Bulk Action"). */
function bulkActor(job) {
  const by = job.created_by || {};
  return job.created_by_uid
    ? { type: "user", id: job.created_by_uid, name: by.name || "Team member", email: by.email || null, source: "bulk_action", ref: job.id }
    : { type: "system", id: "system", name: "Bulk action", source: "bulk_action", ref: job.id };
}

/** Per contact: what to write (or not), and how it counts. */
function planContact(job, c) {
  const p = job.params || {};
  switch (p.op) {
    case "delete":
      return { write: "delete", outcome: "succeeded", counter: "deleted" };
    case "add_tags": {
      const cur = Array.isArray(c.tags) ? c.tags : [];
      const next = [...cur];
      for (const t of p.tags) if (!next.some((x) => lower(x) === lower(t))) next.push(t);
      return next.length === cur.length ? { outcome: "succeeded" } : { write: { tags: next }, outcome: "succeeded", counter: "changed" };
    }
    case "remove_tags": {
      const cur = Array.isArray(c.tags) ? c.tags : [];
      const rm = new Set(p.tags.map(lower));
      const next = cur.filter((t) => !rm.has(lower(t)));
      return next.length === cur.length ? { outcome: "succeeded" } : { write: { tags: next }, outcome: "succeeded", counter: "changed" };
    }
    case "set_field": {
      const def = FIELDS[p.field];
      return def.same(c, p.value) ? { outcome: "succeeded" } : { write: def.patch(p.value), outcome: "succeeded", counter: "changed" };
    }
    default:
      return { outcome: "failed", reason: "Unknown operation" };
  }
}

async function loadContacts(ids, accountId) {
  const snaps = await Promise.all(ids.map((id) => db.collection("Contact").doc(id).get()));
  const found = [];
  const missing = [];
  snaps.forEach((s, i) => {
    if (s.exists && s.data().sub_account_id === accountId) found.push({ id: s.id, ...s.data() });
    else missing.push(ids[i]);
  });
  return { found, missing };
}

/** Workflow enrolment is not a plain write: each contact goes through the workflow engine (it skips repeats). */
async function enrollChunk(job, found, ctx) {
  const runner = require("./automation/runner");
  if (!ctx.automation) {
    const snap = await db.collection("Automation").doc(job.params.automationId).get();
    ctx.automation = snap.exists ? { id: snap.id, ...snap.data() } : null;
    const sub = await db.collection("SubAccount").doc(job.sub_account_id).get();
    ctx.subAccount = sub.exists ? { id: sub.id, ...sub.data() } : null;
  }
  const out = [];
  if (!ctx.automation || ctx.automation.status !== "active" || ctx.automation.deleted_at) {
    for (const c of found) out.push({ id: c.id, label: nameOf(c), outcome: "failed", reason: "The workflow was unpublished or deleted while this ran" });
    return out;
  }
  for (let i = 0; i < found.length; i += 20) {
    await Promise.all(found.slice(i, i + 20).map(async (c) => {
      try {
        const status = await runner.manualEnroll(ctx.automation, c, ctx.subAccount, { batchId: job.id, by: job.created_by_uid || "", source: job.params.source || "contacts", queue: true, stats: false });
        if (status) await auditEvents.workflowEnrollment({ accountId: job.sub_account_id, agencyId: job.agency_id || null, actor: bulkActor(job), automation: ctx.automation, contact: c, bulkActionId: job.id });
        out.push(status ? { id: c.id, outcome: "succeeded", counter: "enrolled" } : { id: c.id, label: nameOf(c), outcome: "skipped", reason: "Already in the workflow (or re-entry is off)" });
      } catch (err) {
        console.error(`[bulkJobs] enroll ${c.id} -> ${job.params.automationId} failed:`, err);
        out.push({ id: c.id, label: nameOf(c), outcome: "failed", reason: err?.message || "Could not add to the workflow" });
      }
    }));
  }
  const enrolled = out.filter((o) => o.counter === "enrolled").length;
  if (enrolled) await runner.bumpStats(ctx.automation.id, { enrolled_total: enrolled, enrolled_active: enrolled }).catch(() => null);
  return out;
}

/** Version-history snapshots of `contacts` before a chunk changes them, added to `batch` (one per SNAPSHOT_MAX_BYTES). */
function addSnapshots(batch, job, chunk, contacts, now = new Date().toISOString()) {
  const parts = splitForSnapshot(contacts);
  parts.forEach((list, k) => {
    const part = parts.length > 1 ? `${chunk.seq + 1}.${k + 1}` : `${chunk.seq + 1}`;
    batch.set(db.collection("VersionSnapshot").doc(), {
      sub_account_id: job.sub_account_id, scope: "contacts", payload: { contacts: list },
      summary: `Before bulk action "${job.title}" (part ${part}${job.sweep ? "" : ` of ${job.chunk_count || 1}`}, ${plural(list.length, "contact", "contacts")})`,
      created_by_name: job.created_by?.name || "Bulk action", created_date: now, bulk_action_id: job.id,
    });
  });
}

/**
 * Adds a chunk's result to `batch`: the chunk is done, the job's counters and problems grow, and - for a sweep job -
 * `next` (its next cursor) becomes the next pending chunk. outcomes: [{ id, label?, outcome: succeeded | failed |
 * skipped, reason?, counter? }]. Returns { counts, extra }.
 */
function finishChunk(batch, job, chunkSnap, ctx, outcomes, { now = new Date().toISOString(), next = null } = {}) {
  const counts = { processed: outcomes.length, succeeded: 0, failed: 0, skipped: 0 };
  const extra = {};
  const problems = [];
  for (const o of outcomes) {
    counts[o.outcome] += 1;
    if (o.counter) extra[o.counter] = (extra[o.counter] || 0) + 1;
    if (o.outcome !== "succeeded") problems.push({ contact_id: o.id, label: o.label, reason: o.reason, outcome: o.outcome });
  }
  if (problems.length) ctx.errors = rec.capErrors(ctx.errors, problems);
  const inc = (n) => FieldValue.increment(n);
  batch.update(chunkSnap.ref, { status: "done", done_at: now, counts: { ...counts, ...extra } });
  if (next) {
    const seq = (Number(chunkSnap.data().seq) || 0) + 1;
    batch.set(chunkRef(job.id, seq), {
      bulk_action_id: job.id, sub_account_id: job.sub_account_id, seq, ids: [], sweep: next, status: "pending", attempts: 0, created_at: now,
    });
  }
  batch.update(db.collection("BulkAction").doc(job.id), {
    ...Object.fromEntries(Object.entries({ ...counts, ...extra }).filter(([, v]) => v).map(([k, v]) => [`stats.${k}`, inc(v)])),
    ...(problems.length ? { errors: ctx.errors, error_count: inc(problems.length) } : {}),
    ...(next ? { chunk_count: inc(1) } : {}),
    updated_at: now,
  });
  return { counts, extra };
}

/** What the Recycle Bin and tag jobs (binJob.js, tagJob.js) use of this module for one chunk. */
function chunkKit(job, chunkSnap, ctx) {
  const now = new Date().toISOString();
  return {
    nameOf,
    bulkActor,
    stampOf: (j) => stampFields(bulkActor(j)),
    addSnapshots: (batch, contacts) => addSnapshots(batch, job, chunkSnap.data(), contacts, now),
    finishChunk: (batch, outcomes, { next = null } = {}) => finishChunk(batch, job, chunkSnap, ctx, outcomes, { now, next }),
  };
}

/** Runs one chunk: everything it writes, plus its counters, in one batch. Returns { counts, extra }. */
async function runChunk(job, chunkSnap, ctx) {
  if (job.params?.op === "import") return importJob.runImportChunk(job, chunkSnap, ctx, { enrollChunk, loadContacts });
  if (binJob.isBinJob(job)) return binJob.runBinChunk(job, chunkSnap, ctx, chunkKit(job, chunkSnap, ctx));
  if (tagJob.isTagJob(job)) return tagJob.runTagChunk(job, chunkSnap, ctx, chunkKit(job, chunkSnap, ctx));
  if (conversationDelete.isConversationJob(job)) return conversationDelete.runDeleteChunk(job, chunkSnap, ctx, chunkKit(job, chunkSnap, ctx));
  if (stageJob.isStageJob(job)) return stageJob.runStageChunk(job, chunkSnap, ctx, chunkKit(job, chunkSnap, ctx));
  if (job.params?.op === "members_import") return memberImport.runChunk(job, chunkSnap, ctx);
  if (job.params?.op === "opp_import") return oppImport.runChunk(job, chunkSnap, ctx);
  if (job.params?.op === "company_import") return companyImport.runChunk(job, chunkSnap, ctx);
  if (isDealOp(job.params?.op)) return dealJobs.runChunk(job, chunkSnap, ctx);
  const chunk = chunkSnap.data();
  const now = new Date().toISOString();
  const { found, missing } = await loadContacts(chunk.ids || [], job.sub_account_id);
  const outcomes = missing.map((id) => ({ id, outcome: "skipped", reason: MISSING }));
  const batch = db.batch();

  if (job.params.op === "add_to_workflow") {
    outcomes.push(...(await enrollChunk(job, found, ctx)));
  } else {
    const changing = [];
    for (const c of found) {
      const plan = planContact(job, c);
      if (plan.write) changing.push({ c, plan });
      outcomes.push({ id: c.id, label: nameOf(c), outcome: plan.outcome, reason: plan.reason, counter: plan.counter });
    }
    // Recycle Bin: the contacts about to go are kept for 30 days with this bulk action, so "Undo whole bulk delete"
    // finds them. Written first, in their own batch (this one stays under the batch limit); a retried chunk writes the
    // same entries again, and a chunk that fails for good drops them (markChunkFailed).
    const deleting = changing.filter(({ plan }) => plan.write === "delete").map(({ c }) => c);
    if (deleting.length) {
      await recycleBin().keepDeleted(deleting, { actor: bulkActor(job), bulkAction: { id: job.id, title: job.title }, agencyId: job.agency_id || null });
    }
    if (OPS[job.params.op].snapshot && changing.length) addSnapshots(batch, job, chunk, changing.map(({ c }) => c), now);
    // Audit log: changed contacts carry the bulk action's stamp (the Contact audit trigger names the person who ran it,
    // "Bulk Action"); deleted ones get their entry here, in the same batch (a deleted document carries no stamp).
    const actor = bulkActor(job);
    const stamp = stampFields(actor);
    for (const { c, plan } of changing) {
      const ref = db.collection("Contact").doc(c.id);
      if (plan.write === "delete") {
        batch.delete(ref);
        addAuditToBatch(batch, db, {
          agencyId: job.agency_id || null, subAccountId: job.sub_account_id, actor, action: "contact.deleted", module: "contacts",
          targetType: "Contact", documentId: c.id, documentName: nameOf(c), summary: `Deleted by bulk action "${job.title}"`,
          links: { bulk_action_id: job.id },
        }, { id: `bulk_${job.id}_${c.id}_deleted` });
      } else batch.update(ref, { ...plan.write, updated_at: now, ...stamp });
    }
  }

  const result = finishChunk(batch, job, chunkSnap, ctx, outcomes, { now });
  await batch.commit();
  return result;
}

async function markChunkFailed(job, chunkSnap, ctx, err) {
  const chunk = chunkSnap.data();
  const attempts = (chunk.attempts || 0) + 1;
  if (attempts < MAX_CHUNK_ATTEMPTS) {
    await chunkSnap.ref.update({ attempts, last_error: String(err?.message || err).slice(0, 300) });
    return false; // try again on the next run
  }
  const reason = `Could not be saved after ${MAX_CHUNK_ATTEMPTS} tries: ${String(err?.message || "server error").slice(0, 200)}`;
  const ids = chunk.ids || [];
  const batch = db.batch();
  if (chunk.sweep) {
    // A sweep chunk is the only way to the rest of the work: the job stops here (finalize says how far it got).
    batch.update(chunkSnap.ref, { status: "failed", attempts, last_error: reason });
    batch.update(db.collection("BulkAction").doc(job.id), { sweep_failed: reason, updated_at: new Date().toISOString() });
    await batch.commit();
    return true;
  }
  if (ROW_IMPORTS.includes(job.params?.op)) {
    // An import chunk: its rows (or, in the workflow stage, adding its contacts to the workflow) failed for good.
    const enrolling = chunk.stage === "enroll";
    const n = enrolling ? 0 : Number(chunk.rows_count) || 0;
    let rows = [];
    try {
      rows = JSON.parse(chunk.rows_json || "[]");
    } catch {
      rows = [];
    }
    const first = rows[0] || null;
    const why = enrolling ? `Imported, but not added to the workflow: ${reason}` : `${n} rows${first?._row ? ` from row ${first._row}` : ""} not imported. ${reason}`;
    ctx.errors = rec.capErrors(ctx.errors, [{ ...(first?._row ? { row: first._row } : {}), reason: why.slice(0, 300), outcome: enrolling ? "warning" : "failed" }]);
    // Opportunity imports keep a result per line (the import screen's report).
    const results = job.params.op === "opp_import" ? rows.flatMap((r) => [r._row, ...(r.merged || [])]).map((line) => ({ line, outcome: "failed", reason: reason.slice(0, 300) })) : null;
    batch.update(chunkSnap.ref, { status: "failed", attempts, last_error: reason, rows_json: FieldValue.delete(), ...(results ? { results } : {}) });
    batch.update(db.collection("BulkAction").doc(job.id), {
      ...(n ? { "stats.processed": FieldValue.increment(n), "stats.failed": FieldValue.increment(n) } : {}),
      errors: ctx.errors, error_count: FieldValue.increment(Math.max(1, n)), updated_at: new Date().toISOString(),
    });
    await batch.commit();
    return true;
  }
  const byDeal = OPS[job.params?.op]?.ids === "deals";
  ctx.errors = rec.capErrors(ctx.errors, ids.slice(0, 20).map((id) => ({ ...(byDeal ? { label: id } : { contact_id: id }), reason, outcome: "failed" })));
  batch.update(chunkSnap.ref, { status: "failed", attempts, last_error: reason });
  batch.update(db.collection("BulkAction").doc(job.id), {
    "stats.processed": FieldValue.increment(ids.length), "stats.failed": FieldValue.increment(ids.length),
    errors: ctx.errors, error_count: FieldValue.increment(ids.length), updated_at: new Date().toISOString(),
  });
  await batch.commit();
  // Its contacts were never deleted: they must not sit in the Recycle Bin as if they had been.
  if (job.params?.op === "delete") {
    await recycleBin().forgetKept(ids).catch((e) => console.error(`[bulkJobs] ${job.id}: Recycle Bin entries of a failed chunk not removed:`, e?.message || e));
  }
  return true;
}

async function pendingChunks(actionId, limit = 1) {
  return db.collection("BulkActionChunk").where("bulk_action_id", "==", actionId).where("status", "==", "pending").orderBy("seq").limit(limit).get();
}

async function cancelPendingChunks(actionId) {
  for (;;) {
    const left = await pendingChunks(actionId, 400);
    if (left.empty) return;
    const batch = db.batch();
    left.docs.forEach((d) => batch.update(d.ref, { status: "cancelled" }));
    await batch.commit();
  }
}

async function finalize(actionId, { cancelled = false, failReason: failed = null } = {}) {
  const ref = db.collection("BulkAction").doc(actionId);
  const cur = (await ref.get()).data();
  // A sweep job whose next page could not be saved (markChunkFailed) ends as failed, saying how far it got.
  const sweepStop = !failed && cur.sweep_failed
    ? `Stopped after ${(Number(cur.stats?.processed) || 0).toLocaleString("en-US")}${cur.total ? ` of about ${Number(cur.total).toLocaleString("en-US")}` : ""}: ${cur.sweep_failed} Start it again to do the rest.`
    : null;
  const failReason = failed || sweepStop;
  const isCancelled = !failReason && (cancelled || Boolean(cur.cancel_requested_at) || cur.status === "cancelled");
  const isImport = cur.params?.op === "import";
  if (isCancelled || failReason) {
    if (ROW_IMPORTS.includes(cur.params?.op)) await importJob.dropChunkRows(actionId, ["pending", "uploading"]);
    else await cancelPendingChunks(actionId);
  }
  const completedAt = new Date().toISOString();
  const status = failReason ? "failed" : rec.finalStatus(cur.stats, { cancelled: isCancelled });
  // A sweep job's total was a count taken at the start: once it ran to the end, it is what it really went through.
  const doneAll = cur.sweep && !isCancelled && !failReason;
  await ref.update({
    status, completed_at: completedAt, duration_ms: rec.durationMs(cur.started_at || cur.created_at, completedAt),
    lease_until: null, next_run_at: null, cancellable: false, updated_at: completedAt,
    ...(doneAll ? { total: Number(cur.stats?.processed) || 0 } : {}),
    ...(failReason ? { last_error: failReason, errors: rec.capErrors(cur.errors, [{ reason: failReason, outcome: "failed" }]), error_count: FieldValue.increment(1) } : {}),
  });
  if (isImport) await importJob.finishImport(actionId).catch((err) => console.error(`[bulkJobs] ${actionId}: import list / activity not written:`, err?.message || err));
  if (binJob.isBinJob(cur)) {
    const job = { id: actionId, ...cur };
    await binJob.afterBinJob(job, { status, stats: cur.stats, actor: bulkActor(job) })
      .catch((err) => console.error(`[bulkJobs] ${actionId}: Recycle Bin audit entry not written:`, err?.message || err));
  }
  // Pipeline delete: the pipeline goes once every opportunity is out of it.
  if (stageJob.isStageJob(cur)) {
    await stageJob.afterStageJob({ id: actionId, ...cur }, { status })
      .catch((err) => console.error(`[bulkJobs] ${actionId}: pipeline not deleted after the move:`, err?.message || err));
  }
  await rec.recordAudit(actionId);
  return status;
}

/**
 * Works on one job until it is done, cancelled or out of time. Resumable: whatever chunk is still pending is the
 * next one, whichever worker gets there. Returns a small summary (tests and logs).
 */
async function processJob(actionId, { budgetMs = RUN_BUDGET_MS } = {}) {
  const job = await claim(actionId);
  if (!job) return { processed: false };
  const ref = db.collection("BulkAction").doc(actionId);
  const started = Date.now();
  const ctx = { errors: Array.isArray(job.errors) ? job.errors : [] };
  if (job.params?.op === "import") {
    try {
      ctx.import = await importJob.prepareRun(job);
    } catch (err) {
      console.error(`[bulkJobs] ${actionId}: import run not prepared:`, err);
      await ref.update({ lease_until: null, next_run_at: new Date(Date.now() + 60000).toISOString(), last_error: String(err?.message || err).slice(0, 300) }).catch(() => null);
      return { processed: true, retrying: true, chunks: 0 };
    }
    if (ctx.import.blocked) {
      const status = await finalize(actionId, { failReason: ctx.import.blocked });
      return { processed: true, status, chunks: 0 };
    }
  }
  // Opportunity / company / members imports: the sub-account is still open (for companies, its companies by name; for
  // members, the plan and the offer).
  const prep = { opp_import: oppImport.prepareRun, company_import: companyImport.prepareRun, members_import: memberImport.prepareRun }[job.params?.op] || null;
  if (prep) {
    let run;
    try {
      run = await prep(job);
    } catch (err) {
      console.error(`[bulkJobs] ${actionId}: import run not prepared:`, err);
      await ref.update({ lease_until: null, next_run_at: new Date(Date.now() + 60000).toISOString(), last_error: String(err?.message || err).slice(0, 300) }).catch(() => null);
      return { processed: true, retrying: true, chunks: 0 };
    }
    if (run.blocked) {
      const status = await finalize(actionId, { failReason: run.blocked });
      return { processed: true, status, chunks: 0 };
    }
    ctx.companies = run;
    ctx.run = run;
  }
  const sched = job.schedule?.mode === "drip" ? job.schedule : null;
  let chunks = 0;
  let batchNo = null;
  let slotAt = null;
  try {
    for (;;) {
      const cur = (await ref.get()).data();
      if (cur.cancel_requested_at || cur.status === "cancelled") {
        const status = await finalize(actionId, { cancelled: true });
        return { processed: true, status, chunks };
      }
      if (cur.status === "paused") {
        await ref.update({ lease_until: null });
        return { processed: true, stopped: "paused", chunks };
      }
      const next = await pendingChunks(actionId);
      if (next.empty) {
        const status = await finalize(actionId);
        return { processed: true, status, chunks };
      }
      if (sched) {
        // Drip: only the chunks of one batch per run, only on the allowed days / hours.
        if (!schedule.isAllowed(sched, Date.now())) {
          const when = iso(schedule.nextAllowedAt(sched, Date.now()));
          await ref.update({ lease_until: null, next_run_at: when });
          return { processed: true, deferredUntil: when, chunks };
        }
        const b = Number(next.docs[0].data().batch) || 0;
        if (batchNo === null) {
          batchNo = b;
          const bp = cur.batch_progress || {};
          if (bp.open && bp.current === b) {
            slotAt = bp.slot_at;
          } else {
            const nowIso = new Date().toISOString();
            slotAt = job.next_run_at && Date.parse(job.next_run_at) <= Date.now() ? job.next_run_at : nowIso;
            await ref.update({ batch_progress: { ...bp, current: b, open: true, slot_at: slotAt, started_at: nowIso, finished_at: null } });
          }
        } else if (b !== batchNo) {
          // this batch is done: the next one waits for its slot (moved to the next allowed day / hour)
          const finishedAt = new Date().toISOString();
          const when = iso(schedule.nextBatchAt(sched, Date.parse(slotAt), Date.now()));
          await ref.update({ lease_until: null, next_run_at: when, "batch_progress.open": false, "batch_progress.finished_at": finishedAt, "batch_progress.last_finished_at": finishedAt });
          return { processed: true, completed: false, batch: batchNo, nextRunAt: when, chunks };
        }
      }
      try {
        await runChunk(job, next.docs[0], ctx);
      } catch (err) {
        console.error(`[bulkJobs] ${actionId} chunk ${next.docs[0].id} failed:`, err);
        const gaveUp = await markChunkFailed(job, next.docs[0], ctx, err);
        if (!gaveUp) {
          await ref.update({ lease_until: null, next_run_at: new Date(Date.now() + 60000).toISOString(), last_error: String(err?.message || err).slice(0, 300) });
          return { processed: true, retrying: true, chunks };
        }
      }
      chunks++;
      if (Date.now() - started >= budgetMs) break; // at least one chunk per run, so every run moves it forward
    }
    // Out of time: the scheduler continues within a minute.
    await ref.update({ lease_until: null, next_run_at: new Date(Date.now() + 5000).toISOString() });
    return { processed: true, completed: false, chunks };
  } catch (err) {
    console.error(`[bulkJobs] ${actionId} failed:`, err);
    await ref.update({ lease_until: null, next_run_at: new Date(Date.now() + 120000).toISOString(), last_error: String(err?.message || err).slice(0, 300) }).catch(() => null);
    return { processed: true, error: err?.message, chunks };
  }
}

// ---- cancel ---------------------------------------------------------------------------------------------------

/**
 * Cancel a server job: right away when no worker holds it, otherwise the worker stops after its current chunk
 * (what that chunk did is kept and counted).
 */
async function cancelJob(actionId, { now = Date.now() } = {}) {
  const ref = db.collection("BulkAction").doc(actionId);
  const nowIso = new Date(now).toISOString();
  const immediate = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const a = snap.data();
    if (!rec.isRunning(a.status)) throw new HttpsError("failed-precondition", `A ${String(a.status).replace(/_/g, " ")} action cannot be cancelled.`);
    if (a.lease_until && Date.parse(a.lease_until) > now) {
      tx.update(ref, { cancel_requested_at: nowIso, updated_at: nowIso });
      return false;
    }
    tx.update(ref, { cancel_requested_at: nowIso, updated_at: nowIso, lease_until: null });
    return true;
  });
  if (immediate) await finalize(actionId, { cancelled: true });
  return { success: true, cancelled: immediate, stopping: !immediate };
}

/**
 * A browser-run operation whose tab went quiet: close it as failed (or cancelled when someone asked), say how far it
 * got, and write its audit entry. Returns true when it was closed.
 */
async function closeBrowserJob(actionId, { cancelled = false, now = Date.now(), staleMs = STALE_BROWSER_MS } = {}) {
  const ref = db.collection("BulkAction").doc(actionId);
  const closed = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return false;
    const a = snap.data();
    if (a.runner !== "browser" || !rec.isRunning(a.status)) return false;
    const beat = Date.parse(a.heartbeat_at || a.updated_at || a.created_at);
    if (Number.isFinite(beat) && now - beat < staleMs) return false;
    const s = a.stats || {};
    const again = a.type === "contacts_import" && a.params?.mode !== "create_all" ? " Import the same file again to finish: rows that were already imported are recognised and not added twice." : "";
    const reason = `Stopped before it finished: the browser tab running it was closed or went offline. ${s.processed || 0} of ${a.total || 0} were done; the rest were not processed.${again}`;
    const completedAt = new Date(now).toISOString();
    tx.update(ref, {
      status: cancelled ? "cancelled" : "failed", interrupted: true, last_error: reason,
      errors: rec.capErrors(a.errors, [{ reason, outcome: "failed" }]), completed_at: completedAt,
      duration_ms: rec.durationMs(a.started_at || a.created_at, completedAt), cancellable: false, updated_at: completedAt,
      ...(cancelled ? { cancel_requested_at: completedAt } : {}),
    });
    return true;
  });
  if (closed) await rec.recordAudit(actionId);
  return closed;
}

// ---- pause / resume / edit (scheduled and drip jobs) ------------------------------------------------------------

/**
 * Pause / resume / run_now / update_schedule for a contacts job that runs on a schedule (cancel: cancelJob). A job that
 * runs at once can only be cancelled. Editing (while paused) may change the start, interval, weekdays and window, not
 * the mode or the batch quantity (its batches are already planned). Returns { result, audit }.
 */
async function controlScheduledJob(actionId, op, { data = {}, subAccount = null, now = Date.now() } = {}) {
  const ref = db.collection("BulkAction").doc(actionId);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError("not-found", "Bulk action not found.");
  const a = snap.data();
  const sched = a.schedule && a.schedule.mode !== "now" ? a.schedule : null;
  if (!sched) throw new HttpsError("failed-precondition", "This bulk action can only be cancelled.");
  const nowIso = iso(now);
  if (op === "pause") {
    if (!["scheduled", "queued", "in_progress"].includes(a.status)) throw new HttpsError("failed-precondition", `A ${String(a.status).replace(/_/g, " ")} action cannot be paused.`);
    await ref.update({ status: "paused", paused_from: a.status, paused_at: nowIso, updated_at: nowIso });
    return { result: { status: "paused" } };
  }
  if (op === "resume") {
    if (a.status !== "paused") throw new HttpsError("failed-precondition", "Only paused actions can be resumed.");
    const first = schedule.firstRunAt(sched, now);
    const bp = a.batch_progress || {};
    let plan;
    if (!(a.stats?.processed > 0) && !(bp.current > 0) && first > now + 5000) plan = { status: "scheduled", next_run_at: iso(first) };
    else if (sched.mode === "drip" && bp.current > 0 && !bp.open && bp.slot_at) plan = { status: "in_progress", next_run_at: iso(schedule.nextBatchAt(sched, Date.parse(bp.slot_at), now)) };
    else plan = { status: "in_progress", next_run_at: iso(schedule.nextAllowedAt(sched, now)) };
    await ref.update({ ...plan, updated_at: nowIso });
    return { result: plan };
  }
  if (op === "run_now") {
    if (!["scheduled", "queued", "in_progress"].includes(a.status)) throw new HttpsError("failed-precondition", "Only waiting scheduled or drip actions can be run early.");
    await ref.update({ next_run_at: iso(now - 1000), updated_at: nowIso });
    return { result: {} };
  }
  if (op === "update_schedule") {
    if (a.status !== "paused") throw new HttpsError("failed-precondition", "Pause the action before changing its schedule.");
    const next = scheduleOfRequest(String(a.params?.op || "add_tags"), data.schedule || {}, subAccount, { now, editing: true });
    if (!next || next.mode !== sched.mode) throw new HttpsError("failed-precondition", "The mode of a contacts action can't change after it was created. Cancel it and start a new one.");
    if (next.mode === "drip" && next.batch_size !== sched.batch_size) throw new HttpsError("failed-precondition", "The batch quantity of a contacts action can't change after it was created (its batches are already planned).");
    const words = schedule.describeSchedule(next);
    await ref.update({ schedule: next, "params.schedule": words, schedule_updated_at: nowIso, updated_at: nowIso });
    return { result: { schedule: next }, audit: { schedule: words } };
  }
  throw new HttpsError("invalid-argument", "op must be pause, resume, update_schedule, run_now or cancel.");
}

// ---- scheduler ------------------------------------------------------------------------------------------------

/**
 * Called every minute by the bulk scheduler (bulkMessaging.js) with the running records it loaded: continues or
 * resumes server jobs, closes browser jobs whose tab is gone, and writes audit entries nobody wrote yet.
 */
async function schedulerTick({ records = [], deadline = Date.now() + 8 * 60 * 1000, now = Date.now() } = {}) {
  const out = { jobs: 0, closed: 0, audited: 0 };
  const due = records.filter((a) => a.runner === "server" && ["queued", "in_progress", "scheduled"].includes(a.status)
    && (!a.lease_until || Date.parse(a.lease_until) <= now) && (!a.next_run_at || Date.parse(a.next_run_at) <= now));
  for (const a of due.slice(0, 5)) {
    const left = deadline - Date.now() - 20000;
    if (left < 30000) break;
    const r = await processJob(a.id, { budgetMs: Math.min(RUN_BUDGET_MS, left) });
    if (r.processed) out.jobs++;
  }
  for (const a of records.filter((r) => r.runner === "browser" && rec.isRunning(r.status))) {
    if (await closeBrowserJob(a.id, { now }).catch(() => false)) out.closed++;
  }
  out.closed += await importJob.closeStaleUploads({ now }).catch((err) => {
    console.error("[bulkJobs] stale import uploads not closed:", err?.message || err);
    return 0;
  });
  out.closed += await require("./lib/rowUpload").closeStaleUploads({ types: [oppImport.TYPE, companyImport.TYPE, memberImport.TYPE], now }).catch((err) => {
    console.error("[bulkJobs] stale opportunity / company / members uploads not closed:", err?.message || err);
    return 0;
  });
  const pending = await db.collection("BulkAction").where("needs_audit", "==", true).limit(50).get();
  for (const d of pending.docs) {
    const a = d.data();
    const since = Date.parse(rec.isFinal(a.status) ? a.completed_at || a.updated_at : a.created_at);
    if (Number.isFinite(since) && now - since < AUDIT_GRACE_MS) continue;
    if ((await rec.recordAudit(d.id)).length) out.audited++;
  }
  return out;
}

// ---- callable -------------------------------------------------------------------------------------------------

async function handleBulkJobs(request) {
  const data = request.data || {};
  const action = String(data.action || "");
  if (action === "start") {
    const op = OPS[data.op] ? data.op : null;
    if (!op) throw new HttpsError("invalid-argument", `op must be one of: ${Object.keys(OPS).join(", ")}.`);
    const accountId = await guard.requireAccountAccess(request, data.accountId);
    if (isDealOp(op)) {
      // Opportunity jobs: what firestore.rules asked of each browser write - My Staff > Opportunities "edit" /
      // "delete" (an explicit grant) / "create", and the sub-account not locked. "Only assigned data" is applied
      // per opportunity (opportunities/dealJobs.js).
      const caller = await guard.requirePermission(request, accountId, "opportunities", OPS[op].permission);
      const sub = await guard.loadSubAccount(accountId);
      await require("./billing/hooks").checkNotLocked(accountId);
      await require("./lib/rateLimit").enforceRateLimit("bulk_jobs", caller.uid, 30);
      return startJob({ accountId, caller, data, tokenEmail: request.auth?.token?.email || "", subAccount: sub });
    }
    // Deleting needs My Staff > Contacts "delete"; the others "edit". Every bulk job also needs
    // "Perform bulk contact operations", and adding to a workflow "Create and edit workflows" (it sends its messages).
    const caller = await guard.requirePermission(request, accountId, "contacts", OPS[op].permission);
    const sub = await guard.loadSubAccount(accountId);
    const profile = { ...caller.profile, uid: caller.uid };
    guard.assertStaffCan(profile, accountId, "contacts", "bulk_actions", "run bulk actions", sub);
    if (op === "add_to_workflow") guard.assertStaffCan(profile, accountId, "automation", "edit_workflows", "add contacts to workflows", sub);
    await require("./lib/rateLimit").enforceRateLimit("bulk_jobs", caller.uid, 30);
    return startJob({ accountId, caller, data, tokenEmail: request.auth?.token?.email || "", subAccount: sub });
  }
  if (action === "audit") {
    const accountId = await guard.requireAccountAccess(request, data.accountId);
    const actionId = guard.requireString(data.actionId, "actionId");
    const snap = await db.collection("BulkAction").doc(actionId).get();
    if (!snap.exists || snap.data().sub_account_id !== accountId) throw new HttpsError("not-found", "Bulk action not found.");
    return { success: true, written: await rec.recordAudit(actionId) };
  }
  // Contact imports run here too (contacts/importJob.js): the browser only sends the mapped rows.
  if (action === "import_start") return importJob.startImport(request, data);
  if (action === "import_rows") return importJob.addImportRows(request, data);
  if (action === "import_commit") return importJob.commitImport(request, data);
  // Opportunity imports (opportunities/importJob.js) and company imports (contacts/companyImport.js), the same way.
  if (action === "opp_import_start") return oppImport.startImport(request, data);
  if (action === "opp_import_rows") return oppImport.addRows(request, data);
  if (action === "opp_import_commit") return oppImport.commitImport(request, data);
  if (action === "opp_import_results") return oppImport.importResults(request, data);
  if (action === "company_import_start") return companyImport.startImport(request, data);
  if (action === "company_import_rows") return companyImport.addRows(request, data);
  if (action === "company_import_commit") return companyImport.commitImport(request, data);
  // Memberships CSV imports (growth/memberImport.js), the same way.
  if (action === "members_import_start") return memberImport.startImport(request, data);
  if (action === "members_import_rows") return memberImport.addRows(request, data);
  if (action === "members_import_commit") return memberImport.commitImport(request, data);
  // Contacts > Recycle Bin (recycleBin/service.js checks the permissions: delete to see / restore, admin to purge).
  if (action === "recycle_bin") return require("./recycleBin/service").handleRecycleBin(request, data);
  // ...and its bulk operations as jobs (recycleBin/binJob.js, the same permissions); tag rename / delete across contacts
  // (contacts/tagJob.js, contacts "edit").
  const deps = { guard, rateLimit: require("./lib/rateLimit").enforceRateLimit, launchJob };
  if (action === "recycle_bin_job") return binJob.startBinJob(request, data, deps);
  if (action === "tag_job") return tagJob.startTagJob(request, data, deps);
  // Conversations delete (conversations/deleteJob.js, General "delete") and pipeline edits that rewrite opportunities
  // (opportunities/stageJob.js, Opportunities "edit", "delete" to delete the pipeline).
  if (action === "conversation_delete_job") return conversationDelete.startConversationDeleteJob(request, data, deps);
  if (action === "pipeline_job") return stageJob.startPipelineJob(request, data, deps);
  throw new HttpsError("invalid-argument", "action must be start, import_start, import_rows, import_commit, opp_import_*, company_import_*, members_import_*, audit, recycle_bin, recycle_bin_job, tag_job, conversation_delete_job or pipeline_job.");
}

const bulkJobs = onCall({ timeoutSeconds: 120, memory: "512MiB" }, handleBulkJobs);

module.exports = {
  bulkJobs,
  handleBulkJobs, startJob, launchJob, processJob, cancelJob, closeBrowserJob, schedulerTick, splitForSnapshot, planContact, prepareParams,
  controlScheduledJob, OPS, FIELDS, SCHEDULABLE, MAX_JOB_ITEMS, CHUNK_SIZE, STALE_BROWSER_MS, BROWSER_CANCEL_AFTER_MS, ROW_IMPORTS,
};
