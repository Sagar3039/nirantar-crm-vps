/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/lib/deliveryReason.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Why a message didn't go out, in words the person reading the CRM can act on. Stored with the outcome on whatever
 * the message belonged to (a document recipient, a conversation message, a workflow step, a form notification) so
 * the app says "Not delivered: <reason>" instead of showing it as sent.
 *
 * lib/emailSender.js and email.js sendEmailInternal mark errors that mean the sending account itself can't send
 * (sending paused, quota used up, keys revoked...) with `providerUnavailable` and a ready `userMessage`; everything
 * else is mapped here. emailSendProblem says what a failure means for a loop that sends many.
 */

const MAX = 300;
const clip = (s) => String(s || "").replace(/\s+/g, " ").trim().slice(0, MAX);

// What the email service says -> what it means. Order matters: a used-up daily quota can also say "throttling".
const DAILY_LIMIT = /daily (message|sending|email) (quota|limit)|24.?hour (sending )?(quota|limit)|sending quota exceeded|LimitExceeded|maximum credits exceeded|credits? (have been )?exceeded/i;
const TOO_FAST = /maximum sending rate|sending rate exceeded|rate exceeded|too ?many ?requests|throttl|slow down/i;
const PAUSED = /sending (has been |is |was )?(paused|disabled|suspended)|SendingPaused|AccountSuspended|account (is |has been )?(disabled|suspended|deactivated|paused)/i;
const NOT_VERIFIED = /not verified|unverified|failed the check|MailFromDomainNotVerified|verified (sender|domain|identity)/i;
const BAD_KEYS = /InvalidClientTokenId|UnrecognizedClient|SignatureDoesNotMatch|AccessDenied|not authorized to perform|security token|expired ?token|invalid.{0,20}(api key|credentials)|unauthori[sz]ed|forbidden|does not have permission/i;
const UNREACHABLE = /timed? ?out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|socket hang up|EAI_AGAIN|\b50[234]\b/i;
// SES names the address that failed: the sender, or (an account still in the SES sandbox) the recipient.
const SES_CHECK_FAILED = /failed the check in region/i;

// What lib/emailSender.js already found out about a refusal (err.code).
const ACCOUNT_CODES = new Set(["sandbox", "from_not_verified", "account_paused", "quota", "credentials", "not_ready"]);

const SETUP = "Settings > Email Services";
const providerText = (err) => clip(err?.message).replace(/^(SendGrid|AWS SES):\s*/i, "");

function emailFailureReason(err) {
  if (err?.userMessage) return clip(err.userMessage);
  const raw = clip(err?.message);
  const msg = providerText(err);
  if (/no sendgrid api key|no email sender configured|email (isn't|is not) set up/i.test(msg)) return `Email isn't set up for this account yet. Add a sender in ${SETUP}.`;
  if (/invalid recipient email/i.test(msg)) return "The email address isn't valid.";
  if (/not a valid email|the configured "from" address/i.test(msg)) return `The sender address in ${SETUP} isn't valid.`;
  if (DAILY_LIMIT.test(msg)) return "The email service reached its sending limit, so nothing more can go out for now.";
  if (SES_CHECK_FAILED.test(msg)) return "AWS SES refused this email: the sender address isn't verified, or the account is still in the SES sandbox and can only email verified addresses.";
  if (BAD_KEYS.test(msg)) return `The email service refused the account's keys. Check them in ${SETUP}.`;
  if (/not permitted/i.test(msg) || NOT_VERIFIED.test(msg)) return `The sender address isn't verified with the email service. Verify it in ${SETUP}.`;
  if (/paused|locked|suspended|wallet|balance/i.test(msg)) return clip(msg);
  if (TOO_FAST.test(msg)) return "Email is going out faster than the email service allows. Try again in a moment.";
  if (UNREACHABLE.test(msg)) return "The email service didn't answer. Try again in a few minutes.";
  if (/^(SendGrid|AWS SES):/i.test(raw)) return clip(`The email service refused this email: ${msg}`);
  return msg ? clip(msg) : "The email couldn't be sent.";
}

/**
 * What one failed send means for a loop that sends many (campaigns, bulk email, review requests):
 *   "throttle"   sent too fast: nothing was accepted, the same email goes out a moment later
 *   "account"    the account that sends can't send at all (paused, out of quota, keys refused, sender not verified):
 *                stop the loop, one plain message
 *   "recipient"  a problem with this one email; `uncertain`: the answer never came, so it may have gone out and is never
 *                resent (its delivery reports still correct the record)
 */
function emailSendProblem(err) {
  const message = emailFailureReason(err);
  const text = `${err?.name || ""} ${err?.code || ""} ${err?.message || ""}`;
  const status = Number(err?.status) || Number(err?.$metadata?.httpStatusCode) || Number(err?.response?.statusCode) || 0;
  if (ACCOUNT_CODES.has(err?.code) || DAILY_LIMIT.test(text)) return { kind: "account", message };
  if (err?.code === "throttled" || TOO_FAST.test(text) || status === 429) return { kind: "throttle", message };
  if (err?.providerUnavailable || PAUSED.test(text) || NOT_VERIFIED.test(text) || BAD_KEYS.test(text) || status === 401 || status === 403) return { kind: "account", message };
  return { kind: "recipient", message, uncertain: UNREACHABLE.test(text) || /network|fetch failed/i.test(text) };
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

/**
 * Why AWS SES reported an email as not delivered, in words. `bounce` is the SES bounce object; `permanent` bounces
 * are addresses that will never work.
 */
function emailBounceReason({ permanent = false, subType = "", diagnostic = "" } = {}) {
  const sub = String(subType || "");
  if (/suppress/i.test(sub)) return "Not sent: this address bounced or was reported before, so the email service no longer delivers to it.";
  if (permanent && /noemail/i.test(sub)) return "The email address doesn't exist.";
  if (/mailboxfull/i.test(sub)) return "The recipient's mailbox is full.";
  if (/messagetoolarge/i.test(sub)) return "The email was too large for the recipient's mailbox.";
  if (/contentrejected/i.test(sub)) return "The recipient's mail server rejected the content of the email.";
  if (/attachmentrejected/i.test(sub)) return "The recipient's mail server rejected an attachment.";
  const said = clip(diagnostic).replace(/^smtp;\s*/i, "");
  if (said) return clip(`${permanent ? "The email address can't receive email" : "The recipient's mail server didn't accept the email"}: ${said}`);
  return permanent ? "The email address can't receive email." : "The recipient's mail server didn't accept the email.";
}

module.exports = { emailFailureReason, emailSendProblem, emailBounceReason, smsFailureReason };
