import { functions } from "@/lib/firebase";
import { httpsCallable } from "firebase/functions";

/**
 * Email sending lives entirely in Cloud Functions (see functions/src/email.js).
 * This file used to hold a hardcoded Resend API key and call the Resend API
 * directly from the browser. It no longer touches the API key at all.
 */

/**
 * Loads email settings for display. Never returns the API key itself -
 * only whether one is configured and the sender identity.
 */
export async function getEmailStatus(subAccountId = null) {
  const res = await httpsCallable(functions, "getEmailStatus")({ subAccountId });
  return res.data;
}

/**
 * Saves email settings. Pass only the fields you want to change - omitted
 * or blank fields (including api_key) keep their previously saved value.
 */
export async function saveEmailSettings(subAccountId, { api_key, from_email, sender_name } = {}) {
  const res = await httpsCallable(functions, "saveEmailSettings")({
    subAccountId,
    api_key,
    from_email,
    sender_name,
  });
  return res.data;
}

/**
 * Sends an email. When the user has synchronized a mailbox (Gmail/Outlook),
 * it sends through that provider's API with From set to the synchronized mailbox.
 * If transport is 'sendgrid' or no mailbox is connected, SendGrid is used.
 *
 * @param {Object} params
 * @param {string|string[]} params.to
 * @param {string} params.subject
 * @param {string} [params.text]
 * @param {string} [params.html]
 * @param {string} [params.subAccountId]
 * @param {string} [params.from]
 * @param {string} [params.replyTo]
 * @param {string} [params.contactId]
 * @param {string} [params.senderName]
 * @param {string} [params.senderPhoto]
 * @param {string} [params.mailboxProvider] - 'google' | 'microsoft'
 * @param {string} [params.transport] - 'sendgrid' to force SendGrid
 */
export async function sendEmail({
  to,
  subject,
  text,
  html,
  subAccountId = null,
  from = null,
  replyTo = null,
  contactId = null,
  senderName = null,
  senderPhoto = null,
  mailboxProvider = null,
  transport = null,
}) {
  const res = await httpsCallable(functions, "sendEmail")({
    to,
    subject,
    text,
    html,
    subAccountId,
    from,
    replyTo,
    contactId,
    senderName,
    senderPhoto,
    mailboxProvider,
    transport,
  });
  return res.data;
}

/**
 * Verifies a SendGrid API key (saved or typed) without sending a real email.
 */
export async function validateSendGridKey(subAccountId = null, api_key = null) {
  const res = await httpsCallable(functions, "validateSendGridKey")({
    subAccountId,
    api_key,
  });
  return res.data;
}
