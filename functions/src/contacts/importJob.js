/**
 * Contact imports run on the server, so closing the tab, going offline, switching tabs or sub-accounts never stops one.
 *
 * The browser still reads the file and maps its columns (the wizard shows the preview and the choices), then:
 *   bulkJobs({ action: "import_start", accountId, fileName, mode, total, invalid, params })
 *       checks permissions (Contacts create; "Import contacts from CSV"; edit for update modes; the workflow), that the
 *       sub-account is not locked, and writes the BulkAction record (runner "server", status "preparing").
 *   bulkJobs({ action: "import_rows", accountId, actionId, part, rows })   (part 0, 1, 2, ... of at most PART_MAX_ROWS)
 *       the mapped rows, stored as BulkActionChunk documents of at most CHUNK_ROWS rows (rows_json: a string, so the
 *       rows are never indexed). Sending a part again replaces it.
 *   bulkJobs({ action: "import_commit", accountId, actionId, parts, rows })
 *       checks every part arrived, learns how the sub-account writes phones / emails, and makes the job live
 *       (preparing -> queued). From here the server does everything: bulkActionOnReady starts it, the minute scheduler
 *       continues it (bulkJobs.processJob: lease, one chunk at a time, time budget, resumable, cancellable).
 *
 * One chunk (runImportChunk): finds the existing contacts its rows may match (Contact ID / row id, email and phone in
 * the forms they may be stored in, the contacts this job made already) - never the whole contact list of a large
 * sub-account -, plans each row exactly as the browser import did (importModel.js), and saves the contacts, the
 * chunk's "done" mark and the counters in ONE write batch: a worker that dies mid-way never saves a chunk twice nor
 * loses a count. A batch the database refuses is saved one contact at a time (a bad row only fails itself); new
 * contacts get ids made from the job and the row, so doing that again after a crash writes the same contacts.
 * Re-running the same file is safe as before: rows already imported are matched and skipped / updated.
 * With "add to workflow" a chunk then gets an "enroll" stage before it is done (the workflow engine skips repeats).
 * Writes are paced (PACE_PER_SECOND) so the triggers after every contact keep up, as the browser import was.
 */
const crypto = require("node:crypto");
const { HttpsError } = require("firebase-functions/v2/https");
const { FieldValue } = require("firebase-admin/firestore");
const { db } = require("../lib/admin");
const guard = require("../lib/guard");
const rec = require("../lib/bulkActionRecord");
const { stampFields } = require("../audit/model");
const M = require("./importModel");

const MAX_IMPORT_ROWS = 200000;
const PART_MAX_ROWS = 1000;
const CHUNK_ROWS = 200;
const CHUNK_MAX_BYTES = 600 * 1000;
const MAX_PARTS = 999;
const SMALL_ACCOUNT_MAX = 2000; // src/lib/contactsData.js: all contacts are read while there are at most this many
const FORMAT_SAMPLE = 300;
const IN_LIMIT = 30;
const STALE_UPLOAD_MS = 30 * 60 * 1000;
const MODES = ["create", "create_update", "update", "create_all"];
let PACE_PER_SECOND = 40;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();
const isUpdateMode = (m) => m === "create_update" || m === "update";

/** Tests run without the pause between chunks. */
function setPace(perSecond) {
  PACE_PER_SECOND = perSecond;
}

/** The id a new contact made from this row gets: its own row id, else one made from the job and its line. */
function createIdFor(jobId, row, index = 0) {
  if (row?._import_id) return String(row._import_id);
  const key = `${jobId}:${Number.isFinite(row?._row) && row._row !== null ? row._row : `i${index}`}`;
  return crypto.createHash("sha1").update(key).digest("base64url").replace(/[^A-Za-z0-9]/g, "x").slice(0, 20);
}

/** The job's settings from the request. */
function importParams(raw = {}) {
  const mode = MODES.includes(raw.mode) ? raw.mode : "create";
  const tags = (Array.isArray(raw.tags) ? raw.tags : []).map((t) => String(t || "").trim().slice(0, 100)).filter(Boolean).slice(0, 20);
  const smart = String(raw.smart_list || "").trim().slice(0, 120) || null;
  const dial = (Array.isArray(raw.dial_codes) ? raw.dial_codes : ["91", "1"]).map((d) => String(d).replace(/\D/g, "")).filter(Boolean).slice(0, 4);
  return {
    op: "import", mode, tags, smart_list: smart, workflow_id: raw.workflow_id ? String(raw.workflow_id) : null,
    allow_duplicates: raw.allow_duplicates === true, dial_codes: dial.length ? dial : ["91", "1"],
    objects: (Array.isArray(raw.objects) ? raw.objects : ["contacts"]).map(String).slice(0, 5),
  };
}

/** Who may import: the same rules the browser import met (firestore.rules Contact create + "Import contacts"). */
async function checkImportAccess(request, accountId, params) {
  const caller = await guard.requirePermission(request, accountId, "contacts", "create");
  const sub = await guard.loadSubAccount(accountId);
  const profile = { ...caller.profile, uid: caller.uid };
  guard.assertStaffCan(profile, accountId, "contacts", "import", "import contacts", sub);
  if (isUpdateMode(params.mode)) await guard.requirePermission(request, accountId, "contacts", "edit");
  await require("../billing/hooks").checkNotLocked(accountId);
  return { caller, sub, profile };
}

/** The workflow the contacts are added to: published, has steps, the caller may add contacts to workflows. */
async function checkWorkflow(workflowId, accountId, profile, sub) {
  guard.assertStaffCan(profile, accountId, "automation", "edit_workflows", "add contacts to workflows", sub);
  const snap = await db.collection("Automation").doc(workflowId).get();
  if (!snap.exists) throw new HttpsError("not-found", "Workflow not found.");
  const a = { id: snap.id, ...snap.data() };
  if (a.sub_account_id !== accountId) throw new HttpsError("permission-denied", "Workflow does not belong to this sub-account.");
  if (a.deleted_at || a.status !== "active") throw new HttpsError("failed-precondition", "Publish the workflow before adding contacts to it.");
  const engine = require("../automation/engine");
  try {
    if (!engine.compileProgram(engine.getSteps(a)).startId) throw new Error("It has no steps yet.");
  } catch (err) {
    throw new HttpsError("failed-precondition", `This workflow can't run: ${err.message} Open it in the builder and fix the steps first.`);
  }
  return a;
}

const cleanProblem = (e) => ({
  ...(Number.isFinite(Number(e?.row)) && e.row !== null ? { row: Number(e.row) } : {}),
  ...(e?.label ? { label: String(e.label).slice(0, 120) } : {}),
  reason: String(e?.reason || "Unknown error").slice(0, 300),
  outcome: "failed",
});

async function startImport(request, data) {
  const accountId = await guard.requireAccountAccess(request, data.accountId);
  const params = importParams(data.params || data);
  const { caller, sub, profile } = await checkImportAccess(request, accountId, params);
  await require("../lib/rateLimit").enforceRateLimit("bulk_jobs", caller.uid, 30);
  let workflowName = null;
  if (params.workflow_id) workflowName = (await checkWorkflow(params.workflow_id, accountId, profile, sub)).name || "Workflow";
  const fileName = String(data.fileName || "contacts-import.csv").trim().slice(0, 200) || "contacts-import.csv";
  const rows = Math.max(0, Math.floor(Number(data.rows) || 0));
  const invalid = Array.isArray(data.invalid) ? data.invalid : [];
  const invalidCount = Math.max(invalid.length, Math.floor(Number(data.invalidCount) || 0));
  if (rows + invalidCount <= 0) throw new HttpsError("invalid-argument", "No valid records found to import.");
  if (rows > MAX_IMPORT_ROWS) throw new HttpsError("invalid-argument", `A file can hold at most ${MAX_IMPORT_ROWS.toLocaleString("en-US")} rows. Split it.`);
  const actor = rec.actorOf(caller, request.auth?.token?.email || "");
  const now = nowIso();
  const ref = db.collection("BulkAction").doc();
  const record = rec.newRecord({
    accountId, agencyId: sub?.agency_id || null, type: "contacts_import", title: `Import ${fileName}`, runner: "server",
    total: rows + invalidCount, actor, status: "preparing", module: "contacts", now,
    params: { ...params, file_name: fileName, ...(workflowName ? { workflow_name: workflowName } : {}) },
    extraStats: { created: 0, updated: 0, duplicates: 0, no_match: 0 },
  });
  const errors = rec.capErrors([], invalid.slice(0, rec.ERROR_SAMPLE_MAX).map(cleanProblem));
  await ref.set({
    ...record, file_name: fileName, chunk_count: 0, next_run_at: null, lease_until: null, heartbeat_at: now,
    stats: { ...record.stats, processed: invalidCount, failed: invalidCount }, errors, error_count: invalidCount,
    import: { rows_expected: rows, parts: [], part_rows: {}, uploaded_rows: 0 },
  });
  return { success: true, actionId: ref.id, partMaxRows: PART_MAX_ROWS, total: rows + invalidCount };
}

/** The record of an import that is still being uploaded by this caller. */
async function uploadingRecord(request, data) {
  const accountId = await guard.requireAccountAccess(request, data.accountId);
  const actionId = guard.requireString(data.actionId, "actionId");
  const ref = db.collection("BulkAction").doc(actionId);
  const snap = await ref.get();
  const a = snap.exists ? snap.data() : null;
  if (!a || a.sub_account_id !== accountId || a.type !== "contacts_import" || a.runner !== "server") throw new HttpsError("not-found", "Import not found.");
  if (a.created_by_uid !== request.auth?.uid) throw new HttpsError("permission-denied", "Only the person who started this import can send its rows.");
  if (a.status === "cancelled") throw new HttpsError("cancelled", "The import was cancelled.");
  if (a.status !== "preparing") throw new HttpsError("failed-precondition", "This import is no longer waiting for its rows.");
  return { ref, a, accountId, actionId };
}

/** Splits cleaned rows into chunk groups: at most CHUNK_ROWS rows and CHUNK_MAX_BYTES of JSON each. */
function splitRows(rows) {
  const out = [];
  let cur = [];
  let size = 2;
  for (const r of rows) {
    const n = JSON.stringify(r).length + 1;
    if (n > CHUNK_MAX_BYTES) throw new HttpsError("invalid-argument", `Row ${r._row ?? "?"} is too large to import (over ${Math.round(CHUNK_MAX_BYTES / 1000)} KB).`);
    if (cur.length && (cur.length >= CHUNK_ROWS || size + n > CHUNK_MAX_BYTES)) {
      out.push(cur);
      cur = [];
      size = 2;
    }
    cur.push(r);
    size += n;
  }
  if (cur.length) out.push(cur);
  return out;
}

async function addImportRows(request, data) {
  const { ref, accountId, actionId } = await uploadingRecord(request, data);
  const part = Math.floor(Number(data.part));
  if (!Number.isFinite(part) || part < 0 || part > MAX_PARTS) throw new HttpsError("invalid-argument", "part must be a number from 0.");
  const raw = Array.isArray(data.rows) ? data.rows : [];
  if (!raw.length || raw.length > PART_MAX_ROWS) throw new HttpsError("invalid-argument", `Send 1 to ${PART_MAX_ROWS} rows at a time.`);
  const rows = raw.map((r) => M.cleanRow(r, accountId)).filter(Boolean);
  if (JSON.stringify(rows).length > 8 * 1000 * 1000) throw new HttpsError("invalid-argument", "Send fewer rows at a time (at most 8 MB).");
  const groups = splitRows(rows);
  if (groups.length > 99) throw new HttpsError("invalid-argument", "Send fewer rows at a time.");
  const now = nowIso();
  const batch = db.batch();
  groups.forEach((g, k) => {
    batch.set(db.collection("BulkActionChunk").doc(`${actionId}_${String(part).padStart(3, "0")}_${String(k).padStart(2, "0")}`), {
      bulk_action_id: actionId, sub_account_id: accountId, seq: part * 100 + k, part, rows_json: JSON.stringify(g), rows_count: g.length,
      status: "uploading", attempts: 0, created_at: now,
    });
  });
  batch.update(ref, { "import.parts": FieldValue.arrayUnion(part), [`import.part_rows.p${part}`]: rows.length, [`import.part_chunks.p${part}`]: groups.length, updated_at: now, heartbeat_at: now });
  await batch.commit();
  return { success: true, part, rows: rows.length };
}

/** How the sub-account writes phones / emails (a small sample), and nothing else is read. */
async function sampleFormats(accountId) {
  try {
    const snap = await db.collection("Contact").where("sub_account_id", "==", accountId).limit(FORMAT_SAMPLE).get();
    return M.storedFormats(snap.docs.map((d) => d.data()));
  } catch (err) {
    console.warn(`[import] ${accountId}: phone formats not sampled:`, err?.message || err);
    return { phones: [], emails: [] };
  }
}

async function commitImport(request, data) {
  const { ref, a, accountId, actionId } = await uploadingRecord(request, data);
  const parts = Math.floor(Number(data.parts));
  const have = new Set(Array.isArray(a.import?.parts) ? a.import.parts : []);
  const missing = [];
  for (let p = 0; p < parts; p++) if (!have.has(p)) missing.push(p);
  const nothingToSend = parts === 0 && !(Number(a.import?.rows_expected) > 0); // every row of the file was invalid
  if (!Number.isFinite(parts) || (parts <= 0 && !nothingToSend) || missing.length) {
    throw new HttpsError("failed-precondition", `Not every part of the file arrived (missing ${missing.slice(0, 5).join(", ") || "all"}). Send them again.`);
  }
  const partRows = a.import?.part_rows || {};
  const uploaded = Array.from({ length: parts }, (_, p) => Number(partRows[`p${p}`]) || 0).reduce((x, y) => x + y, 0);
  // The chunks of every part go live (uploading -> pending), only those of the parts counted.
  const chunkSnaps = await db.collection("BulkActionChunk").where("bulk_action_id", "==", actionId).where("status", "==", "uploading").get();
  const want = a.import?.part_chunks || {};
  const live = chunkSnaps.docs.filter((d) => {
    const c = d.data();
    return c.part < parts && c.seq % 100 < (Number(want[`p${c.part}`]) || 0);
  });
  const liveIds = new Set(live.map((d) => d.id));
  const stale = chunkSnaps.docs.filter((d) => !liveIds.has(d.id));
  const changes = [...live.map((d) => [d, "pending"]), ...stale.map((d) => [d, null])];
  for (let i = 0; i < changes.length; i += 400) {
    const batch = db.batch();
    changes.slice(i, i + 400).forEach(([d, st]) => (st ? batch.update(d.ref, { status: st }) : batch.delete(d.ref)));
    await batch.commit();
  }
  const formats = await sampleFormats(accountId);
  const invalid = Number(a.stats?.failed) || 0;
  const now = nowIso();
  await ref.update({
    status: "queued", next_run_at: now, chunk_count: live.length, total: uploaded + invalid, "import.uploaded_rows": uploaded,
    "import.formats": formats, updated_at: now, heartbeat_at: now,
  });
  await rec.recordAudit(actionId, { actor: { uid: request.auth.uid, email: request.auth?.token?.email || null } });
  return { success: true, actionId, total: uploaded + invalid, chunks: live.length };
}

// ---- processing -----------------------------------------------------------------------------------------------

/**
 * Before each run of the job: is the sub-account still open for its users, and what is needed to match rows -
 * all its contacts while it is small, else the contacts this job already made (email / phone -> id).
 * -> { blocked?: reason, all: Map|null, made: { email: Map, phone: Map } }
 */
async function prepareRun(job) {
  const accountId = job.sub_account_id;
  try {
    await require("../billing/hooks").checkNotLocked(accountId);
  } catch (err) {
    return { blocked: `The sub-account is locked or paused (${String(err?.message || "billing").replace(/\.$/, "")}), so the import stopped.` };
  }
  const out = { all: null, made: { email: new Map(), phone: new Map() } };
  if (job.params?.mode === "create_all") return out;
  let count = null;
  try {
    count = (await db.collection("Contact").where("sub_account_id", "==", accountId).count().get()).data().count;
  } catch {
    count = null;
  }
  if (count !== null && count <= SMALL_ACCOUNT_MAX) {
    const snap = await db.collection("Contact").where("sub_account_id", "==", accountId).get();
    out.all = new Map(snap.docs.map((d) => [d.id, { id: d.id, ...d.data() }]));
    return out;
  }
  const done = await db.collection("BulkActionChunk").where("bulk_action_id", "==", job.id).where("status", "==", "done").get();
  for (const d of done.docs) for (const m of d.data().made || []) remember(out, m);
  const enrolling = await db.collection("BulkActionChunk").where("bulk_action_id", "==", job.id).where("status", "==", "pending").get();
  for (const d of enrolling.docs) for (const m of d.data().made || []) remember(out, m);
  return out;
}

function remember(run, [id, e, p]) {
  if (e && !run.made.email.has(e)) run.made.email.set(e, id);
  if (p && !run.made.phone.has(p)) run.made.phone.set(p, id);
}

async function pool(items, size, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) {
      const item = items[i++];
      await fn(item);
    }
  }));
}

/** The existing contacts these rows may match (never the whole list of a large sub-account), in id order. */
async function existingFor(rows, job, run) {
  if (run.all) return [...run.all.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const accountId = job.sub_account_id;
  const found = new Map();
  const keep = (id, data) => {
    if (data && data.sub_account_id === accountId) found.set(id, { id, ...data });
  };
  const byIds = async (ids) => {
    await pool([...new Set(ids)].filter((id) => id && !id.includes("/") && !found.has(id)), 20, async (id) => {
      let s;
      try {
        s = await db.collection("Contact").doc(id).get();
      } catch (err) {
        if (isTransient(err)) throw err;
        return; // a Contact ID column can hold anything: an id Firestore does not accept matches nothing
      }
      if (s.exists) keep(id, s.data());
    });
  };
  const byField = async (field, values) => {
    const list = [...new Set(values)];
    const groups = [];
    for (let i = 0; i < list.length; i += IN_LIMIT) groups.push(list.slice(i, i + IN_LIMIT));
    await pool(groups, 10, async (g) => {
      const snap = await db.collection("Contact").where("sub_account_id", "==", accountId).where(field, "in", g).get();
      snap.docs.forEach((d) => keep(d.id, d.data()));
    });
  };
  const formats = job.import?.formats || {};
  const dial = job.params?.dial_codes || ["91", "1"];
  await byIds(rows.flatMap((r) => [String(r._contact_id || "").trim(), r._import_id]).filter(Boolean));
  // What this job made already, matched exactly as the planner compares (lower-case email, last 10 digits).
  await byIds(rows.flatMap((r) => [run.made.email.get(M.importEmailKey(r.email)), run.made.phone.get(M.importPhoneKey(r.phone))]).filter(Boolean));
  await byField("email", rows.flatMap((r) => M.storedEmailForms(r.email, formats)));
  await byField("phone", rows.flatMap((r) => M.storedPhoneForms(r.phone, formats, dial)));
  return [...found.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

const TRANSIENT = new Set([4, 8, 10, 13, 14, "deadline-exceeded", "resource-exhausted", "aborted", "internal", "unavailable"]);
const isTransient = (err) => TRANSIENT.has(err?.code) || /deadline|unavailable|ECONNRESET|socket hang up/i.test(String(err?.message || ""));

/** Who the job acts for (the audit trigger names them, "Bulk Action"). */
function jobActor(job) {
  const by = job.created_by || {};
  return job.created_by_uid
    ? { type: "user", id: job.created_by_uid, name: by.name || "Team member", email: by.email || null, source: "bulk_action", ref: job.id }
    : { type: "system", id: "system", name: "Bulk action", source: "bulk_action", ref: job.id };
}

/**
 * Plans one chunk's rows against the existing contacts (the browser import's rules, rows folded into an earlier row's
 * new contact as it did) -> { ops: [{ kind, id, data?, noop?, row, folded }], skips: [{ row, reason }] }
 */
function planChunk(job, rows, existing) {
  const p = job.params || {};
  const planner = M.importPlanner({ mode: p.mode, deduplicationSettings: { allow_duplicates: p.allow_duplicates === true } });
  existing.forEach(planner.addExisting);
  rows.forEach(planner.add);
  const now = nowIso();
  const stamp = stampFields(jobActor(job));
  const fileName = p.file_name || "";
  const ops = [];
  const skips = [];
  const folded = new Map();
  const indexOf = new Map(rows.map((r, i) => [r, i]));
  const ownId = (row) => createIdFor(job.id, row, indexOf.get(row));
  // Contacts this same job already made from these very rows (a chunk retried after a crash): made again, never
  // counted as duplicates of themselves.
  const mine = new Set(existing.filter((c) => c.created_bulk_action_id === job.id).map((c) => c.id));
  for (const step of planner.plan) {
    const own = mine.has(ownId(step.row));
    const target = step.target && !(own && step.target.id === ownId(step.row)) ? step.target : null;
    if (own && (step.action === "skip" || !target)) {
      if (step.action !== "skip" || step.reason === "duplicate") {
        ops.push({ kind: "create", row: step.row });
        continue;
      }
    }
    if (step.action === "skip") skips.push({ row: step.row, reason: step.reason });
    else if (step.action === "create" || !target) ops.push({ kind: "create", row: step.row });
    else if (step.action === "update" && target.action === "create") {
      const base = target.row;
      folded.set(base, [...(folded.get(base) || []), step.row]);
      const extra = M.withPhoneRule(M.buildImportUpdate(step.row, base), base, step.row) || {};
      const { tags: extraTags, import_lists: extraLists, ...rest } = extra;
      for (const [k, v] of Object.entries(rest)) {
        if (k.startsWith("custom_fields.")) base.custom_fields = { ...(base.custom_fields || {}), [k.slice(14)]: v };
        else base[k] = v;
      }
      if (extraTags?.length) base.tags = M.uniqueTags([...(base.tags || []), ...extraTags]);
      if (extraLists?.length) base.import_lists = Array.from(new Set([...(base.import_lists || []), ...extraLists]));
    } else ops.push({ kind: "update", row: step.row, target, by: step.by || null });
  }
  for (const op of ops) {
    op.folded = folded.get(op.row) || [];
    if (op.kind === "create") {
      const data = M.importRowFields(op.row);
      op.id = ownId(op.row);
      op.data = {
        ...data, sub_account_id: job.sub_account_id,
        created_source: "import", created_by_name: "CSV import", created_by_id: null,
        import_file: data.import_file || fileName, source: data.source || "import",
        created_date: data.created_date || now, updated_at: now, created_bulk_action_id: job.id, ...stamp,
      };
    } else {
      op.id = op.target.id;
      const patch = M.withPhoneRule(M.buildImportUpdate(op.row, op.target), op.target, op.row);
      if (!patch) {
        op.noop = true;
        continue;
      }
      const { tags, import_lists: lists, ...fields } = patch;
      op.data = { ...fields, updated_at: now, last_import_file: fileName || op.row.import_file || "", ...stamp };
      if (tags?.length) op.data.tags = FieldValue.arrayUnion(...tags);
      if (lists?.length) op.data.import_lists = FieldValue.arrayUnion(...lists);
    }
  }
  return { ops, skips };
}

function writeOp(target, op) {
  const ref = db.collection("Contact").doc(op.id);
  if (op.kind === "create") return target.set(ref, op.data);
  return target.update(ref, op.data);
}

/** Runs one import chunk (see the file comment). Returns { counts }. */
async function runImportChunk(job, chunkSnap, ctx, { enrollChunk, loadContacts } = {}) {
  const chunk = chunkSnap.data();
  const actionRef = db.collection("BulkAction").doc(job.id);
  const inc = (n) => FieldValue.increment(n);
  if (chunk.stage === "enroll") return enrollStage(job, chunkSnap, ctx, { enrollChunk, loadContacts });

  const started = Date.now();
  const run = ctx.import;
  const rows = JSON.parse(chunk.rows_json || "[]");
  const p = job.params || {};
  const everyRowNew = p.mode === "create_all" || (p.allow_duplicates && !isUpdateMode(p.mode));
  const existing = everyRowNew ? [] : await existingFor(rows, job, run);
  const { ops, skips } = planChunk(job, rows, existing);
  const writes = ops.filter((o) => !o.noop);

  const failures = new Map(); // op -> reason
  const finishBatch = db.batch();
  let together = true;
  // All of it at once: the contacts with the chunk's mark and counters (below), when it fits one batch.
  if (writes.length + 2 > 450) together = false;
  const outcome = () => {
    const ok = ops.filter((o) => !failures.has(o));
    const created = ok.filter((o) => o.kind === "create");
    const updated = ok.filter((o) => o.kind === "update");
    const warned = ok.flatMap((o) => [o.row, ...o.folded]).filter((r) => Array.isArray(r._warnings) && r._warnings.length);
    const label = (r) => M.rowLabel(r);
    const problems = [
      ...[...failures.entries()].map(([o, reason]) => ({ row: o.row._row, label: label(o.row), reason, outcome: "failed" })),
      ...warned.flatMap((r) => r._warnings.map((reason) => ({ row: r._row, label: label(r), reason, outcome: "warning" }))),
      ...skips.map((s) => ({ row: s.row._row, label: label(s.row), reason: M.SKIP_REASON[s.reason] || "Skipped", outcome: "skipped" })),
    ].map((e) => ({ ...(Number.isFinite(e.row) ? { row: e.row } : {}), ...(e.label ? { label: e.label } : {}), reason: String(e.reason).slice(0, 300), outcome: e.outcome }));
    const dup = skips.filter((s) => s.reason === "duplicate").length;
    const byPhone = skips.filter((s) => s.reason === "phone_match").length;
    const noMatch = skips.length - dup - byPhone;
    const counts = {
      processed: rows.length, succeeded: created.length + updated.length, failed: failures.size, skipped: skips.length,
      created: created.length, updated: updated.length, duplicates: dup, no_match: noMatch, warnings: new Set(warned).size,
      // The duplicate rule: updated by an email match / left unchanged by a phone-only match (the import summary).
      updated_by_email: updated.filter((o) => o.by === "email").length, unchanged_by_phone: byPhone,
    };
    // Folded rows count as part of the contact they were folded into (the browser import counted them the same way).
    counts.processed = counts.succeeded + counts.failed + counts.skipped;
    return { created, updated, problems, counts };
  };
  const finish = (target) => {
    const { created, updated, problems, counts } = outcome();
    if (problems.length) ctx.errors = rec.capErrors(ctx.errors, problems);
    const made = created.map((o) => [o.id, M.importEmailKey(o.row.email), M.importPhoneKey(o.row.phone)]);
    const enrollIds = p.workflow_id ? [...new Set([...created, ...updated].map((o) => o.id))] : [];
    const now = nowIso();
    target.update(chunkSnap.ref, {
      rows_json: FieldValue.delete(), made, counts,
      ...(enrollIds.length ? { stage: "enroll", enroll_ids: enrollIds } : { status: "done", done_at: now }),
    });
    target.update(actionRef, {
      ...Object.fromEntries(Object.entries(counts).filter(([, v]) => v).map(([k, v]) => [`stats.${k}`, inc(v)])),
      ...(problems.length ? { errors: ctx.errors, error_count: inc(problems.length) } : {}),
      updated_at: now,
    });
    return { created, counts };
  };

  let result;
  if (together) {
    writes.forEach((o) => writeOp(finishBatch, o));
    const errorsBefore = ctx.errors;
    try {
      result = finish(finishBatch);
      await finishBatch.commit();
    } catch (err) {
      ctx.errors = errorsBefore;
      if (isTransient(err)) throw err;
      together = false;
      console.warn(`[import] ${job.id} chunk ${chunkSnap.id}: batch refused (${err?.message}); saving one contact at a time.`);
    }
  }
  if (!together) {
    // One at a time: a row the database refuses fails alone. Creates use the same ids again, so a retry after a
    // crash here rewrites the same contacts.
    await pool(writes, 15, async (o) => {
      try {
        await writeOp({ set: (ref, d) => ref.set(d), update: (ref, d) => ref.update(d) }, o);
      } catch (err) {
        if (isTransient(err)) throw err;
        failures.set(o, M.importWriteError(err));
      }
    });
    const batch = db.batch();
    result = finish(batch);
    await batch.commit();
  }
  // What this run knows now: the new contacts (matched by the next chunks without reading them again).
  for (const o of result.created) {
    if (run.all) run.all.set(o.id, { id: o.id, ...o.data });
    else remember(run, [o.id, M.importEmailKey(o.row.email), M.importPhoneKey(o.row.phone)]);
  }
  if (run.all) {
    // Updated contacts are read back, so later rows compare with what is saved now.
    await pool(ops.filter((o) => o.kind === "update" && !o.noop && !failures.has(o)).map((o) => o.id), 20, async (id) => {
      const s = await db.collection("Contact").doc(id).get();
      if (s.exists) run.all.set(id, { id, ...s.data() });
    });
  }
  // Pace: about PACE_PER_SECOND contacts a second, so the triggers after each contact keep up.
  if (PACE_PER_SECOND > 0) {
    const wait = Math.ceil((writes.length * 1000) / PACE_PER_SECOND) - (Date.now() - started);
    if (wait > 0) await sleep(wait);
  }
  return { counts: result.counts };
}

/** Adds the contacts a chunk created / updated to the workflow, then marks the chunk done. */
async function enrollStage(job, chunkSnap, ctx, { enrollChunk, loadContacts }) {
  const chunk = chunkSnap.data();
  const ids = Array.isArray(chunk.enroll_ids) ? chunk.enroll_ids : [];
  const { found } = await loadContacts(ids, job.sub_account_id);
  const shim = { ...job, params: { ...job.params, automationId: job.params.workflow_id, source: "import" } };
  const out = await enrollChunk(shim, found, ctx);
  const enrolled = out.filter((o) => o.counter === "enrolled").length;
  const problems = out.filter((o) => o.outcome === "failed").map((o) => ({ contact_id: o.id, label: o.label, reason: `Imported, but not added to the workflow: ${o.reason}`.slice(0, 300), outcome: "warning" }));
  if (problems.length) ctx.errors = rec.capErrors(ctx.errors, problems);
  const now = nowIso();
  const batch = db.batch();
  batch.update(chunkSnap.ref, { status: "done", done_at: now, stage: FieldValue.delete(), enroll_ids: FieldValue.delete(), enrolled });
  batch.update(db.collection("BulkAction").doc(job.id), {
    ...(enrolled ? { "stats.enrolled": FieldValue.increment(enrolled) } : {}),
    ...(problems.length ? { errors: ctx.errors, error_count: FieldValue.increment(problems.length), last_error: problems[0].reason } : {}),
    updated_at: now,
  });
  await batch.commit();
  return { counts: { enrolled } };
}

/**
 * When the job is final: the import's smart list and its Activity entry (as the browser import wrote them), with ids
 * made from the job so a second call changes nothing.
 */
async function finishImport(actionId) {
  const snap = await db.collection("BulkAction").doc(actionId).get();
  if (!snap.exists) return;
  const a = snap.data();
  const p = a.params || {};
  const s = a.stats || {};
  const at = a.completed_at || nowIso();
  const name = String(p.smart_list || "").trim();
  const listKey = name ? `import_${name.toLowerCase().replace(/[^a-z0-9_-]/g, "_")}` : null;
  let listMade = false;
  if (listKey && (s.created || s.updated)) {
    await db.collection("SmartList").doc(`import_${actionId}`).set({
      name, sub_account_id: a.sub_account_id, status: "all", import_list: listKey, import_file: p.file_name || a.file_name || "",
      created_at: a.created_at || at, updated_at: at, bulk_action_id: actionId,
    });
    listMade = true;
  }
  const objects = (p.objects || ["contacts"]).map((o) => o.charAt(0).toUpperCase() + o.slice(1)).join(", ");
  await db.collection("Activity").doc(`import_${actionId}`).set({
    sub_account_id: a.sub_account_id, type: "import", action: "contact_import", source: "File", fileName: p.file_name || a.file_name || "",
    importedBy: a.created_by?.name || "User", importedByEmail: a.created_by?.email || "",
    status: (s.created || 0) + (s.updated || 0) > 0 || ((s.skipped || 0) > 0 && !(s.failed > 0)) ? "completed" : "failed",
    objects, records: s.created || 0, updated: s.updated || 0, errors: s.failed || 0, skipped: s.skipped || 0,
    smartListCreated: listMade, smartListName: name || null, workflowEnrolled: Boolean(p.workflow_id), workflowId: p.workflow_id || null,
    workflowEnrolledCount: s.enrolled || 0, tagsAdded: p.tags || [], startedAt: a.started_at || a.created_at, completedAt: at, created_date: at,
    bulk_action_id: actionId,
  });
}

/** Rows of a chunk that will never be imported (cancelled / failed job): dropped, the chunk kept for its status. */
const dropRows = { rows_json: FieldValue.delete() };

/**
 * Imports whose upload never finished (the tab was closed or offline while sending the rows): failed, with what to do,
 * and their rows dropped. Nothing of them was imported (rows only go live once all of them arrived).
 */
async function closeStaleUploads({ now = Date.now(), staleMs = STALE_UPLOAD_MS } = {}) {
  const snap = await db.collection("BulkAction").where("status", "==", "preparing").limit(100).get();
  let closed = 0;
  for (const d of snap.docs) {
    const a = d.data();
    if (a.type !== "contacts_import" || a.runner !== "server") continue;
    const beat = Date.parse(a.heartbeat_at || a.updated_at || a.created_at);
    if (Number.isFinite(beat) && now - beat < staleMs) continue;
    const sent = Number(a.import?.uploaded_rows) || Object.values(a.import?.part_rows || {}).reduce((x, y) => x + (Number(y) || 0), 0);
    const reason = `Stopped before it started: the browser tab sending the file's rows was closed or went offline (${sent.toLocaleString("en-US")} of ${(Number(a.import?.rows_expected) || 0).toLocaleString("en-US")} rows sent). Nothing was imported. Import the file again.`;
    const at = new Date(now).toISOString();
    await d.ref.update({
      status: "failed", interrupted: true, last_error: reason, errors: rec.capErrors(a.errors, [{ reason, outcome: "failed" }]),
      error_count: FieldValue.increment(1), completed_at: at, duration_ms: rec.durationMs(a.created_at, at), cancellable: false, updated_at: at,
    });
    await dropChunkRows(d.id, ["uploading", "pending"]);
    await rec.recordAudit(d.id);
    closed++;
  }
  return closed;
}

/** Marks a job's chunks in these states cancelled and drops their rows. */
async function dropChunkRows(actionId, statuses) {
  for (const st of statuses) {
    for (;;) {
      const left = await db.collection("BulkActionChunk").where("bulk_action_id", "==", actionId).where("status", "==", st).limit(400).get();
      if (left.empty) break;
      const batch = db.batch();
      left.docs.forEach((c) => batch.update(c.ref, { status: "cancelled", ...(c.data().rows_json !== undefined ? dropRows : {}) }));
      await batch.commit();
    }
  }
}

module.exports = {
  startImport, addImportRows, commitImport, prepareRun, runImportChunk, finishImport, closeStaleUploads, dropChunkRows,
  planChunk, createIdFor, importParams, splitRows, setPace,
  MAX_IMPORT_ROWS, PART_MAX_ROWS, CHUNK_ROWS, SMALL_ACCOUNT_MAX, STALE_UPLOAD_MS,
};
