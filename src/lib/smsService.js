import { callConversations } from "@/lib/conversationsApi";

/**
 * SMS/WhatsApp sending lives entirely in Cloud Functions
 * (see functions/src/twilioMessaging.js). This file used to fall back to
 * calling the Twilio REST API directly from the browser with the raw
 * Account SID + Auth Token whenever the Cloud Function call failed - that
 * fallback is gone, along with the credentials it depended on.
 *
 * @param {Object} params
 * @param {string} params.accountId - SubAccount ID
 * @param {string} params.to - Recipient phone number, e.g. "+15551234567" or "whatsapp:+15551234567"
 * @param {string} [params.from] - Sender phone number override
 * @param {string} params.message - Message body
 */
export async function sendSmsMessage({ accountId, to, from, fromChosen, message, contactId, senderName, senderPhoto }) {
  // fromChosen: the person picked `from` by hand, so it becomes the contact's conversation number.
  // A sub-account on PostgreSQL sends through the VPS API (same answer shape).
  const res = await callConversations("sendSms", { accountId, to, from, ...(fromChosen ? { fromChosen: true } : {}), message, contactId, senderName, senderPhoto });
  return res.data;
}
