/**
 * Sign-in helpers that ran as Cloud Functions, now on the VPS (ports of functions/src/otp.js, passwordReset.js,
 * authEmail.js and auth.requestPasswordReset / revokeMySessions). Logins stay in Firebase Authentication. The VPS has
 * NO admin credential: it uses Firebase's public REST API with the web API key (src/auth/firebaseAuthRest.js:
 * password-reset / verify / change-email links e-mailed by Firebase) and its own state (auth_sessions for sign-out
 * everywhere). firebase-admin (src/auth/firebaseAdmin.js) is optional: only with a key do code sign-in (custom token)
 * and code-based reset work; without it those answer "unavailable" / reason "use_link".
 *
 *   authConfig()                                   public  { sms_enabled, email_code_enabled, needs_bootstrap }
 *   sendOtp({ phoneNumber?, countryCode?, email?, mode?, channel? })     public  texted / e-mailed sign-in code
 *   verifyOtp({ phoneNumber?, code, countryCode?, email?, mode?, channel?, firstName?, lastName?, displayName? })
 *                                                  public  -> { success, customToken, isNewUser, user }
 *   linkPhoneNumber({ phoneNumber, code, countryCode? })                 signed in: a proven phone on my login + profile
 *   passwordReset({ action: start | verify | complete | options, ... })  public (options / self: signed in)
 *   requestPasswordReset({ email })                public  the reset LINK, e-mailed by us
 *   authEmail({ action: verify_email | verify_email_code | change_email | security_notice })   signed in
 *   revokeMySessions()                             signed in: sign out everywhere
 *
 * Texted codes: Twilio Verify (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_VERIFY_SERVICE_SID on the VPS), or an
 * injected `platformSms(to, message)` sender (tests) with our own codes. E-mailed codes: our own codes (salted hash,
 * 10 minutes, 5 tries) in verification_codes. Public answers are the same whether or not an account exists.
 */
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { createRequire } from "node:module";
import { withTx } from "../db/tx.js";
import * as tenancy from "../repo/tenancy.js";
import { hit } from "../lib/rateLimit.js";
import { revokeNow } from "../auth/sessions.js";
import { fail, lowerTrim, nowIso, maskEmail, maskPhone, normalizePhoneNumber, usersByEmail, userByPhone, isPlatformAdmin, renderMail, EMAIL_RE, mutateUser, mutateAgency } from "./people.js";

const require = createRequire(import.meta.url);
const platformRules = require("./vendor/platform.cjs");

const CODE_TTL_MS = 10 * 60 * 1000;
const MAX_TRIES = 5;
const LOCK_MS = 15 * 60 * 1000;
const TOKEN_TTL_MS = 10 * 60 * 1000;
const MIN_PASSWORD = 8;
const MAX_PASSWORD = 128;
const E164 = /^\+[1-9]\d{6,14}$/;
const sha = (s) => createHash("sha256").update(String(s)).digest("hex");
const salted = (key, code) => sha(`${key}|${code}`);

export function createSignIn({ pool, mail = null, authAdmin = null, authRest = null, appUrl = "", now = () => Date.now(), env = process.env, fetch: doFetch = globalThis.fetch, platformSms = null, log = () => {} }) {
  const link = (path) => `${String(appUrl || "").replace(/\/+$/, "")}${path}`;
  const verify = {
    sid: String(env.TWILIO_ACCOUNT_SID || "").trim(), token: String(env.TWILIO_AUTH_TOKEN || "").trim(), service: String(env.TWILIO_VERIFY_SERVICE_SID || "").trim(),
  };
  const twilioVerify = Boolean(verify.sid && verify.token && verify.service && doFetch);
  const smsReady = () => twilioVerify || typeof platformSms === "function";
  const mailReady = () => typeof mail === "function";
  const needAdmin = () => {
    if (!authAdmin?.enabled) throw fail("unavailable", "Sign-in with a code is not set up on this server yet. Use your password or Google.");
  };
  const hasAdmin = () => Boolean(authAdmin?.enabled);
  const bearerOf = (req) => (/^Bearer\s+(.+)$/i.exec(String(req?.headers?.authorization || "")) || [])[1] || null;
  const restFail = (err) => {
    if (err?.code && typeof err.code === "string") throw fail(err.code === "not-found" ? "failed-precondition" : err.code, err.message);
    throw err;
  };
  const ipOf = (req) => String(req?.ip || req?.headers?.["x-forwarded-for"] || "").split(",")[0].trim() || "unknown";

  async function limitOrFail(bucket, key, max, message) {
    const r = await hit(pool, bucket, sha(key).slice(0, 40), max, { now: now() });
    if (!r.ok) throw fail("resource-exhausted", message || `Too many attempts. Try again in ${r.retryAfter} seconds.`);
  }

  async function sendMail(to, spec, category = "security") {
    if (!mailReady() || !to) return { sent: false, error: "Email is not set up on this server." };
    const m = renderMail(spec);
    try {
      await mail({ accountId: null, to, subject: m.subject, html: m.html, text: m.text, category });
      return { sent: true };
    } catch (err) {
      return { sent: false, error: err?.message || "The email could not be sent." };
    }
  }

  const patchProfile = (uid, patch) => withTx(pool, { type: "user", id: uid, source: "web" }, (db) => mutateUser(db, uid, (u) => (u ? { ...u, ...patch } : null)));

  /* ---- codes (verification_codes) ------------------------------------------------------------------------ */

  async function issueCode(key, purpose, data = {}) {
    const code = String(randomInt(0, 1000000)).padStart(6, "0");
    await pool.query(
      `INSERT INTO verification_codes (key, purpose, code_hash, data, tries, locked_until, expires_at) VALUES ($1, $2, $3, $4, 0, NULL, $5)
       ON CONFLICT (key) DO UPDATE SET code_hash = EXCLUDED.code_hash, data = EXCLUDED.data, tries = 0, expires_at = EXCLUDED.expires_at,
         locked_until = CASE WHEN verification_codes.locked_until > now() THEN verification_codes.locked_until ELSE NULL END`,
      [key, purpose, salted(key, code), JSON.stringify(data), new Date(now() + CODE_TTL_MS)],
    );
    return code;
  }
  /** -> data | null (wrong / expired); throws when locked. One use. */
  // The row is locked (FOR UPDATE) for the whole check: without it, guesses sent in parallel all read the same `tries`
  // and the MAX_TRIES lock never closes (a 6-digit code brute-forced in bursts), and one right code could be used twice.
  async function redeemCode(key, code) {
    return withTx(pool, null, async (db) => {
      const { rows } = await db.query("SELECT code_hash, data, tries, locked_until, expires_at FROM verification_codes WHERE key = $1 FOR UPDATE", [key]);
      const r = rows[0];
      if (!r) return null;
      if (r.locked_until && new Date(r.locked_until).getTime() > now()) throw fail("resource-exhausted", `Too many wrong codes. Please try again in ${Math.ceil((new Date(r.locked_until).getTime() - now()) / 60000)} minute(s).`);
      if (new Date(r.expires_at).getTime() < now()) return null;
      const a = Buffer.from(r.code_hash, "hex");
      const b = Buffer.from(salted(key, String(code)), "hex");
      if (a.length === b.length && timingSafeEqual(a, b)) {
        await db.query("DELETE FROM verification_codes WHERE key = $1", [key]);
        return r.data || {};
      }
      const tries = r.tries + 1;
      await db.query("UPDATE verification_codes SET tries = $2, locked_until = $3 WHERE key = $1", [key, tries, tries >= MAX_TRIES ? new Date(now() + LOCK_MS) : null]);
      return null;
    });
  }

  /* ---- texted codes ---------------------------------------------------------------------------------------- */

  async function twilio(path, form) {
    const res = await doFetch(`https://verify.twilio.com/v2/Services/${encodeURIComponent(verify.service)}/${path}`, {
      method: "POST",
      headers: { authorization: `Basic ${Buffer.from(`${verify.sid}:${verify.token}`).toString("base64")}`, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw fail(res.status === 429 ? "resource-exhausted" : "unavailable", body?.message ? `The text message service refused: ${body.message}` : "The text message service could not be reached.");
    return body;
  }
  async function deliverSmsCode(phone) {
    if (twilioVerify) return twilio("Verifications", { To: phone, Channel: "sms" });
    if (typeof platformSms !== "function") throw fail("unavailable", "Text message codes are not set up on this platform. Use your email instead.", { reason: "sms_unavailable" });
    const code = await issueCode(`otp_sms|${phone}`, "otp_sms");
    await platformSms(phone, `Your verification code is: ${code}`);
    return { status: "pending" };
  }
  async function checkSmsCode(phone, code) {
    const lockKey = `otp_sms_lock|${phone}`;
    const { rows } = await pool.query("SELECT locked_until FROM verification_codes WHERE key = $1", [lockKey]);
    if (rows[0]?.locked_until && new Date(rows[0].locked_until).getTime() > now()) throw fail("resource-exhausted", "Too many wrong codes. Please try again in 15 minute(s).");
    let ok = false;
    if (twilioVerify) {
      const r = await twilio("VerificationCheck", { To: phone, Code: code }).catch((err) => { if (err?.code === "resource-exhausted") throw err; return null; });
      ok = r?.status === "approved";
    } else {
      ok = Boolean(await redeemCode(`otp_sms|${phone}`, code));
    }
    if (!ok) {
      await pool.query(
        `INSERT INTO verification_codes (key, purpose, code_hash, tries, expires_at) VALUES ($1, 'otp_lock', '', 1, $2)
         ON CONFLICT (key) DO UPDATE SET tries = verification_codes.tries + 1,
           locked_until = CASE WHEN verification_codes.tries + 1 >= ${MAX_TRIES} THEN $3::timestamptz ELSE NULL END, expires_at = EXCLUDED.expires_at`,
        [lockKey, new Date(now() + LOCK_MS), new Date(now() + LOCK_MS)],
      );
      throw fail("invalid-argument", "Invalid verification code. Please check and try again.");
    }
    await pool.query("DELETE FROM verification_codes WHERE key = $1", [lockKey]);
  }
  const phoneOf = (raw, cc) => {
    const p = normalizePhoneNumber(String(raw || "").trim(), cc || "91");
    return p && E164.test(p) ? p : null;
  };

  /* ---- authConfig ------------------------------------------------------------------------------------------ */

  async function authConfig() {
    const [lock, admins] = await Promise.all([
      tenancy.getPlatformSetting(pool, "bootstrap").catch(() => null),
      pool.query("SELECT 1 FROM users WHERE status = 'active' AND role = 'platform_admin' LIMIT 1").then((r) => r.rows.length).catch(() => 1),
    ]);
    // Signing in with a code needs a custom token (admin credential): without one, only password / Google / links.
    return { sms_enabled: smsReady() && hasAdmin(), email_code_enabled: mailReady() && hasAdmin(), needs_bootstrap: !lock && !admins, password_reset: hasAdmin() ? "code" : "link" };
  }

  /* ---- sessions -------------------------------------------------------------------------------------------- */

  async function platformGate() {
    const config = platformRules.normalizeConfig(await tenancy.getPlatformSetting(pool, "platform_config"));
    return (opts) => {
      const d = platformRules.platformAccessDecision(config, opts);
      if (!d.allowed) throw fail(d.code, d.message);
    };
  }
  async function openSession(login, { isNewUser = false, phone = null } = {}) {
    const profile = (await tenancy.getUserDoc(pool, login.uid)) || {};
    (await platformGate())({ profile: Object.keys(profile).length ? profile : null, ...(isNewUser ? { creatingAgency: true } : {}) });
    if (login.multiFactor) {
      throw fail("failed-precondition", "Two-step verification is on for this account. Sign in with your password and the code from your authenticator app.", { reason: "two_factor_required" });
    }
    if (login.disabled) throw fail("permission-denied", "This login is disabled. Ask your administrator.");
    const customToken = await authAdmin.customToken(login.uid, {});
    return {
      success: true, customToken, uid: login.uid, isNewUser,
      user: { uid: login.uid, phone_number: phone || profile.phone_number || null, email: profile.email || login.email || null,
        display_name: profile.display_name || phone || profile.email || null, role: profile.role || "agency_owner", agency_id: profile.agency_id || null, status: profile.status || "active" },
    };
  }

  /* ---- sendOtp / verifyOtp --------------------------------------------------------------------------------- */

  async function sendOtp(req, data = {}) {
    const ip = ipOf(req);
    if (data.channel === "email") return sendEmailCode(req, data);
    const cleanEmail = data.email ? lowerTrim(data.email) : null;
    let phone = data.phoneNumber ? phoneOf(data.phoneNumber, data.countryCode) : null;
    if (data.phoneNumber && !phone) throw fail("invalid-argument", "Invalid phone number format. Please provide a valid number.");
    if (!phone && !cleanEmail) throw fail("invalid-argument", "Please provide your phone number or registered email address.");
    await limitOrFail("otp_send_ip", ip, 15, "Too many codes asked for from this network. Try again in a few minutes.");
    if (!phone) {
      // Only an e-mail typed: text the number on file for it, never saying whether there is one.
      const u = (await usersByEmail(pool, cleanEmail))[0];
      const onFile = u ? phoneOf(u.phone_verified || u.phone_number || u.phone, data.countryCode) : null;
      if (onFile && smsReady()) {
        await limitOrFail("otp_send", onFile, 4, "Too many codes asked for. Try again in a few minutes.");
        await deliverSmsCode(onFile).catch((err) => log(`[signIn] code not texted: ${err?.message}`));
      }
      return { success: true, status: "pending", message: "If the account has a phone number, a code has been sent to it.", phoneNumber: null, phoneHint: onFile ? maskPhone(onFile) : null };
    }
    if (cleanEmail) {
      for (const u of await usersByEmail(pool, cleanEmail)) {
        const p = phoneOf(u.phone_number || u.phone, data.countryCode);
        if (p && p !== phone) throw fail("permission-denied", "This email is already registered to a different phone number.");
      }
    }
    await limitOrFail("otp_send", phone, 4, "Too many codes asked for. Try again in a few minutes.");
    const v = await deliverSmsCode(phone);
    return { success: true, status: v?.status || "pending", message: "If the phone number is valid, an OTP has been sent via SMS.", phoneNumber: phone, phoneHint: null };
  }

  async function verifyOtp(req, data = {}) {
    if (data.channel === "email") return verifyEmailCode(req, data);
    needAdmin();
    const code = String(data.code || "").replace(/\D/g, "");
    if (code.length !== 6) throw fail("invalid-argument", "A 6-digit verification code is required.");
    const cleanEmail = data.email ? lowerTrim(data.email) : null;
    let phone = data.phoneNumber ? phoneOf(data.phoneNumber, data.countryCode) : null;
    if (!phone && cleanEmail) {
      const u = (await usersByEmail(pool, cleanEmail))[0];
      phone = u ? phoneOf(u.phone_verified || u.phone_number || u.phone, data.countryCode) : null;
    }
    if (!phone) throw fail("invalid-argument", "Invalid verification code. Please check and try again.");
    await limitOrFail("otp_verify_ip", ipOf(req), 60);
    await checkSmsCode(phone, code);
    let login = await authAdmin.getUserByPhone(phone);
    if (!login) {
      const profile = await userByPhone(pool, phone);
      if (profile && !String(profile.id).startsWith("pending_")) login = await authAdmin.getUser(profile.id);
    }
    let isNewUser = false;
    if (!login) {
      if (data.mode === "login") throw fail("not-found", "No account uses this phone number yet. Sign up first.", { reason: "no_account" });
      const displayName = data.displayName || data.fullName || [data.firstName, data.lastName].filter(Boolean).join(" ").trim() || null;
      const free = cleanEmail && EMAIL_RE.test(cleanEmail) && !(await authAdmin.getUserByEmail(cleanEmail));
      login = await authAdmin.createUser({ phoneNumber: phone, ...(free ? { email: cleanEmail } : {}), ...(displayName ? { displayName } : {}) });
      isNewUser = true;
    }
    const out = await openSession(login, { isNewUser, phone });
    // The proven number (passwordReset texts only to a number proven like this).
    await patchProfile(login.uid, { phone_verified: phone }).catch(() => null);
    return out;
  }

  async function sendEmailCode(req, data = {}) {
    const email = lowerTrim(data.email);
    if (!EMAIL_RE.test(email)) throw fail("invalid-argument", "Enter a valid email address.");
    await limitOrFail("email_code_ip", ipOf(req), 30, "Too many codes asked for from this network. Try again in a few minutes.");
    await limitOrFail("email_code", email, 4, "Too many codes asked for. Try again in a few minutes.");
    if (!mailReady()) throw fail("failed-precondition", "Codes can't be emailed right now. Use your password instead.", { reason: "use_password" });
    const login = authAdmin?.enabled ? await authAdmin.getUserByEmail(email).catch(() => null) : null;
    if ((login && !login.disabled) || data.mode === "signup") {
      const code = await issueCode(`email_login|${email}`, "email_login", { mode: data.mode === "signup" ? "signup" : "login" });
      await sendMail(email, { subject: "Your sign-in code", heading: "Your sign-in code", intro: `Enter this code to sign in. It works once and expires in ${CODE_TTL_MS / 60000} minutes.`, code,
        footer: "If you did not ask for this, ignore this email." });
    }
    return { success: true, status: "pending", channel: "email", message: "If there is an account for this address, a code has been emailed to it." };
  }

  async function verifyEmailCode(req, data = {}) {
    needAdmin();
    const email = lowerTrim(data.email);
    const code = String(data.code || "").replace(/\D/g, "");
    if (!EMAIL_RE.test(email) || code.length !== 6) throw fail("invalid-argument", "That code is not right or has expired. Check the newest email, or ask for a new code.");
    await limitOrFail("email_code_try_ip", ipOf(req), 60);
    const d = await redeemCode(`email_login|${email}`, code);
    if (!d) throw fail("invalid-argument", "That code is not right or has expired. Check the newest email, or ask for a new code.");
    let login = await authAdmin.getUserByEmail(email);
    let isNewUser = false;
    if (!login) {
      if (d.mode !== "signup") throw fail("invalid-argument", "That code is not right or has expired. Check the newest email, or ask for a new code.");
      login = await authAdmin.createUser({ email, emailVerified: true });
      isNewUser = true;
    } else if (!login.emailVerified) {
      await authAdmin.setEmailVerified(login.uid, true); // getting the code proved the address
    }
    return openSession(login, { isNewUser });
  }

  async function linkPhoneNumber(req, data = {}) {
    if (!req?.uid) throw fail("unauthenticated", "Authentication required to link phone number.");
    const profile = await tenancy.getUserDoc(pool, req.uid);
    if (!profile) throw fail("failed-precondition", "Finish setting up your account before adding a phone number.");
    const phone = phoneOf(data.phoneNumber, data.countryCode);
    if (!phone) throw fail("invalid-argument", "Invalid phone number format.");
    const code = String(data.code || "").replace(/\D/g, "");
    if (code.length !== 6) throw fail("invalid-argument", "A 6-digit verification code is required.");
    await checkSmsCode(phone, code);
    const owner = await userByPhone(pool, phone);
    if (owner && owner.id !== req.uid) throw fail("already-exists", "This phone number is already linked to another account. Please use a different phone number.");
    if (authAdmin?.enabled) {
      try {
        const login = await authAdmin.getUser(req.uid);
        if (login && login.phoneNumber !== phone) await authAdmin.updateUser(req.uid, { phoneNumber: phone });
      } catch (err) {
        if (/phone-number-already-exists/.test(String(err?.errorInfo?.code || err?.code || ""))) throw fail("already-exists", "This phone number is already linked to another account. Please use a different phone number.");
        throw fail("unavailable", "We couldn't save your phone number right now. Please try again in a minute.");
      }
    }
    const t = nowIso(now());
    await withTx(pool, { type: "user", id: req.uid, source: "web" }, async (db) => {
      await mutateUser(db, req.uid, (u) => (u ? { ...u, phone_number: phone, phone, phone_verified: phone, updated_at: t } : null));
      if (profile.agency_id && profile.role === "agency_owner") {
        await mutateAgency(db, profile.agency_id, (a) => (a ? { ...a, owner_phone: phone, updated_at: t } : null));
      }
    });
    return { success: true, phoneNumber: phone, message: "Phone number verified and linked successfully." };
  }

  /* ---- passwordReset (codes) + requestPasswordReset (link) ---------------------------------------------------- */

  const parseChannel = (raw) => {
    const c = String(raw || "");
    if (!["email", "sms"].includes(c)) throw fail("invalid-argument", "Choose email or text message.");
    return c;
  };
  /** The login (+ profile) a reset is about, and where its codes may go. -> { login, profile, email, phone } | null */
  async function findAccount(req, data) {
    if (data.self) {
      if (!req?.uid) throw fail("unauthenticated", "You must be signed in.");
      const login = await authAdmin.getUser(req.uid);
      return login ? { login, profile: (await tenancy.getUserDoc(pool, req.uid)) || {}, typed: null } : null;
    }
    const raw = String(data.identifier ?? "").trim();
    if (!raw) throw fail("invalid-argument", "Enter your email address or phone number.");
    if (raw.includes("@")) {
      const email = lowerTrim(raw);
      if (!EMAIL_RE.test(email)) throw fail("invalid-argument", "Enter a valid email address.");
      const login = await authAdmin.getUserByEmail(email);
      return login ? { login, profile: (await tenancy.getUserDoc(pool, login.uid)) || {}, typed: { kind: "email", value: email } } : null;
    }
    const phone = phoneOf(raw, data.countryCode);
    if (!phone) throw fail("invalid-argument", "Enter a valid phone number.");
    let login = await authAdmin.getUserByPhone(phone);
    if (!login) {
      const p = await userByPhone(pool, phone);
      if (p && phoneOf(p.phone_verified, data.countryCode) === phone) login = await authAdmin.getUser(p.id);
    }
    return login ? { login, profile: (await tenancy.getUserDoc(pool, login.uid)) || {}, typed: { kind: "phone", value: phone } } : null;
  }
  const destination = (acc, channel) => {
    if (!acc || acc.login.disabled) return null;
    if (channel === "email") {
      const email = lowerTrim(acc.login.email);
      if (!email) return null;
      // A typed phone number sends e-mailed codes only to a confirmed address.
      if (acc.typed?.kind === "phone" && !acc.login.emailVerified) return null;
      return email;
    }
    return acc.login.phoneNumber || phoneOf(acc.profile?.phone_verified) || null;
  };

  async function passwordReset(req, data = {}) {
    const action = String(data.action || "");
    if (!hasAdmin()) return passwordResetByLink(req, data, action);
    const ip = ipOf(req);
    if (action === "options") {
      if (!req?.uid) throw fail("unauthenticated", "You must be signed in.");
      const acc = await findAccount(req, { self: true });
      if (!acc) throw fail("failed-precondition", "Finish setting up your account first.");
      const email = destination(acc, "email");
      const phone = destination(acc, "sms");
      return { ok: true, email: email && mailReady() ? maskEmail(email) : null, sms: phone && smsReady() ? maskPhone(phone) : null };
    }
    if (action === "start") {
      const channel = parseChannel(data.channel);
      await limitOrFail("pw_code_ip", ip, 15, "Too many codes asked for from this network. Try again in a few minutes.");
      const acc = await findAccount(req, data);
      const to = destination(acc, channel);
      await limitOrFail("pw_code", `${data.self ? req.uid : String(data.identifier || "").toLowerCase()}|${channel}`, 4, "Too many codes asked for. Try again in a few minutes.");
      if (to) {
        if (channel === "email") {
          if (!mailReady()) throw fail("failed-precondition", "Codes can't be emailed right now. Use the reset link instead.", { reason: "use_link" });
          const code = await issueCode(`pw_reset|${acc.login.uid}|email`, "pw_reset", { uid: acc.login.uid });
          await sendMail(to, { subject: "Your password reset code", heading: "Reset your password", intro: `Enter this code to choose a new password. It works once and expires in ${CODE_TTL_MS / 60000} minutes.`, code,
            footer: "If you did not ask for this, ignore this email. Your password stays the same." });
        } else {
          if (!smsReady()) throw fail("failed-precondition", "Codes can't be texted right now. Use email instead.", { reason: "sms_unavailable" });
          await deliverSmsCode(to);
        }
      }
      return { ok: true, channel, sentTo: data.self && to ? (channel === "email" ? maskEmail(to) : maskPhone(to)) : null, expiresInSeconds: CODE_TTL_MS / 1000 };
    }
    if (action === "verify") {
      const channel = parseChannel(data.channel);
      const code = String(data.code || "").replace(/\D/g, "");
      const wrong = () => fail("invalid-argument", "That code is not right or has expired. Check the newest message, or ask for a new code.");
      if (code.length !== 6) throw wrong();
      await limitOrFail("pw_try_ip", ip, 60);
      const acc = await findAccount(req, data);
      const to = destination(acc, channel);
      if (!to) throw wrong();
      if (channel === "email") {
        if (!(await redeemCode(`pw_reset|${acc.login.uid}|email`, code))) throw wrong();
      } else {
        await checkSmsCode(to, code).catch((err) => { throw err?.code === "resource-exhausted" ? err : wrong(); });
      }
      const resetToken = randomBytes(32).toString("base64url");
      await pool.query("INSERT INTO verification_codes (key, purpose, code_hash, data, expires_at) VALUES ($1, 'pw_reset_token', $2, $3, $4)",
        [`pw_reset_token|${sha(resetToken)}`, sha(resetToken), JSON.stringify({ uid: acc.login.uid, channel }), new Date(now() + TOKEN_TTL_MS)]);
      return { ok: true, resetToken, expiresInSeconds: TOKEN_TTL_MS / 1000 };
    }
    if (action === "complete") {
      const token = String(data.resetToken || "");
      const password = String(data.newPassword || "");
      if (password.length < MIN_PASSWORD || password.length > MAX_PASSWORD) throw fail("invalid-argument", `Use ${MIN_PASSWORD} to ${MAX_PASSWORD} characters for the new password.`);
      const { rows } = await pool.query("DELETE FROM verification_codes WHERE key = $1 RETURNING data, expires_at", [`pw_reset_token|${sha(token)}`]);
      const ticket = rows[0] && new Date(rows[0].expires_at).getTime() > now() ? rows[0].data : null;
      if (!ticket?.uid) throw fail("failed-precondition", "This reset has expired. Start again.", { reason: "expired" });
      const updated = await authAdmin.updateUser(ticket.uid, { password, ...(ticket.channel === "email" ? { emailVerified: true } : {}) });
      await authAdmin.revokeTokens(ticket.uid);
      const email = lowerTrim(updated?.email);
      const notice = email ? (await sendMail(email, { subject: "Your password was changed", heading: "Your password was changed",
        intro: "The password of your login was just changed, and every other session was signed out.", footer: "If this was not you, reset your password now and tell your administrator." })).sent : false;
      let customToken = null;
      let reason = null;
      try { customToken = (await openSession(updated || { uid: ticket.uid })).customToken; } catch (err) { reason = err?.details?.reason || "sign_in_required"; }
      return { ok: true, customToken, reason, notice: { email: notice, sms: false } };
    }
    throw fail("invalid-argument", "Unknown action.");
  }

  /**
   * Without an admin credential a password can only be reset through Firebase's own e-mailed link
   * (accounts:sendOobCode PASSWORD_RESET with the web API key): "start" by e-mail sends it, codes are not offered.
   */
  async function passwordResetByLink(req, data, action) {
    if (action === "options") {
      if (!req?.uid) throw fail("unauthenticated", "You must be signed in.");
      const email = lowerTrim(req.token?.email || (await tenancy.getUserDoc(pool, req.uid))?.email);
      return { ok: true, email: email ? maskEmail(email) : null, sms: null, link_only: true };
    }
    if (action === "start") {
      const channel = parseChannel(data.channel);
      if (channel !== "email") throw fail("failed-precondition", "Codes by text message are not available. Use your email address instead.", { reason: "use_link" });
      await limitOrFail("pw_code_ip", ipOf(req), 15, "Too many requests from this network. Try again in a few minutes.");
      const email = data.self ? lowerTrim(req?.token?.email) : lowerTrim(data.identifier);
      if (data.self && !req?.uid) throw fail("unauthenticated", "You must be signed in.");
      if (!EMAIL_RE.test(email)) throw fail("invalid-argument", "Enter your email address.");
      await limitOrFail("pw_reset", email, 4, "Too many reset links for this email address. Try again in a few minutes.");
      await sendResetLink(email);
      return { ok: true, channel: "email", link: true, sentTo: data.self ? maskEmail(email) : null };
    }
    throw fail("failed-precondition", "Use the link in the e-mail to choose a new password.", { reason: "use_link" });
  }

  /** Firebase e-mails its own reset link. Never says whether the address has a login. */
  async function sendResetLink(email) {
    if (!authRest?.enabled) throw fail("unavailable", "Password reset is not available right now. Try again later.");
    try {
      await authRest.sendPasswordReset(email, link("/login"));
    } catch (err) {
      if (err?.code === "resource-exhausted") throw fail("resource-exhausted", "Too many reset links. Try again later.");
      log(`[signIn] reset link for ${maskEmail(email)} not sent: ${err?.message || err}`);
      throw fail("unavailable", "The reset e-mail could not be sent right now. Try again in a minute.");
    }
    return true;
  }

  async function requestPasswordReset(req, data = {}) {
    const email = lowerTrim(data.email);
    if (email.length > 254 || !EMAIL_RE.test(email)) throw fail("invalid-argument", "Enter a valid email address.");
    await limitOrFail("pw_reset_ip", ipOf(req), 15, "Too many reset links asked for from this network. Try again in a few minutes.");
    await limitOrFail("pw_reset", email, 4, "Too many reset links for this email address. Try again in a few minutes.");
    if (!hasAdmin()) return { ok: true, sent: await sendResetLink(email) };
    let sent = mailReady();
    const login = await authAdmin.getUserByEmail(email).catch(() => null);
    if (login && !login.disabled) {
      const profile = (await tenancy.getUserDoc(pool, login.uid).catch(() => null)) || {};
      const agency = profile.agency_id ? await tenancy.getAgencyDoc(pool, profile.agency_id).catch(() => null) : null;
      const name = profile.display_name || profile.first_name || email.split("@")[0];
      try {
        const url = await authAdmin.passwordSetLink(email, link("/login"));
        sent = (await sendMail(email, { subject: `Reset your ${agency?.name || "account"} password`, heading: "Reset your password", greeting: `Hi ${name},`,
          intro: "Use the button below to choose a new password. The link works once and expires in an hour.", cta: { label: "Reset password", url },
          footer: "If you did not ask for this, ignore this email. Your password stays the same." })).sent;
      } catch (err) {
        log(`[signIn] reset link for ${maskEmail(email)} not made: ${err?.message || err}`);
        sent = false;
      }
    }
    return { ok: true, sent };
  }

  /* ---- authEmail + revokeMySessions ------------------------------------------------------------------------ */

  async function authEmail(req, data = {}) {
    if (!req?.uid) throw fail("unauthenticated", "You must be signed in.");
    if (!hasAdmin()) return authEmailByRest(req, data);
    const login = await authAdmin.getUser(req.uid);
    if (!login) throw fail("failed-precondition", "Finish setting up your account first.");
    const action = String(data.action || "");
    const email = lowerTrim(login.email);
    const continueUrl = typeof data.continueUrl === "string" && /^https?:\/\//.test(data.continueUrl) ? data.continueUrl : link("/login");
    if (action === "verify_email") {
      if (!email) throw fail("failed-precondition", "This login has no email address.");
      if (login.emailVerified) return { ok: true, sent: false, already_verified: true };
      await limitOrFail("verify_email", req.uid, 3, "A confirmation email was just sent. Wait a minute before asking again.");
      const url = await authAdmin.emailVerificationLink(email, continueUrl);
      const r = await sendMail(email, { subject: "Confirm your email address", heading: "Confirm your email address", intro: "Use the button below to confirm this address for your login.", cta: { label: "Confirm email", url } });
      return { ok: true, sent: r.sent };
    }
    if (action === "verify_email_code") {
      if (!email) throw fail("failed-precondition", "This login has no email address.");
      if (login.emailVerified) return { ok: true, sent: false, verified: true, already_verified: true };
      if (data.step === "check") {
        const code = String(data.code || "").replace(/\D/g, "");
        if (code.length !== 6 || !(await redeemCode(`verify_email|${req.uid}`, code))) throw fail("invalid-argument", "That code is not right or has expired. Check the newest email, or ask for a new code.");
        await authAdmin.setEmailVerified(req.uid, true);
        return { ok: true, verified: true };
      }
      if (!mailReady()) throw fail("failed-precondition", "Codes can't be emailed right now. Use the link instead.", { reason: "use_link" });
      await limitOrFail("verify_email", req.uid, 3, "A code was just sent. Wait a minute before asking again.");
      const code = await issueCode(`verify_email|${req.uid}`, "verify_email");
      const r = await sendMail(email, { subject: "Your confirmation code", heading: "Confirm your email address", intro: `Enter this code to confirm this address. It expires in ${CODE_TTL_MS / 60000} minutes.`, code });
      return { ok: true, sent: r.sent };
    }
    if (action === "change_email") {
      const next = lowerTrim(data.newEmail);
      if (!EMAIL_RE.test(next)) throw fail("invalid-argument", "Enter a valid email address.");
      if (!email) throw fail("failed-precondition", "This login has no email address to change.");
      if (await authAdmin.getUserByEmail(next)) throw fail("already-exists", "That email address is already used by another login.");
      await limitOrFail("change_email", req.uid, 3, "A link was just sent. Wait a minute before asking again.");
      const url = await authAdmin.changeEmailLink(email, next, continueUrl);
      const r = await sendMail(next, { subject: "Confirm your new email address", heading: "Confirm your new email address", intro: `Use the button below to make ${next} the sign-in address of your login.`, cta: { label: "Confirm new email", url } });
      if (r.sent) await patchProfile(req.uid, { pending_email: next }).catch(() => null);
      return { ok: true, sent: r.sent };
    }
    if (action === "security_notice") {
      if (!email) return { ok: true, sent: false };
      await limitOrFail("security_notice", req.uid, 5);
      const what = { password_changed: "Your password was changed.", email_changed: "The email address of your login was changed.", mfa_enabled: "Two-step verification was turned on.", mfa_disabled: "Two-step verification was turned off." }[String(data.event || "")] || "A security setting of your login was changed.";
      const r = await sendMail(email, { subject: "Security notice", heading: "Security notice", intro: what, footer: "If this was not you, reset your password now and tell your administrator." });
      return { ok: true, sent: r.sent };
    }
    throw fail("invalid-argument", "Unknown action.");
  }

  /**
   * The person's own login, without an admin credential: Firebase e-mails the links itself, asked for with the
   * person's OWN ID token (accounts:sendOobCode VERIFY_EMAIL / VERIFY_AND_CHANGE_EMAIL); "verified" is the token's
   * email_verified claim. E-mailed codes cannot mark an address verified here (reason "use_link").
   */
  async function authEmailByRest(req, data = {}) {
    const action = String(data.action || "");
    const email = lowerTrim(req.token?.email);
    const idToken = bearerOf(req);
    const continueUrl = typeof data.continueUrl === "string" && /^https?:\/\//.test(data.continueUrl) ? data.continueUrl : link("/login");
    if (!authRest?.enabled && action !== "security_notice") throw fail("unavailable", "This is not available right now. Try again later.");
    if (action === "verify_email") {
      if (!email) throw fail("failed-precondition", "This login has no email address.");
      if (req.token?.email_verified === true) return { ok: true, sent: false, already_verified: true };
      await limitOrFail("verify_email", req.uid, 3, "A confirmation email was just sent. Wait a minute before asking again.");
      await authRest.sendVerifyEmail(idToken, continueUrl).catch(restFail);
      return { ok: true, sent: true };
    }
    if (action === "verify_email_code") {
      if (req.token?.email_verified === true) return { ok: true, sent: false, verified: true, already_verified: true };
      throw fail("failed-precondition", "Confirm your address with the link we e-mail you.", { reason: "use_link" });
    }
    if (action === "change_email") {
      const next = lowerTrim(data.newEmail);
      if (!EMAIL_RE.test(next)) throw fail("invalid-argument", "Enter a valid email address.");
      if (!email) throw fail("failed-precondition", "This login has no email address to change.");
      await limitOrFail("change_email", req.uid, 3, "A link was just sent. Wait a minute before asking again.");
      await authRest.sendChangeEmail(idToken, next, continueUrl).catch(restFail);
      await patchProfile(req.uid, { pending_email: next }).catch(() => null);
      return { ok: true, sent: true };
    }
    if (action === "security_notice") {
      if (!email) return { ok: true, sent: false };
      await limitOrFail("security_notice", req.uid, 5);
      const what = { password_changed: "Your password was changed.", email_changed: "The email address of your login was changed.", mfa_enabled: "Two-step verification was turned on.", mfa_disabled: "Two-step verification was turned off." }[String(data.event || "")] || "A security setting of your login was changed.";
      const r = await sendMail(email, { subject: "Security notice", heading: "Security notice", intro: what, footer: "If this was not you, reset your password now and tell your administrator." });
      return { ok: true, sent: r.sent };
    }
    throw fail("invalid-argument", "Unknown action.");
  }

  /** Sign out everywhere: tokens signed in before now are refused by the VPS (auth_sessions); no admin needed. */
  async function revokeMySessions(req) {
    if (!req?.uid) throw fail("unauthenticated", "You must be signed in.");
    await revokeNow(pool, req.uid, now());
    if (hasAdmin()) await authAdmin.revokeTokens(req.uid).catch(() => null);
    return { ok: true };
  }

  return { authConfig, sendOtp, verifyOtp, linkPhoneNumber, passwordReset, requestPasswordReset, authEmail, revokeMySessions, platformGate, _isPlatformAdmin: isPlatformAdmin };
}
