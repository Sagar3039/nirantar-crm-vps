/**
 * Account emails: one-time credentials (set / reset-password, confirm-address and member-portal sign-in links), sign-in
 * codes and security notices.
 *
 * A credential never travels through a tenant's own email account (a sub-account's or agency's email service): whoever
 * controls that account can read what passes through it. Delivery of a link, in order:
 *
 *   "platform_email"  the platform's own email service (email.platformEmailSettings): our branded email with the link,
 *                     click / open tracking off. (Stored before November 2026 as "platform_sendgrid".)
 *   "firebase_auth"   no platform sender (or it failed): Firebase Auth's own email service (Identity Toolkit
 *                     accounts:sendOobCode) sends ITS email with ITS link - the templates under Firebase Console >
 *                     Authentication > Templates. A branded notice WITHOUT any link or credential may then follow
 *                     through the tenant's normal sender (best effort; skipped when the tenant has none).
 *
 * Codes and notices have no such fallback: they go through the platform sender or not at all (sendAccountEmail).
 *
 * Never throws: returns { sent, delivery, error, notice_sent }. Links and codes are never logged or returned.
 */
const { maskEmail } = require("./emailSafety");

const IDENTITY_TOOLKIT_SEND_OOB = "https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode";
const PRODUCTION_PROJECT = "nirantarcrm";
// The PUBLIC web API key of the production project (the same value the web app ships in src/lib/firebase.js).
const PRODUCTION_WEB_API_KEY = "AIzaSyBmFgASt1Oiv1MIRoja3FTrH6tSZBqW2Uo";

/** Overridable in tests. */
const deps = {
  fetch: (...args) => globalThis.fetch(...args),
  platformSettings: () => require("../email").platformEmailSettings(),
  send: (message) => require("../email").sendEmailInternal(message),
  wait: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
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
  QUOTA_EXCEEDED: "Firebase's daily email quota is used up. Try again tomorrow, or set up the platform's email service.",
  UNAUTHORIZED_DOMAIN: "The link's return address is not an authorized domain (Firebase Authentication > Settings > Authorized domains).",
  INVALID_CONTINUE_URI: "The link's return address is not valid.",
  UNAUTHORIZED_CONTINUE_URI: "The link's return address is not an authorized domain (Firebase Authentication > Settings > Authorized domains).",
  MISSING_CONTINUE_URI: "The sign-in link needs a return address.",
};

const FIREBASE_REQUEST = {
  password: "PASSWORD_RESET",
  sign_in: "EMAIL_SIGNIN",
  verify_email: "VERIFY_EMAIL", // needs the signed-in person's ID token
  change_email: "VERIFY_AND_CHANGE_EMAIL", // needs the ID token and the new address
};

/**
 * Ask Firebase Auth to email its own one-time link. requestType: a FIREBASE_REQUEST value (continueUrl = where the
 * link lands, its domain must be authorized). Throws an Error with a readable message (err.code = Identity Toolkit's
 * code).
 */
async function sendFirebaseAuthEmail({ requestType, email, continueUrl = null, idToken = null, newEmail = null }) {
  const key = webApiKey();
  if (!key) {
    throw Object.assign(new Error("Firebase Auth email is not configured: set FIREBASE_WEB_API_KEY (the web app's API key)."), { code: "NO_API_KEY" });
  }
  const needsToken = requestType === FIREBASE_REQUEST.verify_email || requestType === FIREBASE_REQUEST.change_email;
  if (needsToken && !idToken) {
    throw Object.assign(new Error("Firebase Auth can only email this link for the person who is signed in."), { code: "NO_ID_TOKEN" });
  }
  const body = needsToken ? { requestType, idToken, ...(newEmail ? { newEmail } : {}) } : { requestType, email };
  if (continueUrl) body.continueUrl = continueUrl;
  if (requestType === FIREBASE_REQUEST.sign_in) body.canHandleCodeInApp = true;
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
 * How the last account email of this instance went. The public callables answer the same for an address with and
 * without a login, also while sending fails: an unknown address then hears "couldn't send" too.
 *   "platform"  the platform sender (codes and notices have nothing else)
 *   "link"      platform sender or Firebase's own email
 */
const MAIL_DOWN_MS = 10 * 60 * 1000;
const failedAt = { platform: 0, link: 0 };
const noteOutcome = (channel, sent) => { failedAt[channel] = sent ? 0 : Date.now(); };
const accountMailDown = (channel, now = Date.now()) => now - failedAt[channel] < MAIL_DOWN_MS;

/** The platform's own sender, or null. Never throws. */
async function platformSender(platformSettings = deps.platformSettings) {
  try {
    return (await platformSettings()) || null;
  } catch (err) {
    console.warn("[credentialMail] platform sender lookup failed:", err?.message);
    return null;
  }
}

const sendOptions = (senderName, category) => ({ ...(senderName ? { senderName } : {}), ...(category ? { category } : {}) });
const CATEGORY = { password: "password_reset", sign_in: "portal_sign_in", verify_email: "verify_email", change_email: "change_email" };

/**
 * Deliver a one-time credential to `to` (see the file comment).
 *   kind            "password" | "sign_in" | "verify_email" | "change_email" (emailSafety.authLink)
 *   category        email category for reporting (default: from kind)
 *   continueUrl     where the link lands (login page / portal)
 *   makeLink        async () => link | null            - platform path only (our own link)
 *   linkMessage     async (link) => { subject, html, text } - platform path only
 *   idToken, newEmail  for Firebase's own verify / change email (it only sends those for a signed-in person)
 *   notice          async () => { subject, html, text } | null - Firebase path: branded, link-free notice
 *   noticeSubAccountId  the tenant sender for that notice (its own / agency default settings)
 *   senderName      display name
 *   send / platformSettings  overrides (memberships routes its sends through its own test hook)
 */
async function deliverCredentialEmail({
  to, kind = "password", category = CATEGORY[kind], continueUrl = null, makeLink, linkMessage, idToken = null, newEmail = null,
  notice = null, noticeSubAccountId = null, senderName, send = deps.send, platformSettings = deps.platformSettings,
}) {
  let platformError = null;
  if (await platformSender(platformSettings)) {
    try {
      const link = await makeLink();
      const msg = link ? await linkMessage(link) : null;
      if (msg) {
        await send({ to, ...msg, ...sendOptions(senderName, category), platformSender: true, disableTracking: true })
          .catch((err) => { noteOutcome("platform", false); throw err; });
        noteOutcome("platform", true);
        noteOutcome("link", true);
        return { sent: true, delivery: "platform_email", error: null, notice_sent: false };
      }
      platformError = "Could not create the one-time link.";
    } catch (err) {
      platformError = err?.userMessage || err?.message || String(err);
    }
    console.warn(`[credentialMail] platform sender failed for ${maskEmail(to)}, using Firebase Auth's email: ${platformError}`);
  }

  try {
    await sendFirebaseAuthEmail({ requestType: FIREBASE_REQUEST[kind], email: to, continueUrl, idToken, newEmail });
  } catch (err) {
    console.warn(`[credentialMail] Firebase Auth email to ${maskEmail(to)} failed:`, err?.message);
    const error = [platformError, err?.message].filter(Boolean).join(" / ");
    noteOutcome("link", false);
    return { sent: false, delivery: null, error, notice_sent: false };
  }
  noteOutcome("link", true);

  let noticeSent = false;
  if (notice) {
    try {
      const msg = await notice();
      if (msg) {
        await send({ to, ...msg, ...sendOptions(senderName, "notification"), ...(noticeSubAccountId ? { subAccountId: noticeSubAccountId } : {}) });
        noticeSent = true;
      }
    } catch (err) {
      console.info(`[credentialMail] link-free notice to ${maskEmail(to)} not sent (tenant sender): ${err?.message}`);
    }
  }
  return { sent: true, delivery: "firebase_auth", error: null, notice_sent: noticeSent };
}

/**
 * An account email without a link (a sign-in code, a security notice), through the platform sender only.
 * Never throws: returns { sent, error }.
 */
async function sendAccountEmail({ to, category, senderName, mail }) {
  let error = "The platform has no email service set up.";
  if (await platformSender()) {
    try {
      await deps.send({ to, subject: mail.subject, html: mail.html, text: mail.text, ...sendOptions(senderName, category), platformSender: true, disableTracking: true });
      noteOutcome("platform", true);
      return { sent: true, error: null };
    } catch (err) {
      error = err?.userMessage || err?.message || String(err);
    }
  }
  noteOutcome("platform", false);
  console.warn(`[credentialMail] ${category} email to ${maskEmail(to)} not sent: ${error}`);
  return { sent: false, error };
}

/**
 * Holds a public answer until it has taken about as long as a real send does, so the time it takes says nothing about
 * whether the address has a login.
 */
const ANSWER_MS = 900;
async function holdAnswer(startedAt) {
  const left = ANSWER_MS + Math.random() * 400 - (Date.now() - startedAt);
  if (left > 0) await deps.wait(left);
}

module.exports = {
  deliverCredentialEmail, sendAccountEmail, sendFirebaseAuthEmail, platformSender, accountMailDown, holdAnswer, webApiKey, deps,
  IDENTITY_TOOLKIT_SEND_OOB,
};
