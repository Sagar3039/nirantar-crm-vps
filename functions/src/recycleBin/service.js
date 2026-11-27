/**
 * Recycle Bin for deleted contacts (model.js has the document shape). No Cloud Function of its own - the project is
 * close to its Cloud Run CPU quota - so it rides on two that already see the work:
 *
 *   capture        the Contact audit trigger (wave/audit.js auditContactWrite) calls it for every deleted contact, with
 *                  who deleted it. It keeps the contact unless an entry is already there (a bulk delete wrote it
 *                  first, with its bulk action; a merge left a "skip" marker) or the workspace is being purged
 *                  (SubAccount.purge_started_at, set by billing/lifecycle.js before a purge deletes anything).
 *   keepDeleted    a bulk delete (bulkJobs.js runChunk) writes the entries itself, before its write batch, so the
 *                  bin knows which bulk action removed them. forgetKept undoes that for a chunk that never committed.
 *   bulkJobs({ action: "recycle_bin", op, accountId, ... })   the browser's calls (handleRecycleBin):
 *     list                 { q?, bulkActionId?, cursor?, limit? } -> { items, more, cursor, total }
 *     summary              -> { total, retention_days }
 *     restore              { ids }            -> { restored, already, missing, failed, names }
 *     restore_bulk_action  { bulkActionId }   -> the same, for up to MAX_SWEEP_PER_CALL entries, plus { more }
 *     purge  (admins)      { ids }            -> { deleted }            "Delete forever"
 *     empty  (admins)                         -> { deleted, more }      "Empty Recycle Bin", in parts
 *   Seeing and restoring needs My Staff > Contacts "delete" (whoever may delete contacts may undo it, as in
 *   GoHighLevel); deleting for good needs a sub-account admin. Viewers get nothing.
 *
 * createRecycleBin({ db, clock }) is injected for tests; handleRecycleBin(request, data, deps) is the callable part.
 */
const model = require("./model");

const ALREADY_EXISTS = 6;
/** An entry younger than this belongs to the delete being handled (a bulk delete writes it just before). */
const FRESH_ENTRY_MS = 10 * 60 * 1000;
/** A write batch of bulk-delete entries stays under this (Firestore takes up to 10 MiB per commit). */
const KEEP_BATCH_BYTES = 4 * 1024 * 1024;
const isAlreadyExists = (err) => err?.code === ALREADY_EXISTS || err?.code === "already-exists";
const coded = (code, message) => Object.assign(new Error(message), { code });

function createRecycleBin({ db, clock = () => Date.now() }) {
  const bin = () => db.collection(model.COLLECTION);
  const entryRef = (contactId) => bin().doc(model.binId(contactId));

  // ---- keeping deleted contacts ------------------------------------------------------------------------------

  /**
   * One deleted contact (the Contact audit trigger). `resolveActor`: async () => actor | null, only called when the
   * contact is kept. Returns "kept" | "exists" | "skipped" | "ignored".
   */
  async function capture({ contactId, data, resolveActor = async () => null }) {
    const accountId = typeof data?.sub_account_id === "string" ? data.sub_account_id : "";
    if (!contactId || !accountId) return "ignored";
    const ref = entryRef(contactId);
    const held = await ref.get();
    // A marker, or an entry written moments ago for this very delete (a bulk delete writes its own): leave it. An
    // older entry is left over from an earlier delete (the contact came back through version history): replace it.
    const stale = held.exists && !held.data().skip && clock() - (model.toMs(held.data().deleted_at) ?? 0) > FRESH_ENTRY_MS;
    if (held.exists && !stale) return "exists";
    const sub = await db.collection("SubAccount").doc(accountId).get();
    if (!sub.exists || sub.data().purge_started_at) return "skipped"; // the whole workspace is going
    let actor = null;
    try { actor = await resolveActor(); } catch { actor = null; }
    const entry = model.buildEntry(contactId, data, { actor, now: clock(), agencyId: sub.data().agency_id || null });
    if (stale) {
      await ref.set(entry);
      return "kept";
    }
    try {
      await ref.create(entry);
      return "kept";
    } catch (err) {
      if (isAlreadyExists(err)) return "exists";
      throw err;
    }
  }

  /**
   * Bulk delete: entries for `contacts` ([{ id, ...data }]), BEFORE the contacts go, in batches of at most
   * KEEP_BATCH_BYTES (big contacts) - writing them again (a retried chunk) only overwrites them. Returns the count.
   */
  async function keepDeleted(contacts, { actor = null, bulkAction = null, agencyId = null } = {}) {
    if (!contacts.length) return 0;
    const now = clock();
    let batch = db.batch();
    let bytes = 0;
    let ops = 0;
    for (const c of contacts) {
      const { id, ...data } = c;
      const entry = model.buildEntry(id, data, { actor, bulkAction, now, agencyId });
      const size = JSON.stringify(entry.data).length + 1024;
      if (ops && bytes + size > KEEP_BATCH_BYTES) {
        await batch.commit();
        batch = db.batch();
        bytes = 0;
        ops = 0;
      }
      batch.set(entryRef(id), entry);
      bytes += size;
      ops++;
    }
    if (ops) await batch.commit();
    return contacts.length;
  }

  /** A bulk chunk that failed for good: drop the entries of its contacts that still exist (they were never deleted). */
  async function forgetKept(contactIds) {
    let n = 0;
    for (const id of contactIds) {
      const [c, e] = await Promise.all([db.collection("Contact").doc(id).get(), entryRef(id).get()]);
      if (c.exists && e.exists && !e.data().skip) {
        await entryRef(id).delete();
        n++;
      }
    }
    return n;
  }

  /** Merge: the duplicates it removes are not kept (their history now belongs to the contact that was kept). */
  function skipMarkerFor(primaryId) {
    return model.skipMarker("merged", { now: clock(), extra: { merged_into: String(primaryId || "") } });
  }

  // ---- reading -------------------------------------------------------------------------------------------------

  async function countOf(q) {
    try {
      return Number((await q.count().get()).data().count) || 0;
    } catch {
      return null;
    }
  }

  async function list({ accountId, q = "", bulkActionId = "", cursor = "", limit = 50 }) {
    const now = clock();
    let base = bin().where("sub_account_id", "==", accountId);
    if (bulkActionId) base = base.where("bulk_action_id", "==", bulkActionId);
    const plan = bulkActionId ? null : model.searchPlan(q);
    let query = plan
      ? base.where(plan.field, ">=", plan.from).where(plan.field, "<", plan.to).orderBy(plan.field)
      : base.orderBy("deleted_at", "desc");
    if (cursor) {
      const after = await entryRef(cursor).get();
      if (after.exists) query = query.startAfter(after);
    }
    const n = Math.min(Math.max(Math.floor(Number(limit)) || 50, 1), model.PAGE_MAX);
    const snap = await query.limit(n + 1).get();
    const page = snap.docs.slice(0, n);
    const items = page.map((d) => [d.id, d.data()]).filter(([, e]) => model.isLiveEntry(e, accountId, now)).map(([id, e]) => model.summaryOf(id, e, now));
    const last = page[page.length - 1];
    return {
      items,
      more: snap.docs.length > n,
      cursor: last ? last.data().record_id || String(last.id).replace(/^Contact_/, "") : null,
      total: await countOf(base),
      retention_days: model.RETENTION_DAYS,
    };
  }

  async function summary({ accountId }) {
    return { total: await countOf(bin().where("sub_account_id", "==", accountId)), retention_days: model.RETENTION_DAYS };
  }

  // ---- restoring -----------------------------------------------------------------------------------------------

  /**
   * Restores one contact in a transaction. "restored" | "already" (the contact is back already) | "missing".
   * `bulkActionId`: a Recycle Bin bulk job (binJob.js) marks what it restores, so a chunk that runs again after a crash
   * (its entries are gone by then) still counts those contacts as restored, not as missing.
   */
  async function restoreOne(accountId, contactId, { uid, stamp, now, bulkActionId = null }) {
    return db.runTransaction(async (tx) => {
      const bRef = entryRef(contactId);
      const cRef = db.collection("Contact").doc(contactId);
      const b = await tx.get(bRef);
      const c = await tx.get(cRef);
      if (!b.exists || !model.isLiveEntry(b.data(), accountId, now) || !b.data().data) {
        const back = c.exists ? c.data() : null;
        if (bulkActionId && back && back.sub_account_id === accountId && back.restored_bulk_action_id === bulkActionId) {
          return { outcome: "restored", name: model.contactName(back), again: true };
        }
        return { outcome: "missing" };
      }
      if (c.exists) {
        // Brought back another way (a version-history snapshot): the entry has nothing left to give.
        if (c.data().sub_account_id === accountId) tx.delete(bRef);
        return { outcome: "already", name: b.data().name || "Unnamed contact" };
      }
      const back = model.restoredContact(b.data(), { now, uid, stamp });
      tx.create(cRef, bulkActionId ? { ...back, restored_bulk_action_id: bulkActionId } : back);
      tx.delete(bRef);
      return { outcome: "restored", name: b.data().name || "Unnamed contact" };
    });
  }

  /** Restores each id, 10 at a time: [{ id, outcome: restored | already | missing | failed, name?, error? }]. */
  async function restoreEach(accountId, ids, { uid = null, stamp = null, bulkActionId = null } = {}) {
    const now = clock();
    const out = [];
    for (let i = 0; i < ids.length; i += 10) {
      const part = ids.slice(i, i + 10);
      const results = await Promise.allSettled(part.map((id) => restoreOne(accountId, id, { uid, stamp, now, bulkActionId })));
      results.forEach((r, k) => {
        if (r.status === "rejected") {
          console.error(`[recycleBin] restore ${part[k]} failed:`, r.reason?.message || r.reason);
          out.push({ id: part[k], outcome: "failed", error: String(r.reason?.message || "server error").slice(0, 200) });
        } else out.push({ id: part[k], ...r.value });
      });
    }
    return out;
  }

  async function restoreIds(accountId, ids, { uid = null, stamp = null } = {}) {
    const out = { restored: 0, already: 0, missing: 0, failed: 0, names: [] };
    for (const r of await restoreEach(accountId, ids, { uid, stamp })) {
      out[r.outcome]++;
      if (r.outcome === "restored" && out.names.length < 5) out.names.push(r.name);
    }
    return out;
  }

  async function restore({ accountId, ids, uid, stamp }) {
    return restoreIds(accountId, model.cleanIds(ids), { uid, stamp });
  }

  /** Expired entries the TTL policy has not removed yet: dropped when a sweep meets them, so a sweep always ends. */
  async function dropExpired(docs, accountId, now) {
    const gone = docs.filter((d) => d.data().sub_account_id === accountId && !model.isLiveEntry(d.data(), accountId, now));
    for (const d of gone) await d.ref.delete();
    return gone.length;
  }

  async function restoreBulkAction({ accountId, bulkActionId, uid, stamp }) {
    const a = await db.collection("BulkAction").doc(bulkActionId).get();
    if (!a.exists || a.data().sub_account_id !== accountId) throw coded("not-found", "That bulk action was not found.");
    const now = clock();
    const snap = await bin().where("sub_account_id", "==", accountId).where("bulk_action_id", "==", bulkActionId).limit(model.MAX_SWEEP_PER_CALL).get();
    await dropExpired(snap.docs, accountId, now);
    const ids = snap.docs.filter((d) => model.isLiveEntry(d.data(), accountId, now)).map((d) => d.data().record_id).filter(Boolean);
    const out = await restoreIds(accountId, ids, { uid, stamp });
    return { ...out, more: snap.docs.length === model.MAX_SWEEP_PER_CALL && out.restored + out.already > 0 };
  }

  // ---- deleting for good -----------------------------------------------------------------------------------------

  /**
   * Adds "delete forever" of these entries (and an audit entry each) to `batch`. `snaps`: the entries, read by the
   * caller in the order of `ids`. `auditId(contactId)`: a fixed audit id (a bulk job's chunk may run again).
   * Returns [{ id, outcome: deleted | missing, name? }].
   */
  function purgeIntoBatch(batch, { accountId, ids, snaps, actor, agencyId, auditId = null }) {
    const { addAuditToBatch } = require("../lib/audit");
    return snaps.map((s, i) => {
      const e = s.exists ? s.data() : null;
      if (!e || e.skip || e.sub_account_id !== accountId) return { id: ids[i], outcome: "missing" };
      batch.delete(s.ref);
      addAuditToBatch(batch, db, {
        agencyId: agencyId || e.agency_id || null, subAccountId: accountId, actor, action: "contact.purged", module: "contacts",
        targetType: "Contact", documentId: ids[i], documentName: e.name || "Unnamed contact",
        summary: `Deleted ${e.name || "a contact"} forever from the Recycle Bin`,
      }, { now: clock(), ...(auditId ? { id: auditId(ids[i]) } : {}) });
      return { id: ids[i], outcome: "deleted", name: e.name || "Unnamed contact" };
    });
  }

  async function purge({ accountId, ids, actor, agencyId }) {
    const list = model.cleanIds(ids);
    const snaps = await Promise.all(list.map((id) => entryRef(id).get()));
    const batch = db.batch();
    const deleted = purgeIntoBatch(batch, { accountId, ids: list, snaps, actor, agencyId }).filter((r) => r.outcome === "deleted").length;
    if (deleted) await batch.commit();
    return { deleted };
  }

  async function empty({ accountId, actor, agencyId }) {
    const { writeAudit } = require("../lib/audit");
    const snap = await bin().where("sub_account_id", "==", accountId).limit(model.MAX_SWEEP_PER_CALL).get();
    if (snap.empty) return { deleted: 0, more: false };
    const batch = db.batch();
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
    const deleted = snap.docs.length;
    await writeAudit({
      agencyId: agencyId || null, subAccountId: accountId, actor, action: "contact.bin_emptied", module: "contacts",
      targetType: "Contact", documentName: "Recycle Bin",
      summary: `Emptied the Recycle Bin: ${deleted} contact${deleted === 1 ? "" : "s"} deleted forever`, metadata: { deleted },
    }, { db, now: clock() });
    return { deleted, more: deleted === model.MAX_SWEEP_PER_CALL };
  }

  return {
    capture, keepDeleted, forgetKept, skipMarkerFor, list, summary, restore, restoreBulkAction, purge, empty, entryRef,
    restoreEach, purgeIntoBatch, dropExpired,
  };
}

// ---- callable part (bulkJobs action "recycle_bin") -----------------------------------------------------------------

const OPS = new Set(["list", "summary", "restore", "restore_bulk_action", "purge", "empty"]);
const ADMIN_OPS = new Set(["purge", "empty"]);

let _service = null;
const defaultService = () => {
  if (!_service) _service = createRecycleBin({ db: require("../lib/admin").db });
  return _service;
};

/** deps: { guard, service, rateLimit, auditContext } (tests). Throws HttpsError. */
async function handleRecycleBin(request, data = {}, deps = {}) {
  const { HttpsError } = require("firebase-functions/v2/https");
  const g = deps.guard || require("../lib/guard");
  const service = deps.service || defaultService();
  const rateLimit = deps.rateLimit || require("../lib/rateLimit").enforceRateLimit;
  const auditContext = deps.auditContext || require("../audit/context");
  const { stampFields } = require("../audit/model");

  const op = String(data.op || "");
  if (!OPS.has(op)) throw new HttpsError("invalid-argument", `op must be one of: ${[...OPS].join(", ")}.`);
  const accountId = await g.requireAccountAccess(request, data.accountId);
  if (g.isAgencyDefaultKey && g.isAgencyDefaultKey(accountId)) throw new HttpsError("invalid-argument", "Choose a sub-account.");
  const caller = ADMIN_OPS.has(op)
    ? await g.requireSubAccountAdmin(request, accountId)
    : await g.requirePermission(request, accountId, "contacts", "delete");
  await rateLimit("recycle_bin", caller.uid || request.auth?.uid || "anon", 120);
  const sub = caller.subAccount || (await g.loadSubAccount(accountId));
  const agencyId = sub?.agency_id || null;
  const actor = auditContext.callerActor(caller, { tenantAgencyId: agencyId });
  const uid = caller.uid || request.auth?.uid || null;
  const stamp = actor ? stampFields(actor) : null;
  const str = (v) => (typeof v === "string" ? v.trim() : "");

  try {
    switch (op) {
      case "list":
        return await service.list({ accountId, q: str(data.q).slice(0, 100), bulkActionId: str(data.bulkActionId), cursor: str(data.cursor), limit: data.limit });
      case "summary":
        return await service.summary({ accountId });
      case "restore":
        return await service.restore({ accountId, ids: data.ids, uid, stamp });
      case "restore_bulk_action":
        return await service.restoreBulkAction({ accountId, bulkActionId: g.requireString(data.bulkActionId, "bulkActionId"), uid, stamp });
      case "purge":
        return await service.purge({ accountId, ids: data.ids, actor, agencyId });
      case "empty":
        return await service.empty({ accountId, actor, agencyId });
      default:
        throw new HttpsError("invalid-argument", "Unknown op.");
    }
  } catch (err) {
    if (err instanceof HttpsError) throw err;
    if (["invalid-argument", "not-found", "failed-precondition"].includes(err?.code)) throw new HttpsError(err.code, err.message);
    console.error(`[recycleBin] ${op} failed:`, err);
    throw new HttpsError("internal", "The Recycle Bin could not be reached. Try again in a moment.");
  }
}

module.exports = { createRecycleBin, handleRecycleBin, defaultService, OPS, ADMIN_OPS };
