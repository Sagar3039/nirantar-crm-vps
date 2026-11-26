/**
 * Account emails a person asks for themselves, as one callable (authEmail, `action`). The server makes the link and
 * sends it with lib/credentialMail (the platform's email service, else Firebase Auth's own email); a link never comes
 * back to the browser. Every action is limited per person / address and per network.
 *
 *   verify_email     signed in  { continueUrl? }       confirm the address of my login (a link)
 *   verify_email_code signed in { step: "send" | "check", code? }  the same with a 6-digit code, while codes can be emailed
 *   change_email     signed in  { newEmail }           move my login to another address (link to the new one, notice to
 *                                                      the old one; the profile follows in auth.ensureUserProfile)
 *   security_notice  signed in  { event }              tell my own address that my password or two-step verification
 *                                                      was just changed (those changes happen in Firebase Auth)
 *   member_link      public     { accountId, email, url? }  sign-in link of a member portal (growth/memberships)
 *
 * Answers: { ok: true, sent }. sent is false when nothing could be sent, so the page can say so.
 */
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { admin, db } = require("./lib/admin");
const { requireAuth, requireActiveUser } = require("./lib/guard");
const { authLink, maskEmail } = require("./lib/emailSafety");
const { deliverCredentialEmail, platformSender } = require("./lib/credentialMail");
const { devOutboxEnabled, sendAccountEmailOrOutbox } = require("./lib/devOutbox");
const { issueCode, redeemCode, CODE_TTL_MS } = require("./lib/loginCodes");
const { renderSpec: renderEmail } = require("./lib/emailLayout");
const { enforceSendLimits, enforceDailyLimit, hashKey } = require("./lib/rateLimit");
const { appUrl, ownAppUrl } = require("./lib/appUrls");
const { lowerTrim, hasSecondFactor, emailProven } = require("./lib/loginIdentity");
const { brandOfLogin } = require("./auth");
const { clientIp } = require("./observability");

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HOUR_MS = 3600000;
const RECENT_SIGN_IN_MS = 15 * 60 * 1000;

const limitPerson = (request, bucket, what) => enforceSendLimits({
  bucket, key: request.auth.uid, cooldownMs: 30 * 1000, max: 5, windowMs: HOUR_MS,
  ip: clientIp(request.rawRequest), ipBucket: "account_email_ip", ipMax: 60, what, target: "account",
});

async function verifyEmail(request) {
  const auth = requireAuth(request);
  const login = await admin.auth().getUser(auth.uid);
  const email = lowerTrim(login.email);
  if (!email) throw new HttpsError("failed-precondition", "Your login has no email address to confirm.");
  if (login.emailVerified) return { ok: true, sent: false, already_verified: true };
  await limitPerson(request, "verify_email", "confirmation email");
  const continueUrl = ownAppUrl(request.data?.continueUrl) || appUrl("/login");
  const { profile, agencyName } = await brandOfLogin(auth.uid);
  const res = await deliverCredentialEmail({
    to: email, kind: "verify_email", continueUrl, idToken: auth.rawToken || null, senderName: agencyName,
    makeLink: () => authLink("verify_email", email, continueUrl),
    linkMessage: (link) => renderEmail({
      subject: "Confirm your email address",
      heading: "Confirm your email address",
      greeting: `Hi ${profile.display_name || login.displayName || email.split("@")[0]},`,
      intro: `Please confirm that ${email} is your email address.`,
      cta: { label: "Confirm email address", url: link },
      footer: "If you did not create an account with this address, ignore this email.",
    }, { brand: agencyName }),
  });
  return { ok: true, sent: res.sent };
}

/** Email codes need the platform's email service out of AWS test mode (else almost nobody gets them); the link above
 * goes out whatever the state (Firebase Auth's own email when AWS refuses). Inside the emulators codes go to the outbox. */
async function emailCodesReady() {
  if (devOutboxEnabled()) return true;
  const sender = await platformSender();
  return Boolean(sender && !sender.test_mode);
}

/**
 * Confirm my own address with a 6-digit code instead of the link: { step: "send" } emails it (lib/loginCodes: salted
 * hash, 10 minutes, one use, 5 wrong tries lock for 15 minutes), { step: "check", code } marks the login's address as
 * confirmed. Refused with reason "use_link" while codes can't be emailed.
 */
async function verifyEmailCode(request) {
  const auth = requireAuth(request);
  const login = await admin.auth().getUser(auth.uid);
  const email = lowerTrim(login.email);
  if (!email) throw new HttpsError("failed-precondition", "Your login has no email address to confirm.");
  if (emailProven(login, email)) return { ok: true, verified: true, already_verified: true };
  const key = `verify_email|${auth.uid}|${email}`; // a new address on the login needs a new code
  if (request.data?.step === "check") {
    const code = String(request.data?.code ?? "").replace(/\D/g, "");
    if (code.length !== 6) throw new HttpsError("invalid-argument", "Enter the 6-digit code.");
    const res = await redeemCode(key, code);
    if (res.lockedMinutes) throw new HttpsError("resource-exhausted", `Too many wrong codes. Try again in ${res.lockedMinutes} minute(s).`);
    if (!res.ok) throw new HttpsError("invalid-argument", "That code is not right or has expired. Check the newest email, or ask for a new code.");
    await admin.auth().updateUser(auth.uid, { emailVerified: true });
    return { ok: true, verified: true };
  }
  if (!(await emailCodesReady())) {
    throw new HttpsError("failed-precondition", "Codes by email can't be sent right now. We'll email you a confirmation link instead.", { reason: "use_link" });
  }
  await limitPerson(request, "verify_email_code", "code");
  const issued = await issueCode(key);
  if (issued.lockedMinutes) throw new HttpsError("resource-exhausted", `Too many wrong codes. Try again in ${issued.lockedMinutes} minute(s).`);
  const { agencyName } = await brandOfLogin(auth.uid);
  const res = await sendAccountEmailOrOutbox({
    to: email, category: "verify_email_code", senderName: agencyName,
    mail: renderEmail({
      subject: "Confirm your email address",
      heading: "Confirm your email address",
      intro: `Enter this code to confirm that ${email} is your email address. It works once and expires in ${CODE_TTL_MS / 60000} minutes.`,
      code: issued.code,
      footer: "If you did not ask for this, ignore this email and share the code with nobody.",
    }, { brand: agencyName }),
  });
  return { ok: true, sent: res.sent, expiresInSeconds: CODE_TTL_MS / 1000, resendInSeconds: 30 };
}

async function changeEmail(request) {
  const caller = await requireActiveUser(request);
  const newEmail = lowerTrim(request.data?.newEmail);
  if (newEmail.length > 254 || !EMAIL_REGEX.test(newEmail)) throw new HttpsError("invalid-argument", "Enter a valid email address.");
  const login = await admin.auth().getUser(caller.uid);
  const email = lowerTrim(login.email);
  if (!email || !(login.providerData || []).some((p) => p.providerId === "password")) {
    throw new HttpsError("failed-precondition", "Only a login with an email and password can change its address here.");
  }
  if (newEmail === email) throw new HttpsError("invalid-argument", "That is already your sign-in email.");
  if (Date.now() - (Number(caller.token?.auth_time) || 0) * 1000 > RECENT_SIGN_IN_MS) {
    throw new HttpsError("failed-precondition", "For your security, sign out and sign back in, then change your email.", { reason: "recent_login_required" });
  }
  await limitPerson(request, "change_email", "confirmation email");
  await enforceDailyLimit("change_email_to", hashKey(newEmail), 5, { message: "Too many confirmation emails for this address today. Try again tomorrow." });
  // An address that already has a login gets no email; the answer is the same, so this can't be used to look people up.
  const taken = await admin.auth().getUserByEmail(newEmail).then(() => true, (err) => {
    if (err?.code === "auth/user-not-found") return false;
    throw err;
  });
  if (taken) return { ok: true, sent: true };
  await db.collection("Users").doc(caller.uid).update({ pending_email: newEmail, updated_at: new Date().toISOString() });
  const continueUrl = appUrl("/login");
  const { agencyName } = await brandOfLogin(caller.uid);
  const res = await deliverCredentialEmail({
    to: newEmail, kind: "change_email", continueUrl, idToken: caller.rawToken || null, newEmail, senderName: agencyName,
    makeLink: () => authLink("change_email", email, continueUrl, { newEmail }),
    linkMessage: (link) => renderEmail({
      subject: "Confirm your new sign-in email",
      heading: "Confirm your new sign-in email",
      intro: `Use the button below to sign in with ${newEmail} from now on. Until you do, nothing changes.`,
      cta: { label: "Confirm new email", url: link },
      footer: "If you did not ask for this, ignore this email.",
    }, { brand: agencyName }),
  });
  if (res.sent) await sendSecurityNotice({ uid: caller.uid, to: email, event: "email_change_requested", newEmail });
  return { ok: true, sent: res.sent };
}

const NOTICES = {
  password_changed: { heading: "Your password was changed", intro: "The password of your account was just changed." },
  two_factor_on: { heading: "Two-step verification is on", intro: "Signing in with your password now also asks for a code from your authenticator app." },
  two_factor_off: { heading: "Two-step verification was turned off", intro: "Your account no longer asks for a code from an authenticator app when you sign in." },
  email_change_requested: { heading: "A new sign-in email was requested", intro: "Someone signed in to your account asked to move it to another email address. It changes once that address is confirmed." },
  email_changed: { heading: "Your sign-in email was changed", intro: "Your account now signs in with another email address." },
};

const whenText = (now = Date.now()) => `${new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(now)} IST`;

/** Tells `to` (the login's own address) what changed. Never throws: the change itself already happened. */
async function sendSecurityNotice({ uid, to, event, newEmail = null }) {
  const notice = NOTICES[event];
  try {
    const { agencyName } = await brandOfLogin(uid);
    return await sendAccountEmailOrOutbox({
      to, category: "security_notice", senderName: agencyName,
      mail: renderEmail({
        subject: notice.heading,
        heading: notice.heading,
        intro: notice.intro,
        rows: [["Account", to], ["New email", newEmail ? maskEmail(newEmail) : ""], ["When", whenText()]],
        paras: ["If this was you, there is nothing to do. If it was not, reset your password now with \"Forgot password\" and tell your administrator."],
        cta: { label: "Open the login page", url: appUrl("/login") },
      }, { brand: agencyName }),
    });
  } catch (err) {
    console.warn(`[authEmail] ${event} notice not sent:`, err?.message);
    return { sent: false, error: err?.message };
  }
}

async function securityNotice(request) {
  const caller = await requireActiveUser(request);
  const event = String(request.data?.event || "");
  if (!["password_changed", "two_factor_on", "two_factor_off"].includes(event)) throw new HttpsError("invalid-argument", "Unknown event.");
  const login = await admin.auth().getUser(caller.uid);
  const to = lowerTrim(login.email);
  if (!to) return { ok: true, sent: false };
  // Only what Firebase Auth confirms: no "two-step verification is on" for an account without it.
  if (event === "two_factor_on" && !hasSecondFactor(login)) throw new HttpsError("failed-precondition", "Two-step verification is not on.");
  if (event === "two_factor_off" && hasSecondFactor(login)) throw new HttpsError("failed-precondition", "Two-step verification is still on.");
  await enforceDailyLimit(`security_notice_${event}`, caller.uid, 10);
  return { ok: true, sent: (await sendSecurityNotice({ uid: caller.uid, to, event })).sent };
}

function memberLink(request) {
  const { accountId, email, url } = request.data || {};
  return require("./growth/memberships").emailPortalLink({ accountId, email, url, ip: clientIp(request.rawRequest) });
}

const ACTIONS = { verify_email: verifyEmail, verify_email_code: verifyEmailCode, change_email: changeEmail, security_notice: securityNotice, member_link: memberLink };

const authEmail = onCall(async (request) => {
  const action = String(request.data?.action || "");
  if (!Object.hasOwn(ACTIONS, action)) throw new HttpsError("invalid-argument", "Unknown action.");
  return ACTIONS[action](request);
});

module.exports = { authEmail, sendSecurityNotice };
