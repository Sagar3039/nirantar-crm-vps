/**
 * Bulk contact jobs run on the server: delete, add / remove tags, set a field (company, owner, Do Not Disturb) and
 * add to a workflow, for up to MAX_JOB_ITEMS selected contacts.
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
 *     browser-run operations (CSV imports, opportunity edits) call it when they start and finish, so the audit entry is
 *     written by the server, not the browser. The scheduler writes any entry such a tab could not (closed, offline).
 *
 * BulkActionChunk   { bulk_action_id, sub_account_id, seq, ids, status: pending | done | failed | cancelled, attempts }
 *                   server-only work lists, deleted with the sub-account (billing/lifecycle.js).
 */
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { FieldValue } = require("firebase-admin/firestore");
const { db } = require("./lib/admin");
const guard = require("./lib/guard");
const rec = require("./lib/bulkActionRecord");
const { addAuditToBatch } = require("./lib/audit");
const { stampFields } = require("./audit/model");
const auditEvents = require("./audit/events");

const MAX_JOB_ITEMS = 25000;
const CHUNK_SIZE = 200; // contacts per write batch: 200 changes + snapshot + chunk + counters stays well under 500
const RUN_BUDGET_MS = 6.5 * 60 * 1000;
const LEASE_MS = 9 * 60 * 1000;
const STALE_BROWSER_MS = 10 * 60 * 1000; // a browser-run job with no progress for this long lost its tab
const BROWSER_CANCEL_AFTER_MS = 2 * 60 * 1000; // ...and may be closed by hand once it has been silent this long
const AUDIT_GRACE_MS = 60 * 1000; // the browser normally asks for its own audit entries; the scheduler waits this long
const MAX_CHUNK_ATTEMPTS = 3;
const SNAPSHOT_MAX_BYTES = 900 * 1000; // a Firestore document holds 1 MiB

const MISSING = "Contact no longer exists (deleted, or not in this sub-account)";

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

const OPS = {
  delete: { type: "contacts_delete", permission: "delete", snapshot: true, extra: { deleted: 0 } },
  add_tags: { type: "contacts_add_tags", permission: "edit", snapshot: true, extra: { changed: 0 } },
  remove_tags: { type: "contacts_remove_tags", permission: "edit", snapshot: true, extra: { changed: 0 } },
  set_field: { type: "contacts_update_field", permission: "edit", snapshot: true, extra: { changed: 0 } },
  add_to_workflow: { type: "contacts_add_to_workflow", permission: "edit", snapshot: false, extra: { enrolled: 0 } },
};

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
async function prepareParams(op, raw, accountId, count) {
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

async function startJob({ accountId, caller, data, tokenEmail = "", subAccount = null }) {
  const d = data || {};
  const op = OPS[d.op] ? d.op : null;
  if (!op) throw new HttpsError("invalid-argument", `op must be one of: ${Object.keys(OPS).join(", ")}.`);
  const ids = Array.from(new Set((Array.isArray(d.contactIds) ? d.contactIds : []).map((x) => String(x || "").trim()).filter(Boolean)));
  if (!ids.length) throw new HttpsError("invalid-argument", "Select at least one contact.");
  if (ids.length > MAX_JOB_ITEMS) throw new HttpsError("invalid-argument", `A bulk action can include at most ${MAX_JOB_ITEMS.toLocaleString("en-US")} contacts. Split the list.`);
  const { params, title } = await prepareParams(op, d.params, accountId, ids.length);
  const sub = subAccount || (await guard.loadSubAccount(accountId));
  const actor = rec.actorOf(caller, tokenEmail);
  const now = new Date().toISOString();

  const ref = db.collection("BulkAction").doc();
  const chunkCount = Math.ceil(ids.length / CHUNK_SIZE);
  const record = rec.newRecord({
    accountId, agencyId: sub?.agency_id || null, type: OPS[op].type, title, runner: "server", total: ids.length, actor,
    params: { op, ...(params || {}) }, status: "preparing", module: d.origin === "opportunities" ? "opportunities" : "contacts",
    extraStats: OPS[op].extra, now,
  });
  await ref.set({ ...record, chunk_count: chunkCount, next_run_at: null, lease_until: null });

  // The work list, CHUNK_SIZE ids per document (written before the job goes live, so the worker sees all of it).
  for (let i = 0, seq = 0; i < ids.length; i += CHUNK_SIZE * 400) {
    const batch = db.batch();
    for (let j = i; j < Math.min(ids.length, i + CHUNK_SIZE * 400); j += CHUNK_SIZE, seq++) {
      batch.set(db.collection("BulkActionChunk").doc(`${ref.id}_${String(seq).padStart(5, "0")}`), {
        bulk_action_id: ref.id, sub_account_id: accountId, seq, ids: ids.slice(j, j + CHUNK_SIZE), status: "pending", attempts: 0, created_at: now,
      });
    }
    await batch.commit();
  }
  // Going live (preparing -> queued) starts it at once (bulkActionOnReady); the scheduler is the fallback.
  await ref.update({ status: "queued", next_run_at: now, updated_at: new Date().toISOString() });
  await rec.recordAudit(ref.id, { actor: { uid: caller.uid, email: actor.email || null } });
  return { success: true, actionId: ref.id, total: ids.length, status: "queued", title };
}

// ---- processing -----------------------------------------------------------------------------------------------

async function claim(actionId, now = Date.now()) {
  const ref = db.collection("BulkAction").doc(actionId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const a = snap.data();
    if (a.runner !== "server" || !["queued", "in_progress"].includes(a.status)) return null;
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

/** Runs one chunk: everything it writes, plus its counters, in one batch. Returns { ok, counts }. */
async function runChunk(job, chunkSnap, ctx) {
  const chunk = chunkSnap.data();
  const actionRef = db.collection("BulkAction").doc(job.id);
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
    if (OPS[job.params.op].snapshot && changing.length) {
      const parts = splitForSnapshot(changing.map(({ c }) => c));
      parts.forEach((contacts, k) => {
        const part = parts.length > 1 ? `${chunk.seq + 1}.${k + 1}` : `${chunk.seq + 1}`;
        batch.set(db.collection("VersionSnapshot").doc(), {
          sub_account_id: job.sub_account_id, scope: "contacts", payload: { contacts },
          summary: `Before bulk action "${job.title}" (part ${part} of ${job.chunk_count || 1}, ${plural(contacts.length, "contact", "contacts")})`,
          created_by_name: job.created_by?.name || "Bulk action", created_date: now, bulk_action_id: job.id,
        });
      });
    }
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
  batch.update(actionRef, {
    ...Object.fromEntries(Object.entries({ ...counts, ...extra }).filter(([, v]) => v).map(([k, v]) => [`stats.${k}`, inc(v)])),
    ...(problems.length ? { errors: ctx.errors, error_count: inc(problems.length) } : {}),
    updated_at: now,
  });
  await batch.commit();
  return { counts, extra };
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
  ctx.errors = rec.capErrors(ctx.errors, ids.slice(0, 20).map((id) => ({ contact_id: id, reason, outcome: "failed" })));
  const batch = db.batch();
  batch.update(chunkSnap.ref, { status: "failed", attempts, last_error: reason });
  batch.update(db.collection("BulkAction").doc(job.id), {
    "stats.processed": FieldValue.increment(ids.length), "stats.failed": FieldValue.increment(ids.length),
    errors: ctx.errors, error_count: FieldValue.increment(ids.length), updated_at: new Date().toISOString(),
  });
  await batch.commit();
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

async function finalize(actionId, { cancelled = false } = {}) {
  const ref = db.collection("BulkAction").doc(actionId);
  const cur = (await ref.get()).data();
  const isCancelled = cancelled || Boolean(cur.cancel_requested_at) || cur.status === "cancelled";
  if (isCancelled) await cancelPendingChunks(actionId);
  const completedAt = new Date().toISOString();
  const status = rec.finalStatus(cur.stats, { cancelled: isCancelled });
  await ref.update({
    status, completed_at: completedAt, duration_ms: rec.durationMs(cur.started_at || cur.created_at, completedAt),
    lease_until: null, next_run_at: null, cancellable: false, updated_at: completedAt,
  });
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
  let chunks = 0;
  try {
    for (;;) {
      const cur = (await ref.get()).data();
      if (cur.cancel_requested_at || cur.status === "cancelled") {
        const status = await finalize(actionId, { cancelled: true });
        return { processed: true, status, chunks };
      }
      const next = await pendingChunks(actionId);
      if (next.empty) {
        const status = await finalize(actionId);
        return { processed: true, status, chunks };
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
    const reason = `Stopped before it finished: the browser tab running it was closed or went offline. ${s.processed || 0} of ${a.total || 0} were done; the rest were not processed.`;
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

// ---- scheduler ------------------------------------------------------------------------------------------------

/**
 * Called every minute by the bulk scheduler (bulkMessaging.js) with the running records it loaded: continues or
 * resumes server jobs, closes browser jobs whose tab is gone, and writes audit entries nobody wrote yet.
 */
async function schedulerTick({ records = [], deadline = Date.now() + 8 * 60 * 1000, now = Date.now() } = {}) {
  const out = { jobs: 0, closed: 0, audited: 0 };
  const due = records.filter((a) => a.runner === "server" && ["queued", "in_progress"].includes(a.status)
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
  throw new HttpsError("invalid-argument", "action must be start or audit.");
}

const bulkJobs = onCall({ timeoutSeconds: 120, memory: "512MiB" }, handleBulkJobs);

module.exports = {
  bulkJobs,
  handleBulkJobs, startJob, processJob, cancelJob, closeBrowserJob, schedulerTick, splitForSnapshot, planContact, prepareParams,
  OPS, FIELDS, MAX_JOB_ITEMS, CHUNK_SIZE, STALE_BROWSER_MS, BROWSER_CANCEL_AFTER_MS,
};
