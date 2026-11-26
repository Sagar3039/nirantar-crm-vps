// Run with: cd functions && node --test test/password-reset-code.test.js
// "Forgot password?" / "Change password" with a one-time code by email or text (callable passwordReset), and the
// texted sign-in code for a typed email address (sendOtp / verifyOtp): what is stored, where codes may go, and what a
// stranger can learn or try.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { makeDb } = require("./helpers/memoryDb");

const stubMod = (rel, exp) => { const abs = require.resolve(path.join(__dirname, "..", rel)); require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exp }; };

// Placeholder Twilio settings: the client below is a fake, nothing reaches Twilio.
process.env.TWILIO_ACCOUNT_SID = "AC-test-placeholder";
process.env.TWILIO_AUTH_TOKEN = "test-placeholder";
process.env.TWILIO_VERIFY_SERVICE_SID = "VA-test-placeholder";
process.env.TWILIO_NOTICE_FROM = "+15550000000";

const db = makeDb();
const { store } = db;
const authUsers = new Map();
const passwords = new Map();
const revoked = [];
const tokens = [];
const notFound = () => Object.assign(new Error("not found"), { code: "auth/user-not-found" });
const adminAuth = {
  getUser: async (uid) => { if (!authUsers.has(uid)) throw notFound(); return authUsers.get(uid); },
  getUserByEmail: async (e) => { const u = [...authUsers.values()].find((x) => x.email === e); if (!u) throw notFound(); return u; },
  getUserByPhoneNumber: async (p) => { const u = [...authUsers.values()].find((x) => x.phoneNumber === p); if (!u) throw notFound(); return u; },
  createUser: async () => { throw new Error("a reset must never create an account"); },
  updateUser: async (uid, p) => {
    const { password, ...rest } = p;
    if (password !== undefined) passwords.set(uid, password);
    authUsers.set(uid, { ...authUsers.get(uid), ...rest });
    return authUsers.get(uid);
  },
  revokeRefreshTokens: async (uid) => { revoked.push(uid); },
  createCustomToken: async (uid, claims) => { tokens.push({ uid, claims }); return `token-for:${uid}`; },
};
stubMod("src/lib/admin", { admin: { auth: () => adminAuth }, db });
const sentEmails = [];
let platformSender = { provider: "ses", test_mode: false };
stubMod("src/email", {
  platformEmailSettings: async () => platformSender,
  sendEmailInternal: async (m) => { sentEmails.push(m); return { success: true }; },
});
stubMod("src/billing/hooks", { checkLimit: async () => {}, requireModule: async () => {}, onUsageEvent: async () => {} });

// Twilio: Verify sends and checks codes (approved when the code is GOOD_SMS_CODE); messages are plain texts.
const GOOD_SMS_CODE = "424242";
const verifySent = [];
const verifyChecks = [];
const texts = [];
const fakeTwilio = () => ({
  verify: { v2: { services: () => ({
    fetch: async () => ({ friendlyName: "Nirantar CRM" }),
    update: async () => ({}),
    verifications: { create: async (p) => { verifySent.push(p.to); return { status: "pending" }; } },
    verificationChecks: { create: async (p) => { verifyChecks.push(p); return { status: p.code === GOOD_SMS_CODE ? "approved" : "pending" }; } },
  }) } },
  messages: { create: async (m) => { texts.push(m); return { sid: "SM1" }; } },
});
const twilioPath = require.resolve("twilio", { paths: [path.join(__dirname, "..", "src")] });
require.cache[twilioPath] = { id: twilioPath, filename: twilioPath, loaded: true, exports: fakeTwilio };

const credentialMail = require("../src/lib/credentialMail");
credentialMail.deps.wait = async () => {};
const { passwordReset } = require("../src/passwordReset");
const otp = require("../src/otp");
const { _resetPlatformConfigCache } = require("../src/agency/platform");

const realNow = Date.now;
let clock = realNow();
Date.now = () => clock;
test.after(() => { Date.now = realNow; });

const MIN = 60000;
const EMAIL = "pat@corp.com";
const PHONE = "+919876543210";
const NEW_PASSWORD = "unit-test-only-9xQ";
const rawRequest = (ip) => ({ headers: { "x-forwarded-for": `9.9.9.9, ${ip}` } });
const call = (action, data = {}, { ip = "1.1.1.1", auth = null } = {}) => passwordReset.run({ data: { action, ...data }, rawRequest: rawRequest(ip), ...(auth ? { auth } : {}) });
const start = (identifier, channel, opts) => call("start", { identifier, channel }, opts);
const verify = (identifier, channel, code, opts) => call("verify", { identifier, channel, code }, opts);
const complete = (resetToken, newPassword = NEW_PASSWORD, opts) => call("complete", { resetToken, newPassword }, opts);
const resetCodes = () => sentEmails.filter((m) => m.category === "password_reset_code");
const lastCode = () => resetCodes().at(-1).text.match(/^(\d{6})$/m)[1];
const otherThan = (code) => (code === "000000" ? "000001" : "000000");
const rows = (c) => [...store].filter(([k]) => k.startsWith(`${c}/`)).map(([, v]) => v);
const addLogin = (uid, login = {}, profile = {}) => {
  authUsers.set(uid, { uid, email: EMAIL, emailVerified: true, providerData: [{ providerId: "password" }], metadata: { lastSignInTime: "2026-01-01" }, ...login });
  store.set(`Users/${uid}`, { email: login.email === undefined ? EMAIL : login.email, role: "staff", agency_id: "agA", status: "active", display_name: "Pat", ...profile });
};

test.beforeEach(() => {
  store.clear(); authUsers.clear(); passwords.clear();
  for (const list of [sentEmails, revoked, tokens, verifySent, verifyChecks, texts]) list.length = 0;
  platformSender = { provider: "ses", test_mode: false };
  clock += 24 * 60 * MIN; // a fresh day: no limit carries over
  _resetPlatformConfigCache();
  store.set("Agency/agA", { name: "Agency A" });
});

test("email: the code goes to the typed address through the platform sender; only a salted hash is kept", async () => {
  addLogin("u1");
  const res = await start(" Pat@Corp.com ", "email");
  assert.equal(res.ok, true);
  assert.equal(res.sentTo, EMAIL, "the address they typed, nothing more");
  const [mail] = resetCodes();
  assert.equal(mail.to, EMAIL);
  assert.equal(mail.platformSender, true);
  assert.equal(mail.disableTracking, true);
  assert.equal(mail.senderName, "Agency A");
  const code = lastCode();
  assert.ok(!mail.subject.includes(code));
  assert.ok(!JSON.stringify(res).includes(code));
  assert.ok(!JSON.stringify([...store]).includes(code), "the code is never stored");
  const docs = rows("LoginCode");
  assert.equal(docs.length, 1);
  assert.match(docs[0].hash, /^[0-9a-f]{64}$/);
  assert.equal(docs[0].expires_ms - clock, 10 * MIN);
  assert.ok([...store.keys()].every((k) => !k.includes("@")), "no address in any document id");
});

test("the right code gives a one-use reset; completing sets the password, ends every session and tells the account", async () => {
  addLogin("u1", { emailVerified: false }, { must_change_password: true });
  await start(EMAIL, "email");
  const ticket = await verify(EMAIL, "email", lastCode());
  assert.match(ticket.resetToken, /^[A-Za-z0-9_-]{43}$/);
  assert.ok(!JSON.stringify([...store]).includes(ticket.resetToken), "only the token's hash is stored");
  const res = await complete(ticket.resetToken);
  assert.equal(passwords.get("u1"), NEW_PASSWORD);
  assert.deepEqual(revoked, ["u1"]);
  assert.equal(authUsers.get("u1").emailVerified, true, "the code proved the address");
  assert.equal(store.get("Users/u1").must_change_password, false);
  assert.equal(res.customToken, "token-for:u1", "this browser is signed in again");
  assert.deepEqual(tokens, [{ uid: "u1", claims: {} }]);
  const notice = sentEmails.find((m) => m.category === "security_notice");
  assert.ok(notice && notice.to === EMAIL && /password was changed/i.test(notice.subject));
  assert.equal(res.notice.email, true);
  assert.equal(texts.length, 0, "an emailed reset is told by email");
  assert.ok(!JSON.stringify(rows("LoginCode")).includes("pw_reset_token"), "the token is used up");
  await assert.rejects(complete(ticket.resetToken), (err) => err.details?.reason === "reset_expired");
  assert.equal(revoked.length, 1);
});

test("a code works once and for 10 minutes; a reset token for 10 minutes", async () => {
  addLogin("u1");
  await start(EMAIL, "email");
  const code = lastCode();
  await verify(EMAIL, "email", code);
  await assert.rejects(verify(EMAIL, "email", code), /not right or has expired/);
  clock += MIN;
  await start(EMAIL, "email");
  const second = lastCode();
  clock += 10 * MIN;
  await assert.rejects(verify(EMAIL, "email", second), /not right or has expired/);
  clock += MIN;
  await start(EMAIL, "email");
  const { resetToken } = await verify(EMAIL, "email", lastCode());
  clock += 10 * MIN + 1;
  await assert.rejects(complete(resetToken), (err) => err.details?.reason === "reset_expired");
  assert.equal(passwords.size, 0);
});

test("an unknown address hears exactly what a real one hears, and its wrong codes count the same", async () => {
  addLogin("u1");
  const real = await start(EMAIL, "email");
  const ghost = await start("nobody@corp.com", "email");
  assert.deepEqual({ ...ghost, sentTo: null }, { ...real, sentTo: null });
  assert.equal(ghost.sentTo, "nobody@corp.com");
  assert.equal(resetCodes().length, 1, "nothing is sent to an address without an account");
  const errors = [];
  for (const who of [EMAIL, "nobody@corp.com"]) {
    const seen = [];
    for (let i = 0; i < 6; i++) {
      seen.push(await verify(who, "email", otherThan(lastCode())).then(() => "ok", (e) => `${e.code}: ${e.message}`));
    }
    errors.push(seen.map((m) => m.replace(/email address/, "X")));
  }
  assert.deepEqual(errors[0], errors[1]);
  assert.match(errors[0][5], /Too many requests/);
});

test("texts: a typed number gets a Twilio Verify code; the answer shows at most its last 2 digits", async () => {
  addLogin("u1", { phoneNumber: PHONE });
  const res = await start("98765 43210", "sms");
  assert.deepEqual(verifySent, [PHONE]);
  assert.equal(res.sentTo, "•••• ••10");
  assert.ok(!JSON.stringify(res).includes("3210"));
  const ghost = await start("+15550001111", "sms");
  assert.deepEqual(verifySent, [PHONE], "nothing is texted for a number without an account");
  assert.deepEqual({ ...ghost, sentTo: null }, { ...res, sentTo: null });
  await assert.rejects(verify(PHONE, "sms", "111111"), /not right or has expired/);
  const { resetToken } = await verify(PHONE, "sms", GOOD_SMS_CODE);
  const done = await complete(resetToken);
  assert.equal(passwords.get("u1"), NEW_PASSWORD);
  assert.equal(authUsers.get("u1").emailVerified, true, "unchanged by a texted code");
  assert.deepEqual(texts.map((t) => [t.to, t.from]), [[PHONE, "+15550000000"]], "a texted reset is told by text too");
  assert.match(texts[0].body, /password was just changed/);
  assert.equal(done.notice.sms, true);
});

test("texts never go to a number someone typed on a profile, only to one the login proved", async () => {
  addLogin("u1", {}, { phone_number: PHONE }); // set by an admin, never verified
  await start(EMAIL, "sms");
  await start(PHONE, "sms");
  assert.deepEqual(verifySent, []);
  await assert.rejects(verify(PHONE, "sms", GOOD_SMS_CODE), /not right or has expired/);
  assert.equal(verifyChecks.length, 0);

  store.set("Users/u1", { ...store.get("Users/u1"), phone_verified: PHONE }); // proven by a texted sign-in code
  clock += MIN;
  const res = await start(EMAIL, "sms");
  assert.deepEqual(verifySent, [PHONE]);
  assert.equal(res.sentTo, null, "typed an email: nothing about the number is shown");
});

test("a phone number typed: the code goes to the account's email only when that address is confirmed", async () => {
  addLogin("u1", { phoneNumber: PHONE, emailVerified: false, metadata: {} });
  const res = await start(PHONE, "email");
  assert.equal(res.sentTo, null);
  assert.equal(resetCodes().length, 0);
  authUsers.set("u1", { ...authUsers.get("u1"), emailVerified: true });
  clock += MIN;
  await start(PHONE, "email");
  assert.equal(resetCodes().at(-1).to, EMAIL);
  const { resetToken } = await verify(PHONE, "email", lastCode());
  assert.ok(resetToken);
});

test("logins without a team profile (member portal) and disabled logins get nothing", async () => {
  authUsers.set("member", { uid: "member", email: "m@corp.com", emailVerified: true, customClaims: { portal_login: true } });
  addLogin("off", { email: "off@corp.com", disabled: true });
  await start("m@corp.com", "email");
  await start("off@corp.com", "email");
  assert.equal(resetCodes().length, 0);
});

test("two-step verification: the password is reset, but signing in still needs the authenticator app", async () => {
  addLogin("u1", { multiFactor: { enrolledFactors: [{ uid: "f1", factorId: "totp" }] } });
  await start(EMAIL, "email");
  const { resetToken } = await verify(EMAIL, "email", lastCode());
  const res = await complete(resetToken);
  assert.equal(passwords.get("u1"), NEW_PASSWORD);
  assert.equal(res.customToken, null);
  assert.equal(res.reason, "two_factor_required");
  assert.equal(tokens.length, 0);
});

test("a too-short password is refused before the reset is used up", async () => {
  addLogin("u1");
  await start(EMAIL, "email");
  const { resetToken } = await verify(EMAIL, "email", lastCode());
  await assert.rejects(complete(resetToken, "short"), /at least 8 characters/);
  await complete(resetToken);
  assert.equal(passwords.get("u1"), NEW_PASSWORD);
});

test("limits: per address, per network, and a silent daily cap per account", async () => {
  addLogin("u1");
  await start(EMAIL, "email");
  await assert.rejects(start(EMAIL, "email"), /Please wait/);
  for (let i = 0; i < 15; i++) await start(`someone${i}@corp.com`, "email", { ip: "2.2.2.2" });
  await assert.rejects(start("one-more@corp.com", "email", { ip: "2.2.2.2" }), /Too many requests from this network/);

  // The account itself: at most 10 codes a day, whichever address or number asks; beyond that nothing is sent,
  // and the answer does not change.
  authUsers.set("u1", { ...authUsers.get("u1"), phoneNumber: PHONE, emailVerified: true });
  let sent = 0;
  for (let i = 0; i < 12; i++) {
    clock += 3 * MIN;
    const ip = `3.3.3.${i}`;
    await start(i % 2 ? EMAIL : PHONE, "email", { ip });
    sent = resetCodes().length;
  }
  assert.equal(sent, 10);
});

test("signed in: my own channels, masked, and a code to my own address changes my password", async () => {
  addLogin("u1", { phoneNumber: PHONE });
  const auth = { uid: "u1", token: {} };
  const opts = await call("options", {}, { auth });
  assert.deepEqual([opts.email, opts.sms], ["p**@corp.com", "•••• ••10"]);
  await assert.rejects(call("options", {}), /signed in/);
  const res = await call("start", { self: true, channel: "email" }, { auth });
  assert.equal(res.sentTo, "p**@corp.com");
  const { resetToken } = await call("verify", { self: true, channel: "email", code: lastCode() }, { auth });
  const done = await complete(resetToken);
  assert.equal(passwords.get("u1"), NEW_PASSWORD);
  assert.deepEqual(revoked, ["u1"], "other devices are signed out");
  assert.equal(done.customToken, "token-for:u1", "this one signs straight back in");
});

test("signed in without a verified phone: asking for a text says so", async () => {
  addLogin("u1");
  await assert.rejects(call("start", { self: true, channel: "sms" }, { auth: { uid: "u1", token: {} } }), (err) => err.details?.reason === "channel_missing");
});

test("email codes are not offered while AWS is in test mode; the link stays the way", async () => {
  addLogin("u1");
  platformSender = { provider: "ses", test_mode: true };
  await assert.rejects(start(EMAIL, "email"), (err) => err.details?.reason === "channel_unavailable");
  assert.equal(resetCodes().length, 0);
});

// The texted sign-in code for a typed email address used to answer "No account found with this email" and show the
// number's last 4 digits.
test("sendOtp with only an email: the same answer with or without an account, and no digits of the number", async () => {
  addLogin("u1", { phoneNumber: PHONE });
  const send = (email, ip = "4.4.4.4") => otp.sendOtp.run({ data: { email, mode: "login" }, rawRequest: rawRequest(ip) });
  const known = await send(EMAIL);
  const unknown = await send("nobody@corp.com");
  assert.deepEqual(unknown, known);
  assert.equal(known.phoneHint, null);
  assert.equal(known.phoneNumber, null);
  assert.ok(!JSON.stringify(known).includes("3210") && !JSON.stringify(known).includes("10\""));
  assert.doesNotMatch(known.message, /no account/i);
  assert.deepEqual(verifySent, [PHONE], "the real account still gets its code");
  await assert.rejects(
    otp.verifyOtp.run({ data: { email: "nobody@corp.com", code: GOOD_SMS_CODE, mode: "login" }, rawRequest: rawRequest("4.4.4.4") }),
    /Invalid verification code/,
  );
});

test("the emulator outbox (codes kept instead of sent) is only ever on in the emulators of a demo- project", () => {
  const { devOutboxEnabled } = require("../src/lib/devOutbox");
  assert.equal(devOutboxEnabled({ FUNCTIONS_EMULATOR: "true", GCLOUD_PROJECT: "demo-nirantar-e2e" }), true);
  assert.equal(devOutboxEnabled({ FUNCTIONS_EMULATOR: "true", GCLOUD_PROJECT: "nirantarcrm" }), false, "the emulators of the real project");
  assert.equal(devOutboxEnabled({ GCLOUD_PROJECT: "demo-nirantar-e2e" }), false);
  assert.equal(devOutboxEnabled({ K_SERVICE: "sendotp", GCLOUD_PROJECT: "nirantarcrm" }), false, "a deployed function");
  assert.equal(devOutboxEnabled(process.env), false, "these unit tests really send (through the fakes)");
});
