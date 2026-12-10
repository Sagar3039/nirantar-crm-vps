/**
 * Bulk SMS / WhatsApp / email on the VPS API only (Firebase is used for sign-in alone: no Firestore, no Storage, no
 * callables here). server/src/conversations/bulk.js (SMS / WhatsApp), server/src/email/routes.js (email),
 * server/src/app.js (contacts jobs). Every sub-account is a VPS sub-account.
 */
import { pgCancelJob } from "@/lib/contactsApi";
import { isPgJobId } from "@/lib/contactsWriteModel";
import { ensureFilesSession, pgControlBulkEmail, pgSendBulkTestEmail, pgStartBulkEmail, pgUploadFile } from "@/lib/marketingApi";
import { appsDownload, appsRequest } from "@/lib/appsApi";

const acc = (accountId) => `/v1/accounts/${encodeURIComponent(accountId)}`;
const OPS = ["pause", "resume", "run_now", "cancel", "retry_failed", "update_schedule"];

/**
 * Creates a bulk SMS / WhatsApp / email job (payload: buildBulkMessagePayload in src/lib/bulkMessagingModel.js). The
 * server checks the consent, the action name, the schedule and every contact (ids, or the list's filter `spec` for
 * "Select all N"), then runs it now, at a time or in drip mode.
 */
export const startBulkMessage = (payload) => (payload?.channel === "email"
  ? pgStartBulkEmail(payload)
  : appsRequest("POST", `${acc(payload.accountId)}/messaging/bulk`, payload));

/**
 * op: "pause" | "resume" | "run_now" | "cancel" | "retry_failed" | "update_schedule" (extra: { schedule }, only while
 * paused). A bulk SMS / WhatsApp job, else a bulk email job,
 * else a contacts job (cancel only). Every job is a VPS server job ("job_..." id).
 */
export async function controlBulkAction(accountId, actionId, op, extra = {}) {
  if (!isPgJobId(actionId)) throw new Error("This bulk action ran before the move to the new servers and can no longer be changed.");
  if (OPS.includes(op)) {
    try {
      return await appsRequest("POST", `${acc(accountId)}/messaging/bulk/${encodeURIComponent(actionId)}/control`, { op, ...extra });
    } catch (err) {
      if (err?.status !== 404) throw err; // not a bulk SMS / WhatsApp job
    }
    try {
      return await pgControlBulkEmail(accountId, actionId, op, extra);
    } catch (err) {
      if (err?.status !== 404) throw err; // not a bulk email job: a contacts job
    }
  }
  if (op !== "cancel") throw new Error("Only Cancel is available for this bulk action.");
  return pgCancelJob(accountId, actionId);
}

export const sendBulkTestEmail = (payload) => pgSendBulkTestEmail(payload);

/** Kept for the dialogs: every sub-account's bulk messaging is on the VPS. */
export const bulkOnVps = (accountId) => Boolean(accountId);

/**
 * Who would get it and what the sub-account is missing, worked out on the server: { total, eligible, skipped,
 * skippedBy, problem, max, too_many }.
 */
export function previewBulkMessage({ accountId, channel, contactIds = null, spec = null }) {
  const body = spec ? { channel, spec } : { channel, contactIds };
  return appsRequest("POST", `${acc(accountId)}/${channel === "email" ? "email" : "messaging"}/bulk/preview`, body);
}

/** One test SMS to `to` (merge tags filled in for contactId), GoHighLevel "Test SMS". */
export const sendBulkTestSms = ({ accountId, ...body }) => appsRequest("POST", `${acc(accountId)}/messaging/bulk/test`, { channel: "sms", ...body });

/** One page (500) of a bulk action's recipients, with the counts per status. */
export function listBulkRecipients(accountId, view, { status = "", after = "" } = {}) {
  const kind = view.type === "send_email" ? "email" : "messaging";
  return appsRequest("GET", `${acc(accountId)}/${kind}/bulk/${encodeURIComponent(view.id)}/recipients`, undefined, { status, after });
}

/**
 * "Undelivered by reason" (server/src/conversations/bulkErrorCodes.js): the job's failed + undelivered recipients by
 * error code, the numbers of one code (100 a page, `after` = the last id) and their CSV. code null = "none" (no code).
 */
const codeSeg = (code) => encodeURIComponent(code === null || code === undefined || code === "" ? "none" : String(code));
export const bulkErrorCodes = (accountId, jobId) => appsRequest("GET", `${acc(accountId)}/messaging/bulk/${encodeURIComponent(jobId)}/error-codes`);
export const bulkErrorCodeRecipients = (accountId, jobId, code, after = "") =>
  appsRequest("GET", `${acc(accountId)}/messaging/bulk/${encodeURIComponent(jobId)}/error-codes/${codeSeg(code)}/recipients`, undefined, after ? { after } : undefined);
export const downloadBulkErrorCodeCsv = (accountId, jobId, code) => appsDownload(`${acc(accountId)}/messaging/bulk/${encodeURIComponent(jobId)}/error-codes/${codeSeg(code)}/export.csv`);
/** The sub-account's failed + undelivered texts of the last `days` days by error code (the delivery dashboard). */
export const deliveryErrorCodes = (accountId, { days = 30, channel = "sms" } = {}) => appsRequest("GET", `${acc(accountId)}/messaging/delivery/error-codes`, undefined, { days, channel });

/** What each row of a file import became (server/src/jobs/importResults.js): { rows, next, counts }. */
export const listImportRows = (accountId, jobId, { status = "", after = "", limit = 500 } = {}) =>
  appsRequest("GET", `${acc(accountId)}/jobs/${encodeURIComponent(jobId)}/rows`, undefined, { status, after, limit });
/** "Revert": the contacts an import created go to the Recycle Bin (a bulk delete of its own). -> { actionId, total } */
export const revertImport = (accountId, jobId) => appsRequest("POST", `${acc(accountId)}/jobs/${encodeURIComponent(jobId)}/revert`, {});

/** Drip batches of a bulk message (BulkActionBatch rows). */
export const listBulkBatches = (accountId, actionId) => appsRequest("GET", `${acc(accountId)}/messaging/bulk/${encodeURIComponent(actionId)}/batches`).then((r) => r.batches || []);

/** A file for a bulk SMS / WhatsApp (MMS): the VPS file store, area conversations/bulk (the server signs it for Twilio). */
export async function uploadBulkAttachment(accountId, file) {
  const name = String(file.name || "file").replace(/[^\w.\- ]+/g, "_").slice(0, 120) || "file";
  const up = await pgUploadFile(accountId, "conversations/bulk", file, undefined, { name: file.name || name, contentType: file.type || "application/octet-stream" });
  ensureFilesSession().catch(() => {});
  return { path: up.path, url: up.url, name: file.name || name, content_type: up.content_type || file.type || "application/octet-stream", size: up.size ?? file.size ?? 0 };
}
