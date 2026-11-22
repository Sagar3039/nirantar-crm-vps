/**
 * Client for the auditLogs callable (functions/src/wave/audit.js). `target` picks the log:
 *   { scope: "sub_account", accountId }   one sub-account (its admins, its agency owner, platform admins)
 *   { scope: "agency", agencyId }         the agency's log (owner, platform admins); filters.subAccountId narrows it
 */
import { httpsCallable } from "@/lib/callable";
import { functions } from "@/lib/firebase";

async function call(payload) {
  const res = await httpsCallable(functions, "auditLogs")(payload);
  return res.data || {};
}

/** { items, nextCursor } - newest first. */
export const listAuditEntries = (target, { filters = {}, cursor = null, pageSize = 25 } = {}) =>
  call({ ...target, op: "list", filters, cursor: cursor || undefined, pageSize });

/** { actors: [{ key, name, email, type, label }] } */
export const listAuditActors = (target) => call({ ...target, op: "actors" });

/** { subAccounts: [{ id, name }] } (agency scope) */
export const listAuditSubAccounts = (target) => call({ ...target, op: "subaccounts" });

/** { export } - queues a CSV of the entries the filters match. */
export const createAuditExport = (target, { filters = {}, timeZone } = {}) => call({ ...target, op: "export", filters, timeZone });

/** { exports: [...] } */
export const listAuditExports = (target) => call({ ...target, op: "exports" });

/** { url, expires_at, file_name, size_bytes } - a short-lived link. */
export const downloadAuditExport = (target, exportId) => call({ ...target, op: "download", exportId });

/** "permission-denied" from the callable (staff, viewers): the screen shows a plain note instead of an error. */
export const isPermissionDenied = (err) => String(err?.code || "").includes("permission-denied");
