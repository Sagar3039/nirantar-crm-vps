/**
 * Contacts > Recycle Bin calls. They go through the existing bulkJobs callable (no Cloud Function of its own), which
 * checks the permissions: My Staff > Contacts "delete" to see and restore, a sub-account admin to delete forever.
 *
 * One row (its Restore / Delete forever button) is one call. Everything bigger - Restore Selected, Delete Forever for a
 * selection, Empty Recycle Bin, Restore All of one bulk delete - is a server bulk job (functions/src/recycleBin/
 * binJob.js): the call returns at once with the job's BulkAction id and the server does the work, so closing the tab
 * or switching sub-account does not stop it. Its progress is the BulkAction record (Bulk Actions tab, the header
 * indicator, a bell entry when it finishes).
 */
import { functions } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";
import { IDS_PER_CALL } from "@/lib/recycleBinModel";

const bulkJobs = async (data) => (await httpsCallable(functions, "bulkJobs")(data)).data;
const call = (op, data) => bulkJobs({ action: "recycle_bin", op, ...data });

/** One page: { items, more, cursor, total, retention_days }. */
export const listRecycleBin = ({ accountId, q = "", bulkActionId = "", cursor = "", limit = 50 }) =>
  call("list", { accountId, q, bulkActionId, cursor, limit });

/** { total, retention_days } */
export const recycleBinSummary = (accountId) => call("summary", { accountId });

/** Restores a few contacts in one call (one row): { restored, already, missing, failed, names }. */
export const restoreContacts = (accountId, ids) => call("restore", { accountId, ids: [...new Set(ids)].slice(0, IDS_PER_CALL) });

/** Deletes a few entries forever in one call (one row, admins): { deleted }. */
export const purgeContacts = (accountId, ids) => call("purge", { accountId, ids: [...new Set(ids)].slice(0, IDS_PER_CALL) });

/**
 * Starts a Recycle Bin job on the server. op: "restore" | "purge" (with ids) | "restore_bulk_action" (with
 * bulkActionId) | "empty". -> { actionId, total, title } (actionId null: there was nothing to do).
 */
export const startRecycleBinJob = ({ accountId, op, ids = null, bulkActionId = null }) =>
  bulkJobs({ action: "recycle_bin_job", op, accountId, ...(ids ? { ids: [...new Set(ids)] } : {}), ...(bulkActionId ? { bulkActionId } : {}) });

/** BulkAction types of these jobs (the page follows them to refresh when one ends). */
export const RECYCLE_BIN_JOB_TYPES = ["contacts_restore", "contacts_purge", "contacts_bin_empty"];
