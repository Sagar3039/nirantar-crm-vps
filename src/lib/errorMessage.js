/**
 * Turning errors into sentences people can act on. Never show raw status codes ("... [403]"), Firebase codes
 * ("(auth/unsupported-first-factor)") or a provider's internal error text to an end user.
 *
 * Pure: no DOM or Firebase, importable from Node tests.
 */
import { lt } from "./libText.js";

// The Firebase callable SDK appends the HTTP status to every error message: "AI agents is not included ... [403]",
// and "[0]" when there was no answer at all ("internal [0]").
const STATUS_SUFFIX = /\s*(?:\[(?:0|[45]\d{2})\]|\([45]\d{2}\))\s*\.?\s*$/;
// Firebase Auth / SDK errors: "Firebase: Some text (auth/some-code)."
const FIREBASE_PREFIX = /^Firebase:\s*/i;
const FIREBASE_CODE_SUFFIX = /\s*\((auth|functions|firestore|storage|app-check)\/[a-z0-9-]+\)\.?\s*$/i;

/** "Text [403]" -> "Text"; "Firebase: Text (auth/x)." -> "Text". */
export function stripStatusSuffix(message) {
  return String(message ?? "")
    .replace(FIREBASE_PREFIX, "")
    .replace(FIREBASE_CODE_SUFFIX, "")
    .replace(STATUS_SUFFIX, "")
    .trim();
}

/**
 * Cleans the message of a callable error in place (keeps `code` / `details` for callers that branch on them) and
 * returns the same error. Used by src/lib/callable.js for every callable in the app.
 */
export function tidyCallableError(err) {
  if (err && typeof err.message === "string") {
    const clean = stripStatusSuffix(err.message);
    if (clean && clean !== err.message) {
      try {
        err.message = clean;
      } catch {
        /* frozen error object: leave it */
      }
    }
  }
  return err;
}

/** A displayable message for any error: cleaned, or `fallback` when there is nothing useful ("internal"). */
export function userErrorMessage(err, fallback = "Something went wrong. Try again.") {
  const raw = typeof err === "string" ? err : err?.message;
  const clean = stripStatusSuffix(raw);
  if (!clean || /^(internal|unknown|INTERNAL)$/i.test(clean)) return fallback;
  return clean;
}

const PROVIDER_PREFIX = /^(SendGrid|Mailgun|SMTP|Postmark|AWS|Amazon|SES|(MessageRejected|AccessDenied|Throttling)\w*|Twilio|Gmail|Outlook|Microsoft Graph|Google)\b[^:]*:/i;
const PROVIDER_INTERNALS = /\barn:aws|amazonaws\.com/i;
const PROVIDER_OUTAGE = /(credits? exceeded|quota|rate limit|too many requests|temporarily|unavailable|ECONN|ETIMEDOUT|ENOTFOUND|socket hang up|timed? ?out|service error|bad gateway|internal server error)/i;
const PROVIDER_AUTH = /(api key|unauthori[sz]ed|forbidden|authenticat|permission to send|mail send permission|invalid credentials|20003)/i;
const PROVIDER_SENDER = /(verified sender|sender identity|not verified|from address)/i;
// nothing is connected yet (no Twilio, no number, no email sender): not a fault, just a missing set-up step
const NOT_SET_UP = /twilio is not (configured|connected)|no twilio phone number|no whatsapp sender|e-?mail sending isn't set up/i;

/**
 * Message for a failed send from a composer (email / SMS / WhatsApp). Plain server messages written for people
 * ("This contact has no email address.", wallet / plan messages) pass through; raw provider errors are replaced by
 * an explanation of what happened and who can fix it. Nothing connected yet (no phone number, no email) says so.
 *   channel: "email" | "sms" | "whatsapp"
 * Returns { message, detail } - `detail` is the cleaned original, for the console / support.
 */
export function friendlySendError(err, channel = "email") {
  const detail = stripStatusSuffix(typeof err === "string" ? err : err?.message);
  // the server's English text decides what it is; `detail` may already be translated (serverErrorText.js)
  const said = stripStatusSuffix((typeof err === "object" && err?.serverMessage) || detail);
  const kind = channel === "email" || channel === "whatsapp" ? channel : "sms";
  const words = {
    what: lt(`errorMessage.what.${kind}`, {}, { email: "This email", whatsapp: "This WhatsApp message", sms: "This message" }[kind]),
    service: lt(`errorMessage.service.${kind === "email" ? "email" : "messaging"}`, {}, kind === "email" ? "email service" : "messaging service"),
    settings: lt(`errorMessage.settings.${kind === "email" ? "email" : "phone"}`, {}, kind === "email" ? "Settings → Email Services" : "Settings → Phone System"),
  };
  const fromProvider = PROVIDER_PREFIX.test(said) || PROVIDER_INTERNALS.test(said);

  if (!said || /^(internal|unknown)$/i.test(said)) {
    return { message: lt("errorMessage.try_again", words, "{{what}} couldn't be sent. Try again in a moment."), detail };
  }
  if (NOT_SET_UP.test(said)) {
    const text = {
      email: "Emails can't be sent yet because email isn't set up. Set it up in Settings → Email Services, or ask your admin to.",
      whatsapp: "WhatsApp messages can't be sent yet because no WhatsApp number is connected. Connect one in Settings → WhatsApp, or ask your admin to.",
      sms: "Texts can't be sent yet because no phone number is connected. Connect one in Settings → Phone System, or ask your admin to.",
    }[kind];
    return { message: lt(`errorMessage.not_set_up.${kind}`, {}, text), detail };
  }
  if (PROVIDER_SENDER.test(said) && (fromProvider || kind === "email")) {
    return { message: lt("errorMessage.sender", words, "{{what}} couldn't be sent because the sender address isn't verified with the {{service}} yet. Ask your admin to verify it in {{settings}}."), detail };
  }
  if (PROVIDER_AUTH.test(said) && (fromProvider || /api key/i.test(said))) {
    return { message: lt("errorMessage.auth", words, "{{what}} couldn't be sent because the {{service}} isn't connected correctly. Ask your admin to check {{settings}}."), detail };
  }
  if (fromProvider || PROVIDER_OUTAGE.test(said)) {
    return { message: lt("errorMessage.outage", words, "{{what}} couldn't be sent because the {{service}} is unavailable right now. Try again later, or ask your admin to check {{settings}}."), detail };
  }
  return { message: detail, detail };
}
