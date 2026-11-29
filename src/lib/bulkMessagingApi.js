import { httpsCallable } from "@/lib/callable";
import { functions } from "@/lib/firebase";
import { uploadConversationAttachment } from "@/lib/conversationMessaging";
import { pgCancelJob } from "@/lib/contactsApi";
import { isPgJobId } from "@/lib/contactsWriteModel";
import { pgControlBulkEmail, pgSendBulkTestEmail, pgStartBulkEmail, usesPgMarketing } from "@/lib/marketingApi";
import { appsRequest } from "@/lib/appsApi";
import { backendEnv } from "@/lib/backendEnv";
import { bulkMessagingRoute } from "@/lib/messagingApiModel";

const call = async (name, data) => (await httpsCallable(functions, name)(data)).data;

/**
 * Creates a bulk SMS / WhatsApp / email job (payload: buildBulkMessagePayload in src/lib/bulkMessagingModel.js). The
 * server checks the consent, the action name, the schedule and every contact, then runs it now, at a time or in drip
 * mode. Bulk EMAIL of a sub-account on the VPS (VITE_MARKETING_BACKEND=postgres) goes to its API.
 */
// bulk SMS / WhatsApp of a sub-account whose conversations are on PostgreSQL (src/lib/messagingApiModel.js)
const startTextBulk = (payload) => {
  const vps = bulkMessagingRoute(payload, backendEnv);
  return vps ? appsRequest("POST", vps, payload) : call("startBulkMessage", payload);
};
export const startBulkMessage = (payload) => (payload?.channel === "email" && usesPgMarketing(payload.accountId) ? pgStartBulkEmail(payload) : startTextBulk(payload));
/**
 * op: "pause" | "resume" | "run_now" | "cancel" | "update_schedule" (extra: { schedule } - only while paused).
 * Contacts jobs: cancel; pause / resume / run_now / update_schedule when they run on a schedule.
 */
export async function controlBulkAction(accountId, actionId, op, extra = {}) {
  // A server job of a sub-account on PostgreSQL (src/lib/pgJobs.js): cancel; bulk email jobs also pause / resume / run now.
  if (isPgJobId(actionId)) {
    if (bulkMessagingRoute({ channel: "sms", accountId }, backendEnv) && ["pause", "resume", "run_now", "cancel"].includes(op)) {
      try {
        return await appsRequest("POST", `/v1/accounts/${encodeURIComponent(accountId)}/messaging/bulk/${encodeURIComponent(actionId)}/control`, { op });
      } catch (err) {
        if (err?.status !== 404) throw err; // not a bulk SMS / WhatsApp job
      }
    }
    if (usesPgMarketing(accountId) && ["pause", "resume", "run_now", "cancel"].includes(op)) {
      try {
        return await pgControlBulkEmail(accountId, actionId, op);
      } catch (err) {
        if (err?.status !== 404) throw err; // not a bulk email job: a contacts job
      }
    }
    if (op !== "cancel") throw new Error("Only Cancel is available for this bulk action.");
    return pgCancelJob(accountId, actionId);
  }
  return call("controlBulkAction", { accountId, actionId, op, ...extra });
}
export const sendBulkTestEmail = (payload) => (usesPgMarketing(payload?.accountId) ? pgSendBulkTestEmail(payload) : call("sendBulkTestEmail", payload));
/** A file for a bulk SMS / WhatsApp (MMS): uploaded to this sub-account's conversation files. */
export const uploadBulkAttachment = (accountId, file) => uploadConversationAttachment(accountId, "bulk", file);
