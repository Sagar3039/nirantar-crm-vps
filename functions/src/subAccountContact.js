/**
 * Changing a sub-account's MAIN email or phone (callable subAccountContact, `action`).
 *
 * The main email is also who owns the sub-account: whoever has it is the sub-account's admin. So it never changes
 * from the browser (firestore.rules block email / phone / owner_email for everyone but platform admins); it changes
 * here, and only after a one-time code sent to the CURRENT main email or phone is confirmed.
 *
 *   options   { accountId }                               -> { email, phone (masked), channels: { email, sms }, canOverride }
 *   start     { accountId, channel: "email" | "sms" }     -> { sentTo, expiresInSeconds, resendInSeconds }
 *   verify    { accountId, channel, code }                -> { changeToken, expiresInSeconds }   (one use, 10 minutes)
 *   complete  { accountId, changeToken, email? | phone? } -> { email, phone, owner: { uid, isNew } | null }
 *             { accountId, override: { reason }, email? | phone? }   agency owner / platform admin only, logged
 *
 * Who may change it: the sub-account's admins (its owner included), the owner of its agency, platform admins.
 * A new main email makes its person the sub-account's admin (auth.provisionSubAccountOwnerInternal: a new login gets
 * a set-password email); the previous owner stays in the sub-account as staff. Both addresses hear about it, and the
 * change is in Audit Logs. When the current email / phone can't receive a code (wrong, lost, never real), the agency
 * owner or a platform admin completes it without one, giving a reason.
 */
const crypto = require("node:crypto");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { db } = require("./lib/admin");
const { requireSubAccountAdmin, isPlatformAdmin, isAgencyOwnerOf } = require("./lib/guard");
const { enforceSendLimits, hashKey } = require("./lib/rateLimit");
const { issueCode, redeemCode, refForKey, CODE_TTL_MS, MAX_TRIES, LOCK_MS } = require("./lib/loginCodes");
const { devOutboxEnabled, recordOutbox } = require("./lib/devOutbox");
const { maskEmail } = require("./lib/emailSafety");
const { renderSpec: renderEmail } = require("./lib/emailLayout");
const { writeAudit } = require("./lib/audit");

const WINDOW_MS = 10 * 60 * 1000;
const SEND_LIMITS = { cooldownMs: 30 * 1000, max: 4, windowMs: WINDOW_MS };
const TOKEN_TTL_MS = 10 * 60 * 1000;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CHANNELS = ["email", "sms"];
const STAFF = "staff";

const deps = {
  otp: () => require("./otp"),
  sendEmail: (args) => require("./email").sendEmailInternal(args),
  provisionOwner: (...a) => require("./auth").provisionSubAccountOwnerInternal(...a),
  now: () => Date.now(),
};

const lower = (v) => String(v || "").trim().toLowerCase();
const maskPhone = (phone) => (phone ? `•••• ••${String(phone).replace(/\D/g, "").slice(-2)}` : null);
const parseChannel = (raw) => {
  const channel = String(raw || "");
  if (!CHANNELS.includes(channel)) throw new HttpsError("invalid-argument", "Choose email or text message.");
  return channel;
};

/** The sub-account's current main email and phone. */
function currentContact(sub) {
  const email = lower(sub?.email || sub?.owner_email);
  const phone = String(sub?.phone || "").trim();
  return { email: EMAIL_REGEX.test(email) ? email : "", phone: /\d{6,}/.test(phone.replace(/\D/g, "")) ? phone : "" };
}

/** E.164 for a typed number, using the sub-account's country (falls back to India, like the rest of the CRM). */
function e164(raw, sub) {
  const otp = deps.otp();
  const cc = String(sub?.phone_country_code || sub?.country_code || "").replace(/\D/g, "") || (String(sub?.country || "").toUpperCase() === "US" ? "1" : "91");
  const n = otp.normalizePhoneNumber(String(raw || ""), cc);
  return /^\+[1-9]\d{7,14}$/.test(n || "") ? n : null;
}

const canOverride = (caller, sub) => isPlatformAdmin(caller.profile) || isAgencyOwnerOf(caller.profile, sub);

async function callerFor(request) {
  const accountId = String(request.data?.accountId || "");
  if (!accountId || accountId.startsWith("agency_default")) throw new HttpsError("invalid-argument", "Open the sub-account first.");
  const caller = await requireSubAccountAdmin(request, accountId);
  const snap = await db.collection("SubAccount").doc(accountId).get();
  if (!snap.exists) throw new HttpsError("not-found", "Sub-account not found.");
  return { caller, accountId, sub: snap.data() };
}

const codeKey = (accountId, uid) => `sa_contact|${accountId}|${uid}|email`;
const subName = (sub) => String(sub?.name || sub?.friendly_business_name || "your sub-account").trim();

function codeMail(sub, code) {
  return renderEmail({
    subject: `Your code to change the main contact of ${subName(sub)}`,
    heading: "Confirm the change",
    intro: `Someone with admin access is changing the main email or phone of ${subName(sub)}. Enter this code to confirm. It works once and expires in ${CODE_TTL_MS / 60000} minutes.`,
    code,
    footer: "If you did not ask for this, do not share the code: nothing changes without it. Tell your agency.",
  }, { brand: subName(sub) });
}

/** Sends with the sub-account's own email account when it has one, else the platform's (lib/emailSender). */
async function sendMail(accountId, to, mail, category) {
  if (devOutboxEnabled()) return recordOutbox({ channel: "email", to, subject: mail.subject, text: mail.text, category });
  try {
    await deps.sendEmail({ to, subject: mail.subject, html: mail.html, text: mail.text, subAccountId: accountId, category, disableTracking: true });
    return { sent: true };
  } catch (err) {
    return { sent: false, error: err?.userMessage || err?.message || "The email could not be sent." };
  }
}

async function options(request) {
  const { caller, sub } = await callerFor(request);
  const { email, phone } = currentContact(sub);
  return {
    email: email ? maskEmail(email) : null,
    phone: maskPhone(phone),
    channels: { email: Boolean(email), sms: Boolean(phone) },
    canOverride: canOverride(caller, sub),
  };
}

async function start(request) {
  const { caller, accountId, sub } = await callerFor(request);
  const channel = parseChannel(request.data?.channel);
  const { email, phone } = currentContact(sub);
  const to = channel === "email" ? email : phone;
  if (!to) {
    throw new HttpsError("failed-precondition", channel === "email"
      ? "This sub-account has no main email to send a code to. Use the phone, or ask your agency to change it."
      : "This sub-account has no main phone to text a code to. Use the email, or ask your agency to change it.", { reason: "channel_missing" });
  }
  await enforceSendLimits({ bucket: "sa_contact_code", key: hashKey(`${accountId}|${caller.uid}|${channel}`), ...SEND_LIMITS, what: "code", target: "sub-account" });
  if (channel === "email") {
    const issued = await issueCode(codeKey(accountId, caller.uid));
    if (issued.lockedMinutes) throw new HttpsError("resource-exhausted", `Too many wrong codes. Try again in ${issued.lockedMinutes} minutes.`);
    const res = await sendMail(accountId, to, codeMail(sub, issued.code), "security_code");
    if (!res.sent) throw new HttpsError("unavailable", `The code could not be emailed: ${res.error || "the email service refused it"}. Use the phone instead.`, { reason: "email_failed" });
  } else {
    const number = e164(to, sub);
    if (!number) throw new HttpsError("failed-precondition", "The main phone isn't a valid number, so no code can be texted. Use the email instead.", { reason: "channel_missing" });
    const otp = deps.otp();
    await otp.enforceOtpSendRateLimit(number, null);
    await otp.deliverSmsCode(number);
  }
  return { ok: true, channel, sentTo: channel === "email" ? maskEmail(to) : maskPhone(to), expiresInSeconds: CODE_TTL_MS / 1000, resendInSeconds: SEND_LIMITS.cooldownMs / 1000 };
}

async function issueToken(accountId, uid, channel) {
  const token = crypto.randomBytes(32).toString("base64url");
  const now = deps.now();
  await refForKey(`sa_contact_token|${token}`).set({ kind: "sa_contact_token", accountId, uid, channel, expires_ms: now + TOKEN_TTL_MS, expires_at: new Date(now + TOKEN_TTL_MS) });
  return token;
}

/** Takes the token (one use) when it was issued to this person for this sub-account and is still valid. */
async function takeToken(token, accountId, uid) {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const ref = refForKey(`sa_contact_token|${token}`);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const data = snap.data();
    tx.delete(ref);
    return data.kind === "sa_contact_token" && data.accountId === accountId && data.uid === uid && data.expires_ms > deps.now() ? data : null;
  });
}

async function verify(request) {
  const { caller, accountId, sub } = await callerFor(request);
  const channel = parseChannel(request.data?.channel);
  const code = String(request.data?.code ?? "").replace(/\D/g, "");
  if (code.length !== 6) throw new HttpsError("invalid-argument", "Enter the 6-digit code.");
  await enforceSendLimits({ bucket: "sa_contact_try", key: hashKey(`${accountId}|${caller.uid}|${channel}`), max: MAX_TRIES, windowMs: LOCK_MS, what: "try", target: "sub-account" });
  let ok = false;
  if (channel === "email") {
    ok = (await redeemCode(codeKey(accountId, caller.uid), code)).ok === true;
  } else {
    const number = e164(currentContact(sub).phone, sub);
    if (number) {
      try {
        await deps.otp().checkSmsCode(number, code);
        ok = true;
      } catch (err) {
        if (err?.code === "failed-precondition") throw err;
      }
    }
  }
  if (!ok) throw new HttpsError("invalid-argument", "That code is not right or has expired. Check the newest message, or ask for a new code.");
  return { ok: true, changeToken: await issueToken(accountId, caller.uid, channel), expiresInSeconds: TOKEN_TTL_MS / 1000 };
}

function noticeMail(sub, { heading, intro, rows }) {
  return renderEmail({
    subject: `${subName(sub)}: ${heading.toLowerCase()}`,
    heading,
    intro,
    rows,
    footer: "If you did not expect this, contact your agency right away.",
  }, { brand: subName(sub) });
}

/** The previous owner keeps the sub-account as staff (they no longer own or administer it). */
async function demoteOldOwner(accountId, oldUid, newUid, now) {
  if (!oldUid || oldUid === newUid) return false;
  const ref = db.collection("Users").doc(oldUid);
  const snap = await ref.get();
  if (!snap.exists) return false;
  const u = snap.data();
  // An agency owner or platform admin keeps their own standing: they never "belonged" to this sub-account as its admin.
  if (u.role === "platform_admin" || u.role === "agency_owner") return false;
  const access = { ...(u.subaccount_access || {}) };
  access[accountId] = { ...(access[accountId] || {}), role: STAFF, demoted_at: now, demoted_reason: "main_email_changed" };
  const assigned = Array.from(new Set([...(Array.isArray(u.assigned_subaccounts) ? u.assigned_subaccounts : []), accountId]));
  await ref.set({ subaccount_access: access, assigned_subaccounts: assigned, updated_at: now }, { merge: true });
  return true;
}

async function complete(request) {
  const { caller, accountId, sub } = await callerFor(request);
  const wantsEmail = request.data?.email !== undefined && request.data?.email !== null && request.data?.email !== "";
  const wantsPhone = request.data?.phone !== undefined && request.data?.phone !== null && request.data?.phone !== "";
  if (wantsEmail === wantsPhone) throw new HttpsError("invalid-argument", "Change either the email or the phone.");

  const current = currentContact(sub);
  let how;
  if (request.data?.override) {
    if (!canOverride(caller, sub)) throw new HttpsError("permission-denied", "Only the agency or a platform admin can change it without a code.");
    const reason = String(request.data.override?.reason || "").trim();
    if (reason.length < 5) throw new HttpsError("invalid-argument", "Say why the change is made without a code (at least a few words).");
    how = { override: true, reason: reason.slice(0, 300) };
  } else {
    const token = await takeToken(request.data?.changeToken, accountId, caller.uid);
    if (!token) throw new HttpsError("failed-precondition", "The confirmation expired. Ask for a new code.", { reason: "token_invalid" });
    how = { override: false, channel: token.channel };
  }

  const nowIso = new Date(deps.now()).toISOString();
  const who = caller.profile?.full_name || caller.profile?.display_name || caller.profile?.email || "An admin";
  const result = { email: current.email || null, phone: current.phone || null, owner: null };

  if (wantsEmail) {
    const email = lower(request.data.email);
    if (!EMAIL_REGEX.test(email)) throw new HttpsError("invalid-argument", "That email address doesn't look valid.");
    if (email === current.email) throw new HttpsError("invalid-argument", "That is already the main email.");
    const oldUid = sub.owner_uid || null;
    // The new address's person becomes the admin (an existing login, or a new one with a set-password email).
    const owner = await deps.provisionOwner(accountId, email, { callerProfile: caller.profile, agencyId: sub.agency_id || null });
    await db.collection("SubAccount").doc(accountId).set({ email, owner_email: email, updated_at: nowIso }, { merge: true });
    const demoted = await demoteOldOwner(accountId, oldUid, owner?.uid || null, nowIso);
    result.email = email;
    result.owner = { uid: owner?.uid || null, isNew: Boolean(owner?.isNew), previousOwnerKeptAsStaff: demoted };
    if (current.email) {
      await sendMail(accountId, current.email, noticeMail(sub, {
        heading: "The main email was changed",
        intro: `${who} changed the main email of ${subName(sub)}. The new address now owns the sub-account; you keep access as staff.`,
        rows: [["New main email", maskEmail(email)], ["Confirmed by", how.override ? "Agency override" : how.channel === "email" ? "Code to this address" : "Code to the main phone"]],
      }), "security_notice");
    }
    if (!owner?.isNew) {
      await sendMail(accountId, email, noticeMail(sub, {
        heading: "You are now the admin",
        intro: `${who} made this address the main email of ${subName(sub)}, so you are now its admin.`,
        rows: [["Sub-account", subName(sub)]],
      }), "security_notice");
    }
  } else {
    const phone = e164(request.data.phone, sub);
    if (!phone) throw new HttpsError("invalid-argument", "That phone number doesn't look valid. Include the country code.");
    if (current.phone && e164(current.phone, sub) === phone) throw new HttpsError("invalid-argument", "That is already the main phone.");
    await db.collection("SubAccount").doc(accountId).set({ phone, updated_at: nowIso }, { merge: true });
    result.phone = phone;
    if (current.email) {
      await sendMail(accountId, current.email, noticeMail(sub, {
        heading: "The main phone was changed",
        intro: `${who} changed the main phone of ${subName(sub)}.`,
        rows: [["New main phone", maskPhone(phone)], ["Confirmed by", how.override ? "Agency override" : how.channel === "email" ? "Code to the main email" : "Code to the previous phone"]],
      }), "security_notice");
    }
  }

  await writeAudit({
    agencyId: sub.agency_id || caller.profile?.agency_id || null, subAccountId: accountId, actor: caller,
    action: wantsEmail ? "subaccount.main_email_changed" : "subaccount.main_phone_changed",
    targetType: "sub_account", targetId: accountId,
    summary: wantsEmail
      ? `Changed the main email (owner) from ${current.email ? maskEmail(current.email) : "none"} to ${maskEmail(result.email)}${how.override ? " without a code (agency override)" : ""}`
      : `Changed the main phone from ${maskPhone(current.phone) || "none"} to ${maskPhone(result.phone)}${how.override ? " without a code (agency override)" : ""}`,
    metadata: { confirmed_by: how.override ? "override" : how.channel, ...(how.override ? { reason: how.reason } : {}) },
  }).catch((err) => console.warn("[subAccountContact] audit entry not written:", err?.message));

  return { ok: true, ...result };
}

const ACTIONS = { options, start, verify, complete };

const subAccountContact = onCall({ timeoutSeconds: 120 }, async (request) => {
  const fn = ACTIONS[String(request.data?.action || "")];
  if (!fn) throw new HttpsError("invalid-argument", "Unknown action.");
  return fn(request);
});

module.exports = { subAccountContact, deps, currentContact, demoteOldOwner };
