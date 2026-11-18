/**
 * One-time credentials by email: set / reset-password links and member-portal sign-in links.
 *
 * A credential never travels through a tenant's own email account (a sub-account's or agency's SendGrid key):
 * whoever controls that account can read what passes through it. Delivery, in order:
 *
 *   "platform_sendgrid"  the platform's own SendGrid account (email.platformEmailSettings): our branded email with the
 *                        link, click / open tracking off.
 *   "firebase_auth"      no platform sender (or it failed): Firebase Auth's own email service (Identity Toolkit
 *                        accounts:sendOobCode) sends ITS email with ITS link - the templates under Firebase Console >
 *                        Authentication > Templates. A branded notice WITHOUT any link or credential may then follow
 *                        through the tenant's normal sender (best effort; skipped when the tenant has none).
 *
 * Never throws: returns { sent, delivery, error, notice_sent }.
 */

const IDENTITY_TOOLKIT_SEND_OOB = "https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode";
const PRODUCTION_PROJECT = "nirantarcrm";
// The PUBLIC web API key of the production project (the same value the web app ships in src/lib/firebase.js).
const PRODUCTION_WEB_API_KEY = "AIzaSyBmFgASt1Oiv1MIRoja3FTrH6tSZBqW2Uo";

/** Overridable in tests. */
const deps = {
  fetch: (...args) => globalThis.fetch(...args),
  platformSettings: () => require("../email").platformEmailSettings(),
  send: (message) => require("../email").sendEmailInternal(message),
};

const projectId = () => process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || "";

/**
 * The project's web API key: FIREBASE_WEB_API_KEY, else FIREBASE_CONFIG.apiKey, else (production project only) the
 * key the web app uses. Another project never falls back to production's key.
 */
function webApiKey() {
  if (process.env.FIREBASE_WEB_API_KEY) return process.env.FIREBASE_WEB_API_KEY.trim();
  try {
    const cfg = JSON.parse(process.env.FIREBASE_CONFIG || "{}");
    if (cfg.apiKey) return String(cfg.apiKey);
  } catch { /* not JSON */ }
  const project = projectId();
  return !project || project === PRODUCTION_PROJECT ? PRODUCTION_WEB_API_KEY : null;
}

/** The app's own Firebase origin (sent as Referer, so a browser key restricted to the app's domains still works). */
function appOrigin() {
  return `https://${projectId() || PRODUCTION_PROJECT}.firebaseapp.com/`;
}

const ERROR_MESSAGES = {
  EMAIL_NOT_FOUND: "Firebase Authentication has no login for this email address.",
  INVALID_EMAIL: "Firebase Authentication rejected this email address.",
  USER_DISABLED: "This login is disabled.",
  OPERATION_NOT_ALLOWED: "This sign-in method is not enabled in Firebase Authentication (Sign-in method > Email/Password; email link for member sign-in).",
  TOO_MANY_ATTEMPTS_TRY_LATER: "Firebase's email service is rate limiting this address. Try again later.",
  QUOTA_EXCEEDED: "Firebase's daily email quota is used up. Try again tomorrow, or configure the platform SendGrid sender.",
  UNAUTHORIZED_DOMAIN: "The link's return address is not an authorized domain (Firebase Authentication > Settings > Authorized domains).",
  INVALID_CONTINUE_URI: "The link's return address is not valid.",
  UNAUTHORIZED_CONTINUE_URI: "The link's return address is not an authorized domain (Firebase Authentication > Settings > Authorized domains).",
  MISSING_CONTINUE_URI: "The sign-in link needs a return address.",
};

/**
 * Ask Firebase Auth to email its own one-time link. requestType: "PASSWORD_RESET" (set / reset password) or
 * "EMAIL_SIGNIN" (passwordless sign-in; continueUrl = where the link lands, its domain must be authorized).
 * Throws an Error with a readable message (err.code = Identity Toolkit's code).
 */
async function sendFirebaseAuthEmail({ requestType, email, continueUrl = null }) {
  const key = webApiKey();
  if (!key) {
    throw Object.assign(new Error("Firebase Auth email is not configured: set FIREBASE_WEB_API_KEY (the web app's API key)."), { code: "NO_API_KEY" });
  }
  const body = { requestType, email };
  if (continueUrl) body.continueUrl = continueUrl;
  if (requestType === "EMAIL_SIGNIN") body.canHandleCodeInApp = true;
  let res;
  try {
    res = await deps.fetch(`${IDENTITY_TOOLKIT_SEND_OOB}?key=${encodeURIComponent(key)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Referer: appOrigin() },
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw Object.assign(new Error(`Could not reach Firebase Auth's email service: ${err?.message || err}`), { code: "NETWORK" });
  }
  let data = null;
  try {
    data = await res.json();
  } catch { /* empty body */ }
  if (res.ok && !data?.error) return { email: data?.email || email };
  const raw = String(data?.error?.message || `HTTP ${res.status}`);
  const code = raw.split(/[\s:]/)[0];
  const blockedKey = /API_KEY|referer|referrer|PERMISSION_DENIED/i.test(raw) || data?.error?.status === "PERMISSION_DENIED";
  const message = ERROR_MESSAGES[code]
    || (blockedKey ? "The Firebase web API key refuses this server call. Set FIREBASE_WEB_API_KEY to a key the functions may use." : `Firebase Auth email failed (${raw.slice(0, 120)}).`);
  throw Object.assign(new Error(message), { code });
}

/**
 * Deliver a one-time credential to `to` (see the file comment).
 *   kind            "password" (set / reset-password link) | "sign_in" (member-portal sign-in link)
 *   continueUrl     where the link lands (login page / portal)
 *   makeLink        async () => link | null            - platform path only (our own link)
 *   linkMessage     async (link) => { subject, html, text } - platform path only
 *   notice          async () => { subject, html, text } | null - Firebase path: branded, link-free notice
 *   noticeSubAccountId  the tenant sender for that notice (its own / agency default settings)
 *   senderName      display name
 *   send / platformSettings  overrides (memberships routes its sends through its own test hook)
 */
async function deliverCredentialEmail({
  to, kind = "password", continueUrl = null, makeLink, linkMessage, notice = null, noticeSubAccountId = null,
  senderName, send = deps.send, platformSettings = deps.platformSettings,
}) {
  let platformError = null;
  const platform = await Promise.resolve().then(() => platformSettings()).catch((err) => {
    console.warn("[credentialMail] platform sender lookup failed:", err?.message);
    return null;
  });
  if (platform) {
    try {
      const link = await makeLink();
      if (link) {
        const msg = await linkMessage(link);
        await send({ to, ...msg, ...(senderName ? { senderName } : {}), platformSender: true, disableTracking: true });
        return { sent: true, delivery: "platform_sendgrid", error: null, notice_sent: false };
      }
      platformError = "Could not create the one-time link.";
    } catch (err) {
      platformError = err?.message || String(err);
    }
    console.warn(`[credentialMail] platform sender failed for ${to}, using Firebase Auth's email: ${platformError}`);
  }

  try {
    await sendFirebaseAuthEmail({ requestType: kind === "sign_in" ? "EMAIL_SIGNIN" : "PASSWORD_RESET", email: to, continueUrl });
  } catch (err) {
    console.warn(`[credentialMail] Firebase Auth email to ${to} failed:`, err?.message);
    const error = [platformError, err?.message].filter(Boolean).join(" / ");
    return { sent: false, delivery: null, error, notice_sent: false };
  }

  let noticeSent = false;
  if (notice) {
    try {
      const msg = await notice();
      if (msg) {
        await send({ to, ...msg, ...(senderName ? { senderName } : {}), ...(noticeSubAccountId ? { subAccountId: noticeSubAccountId } : {}) });
        noticeSent = true;
      }
    } catch (err) {
      console.info(`[credentialMail] link-free notice to ${to} not sent (tenant sender): ${err?.message}`);
    }
  }
  return { sent: true, delivery: "firebase_auth", error: null, notice_sent: noticeSent };
}

module.exports = { deliverCredentialEmail, sendFirebaseAuthEmail, webApiKey, deps, IDENTITY_TOOLKIT_SEND_OOB };
