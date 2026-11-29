import { httpsCallable } from "@/lib/callable";
import { functions } from "@/lib/firebase";
import { uploadConversationAttachment } from "@/lib/conversationMessaging";
import { pgCancelJob } from "@/lib/contactsApi";
import { isPgJobId } from "@/lib/contactsWriteModel";

const call = async (name, data) => (await httpsCallable(functions, name)(data)).data;

/**
 * Creates a bulk SMS / WhatsApp / email job (payload: buildBulkMessagePayload in src/lib/bulkMessagingModel.js). The
 * server checks the consent, the action name, the schedule and every contact, then runs it now, at a time or in drip
 * mode.
 */
export const startBulkMessage = (payload) => call("startBulkMessage", payload);
/**
 * op: "pause" | "resume" | "run_now" | "cancel" | "update_schedule" (extra: { schedule } - only while paused).
 * Contacts jobs: cancel; pause / resume / run_now / update_schedule when they run on a schedule.
 */
export async function controlBulkAction(accountId, actionId, op, extra = {}) {
  // A server job of a sub-account on PostgreSQL (src/lib/pgJobs.js): only Cancel exists there.
  if (isPgJobId(actionId)) {
    if (op !== "cancel") throw new Error("Only Cancel is available for this bulk action.");
    return pgCancelJob(accountId, actionId);
  }
  return call("controlBulkAction", { accountId, actionId, op, ...extra });
}
export const sendBulkTestEmail = (payload) => call("sendBulkTestEmail", payload);
/** A file for a bulk SMS / WhatsApp (MMS): uploaded to this sub-account's conversation files. */
export const uploadBulkAttachment = (accountId, file) => uploadConversationAttachment(accountId, "bulk", file);
