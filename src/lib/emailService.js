import { functions } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";
import { vpsRequest } from "@/lib/vpsRecords";

// A sub-account on the VPS sends its e-mails through the VPS API (server/src/records/conversationEmail.js), never the
// Cloud Function (which would write the message into Firestore). Settings / identities route in src/lib/callable.js.
const vpsPath = (subAccountId, rest) => `/v1/accounts/${encodeURIComponent(subAccountId)}${rest}`;

/**
 * Email runs on the VPS API (server/src/email, /v1/callables/* and /v1/accounts/:a/email/*). Keys are write-only: they are sent
 * once to be saved and never come back.
 */

/**
 * How a workspace's email is sent: mode, the address recipients see, its domain, a plain-language `problem`.
 * src/lib/emailModel.js puts it into words.
 */
export async function getEmailStatus(subAccountId = null) {
  const res = await httpsCallable(functions, "getEmailStatus")({ subAccountId });
  return res.data;
}

/** Saves email settings. Only the fields passed are sent (see emailModel.js emailPayload); keys left out stay as saved. */
export async function saveEmailSettings(subAccountId, fields = {}) {
  const res = await httpsCallable(functions, "saveEmailSettings")({ ...fields, subAccountId });
  return res.data;
}

/** A test email from the workspace, to the caller or to `to`. Returns { sent, id, to, provider, from }. */
export async function sendTestEmail(subAccountId, to = "") {
  // POST /v1/accounts/:a/email/test on the VPS (server/src/records/conversationEmail.js; no sendTestEmail function)
  return vpsRequest("POST", vpsPath(subAccountId, "/email/test"), { body: to ? { to } : {} });
}

/** The platform's own AWS SES account (platform admins): get, save, check, verify_domain, setup_events, setup_inbound, send_test, disconnect. */
export async function platformEmail(action, payload = {}) {
  const res = await httpsCallable(functions, "platformEmail")({ ...payload, action });
  return res.data;
}

/**
 * Sends an email. When the user has synchronized a mailbox (Gmail/Outlook),
 * it sends through that provider's API with From set to the synchronized mailbox.
 * Without one (or with transport 'sendgrid', the server's name for "not the mailbox"), the workspace's email service is used.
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
 * @param {string} [params.transport] - 'sendgrid' to send through the workspace's email service, not the mailbox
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
  // POST /v1/accounts/:a/messages/email on the VPS (server/src/records/conversationEmail.js): every sub-account is there
  // (Firebase-zero: no sendEmail function). `transport` is the old Firebase switch; the server picks the carrier.
  if (!subAccountId) throw Object.assign(new Error("Open a sub-account to send email."), { code: "invalid-argument" });
  return vpsRequest("POST", vpsPath(subAccountId, "/messages/email"), { body: { to, subject, text, html, contactId, from, replyTo, senderName, senderPhoto, mailboxProvider } });
}

/** Checks a workspace's own SendGrid API key (saved or typed) without sending an email. */
export async function validateSendGridKey(subAccountId = null, api_key = null) {
  const res = await httpsCallable(functions, "validateSendGridKey")({
    subAccountId,
    api_key,
  });
  return res.data;
}

/** Checks a workspace's own AWS keys (saved or typed): sending limits and sandbox state. */
export async function validateSesCredentials(subAccountId = null, { access_key_id, secret_access_key, region } = {}) {
  const res = await httpsCallable(functions, "validateSesCredentials")({
    subAccountId,
    access_key_id,
    secret_access_key,
    region,
  });
  return res.data;
}

/** Adds a domain for sending and returns its identity with the DKIM tokens (the DNS records to add). */
export async function createEmailIdentity(subAccountId, domainOrEmail) {
  const res = await httpsCallable(functions, "createEmailIdentity")({
    subAccountId,
    domainOrEmail,
  });
  return res.data;
}

/** Whether a domain is verified by now. */
export async function getEmailIdentityStatus(subAccountId, domainOrEmail = null) {
  const res = await httpsCallable(functions, "getEmailIdentityStatus")({
    subAccountId,
    domainOrEmail,
  });
  return res.data;
}

/**
 * The workspace From addresses the Conversations composer offers (server/src/records/conversationEmail.js):
 * { defaultFrom, saved, domains: [verified domain], name, own }. Any other From is refused by the server.
 */
export async function getEmailFromOptions(subAccountId) {
  if (!subAccountId) return { defaultFrom: null, saved: null, domains: [], name: null, own: false };
  return vpsRequest("GET", vpsPath(subAccountId, "/messages/email/from-options"));
}
