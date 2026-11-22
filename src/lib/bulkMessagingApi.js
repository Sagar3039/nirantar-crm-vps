import { httpsCallable } from "@/lib/callable";
import { functions } from "@/lib/firebase";
import { uploadConversationAttachment } from "@/lib/conversationMessaging";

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
export const controlBulkAction = (accountId, actionId, op, extra = {}) => call("controlBulkAction", { accountId, actionId, op, ...extra });
export const sendBulkTestEmail = (payload) => call("sendBulkTestEmail", payload);
/** A file for a bulk SMS / WhatsApp (MMS): uploaded to this sub-account's conversation files. */
export const uploadBulkAttachment = (accountId, file) => uploadConversationAttachment(accountId, "bulk", file);
