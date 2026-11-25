/**
 * Why a message didn't go out, in words the person reading the CRM can act on. Stored with the outcome on whatever
 * the message belonged to (a document recipient, a conversation message, a workflow step, a form notification) so
 * the app says "Not delivered: <reason>" instead of showing it as sent.
 *
 * email.js sendEmailInternal marks errors that mean the sending account itself can't send (credits used up, key
 * revoked...) with `providerUnavailable` and a ready `userMessage`; everything else is mapped here.
 */

const MAX = 300;
const clip = (s) => String(s || "").replace(/\s+/g, " ").trim().slice(0, MAX);

function emailFailureReason(err) {
  if (err?.userMessage) return clip(err.userMessage);
  const raw = clip(err?.message);
  const msg = raw.replace(/^(SendGrid|AWS SES):\s*/i, "");
  if (/no sendgrid api key|no email sender configured|email (isn't|is not) set up/i.test(msg)) return "Email isn't set up for this account yet. Add a sender in Settings > Email Services.";
  if (/invalid recipient email/i.test(msg)) return "The email address isn't valid.";
  if (/not a valid email|the configured "from" address/i.test(msg)) return "The sender address in Settings > Email Services isn't valid.";
  if (/not permitted|verified (sender|domain)|sender identity/i.test(msg)) return "The sender address isn't verified with the email service. Verify it in Settings > Email Services.";
  if (/paused|locked|suspended|wallet|balance/i.test(msg)) return clip(msg);
  if (/timed? ?out|ETIMEDOUT|ECONNRESET|socket hang up|EAI_AGAIN|503|502|504/i.test(msg)) return "The email service didn't answer. Try again in a few minutes.";
  if (/^(SendGrid|AWS SES):/i.test(raw)) return clip(`The email service refused this email: ${msg}`);
  return msg ? clip(msg) : "The email couldn't be sent.";
}

/** Twilio error codes seen on message status callbacks -> plain words (https://www.twilio.com/docs/api/errors). */
const SMS_CODES = {
  21211: "The phone number isn't valid.",
  21408: "Texting this country isn't enabled on the phone account.",
  21610: "The person replied STOP, so they can't be texted.",
  21612: "This number can't receive text messages from the sending number.",
  21614: "The number isn't a mobile number.",
  30003: "The phone was switched off or out of reach.",
  30004: "The number has blocked messages.",
  30005: "The number doesn't exist or is no longer in service.",
  30006: "The number is a landline or can't receive texts.",
  30007: "The carrier filtered the message as spam.",
  30008: "The carrier couldn't deliver the message.",
  63016: "WhatsApp only allows a template message outside the 24-hour reply window.",
};

function smsFailureReason(errOrCode) {
  const code = Number(typeof errOrCode === "object" && errOrCode !== null ? errOrCode.details?.code ?? errOrCode.code : errOrCode);
  if (SMS_CODES[code]) return SMS_CODES[code];
  if (typeof errOrCode === "object" && errOrCode?.message) return clip(errOrCode.message);
  return Number.isFinite(code) && code > 0 ? `The phone carrier couldn't deliver it (error ${code}).` : "The text message couldn't be delivered.";
}

module.exports = { emailFailureReason, smsFailureReason };
