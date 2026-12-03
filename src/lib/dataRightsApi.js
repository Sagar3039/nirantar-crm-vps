/**
 * Browser side of the data-rights callables: workspace export (exportAccountData), customer-requested deletion
 * (accountDeletion) and legal hold on call recordings (setRecordingLegalHold). Every check happens on the server;
 * these only shape the calls.
 */
import { functions } from "@/lib/firebase";
import { vpsCallable } from "@/lib/vpsCallable";
import { httpsCallable } from "@/lib/callable";

// "run" does up to 30 s of work per call; the default 70 s client timeout leaves room for a slow network.
const exportCall = (data) => vpsCallable("exportAccountData")(data).then((r) => r.data);
const deletionCall = (data) => vpsCallable("accountDeletion")(data).then((r) => r.data);

export const exportStatus = (accountId) => exportCall({ accountId, action: "status" }).then((r) => r.job || null);
export const startExport = (accountId, { fresh = false } = {}) => exportCall({ accountId, action: "start", fresh });
export const runExport = (accountId, exportId) => exportCall({ accountId, action: "run", exportId });
export const exportDownloadLink = (accountId, exportId) => exportCall({ accountId, action: "download", exportId });

export const workspaceDeletionStatus = (accountId) => deletionCall({ action: "workspace_status", accountId });
export const requestWorkspaceDeletion = (accountId, confirmName) => deletionCall({ action: "request_workspace", accountId, confirmName });
export const undoWorkspaceDeletion = (accountId) => deletionCall({ action: "undo_workspace", accountId });

export const agencyDeletionStatus = (agencyId) => deletionCall({ action: "agency_status", agencyId: agencyId || undefined });
export const requestAgencyDeletion = (agencyId, confirmName) => deletionCall({ action: "request_agency", agencyId: agencyId || undefined, confirmName });
export const undoAgencyDeletion = (agencyId) => deletionCall({ action: "undo_agency", agencyId: agencyId || undefined });

/** Deletes one person's login. `accountId` when asked by an admin of that workspace (not the agency owner). */
export const deleteStaffLogin = (uid, accountId = null) => deletionCall({ action: "delete_login", uid, ...(accountId ? { accountId } : {}) });

export const setRecordingLegalHold = (accountId, recordingSid, hold, reason = "") =>
  httpsCallable(functions, "setRecordingLegalHold")({ accountId, recordingSid, hold, reason }).then((r) => r.data);
