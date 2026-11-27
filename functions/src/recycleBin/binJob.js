/**
 * Contacts > Recycle Bin bulk operations as server jobs (bulkJobs.js processJob runs them: lease, time budget, resume,
 * cancel), so closing the tab or switching sub-account no longer stops a big restore or "Empty Recycle Bin" half-way.
 * The browser used to loop over bulkJobs({ action: "recycle_bin", op }) calls itself (those single calls still work,
 * for one row and for tabs opened before this existed).
 *
 *   bulkJobs({ action: "recycle_bin_job", accountId, op, ids?, bulkActionId? })  -> { actionId, total, title }
 *     op restore              { ids }           restore the selected contacts             My Staff > Contacts "delete"
 *        restore_bulk_action  { bulkActionId }  "Undo whole bulk delete"                  My Staff > Contacts "delete"
 *        purge                { ids }           "Delete Forever" for the selected ones    sub-account admin
 *        empty                                  "Empty Recycle Bin"                       sub-account admin
 *     actionId is null when there is nothing to do (no entries of that bulk delete / an empty bin).
 *
 * Work lists (BulkActionChunk): restore / purge carry the selected ids, CHUNK_SIZE per chunk. "Undo bulk delete" and
 * "Empty" do not read the whole bin up front (a bulk delete may have removed 79,000 contacts): their one chunk is a
 * sweep { after } that reads SWEEP_SIZE entries, handles them and writes the next sweep chunk in the same batch that
 * marks it done. Undo walks the entries of that bulk delete in document order (after = the last entry id, so an entry
 * that could not be restored is passed, not met again); Empty deletes every entry deleted up to the moment it started
 * (params.cutoff), so contacts deleted while it runs stay in the bin.
 *
 * Counting survives a crash: purge / empty delete the entries in the same batch as the chunk's counters; a restore runs
 * one transaction per contact, marks the contact with restored_bulk_action_id, and a chunk run again counts contacts
 * carrying this job's mark as restored (their entries are gone by then).
 */
const { HttpsError } = require("firebase-functions/v2/https");
const { FieldPath } = require("firebase-admin/firestore");
const { db } = require("../lib/admin");
const model = require("./model");

/** Most contacts one restore / delete-forever job takes (the bin page selects from what it has loaded). */
const MAX_SELECTED = 20000;
/** Entries one sweep chunk reads. */
const SWEEP_SIZE = 200;

const OPS = {
  restore: { job: "bin_restore", type: "contacts_restore", admin: false },
  restore_bulk_action: { job: "bin_restore_bulk_action", type: "contacts_restore", admin: false },
  purge: { job: "bin_purge", type: "contacts_purge", admin: true },
  empty: { job: "bin_empty", type: "contacts_bin_empty", admin: true },
};
const JOB_OPS = new Set(Object.values(OPS).map((o) => o.job));
const isBinJob = (job) => JOB_OPS.has(job?.params?.op);

const SKIP_ALREADY = "Already back in Contacts";
const SKIP_GONE = "No longer in the Recycle Bin (restored, deleted forever or older than 30 days)";
const SKIP_EXPIRED = "Older than 30 days: deleted for good";

let _svc = null;
const service = () => {
  if (!_svc) _svc = require("./service").createRecycleBin({ db });
  return _svc;
};
const binOf = (accountId) => db.collection(model.COLLECTION).where("sub_account_id", "==", accountId);
const plural = (n, one, many) => `${Number(n || 0).toLocaleString("en-US")} ${n === 1 ? one : many}`;

async function countOf(q) {
  try {
    return Number((await q.count().get()).data().count) || 0;
  } catch {
    return null;
  }
}

function selectedIds(ids) {
  try {
    return model.cleanIds(ids, MAX_SELECTED);
  } catch (err) {
    throw new HttpsError("invalid-argument", err.message);
  }
}

// ---- starting -----------------------------------------------------------------------------------------------------

/**
 * Checks who may do it, works out the job and hands it to `launchJob` (bulkJobs.js). deps: { guard, rateLimit,
 * launchJob, tokenEmail }.
 */
async function startBinJob(request, data = {}, { guard, rateLimit, launchJob }) {
  const def = OPS[String(data.op || "")];
  if (!def) throw new HttpsError("invalid-argument", `op must be one of: ${Object.keys(OPS).join(", ")}.`);
  const accountId = await guard.requireAccountAccess(request, data.accountId);
  if (guard.isAgencyDefaultKey && guard.isAgencyDefaultKey(accountId)) throw new HttpsError("invalid-argument", "Choose a sub-account.");
  // Same rule as the single calls (service.js): whoever may delete contacts may bring them back; deleting for good
  // needs a sub-account admin.
  const caller = def.admin
    ? await guard.requireSubAccountAdmin(request, accountId)
    : await guard.requirePermission(request, accountId, "contacts", "delete");
  await rateLimit("recycle_bin", caller.uid || request.auth?.uid || "anon", 120);
  const sub = caller.subAccount || (await guard.loadSubAccount(accountId));
  const params = { op: def.job };
  let groups;
  let total;
  let title;

  if (data.op === "restore" || data.op === "purge") {
    const ids = selectedIds(data.ids);
    groups = ids.map((id) => ({ id }));
    total = ids.length;
    title = data.op === "restore" ? `Restore ${plural(total, "contact", "contacts")} from the Recycle Bin` : `Delete ${plural(total, "contact", "contacts")} forever`;
  } else if (data.op === "restore_bulk_action") {
    const bulkActionId = guard.requireString(data.bulkActionId, "bulkActionId");
    const a = await db.collection("BulkAction").doc(bulkActionId).get();
    if (!a.exists || a.data().sub_account_id !== accountId) throw new HttpsError("not-found", "That bulk action was not found.");
    total = await countOf(binOf(accountId).where("bulk_action_id", "==", bulkActionId));
    if (total === 0) return { success: true, actionId: null, total: 0 };
    const was = String(a.data().title || "").slice(0, 120);
    Object.assign(params, { bulkActionId, bulk_action_title: was || null });
    title = was ? `Undo bulk delete "${was}"` : "Undo a bulk delete";
    groups = null;
  } else {
    total = await countOf(binOf(accountId));
    if (total === 0) return { success: true, actionId: null, total: 0 };
    params.cutoff = new Date().toISOString();
    title = "Empty the Recycle Bin";
    groups = null;
  }
  return launchJob({
    accountId, sub, caller, tokenEmail: request.auth?.token?.email || "", type: def.type, title, total: total || 0, params,
    ids: groups ? groups.map((g) => g.id) : null, sweep: groups ? null : { after: null },
  });
}

// ---- running one chunk --------------------------------------------------------------------------------------------

function restoreOutcomes(results) {
  return results.map((r) => {
    if (r.outcome === "restored") return { id: r.id, label: r.name, outcome: "succeeded" };
    if (r.outcome === "already") return { id: r.id, label: r.name, outcome: "skipped", reason: SKIP_ALREADY };
    if (r.outcome === "missing") return { id: r.id, outcome: "skipped", reason: SKIP_GONE };
    return { id: r.id, outcome: "failed", reason: `Could not be restored: ${r.error || "server error"}` };
  });
}

/**
 * One chunk of a Recycle Bin job. kit (bulkJobs.js): { bulkActor, stampOf, finishChunk(batch, outcomes, { next }) }.
 * Returns what finishChunk returned once the batch is saved.
 */
async function runBinChunk(job, chunkSnap, ctx, kit) {
  const chunk = chunkSnap.data();
  const accountId = job.sub_account_id;
  const p = job.params || {};
  const svc = service();
  const batch = db.batch();
  let outcomes = [];
  let next = null;

  if (p.op === "bin_restore") {
    const results = await svc.restoreEach(accountId, chunk.ids || [], { uid: job.created_by_uid || null, stamp: kit.stampOf(job), bulkActionId: job.id });
    outcomes = restoreOutcomes(results);
  } else if (p.op === "bin_purge") {
    const ids = chunk.ids || [];
    const snaps = await Promise.all(ids.map((id) => svc.entryRef(id).get()));
    const results = svc.purgeIntoBatch(batch, {
      accountId, ids, snaps, actor: kit.bulkActor(job), agencyId: job.agency_id || null, auditId: (id) => `bulk_${job.id}_${id}_purged`,
    });
    outcomes = results.map((r) => (r.outcome === "deleted"
      ? { id: r.id, label: r.name, outcome: "succeeded", counter: "deleted" }
      : { id: r.id, outcome: "skipped", reason: SKIP_GONE }));
  } else if (p.op === "bin_restore_bulk_action") {
    const after = chunk.sweep?.after || null;
    let q = binOf(accountId).where("bulk_action_id", "==", p.bulkActionId).orderBy(FieldPath.documentId());
    if (after) q = q.startAfter(after);
    const snap = await q.limit(SWEEP_SIZE).get();
    const now = Date.now();
    const live = snap.docs.filter((d) => model.isLiveEntry(d.data(), accountId, now));
    const expired = snap.docs.filter((d) => !model.isLiveEntry(d.data(), accountId, now));
    // Expired entries the TTL policy has not removed yet: gone for good, like the single call does.
    await svc.dropExpired(expired, accountId, now);
    outcomes = expired.map((d) => ({ id: d.data().record_id || d.id, label: d.data().name, outcome: "skipped", reason: SKIP_EXPIRED }));
    const ids = live.map((d) => d.data().record_id).filter(Boolean);
    outcomes.push(...restoreOutcomes(await svc.restoreEach(accountId, ids, { uid: job.created_by_uid || null, stamp: kit.stampOf(job), bulkActionId: job.id })));
    if (snap.docs.length === SWEEP_SIZE) next = { after: snap.docs[snap.docs.length - 1].id };
  } else if (p.op === "bin_empty") {
    // Every entry it deletes leaves the query, so the next sweep starts from the top again.
    const snap = await binOf(accountId).where("deleted_at", "<=", p.cutoff).orderBy("deleted_at", "desc").limit(SWEEP_SIZE).get();
    for (const d of snap.docs) {
      batch.delete(d.ref);
      outcomes.push({ id: d.data().record_id || d.id, outcome: "succeeded", counter: "deleted" });
    }
    if (snap.docs.length === SWEEP_SIZE) next = {};
  } else {
    throw new Error(`Unknown Recycle Bin job ${p.op}`);
  }

  const result = kit.finishChunk(batch, outcomes, { next });
  await batch.commit();
  return result;
}

/** After the job is final: "Empty Recycle Bin" writes the audit entry the single call wrote (once: a fixed id). */
async function afterBinJob(job, final) {
  if (job.params?.op !== "bin_empty") return;
  const deleted = Number(final.stats?.succeeded) || 0;
  if (!deleted) return;
  const { writeAudit } = require("../lib/audit");
  await writeAudit({
    agencyId: job.agency_id || null, subAccountId: job.sub_account_id, actor: final.actor, action: "contact.bin_emptied", module: "contacts",
    targetType: "Contact", documentName: "Recycle Bin", links: { bulk_action_id: job.id },
    summary: `Emptied the Recycle Bin: ${plural(deleted, "contact", "contacts")} deleted forever${final.status === "cancelled" ? " (stopped before the end)" : ""}`,
    metadata: { deleted, bulk_action_id: job.id },
  }, { db, id: `${job.id}_bin_emptied` });
}

module.exports = { startBinJob, runBinChunk, afterBinJob, isBinJob, OPS, JOB_OPS, SWEEP_SIZE, MAX_SELECTED };
