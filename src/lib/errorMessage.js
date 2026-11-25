/**
 * Turning errors into sentences people can act on. Never show raw status codes ("... [403]"), Firebase codes
 * ("(auth/unsupported-first-factor)") or a provider's internal error text to an end user.
 *
 * Pure: no DOM or Firebase, importable from Node tests.
 */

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

/**
 * Message for a failed send from a composer (email / SMS / WhatsApp). Plain server messages written for people
 * ("This contact has no email address.", wallet / plan messages) pass through; raw provider errors are replaced by
 * an explanation of what happened and who can fix it.
 *   channel: "email" | "sms" | "whatsapp"
 * Returns { message, detail } - `detail` is the cleaned original, for the console / support.
 */
export function friendlySendError(err, channel = "email") {
  const detail = stripStatusSuffix(typeof err === "string" ? err : err?.message);
  const what = channel === "email" ? "This email" : channel === "whatsapp" ? "This WhatsApp message" : "This message";
  const service = channel === "email" ? "email service" : "messaging service";
  const settings = channel === "email" ? "Settings → Email Services" : "Settings → Phone Integration";
  const fromProvider = PROVIDER_PREFIX.test(detail) || PROVIDER_INTERNALS.test(detail);

  if (!detail || /^(internal|unknown)$/i.test(detail)) {
    return { message: `${what} couldn't be sent. Try again in a moment.`, detail };
  }
  if (PROVIDER_SENDER.test(detail) && (fromProvider || channel === "email")) {
    return { message: `${what} couldn't be sent because the sender address isn't verified with the ${service} yet. Ask your workspace admin to verify it in ${settings}.`, detail };
  }
  if (PROVIDER_AUTH.test(detail) && (fromProvider || /api key/i.test(detail))) {
    return { message: `${what} couldn't be sent because the ${service} isn't connected correctly. Ask your workspace admin to check ${settings}.`, detail };
  }
  if (fromProvider || PROVIDER_OUTAGE.test(detail)) {
    return { message: `${what} couldn't be sent because the ${service} is unavailable right now. Try again later, or ask your workspace admin to check ${settings}.`, detail };
  }
  return { message: detail, detail };
}
