/**
 * Resetting a password with a one-time code sent by email or by text (callable passwordReset, `action`). Used by
 * "Forgot password?" on the sign-in and invite pages (public) and by "Change password" in Settings for someone signed
 * in who forgot the current one. The emailed reset LINK stays where it was (auth.requestPasswordReset).
 *
 *   start     public     { identifier, channel: "email" | "sms", countryCode? }  send a code
 *             signed in  { self: true, channel }                                  the same for my own login
 *   verify    { identifier | self, channel, code, countryCode? }  -> { resetToken }   (one use, 10 minutes)
 *   complete  { resetToken, newPassword }                         -> { customToken | null, reason }
 *   options   signed in                                           -> where my codes can go: { email, sms } (masked)
 *
 * Built on the sign-in codes: emailed codes are lib/loginCodes (salted hash, 10 minutes, one use), texted codes go
 * through the platform's Twilio Verify like every texted sign-in code (otp.deliverSmsCode / checkSmsCode).
 * A code only goes where the account has proved it can be reached:
 *   email  the login's own address: the one typed (getting the code proves it, as the reset link does), the signed-in
 *          person's own, or - when a phone number was typed - only a confirmed address.
 *   sms    the login's own phone number (Firebase Auth) or the number a texted code proved for it
 *          (Users.phone_verified, set by otp.js), never a number someone typed on a profile.
 * Public answers are the same, and take about as long, whether or not there is an account and whichever channels it
 * has; wrong codes count alike too. Limited per typed address / number, per account and per network.
 * Completing sets the password, ends every other session (refresh tokens revoked), tells the account by email (and
 * by text when the code was texted, or there is no email) and signs this browser in again unless two-step
 * verification is on.
 */
const crypto = require("node:crypto");
const twilio = require("twilio");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { admin, db } = require("./lib/admin");
const { requireAuth } = require("./lib/guard");
const { enforceSendLimits, enforceDailyLimit, hashKey } = require("./lib/rateLimit");
const { issueCode, redeemCode, refForKey, CODE_TTL_MS, MAX_TRIES, LOCK_MS } = require("./lib/loginCodes");
const { platformSender, accountMailDown, holdAnswer } = require("./lib/credentialMail");
const { devOutboxEnabled, recordOutbox, sendAccountEmailOrOutbox } = require("./lib/devOutbox");
const { lowerTrim, emailProven } = require("./lib/loginIdentity");
const { maskEmail } = require("./lib/emailSafety");
const { renderSpec: renderEmail } = require("./lib/emailLayout");
const { getTwilioCredDoc } = require("./lib/credentialsStore");
const { clientIp } = require("./observability");
const otp = require("./otp");
const { sendSecurityNotice } = require("./authEmail");

const WINDOW_MS = 10 * 60 * 1000;
const SEND_LIMITS = { cooldownMs: 30 * 1000, max: 4, windowMs: WINDOW_MS, ipMax: 15 };
const CODES_PER_ACCOUNT_PER_DAY = 10;
const TRIES_PER_IP = 60;
const TOKEN_TTL_MS = 10 * 60 * 1000;
const MIN_PASSWORD = 8;
const MAX_PASSWORD = 128;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CHANNELS = ["email", "sms"];

const parseChannel = (raw) => {
  const channel = String(raw || "");
  if (!CHANNELS.includes(channel)) throw new HttpsError("invalid-argument", "Choose email or text message.");
  return channel;
};

/** What the person typed: { kind: "email" | "phone", value } (lower-case address / E.164 number). */
function parseIdentifier(raw, countryCode) {
  const value = String(raw ?? "").trim();
  if (!value) throw new HttpsError("invalid-argument", "Enter the email address or phone number you sign in with.");
  if (value.includes("@")) {
    const email = lowerTrim(value);
    if (email.length > 254 || !EMAIL_REGEX.test(email)) throw new HttpsError("invalid-argument", "Enter a valid email address.");
    return { kind: "email", value: email };
  }
  const cc = String(countryCode ?? "91").replace(/\D/g, "").slice(0, 4) || "91";
  const phone = otp.normalizePhoneNumber(value, cc);
  if (!phone || !otp.isValidE164(phone)) throw new HttpsError("invalid-argument", "Enter a valid phone number with its country code.");
  return { kind: "phone", value: phone };
}

const whoOf = (request) => {
  const data = request.data || {};
  if (data.self === true) return { kind: "self", value: requireAuth(request).uid };
  return parseIdentifier(data.identifier, data.countryCode);
};
const whoKey = (who, channel) => hashKey(`${who.kind}|${who.value}|${channel}`);
const targetOf = (who) => (who.kind === "phone" ? "phone number" : who.kind === "email" ? "email address" : "account");

const MISSING = ["auth/user-not-found", "auth/invalid-email", "auth/invalid-phone-number"];
async function loginOrNull(lookup) {
  try {
    return await lookup();
  } catch (err) {
    if (MISSING.includes(err?.code)) return null;
    throw new HttpsError("unavailable", "We couldn't reach the sign-in service. Try again in a few minutes.");
  }
}

/** The team login (and profile) for a uid; null when disabled or without a profile (member-portal logins have no password). */
async function accountOf(login) {
  if (!login || login.disabled) return null;
  const snap = await db.collection("Users").doc(login.uid).get();
  return snap.exists ? { login, profile: snap.data() || {} } : null;
}

/** The account a typed address or number belongs to, or null. */
async function findAccount(who) {
  if (who.kind === "self") return accountOf(await loginOrNull(() => admin.auth().getUser(who.value)));
  if (who.kind === "email") return accountOf(await loginOrNull(() => admin.auth().getUserByEmail(who.value)));
  let login = await loginOrNull(() => admin.auth().getUserByPhoneNumber(who.value));
  if (!login) {
    // A number proven by a texted code. Two profiles proving the same number: nobody's.
    const snap = await db.collection("Users").where("phone_verified", "==", who.value).limit(2).get();
    if (snap.size === 1) login = await loginOrNull(() => admin.auth().getUser(snap.docs[0].id));
  }
  return accountOf(login);
}

/** The account's own verified number, or null. */
function verifiedPhone({ login, profile }) {
  if (login.phoneNumber) return login.phoneNumber;
  return typeof profile.phone_verified === "string" && otp.isValidE164(profile.phone_verified) ? profile.phone_verified : null;
}

/** Where a code for `channel` may go for this account (see the file comment), or null. */
function destination(account, channel, who) {
  if (channel === "email") {
    const address = lowerTrim(account.login.email);
    if (!address) return null;
    if (who.kind === "email") return who.value === address ? address : null;
    if (who.kind === "self") return address;
    return emailProven(account.login, address) ? address : null;
  }
  const phone = verifiedPhone(account);
  if (!phone) return null;
  return who.kind === "phone" && who.value !== phone ? null : phone;
}

const maskPhone = (phone) => `•••• ••${String(phone).slice(-2)}`;
/** What the answer may show of where the code went: only what the person typed, or (signed in) their own, masked. */
function sentToHint(who, channel, to) {
  if (who.kind === "self") return to ? (channel === "email" ? maskEmail(to) : maskPhone(to)) : null;
  if (who.kind === "email" && channel === "email") return who.value;
  if (who.kind === "phone" && channel === "sms") return maskPhone(who.value);
  return null;
}

/** Can the platform send this kind of code at all? The same for everyone. Email codes need AWS out of test mode. */
async function channelReady(channel) {
  if (devOutboxEnabled()) return true;
  if (channel === "email") {
    const sender = await platformSender();
    return Boolean(sender && !sender.test_mode);
  }
  try {
    await otp.requireSmsService();
    return true;
  } catch {
    return false;
  }
}

const notReady = (channel) => new HttpsError(
  "failed-precondition",
  channel === "email" ? "Codes by email can't be sent right now. Use the reset link, or get a code by text message." : "Codes by text message are not set up. Use email instead.",
  { reason: "channel_unavailable" },
);

const codeKey = (uid) => `pw_reset|${uid}|email`;
// Typed address or number without an account: its own key, so wrong codes count (and lock) exactly as for a real one.
const ghostKey = (who) => `pw_reset|none|${hashKey(`${who.kind}|${who.value}`)}|email`;

async function brandOf(uid) {
  const { agencyName } = await require("./auth").brandOfLogin(uid);
  return agencyName;
}

function resetCodeMail(brand, code) {
  return renderEmail({
    subject: `Your ${brand} password reset code`,
    heading: "Reset your password",
    intro: `Enter this code to choose a new password. It works once and expires in ${CODE_TTL_MS / 60000} minutes.`,
    code,
    footer: "If you did not ask to reset your password, ignore this email: your password stays the same. Never share this code with anyone.",
  }, { brand });
}

/** Sends the code. false only when the email could not go out. A refusal for this account alone is never told apart. */
async function sendCode(account, channel, to) {
  const uid = account.login.uid;
  try {
    await enforceDailyLimit("pw_reset_code_account", uid, CODES_PER_ACCOUNT_PER_DAY);
  } catch {
    console.warn("[passwordReset] daily code limit reached for an account: nothing sent");
    return true;
  }
  if (channel === "email") {
    const issued = await issueCode(codeKey(uid));
    if (issued.lockedMinutes) {
      console.warn("[passwordReset] account locked after wrong codes: nothing sent");
      return true;
    }
    const brand = await brandOf(uid);
    return (await sendAccountEmailOrOutbox({ to, category: "password_reset_code", senderName: brand, mail: resetCodeMail(brand, issued.code) })).sent;
  }
  try {
    await otp.enforceOtpSendRateLimit(to, null);
    await otp.deliverSmsCode(to);
  } catch (err) {
    console.warn("[passwordReset] code not texted:", err?.code || err?.message);
  }
  return true;
}

async function start(request) {
  const startedAt = Date.now();
  const channel = parseChannel(request.data?.channel);
  const who = whoOf(request);
  if (!(await channelReady(channel))) throw notReady(channel);
  await enforceSendLimits({
    bucket: "pw_reset_code", key: whoKey(who, channel), ...SEND_LIMITS,
    ip: clientIp(request.rawRequest), ipBucket: "pw_reset_code_ip", what: "code", target: targetOf(who),
  });

  const account = await findAccount(who);
  const to = account ? destination(account, channel, who) : null;
  if (who.kind === "self" && !to) {
    throw new HttpsError("failed-precondition", channel === "email"
      ? "Your login has no email address to send a code to. Get the code by text message instead."
      : "Your account has no verified phone number. Get the code by email instead.", { reason: "channel_missing" });
  }
  let sent = channel === "email" ? !accountMailDown("platform") : true;
  if (to) sent = await sendCode(account, channel, to);
  else if (channel === "email") await issueCode(ghostKey(who));
  if (who.kind !== "self") await holdAnswer(startedAt);
  if (!sent) throw new HttpsError("unavailable", "We couldn't send a code right now. Try again in a few minutes, or use the reset link.");
  return {
    ok: true,
    channel,
    sentTo: sentToHint(who, channel, to),
    expiresInSeconds: CODE_TTL_MS / 1000,
    resendInSeconds: SEND_LIMITS.cooldownMs / 1000,
  };
}

const wrongCode = () => new HttpsError("invalid-argument", "That code is not right or has expired. Check the newest message, or ask for a new code.");

async function issueResetToken(uid, channel, now = Date.now()) {
  const token = crypto.randomBytes(32).toString("base64url");
  // Only the token's hash is the document id; it is deleted when used.
  await refForKey(`pw_reset_token|${token}`).set({ kind: "pw_reset_token", uid, channel, expires_ms: now + TOKEN_TTL_MS, expires_at: new Date(now + TOKEN_TTL_MS) });
  return token;
}

/** Takes the token (one use): its { uid, channel } while it is valid, else null. */
async function takeResetToken(token, now = Date.now()) {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const ref = refForKey(`pw_reset_token|${token}`);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const data = snap.data();
    tx.delete(ref);
    return data.kind === "pw_reset_token" && data.expires_ms > now ? data : null;
  });
}

async function verify(request) {
  const startedAt = Date.now();
  const channel = parseChannel(request.data?.channel);
  const code = String(request.data?.code ?? "").replace(/\D/g, "");
  if (code.length !== 6) throw new HttpsError("invalid-argument", "Enter the 6-digit code.");
  const who = whoOf(request);
  const ip = clientIp(request.rawRequest);
  if (ip) await enforceSendLimits({ bucket: "pw_reset_try_ip", key: hashKey(ip), max: TRIES_PER_IP, windowMs: WINDOW_MS, target: "network" });
  // Counted before anything is looked up: the same number of tries for every address or number, account or not.
  await enforceSendLimits({ bucket: "pw_reset_try", key: whoKey(who, channel), max: MAX_TRIES, windowMs: LOCK_MS, what: "try", target: targetOf(who) });

  const account = await findAccount(who);
  const to = account ? destination(account, channel, who) : null;
  let ok = false;
  if (channel === "email") {
    // Locked (too many wrong codes) reads as a wrong code: being locked would tell that the account exists.
    ok = (await redeemCode(to ? codeKey(account.login.uid) : ghostKey(who), code)).ok === true;
  } else if (to) {
    try {
      await otp.checkSmsCode(to, code);
      ok = true;
    } catch (err) {
      if (err?.code === "failed-precondition") throw err; // texted codes not set up: everyone hears it
    }
  }
  if (who.kind !== "self") await holdAnswer(startedAt);
  if (!ok) throw wrongCode();
  return { ok: true, resetToken: await issueResetToken(account.login.uid, channel), expiresInSeconds: TOKEN_TTL_MS / 1000 };
}

/** Platform text message for the "password changed" notice. Never throws: the change already happened. */
async function textNotice(phone, brand) {
  const body = `${brand}: your password was just changed. If this wasn't you, reset it now from the sign-in page and tell your administrator.`;
  try {
    if (devOutboxEnabled()) return (await recordOutbox({ channel: "sms", to: phone, text: body, category: "security_notice" })).sent;
    const creds = await otp.getTwilioVerifyCredentials();
    const from = (process.env.TWILIO_NOTICE_FROM || "").trim() || (await getTwilioCredDoc("agency_default").catch(() => null))?.default_number || null;
    if (!creds.accountSid || !creds.authToken || !from) {
      console.info("[passwordReset] no platform number to text the password notice from");
      return false;
    }
    await twilio(creds.accountSid, creds.authToken, { timeout: 15000 }).messages.create({ to: phone, from, body });
    return true;
  } catch (err) {
    console.warn("[passwordReset] password notice not texted:", err?.code || err?.message);
    return false;
  }
}

function checkNewPassword(raw) {
  const password = typeof raw === "string" ? raw : "";
  if (password.trim().length < MIN_PASSWORD) throw new HttpsError("invalid-argument", `Use at least ${MIN_PASSWORD} characters for your new password.`);
  if (password.length > MAX_PASSWORD) throw new HttpsError("invalid-argument", `Use at most ${MAX_PASSWORD} characters for your new password.`);
  return password;
}

const expired = () => new HttpsError("failed-precondition", "This reset has expired or was already used. Start again to get a new code.", { reason: "reset_expired" });

async function complete(request) {
  const password = checkNewPassword(request.data?.newPassword);
  const ticket = await takeResetToken(request.data?.resetToken);
  if (!ticket) throw expired();
  const login = await loginOrNull(() => admin.auth().getUser(ticket.uid));
  if (!login || login.disabled) throw expired();

  let updated;
  try {
    // A code that reached the login's address proves it, as Firebase's own reset link does.
    updated = await admin.auth().updateUser(ticket.uid, { password, ...(ticket.channel === "email" ? { emailVerified: true } : {}) });
  } catch (err) {
    // Not used up by a password Firebase refuses: put the same token back so another password can be tried.
    await refForKey(`pw_reset_token|${request.data.resetToken}`).set({ kind: "pw_reset_token", ...ticket }).catch(() => {});
    if (/password/i.test(err?.code || "")) throw new HttpsError("invalid-argument", "That password isn't allowed. Choose a longer one with letters and numbers.");
    throw new HttpsError("unavailable", "We couldn't change your password right now. Try again in a minute.");
  }
  // Every session on every device ends; this browser is signed in again below.
  await admin.auth().revokeRefreshTokens(ticket.uid);
  const now = new Date().toISOString();
  await db.collection("Users").doc(ticket.uid).update({ must_change_password: false, password_changed_at: now, updated_at: now })
    .catch((err) => console.warn("[passwordReset] profile not stamped:", err?.code || err?.message));
  console.info(`[passwordReset] password reset for ${ticket.uid} with a code by ${ticket.channel}`);

  const account = (await accountOf(updated)) || { login: updated, profile: {} };
  const email = lowerTrim(updated.email);
  const phone = verifiedPhone(account);
  const emailNotice = email ? (await sendSecurityNotice({ uid: ticket.uid, to: email, event: "password_changed" })).sent === true : false;
  const textSent = phone && (ticket.channel === "sms" || !email) ? await textNotice(phone, await brandOf(ticket.uid)) : false;

  let customToken = null;
  let reason = null;
  try {
    customToken = (await otp.openCodeSession({ login: updated, profile: account.profile, gate: await otp.platformGate(), claims: {} })).customToken;
  } catch (err) {
    reason = err?.details?.reason || "sign_in_required";
  }
  return { ok: true, customToken, reason, notice: { email: emailNotice, sms: textSent } };
}

async function options(request) {
  const who = { kind: "self", value: requireAuth(request).uid };
  const account = await findAccount(who);
  if (!account) throw new HttpsError("failed-precondition", "Finish setting up your account first.");
  const email = destination(account, "email", who);
  const phone = destination(account, "sms", who);
  const [emailReady, smsReady] = await Promise.all([email ? channelReady("email") : false, phone ? channelReady("sms") : false]);
  return { ok: true, email: email && emailReady ? maskEmail(email) : null, sms: phone && smsReady ? maskPhone(phone) : null };
}

const ACTIONS = { start, verify, complete, options };

const passwordReset = onCall({ cors: true }, async (request) => {
  const action = String(request.data?.action || "");
  if (!Object.hasOwn(ACTIONS, action)) throw new HttpsError("invalid-argument", "Unknown action.");
  return ACTIONS[action](request);
});

module.exports = { passwordReset, MIN_PASSWORD };
