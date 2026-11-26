/**
 * Contacts > Recycle Bin calls. They go through the existing bulkJobs callable (action "recycle_bin"; no Cloud Function
 * of its own), which checks the permissions: My Staff > Contacts "delete" to see and restore, a sub-account admin to
 * delete forever. Big selections are sent in parts; `onProgress(done, total)` follows them.
 */
import { functions } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";
import { addResults, chunkIds } from "@/lib/recycleBinModel";

const call = async (op, data) => (await httpsCallable(functions, "bulkJobs")({ action: "recycle_bin", op, ...data })).data;

/** One page: { items, more, cursor, total, retention_days }. */
export const listRecycleBin = ({ accountId, q = "", bulkActionId = "", cursor = "", limit = 50 }) =>
  call("list", { accountId, q, bulkActionId, cursor, limit });

/** { total, retention_days } */
export const recycleBinSummary = (accountId) => call("summary", { accountId });

/** Restores these contacts: { restored, already, missing, failed, names }. */
export async function restoreContacts(accountId, ids, onProgress) {
  const parts = chunkIds(ids);
  const total = parts.reduce((n, p) => n + p.length, 0);
  let out = {};
  let done = 0;
  for (const part of parts) {
    out = addResults(out, await call("restore", { accountId, ids: part }));
    done += part.length;
    onProgress?.(done, total);
  }
  return out;
}

/** Restores every contact one bulk delete removed that is still in the bin (several calls for big ones). */
export async function restoreBulkDelete(accountId, bulkActionId, onProgress) {
  let out = {};
  for (let i = 0; i < 1000; i++) {
    const r = await call("restore_bulk_action", { accountId, bulkActionId });
    out = addResults(out, r);
    onProgress?.(out.restored + out.already, null);
    if (!r.more) break;
  }
  return out;
}

/** Deletes these entries forever (admins): { deleted }. */
export async function purgeContacts(accountId, ids, onProgress) {
  const parts = chunkIds(ids);
  const total = parts.reduce((n, p) => n + p.length, 0);
  let deleted = 0;
  let done = 0;
  for (const part of parts) {
    deleted += (await call("purge", { accountId, ids: part })).deleted || 0;
    done += part.length;
    onProgress?.(done, total);
  }
  return { deleted };
}

/** Empties the whole bin (admins), in parts: { deleted }. */
export async function emptyRecycleBin(accountId, onProgress) {
  let deleted = 0;
  for (let i = 0; i < 2000; i++) {
    const r = await call("empty", { accountId });
    deleted += r.deleted || 0;
    onProgress?.(deleted, null);
    if (!r.more) break;
  }
  return { deleted };
}
