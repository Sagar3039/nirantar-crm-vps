/**
 * Batch writes for bulk actions on opportunities. Every changed deal goes through dealWriteFields; writes are
 * committed with writeBatch in chunks of 400. Legacy `Opportunity` docs are migrated into `Deal` on the way.
 * Each run is a Bulk Action (Opportunities > Bulk Actions, the floating tray): trackBulkAction() writes its record
 * before the first write, commitOps' onProgress feeds its counters, finish() closes it.
 */
import { deleteDoc, doc, writeBatch } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { dealWriteFields } from "@/lib/pipelineOps";
import { cleanData } from "@/lib/firestoreCrud";
import { dealFromLegacy } from "@/lib/crmModel";
import { startBrowserBulkAction } from "@/lib/bulkActions";

export const BULK_CHUNK = 400;

/** Tenant keys and UI-only flags never go into an update (the rules reject tenant changes). */
export function updatableFields(fields) {
  const { id: _id, sub_account_id: _s, agency_id: _a, _legacy: _l, ...rest } = fields || {};
  return cleanData(rest);
}

/**
 * Write ops for one patch over many deals. makePatch(deal) -> patch or null to skip the deal.
 * ctx: { pipelineFor(deal, patch) -> pipeline with stages, currency, accountId, agencyId }.
 */
export function buildUpdateOps(deals, makePatch, { pipelineFor, currency, accountId, agencyId }) {
  const now = new Date().toISOString();
  const ops = [];
  for (const deal of deals) {
    const patch = makePatch(deal);
    if (!patch) continue;
    const fields = dealWriteFields(deal, patch, pipelineFor(deal, patch), { now, currency });
    if (deal._legacy) {
      ops.push({
        kind: "migrate",
        id: deal.id,
        data: cleanData({ ...dealFromLegacy(deal, fields), sub_account_id: accountId, agency_id: deal.agency_id || agencyId || null })
      });
    } else {
      ops.push({ kind: "update", id: deal.id, data: updatableFields(fields) });
    }
  }
  return ops;
}

export function buildDeleteOps(deals) {
  return deals.map((d) => ({ kind: "delete", id: d.id, legacy: Boolean(d._legacy) }));
}

/**
 * Commits ops in batches of at most BULK_CHUNK writes. Stops at the first failed batch.
 * A migrated legacy doc gets its Deal twin in the batch; the old `Opportunity` copy is removed afterwards, best
 * effort (that needs the delete permission, and the board already hides a legacy doc that has a Deal twin).
 * Resolves { done, total, error, ids } (ids = deals written).
 */
export async function commitOps(ops, { onProgress } = {}) {
  let done = 0;
  const ids = [];
  const migrated = [];
  let error = null;
  for (let i = 0; i < ops.length && !error; i += BULK_CHUNK) {
    const chunk = ops.slice(i, i + BULK_CHUNK);
    const batch = writeBatch(db);
    for (const op of chunk) {
      if (op.kind === "update") batch.update(doc(db, "Deal", op.id), op.data);
      else if (op.kind === "migrate") batch.set(doc(db, "Deal", op.id), op.data);
      else if (op.kind === "delete") batch.delete(doc(db, op.legacy ? "Opportunity" : "Deal", op.id));
    }
    try {
      await batch.commit();
      done += chunk.length;
      ids.push(...chunk.map((op) => op.id));
      migrated.push(...chunk.filter((op) => op.kind === "migrate").map((op) => op.id));
      onProgress?.(done, ops.length);
    } catch (err) {
      error = err;
    }
  }
  if (migrated.length) {
    const results = await Promise.allSettled(migrated.map((id) => deleteDoc(doc(db, "Opportunity", id))));
    const failed = results.filter((r) => r.status === "rejected").length;
    if (failed) console.warn(`${failed} old opportunity copies were not removed (they stay hidden behind their new version).`);
  }
  return { done, total: ops.length, error, ids };
}

/**
 * Registers a bulk edit / delete of opportunities before it starts. Returns the tracker (src/lib/bulkActions.js);
 * never throws - if the record cannot be saved the operation still runs.
 * operation: status | stage | pipeline | owner | tags | delete.
 */
export function trackBulkAction({ accountId, agencyId, user, operation, title, total, pipeline, details = null }) {
  return startBrowserBulkAction({
    accountId,
    agencyId,
    user,
    type: operation === "delete" ? "opportunities_delete" : "opportunities_update",
    title,
    total,
    pipeline,
    details,
    params: { operation },
    extraStats: operation === "delete" ? {} : { changed: 0, unchanged: 0 }
  });
}

/**
 * Counters of a finished commitOps run: `unchanged` deals needed no write, the rest were written in order until the
 * first failed batch (those after it were not changed).
 */
export function opsStats({ selected, unchanged = 0, done, total }) {
  const failed = Math.max(0, total - done);
  return { processed: selected, succeeded: unchanged + done, failed, skipped: 0, changed: done, unchanged };
}

/** Plain words for a failed write. */
export function writeErrorMessage(err, verb = "save the change") {
  if (err?.code === "permission-denied") return `You do not have permission to ${verb}.`;
  if (err?.code === "not-found") return "That opportunity no longer exists (someone may have deleted it).";
  if (err?.code === "unavailable") return "You seem to be offline. Check your connection and try again.";
  return `Could not ${verb}. Try again.`;
}
