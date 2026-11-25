// Run with: cd functions && node --test test/email-login-code.test.js
// "Email me a code" on the sign-in page: what is stored, who gets a session, and what a stranger can learn or try.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { makeDb } = require("./helpers/memoryDb");

const stubMod = (rel, exp) => { const abs = require.resolve(path.join(__dirname, "..", rel)); require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exp }; };

const db = makeDb();
const { store } = db;
const authUsers = new Map();
const tokens = [];
const created = [];
const notFound = () => Object.assign(new Error("not found"), { code: "auth/user-not-found" });
const adminAuth = {
  getUser: async (uid) => { if (!authUsers.has(uid)) throw notFound(); return authUsers.get(uid); },
  getUserByEmail: async (e) => { const u = [...authUsers.values()].find((x) => x.email === e); if (!u) throw notFound(); return u; },
  getUserByPhoneNumber: async () => { throw notFound(); },
  createUser: async (p) => { created.push(p); throw new Error("a code must never create an account"); },
  updateUser: async (uid, p) => { authUsers.set(uid, { ...authUsers.get(uid), ...p }); return authUsers.get(uid); },
  createCustomToken: async (uid, claims) => { tokens.push({ uid, claims }); return `token-for:${uid}`; },
};
stubMod("src/lib/admin", { admin: { auth: () => adminAuth }, db });
const sentEmails = [];
let platformSender = { provider: "ses" };
let sendError = null;
stubMod("src/email", {
  platformEmailSettings: async () => platformSender,
  sendEmailInternal: async (m) => { if (sendError) throw sendError; sentEmails.push(m); return { success: true }; },
});
stubMod("src/billing/hooks", { checkLimit: async () => {}, requireModule: async () => {}, onUsageEvent: async () => {} });

const credentialMail = require("../src/lib/credentialMail");
const held = [];
credentialMail.deps.wait = async (ms) => { held.push(ms); };
const otp = require("../src/otp");
const codes = require("../src/lib/loginCodes");
const { _resetPlatformConfigCache } = require("../src/agency/platform");

// A clock the limits can be moved along.
const realNow = Date.now;
let clock = realNow();
Date.now = () => clock;
test.after(() => { Date.now = realNow; });

const MIN = 60000;
const EMAIL = "pat@corp.com";
const rawRequest = (ip) => ({ headers: { "x-forwarded-for": `9.9.9.9, ${ip}` } });
const send = (email, { ip = "1.1.1.1", ...data } = {}) => otp.sendOtp.run({ data: { channel: "email", email, mode: "login", ...data }, rawRequest: rawRequest(ip) });
const verify = (email, code, { ip = "1.1.1.1" } = {}) => otp.verifyOtp.run({ data: { channel: "email", email, code, mode: "login" }, rawRequest: rawRequest(ip) });
const lastCode = () => sentEmails.at(-1).text.match(/^(\d{6})$/m)[1];
const otherThan = (code) => (code === "000000" ? "000001" : "000000");
const rows = (c) => [...store].filter(([k]) => k.startsWith(`${c}/`)).map(([, v]) => v);
const addLogin = (uid, login = {}, profile = {}) => {
  authUsers.set(uid, { uid, email: EMAIL, emailVerified: true, providerData: [{ providerId: "password" }], metadata: { lastSignInTime: "2026-01-01" }, ...login });
  store.set(`Users/${uid}`, { email: login.email || EMAIL, role: "staff", agency_id: "agA", status: "active", display_name: "Pat", ...profile });
};

test.beforeEach(() => {
  store.clear(); authUsers.clear(); sentEmails.length = 0; tokens.length = 0; created.length = 0; held.length = 0;
  platformSender = { provider: "ses" }; sendError = null;
  clock += 24 * 60 * MIN; // a fresh day: no limit or failed send carries over
  _resetPlatformConfigCache();
  store.set("Agency/agA", { name: "Agency A" });
});

test("the code goes out through the platform sender; only a salted hash is kept, and nothing else tells it", async () => {
  addLogin("u1");
  const logged = [];
  const real = { log: console.log, info: console.info, warn: console.warn, error: console.error };
  for (const k of Object.keys(real)) console[k] = (...a) => logged.push(a.join(" "));
  let res;
  try { res = await send(" Pat@Corp.com "); } finally { Object.assign(console, real); }
  assert.equal(sentEmails.length, 1);
  const mail = sentEmails[0];
  assert.equal(mail.to, EMAIL);
  assert.equal(mail.platformSender, true);
  assert.equal(mail.disableTracking, true);
  assert.equal(mail.category, "login_code");
  assert.equal(mail.subAccountId, undefined);
  assert.equal(mail.senderName, "Agency A");
  const code = lastCode();
  assert.ok(mail.html.includes(code));
  assert.ok(!mail.subject.includes(code), "mail providers keep subjects in their event logs");
  assert.ok(!JSON.stringify(res).includes(code));
  assert.ok(!logged.join("\n").includes(code));
  const stored = JSON.stringify([...store]);
  assert.ok(!stored.includes(code), "the code is never stored");
  const [doc] = rows("LoginCode");
  assert.ok(!JSON.stringify(doc).includes("corp.com"));
  assert.match(doc.hash, /^[0-9a-f]{64}$/);
  assert.match(doc.salt, /^[0-9a-f]{32}$/);
  assert.equal(doc.expires_ms - clock, 10 * MIN);
  assert.ok([...store.keys()].filter((k) => k.startsWith("LoginCode/") || k.startsWith("RateLimits/")).every((k) => !k.includes("@")));
});

test("the right code signs in once, with a token that carries no role or agency", async () => {
  addLogin("u1", {}, { role: "sub_account_admin" });
  await send(EMAIL);
  const code = lastCode();
  const res = await verify(EMAIL, code);
  assert.deepEqual(tokens, [{ uid: "u1", claims: {} }]);
  assert.equal(res.customToken, "token-for:u1");
  assert.equal(res.isNewUser, false);
  assert.deepEqual([res.user.uid, res.user.role, res.user.status], ["u1", "sub_account_admin", "active"]);
  assert.equal(rows("LoginCode").length, 0, "used up");
  await assert.rejects(verify(EMAIL, code), /not right or has expired/);
  assert.equal(tokens.length, 1);
});

test("a code expires after 10 minutes, and a new one replaces it", async () => {
  addLogin("u1");
  await send(EMAIL);
  const first = lastCode();
  clock += 10 * MIN;
  await assert.rejects(verify(EMAIL, first), /not right or has expired/);
  await send(EMAIL);
  const second = lastCode();
  clock += MIN;
  await send(EMAIL);
  const third = lastCode();
  if (second !== third) await assert.rejects(verify(EMAIL, second), /not right or has expired/);
  assert.equal((await verify(EMAIL, third)).customToken, "token-for:u1");
});

test("5 wrong tries lock the address for 15 minutes: the right code and a new one are refused too", async () => {
  addLogin("u1");
  await send(EMAIL);
  const code = lastCode();
  for (let i = 0; i < 4; i++) await assert.rejects(verify(EMAIL, otherThan(code)), (e) => e.code === "invalid-argument" && /not right/.test(e.message));
  await assert.rejects(verify(EMAIL, otherThan(code)), (e) => e.code === "resource-exhausted" && /15 minute/.test(e.message));
  await assert.rejects(verify(EMAIL, code), /Too many wrong codes/);
  clock += MIN;
  await assert.rejects(send(EMAIL), /Too many wrong codes/);
  assert.equal(tokens.length, 0);
  clock += 15 * MIN;
  await assert.rejects(verify(EMAIL, code), /not right or has expired/, "the old code is gone for good");
  await send(EMAIL);
  assert.equal((await verify(EMAIL, lastCode())).customToken, "token-for:u1");
});

test("asking for a new code does not give more tries", async () => {
  addLogin("u1");
  await send(EMAIL);
  for (let i = 0; i < 3; i++) await assert.rejects(verify(EMAIL, otherThan(lastCode())), /not right/);
  clock += MIN;
  await send(EMAIL);
  await assert.rejects(verify(EMAIL, otherThan(lastCode())), /not right/);
  await assert.rejects(verify(EMAIL, otherThan(lastCode())), /Too many wrong codes/);
});

test("guesses made at the same time are counted one by one", async () => {
  const { code } = await codes.issueLoginCode(EMAIL);
  const wrong = [...Array(12).keys()].map((i) => String(100000 + i)).filter((g) => g !== code);
  const results = await Promise.all(wrong.slice(0, 4).map((g) => codes.redeemLoginCode(EMAIL, g)));
  assert.ok(results.every((r) => r.ok === false));
  assert.equal(rows("LoginCode")[0].fails.length, 4);
  await codes.redeemLoginCode(EMAIL, wrong[5]);
  assert.ok((await codes.redeemLoginCode(EMAIL, code)).lockedMinutes > 0, "the 5th wrong guess locked it");
});

test("an address without a login: same answer, same limits, no email, no account", async () => {
  addLogin("u1");
  const known = await send(EMAIL);
  const unknown = await send("nobody@corp.com");
  assert.deepEqual(unknown, known);
  assert.equal(sentEmails.length, 1);
  assert.equal(held.length, 2, "both answers are held back the same way");
  await assert.rejects(send("nobody@corp.com"), /Please wait 30s before asking for another code/);
  // every code is "not right", also the one that was made and never sent; and the lock comes just the same
  for (let i = 0; i < 4; i++) await assert.rejects(verify("nobody@corp.com", "123456"), /not right or has expired/);
  await assert.rejects(verify("nobody@corp.com", "123456"), /Too many wrong codes/);
  assert.equal(created.length, 0);
  assert.equal(tokens.length, 0);
});

test("who counts as an account: team logins and waiting invites, not disabled logins or portal customers", async () => {
  addLogin("off", { email: "off@corp.com", disabled: true });
  authUsers.set("cust", { uid: "cust", email: "cust@corp.com", emailVerified: true, customClaims: { portal_login: true, member_of: ["s1"] } });
  store.set("Users/inv1", { email: "cust@corp.com", role: "staff", status: "pending" });
  authUsers.set("bare", { uid: "bare", email: "bare@corp.com", emailVerified: true });
  for (const email of ["off@corp.com", "cust@corp.com", "bare@corp.com"]) await send(email);
  assert.equal(sentEmails.length, 0);
  authUsers.set("hire", { uid: "hire", email: "hire@corp.com", emailVerified: true });
  store.set("Users/placeholder", { email: "hire@corp.com", role: "staff", agency_id: "agA", status: "pending" });
  await send("hire@corp.com");
  assert.equal((await verify("hire@corp.com", lastCode())).customToken, "token-for:hire", "ensureUserProfile hands the invite over");
  assert.ok(store.has("Users/placeholder"), "nothing about the profile changes here");
  assert.ok(!store.has("Users/hire"));
});

test("limits: 30 s between codes, 4 in 10 minutes and 20 a day per address, 30 per network", async () => {
  addLogin("u1");
  await send(EMAIL);
  clock += 29 * 1000;
  await assert.rejects(send(EMAIL, { ip: "2.2.2.2" }), (e) => e.code === "resource-exhausted" && /Please wait 1s/.test(e.message));
  clock += 1000;
  for (let i = 0; i < 3; i++) { await send(EMAIL); clock += 31 * 1000; }
  await assert.rejects(send(EMAIL, { ip: "2.2.2.2" }), /Too many requests for this email address/);
  clock += 10 * MIN;
  for (let i = 0; i < 16; i++) { clock += 3 * MIN; await send(EMAIL); }
  clock += 10 * MIN;
  await assert.rejects(send(EMAIL), /Too many codes for this email address today/);
  // one network, many addresses; a made-up X-Forwarded-For in front does not help
  for (let i = 0; i < 30; i++) await send(`spray${i}@corp.com`, { ip: "3.3.3.3" });
  await assert.rejects(send("spray99@corp.com", { ip: "3.3.3.3" }), /from this network/);
  await send("spray99@corp.com", { ip: "4.4.4.4" });
  for (let i = 0; i < 60; i++) await assert.rejects(verify(`spray${i}@corp.com`, "111111", { ip: "5.5.5.5" }), /not right/);
  await assert.rejects(verify("spray1@corp.com", "111111", { ip: "5.5.5.5" }), /Too many requests/);
});

test("two-step verification: the right code is refused and no session is opened", async () => {
  addLogin("u1", { multiFactor: { enrolledFactors: [{ factorId: "totp", uid: "f1" }] } });
  await send(EMAIL);
  const code = lastCode();
  await assert.rejects(verify(EMAIL, code), (e) => {
    assert.equal(e.code, "failed-precondition");
    assert.equal(e.details.reason, "two_factor_required");
    return /password and the code from your authenticator app/.test(e.message);
  });
  assert.equal(tokens.length, 0);
  await assert.rejects(verify(EMAIL, code), /not right/, "and the code is used up");
});

test("maintenance mode keeps everyone but platform admins out", async () => {
  addLogin("u1");
  addLogin("root", { email: "root@corp.com" }, { role: "platform_admin" });
  store.set("SystemSettings/platform_config", { maintenance_mode: true, maintenanceMode: true, maintenance_message: "Back at 9" });
  await send(EMAIL);
  await assert.rejects(verify(EMAIL, lastCode()), (e) => e.code === "unavailable");
  await send("root@corp.com");
  assert.equal((await verify("root@corp.com", lastCode())).customToken, "token-for:root");
});

test("a suspended person is treated as with a texted code: signed in, and the app shows the suspension", async () => {
  addLogin("u1", {}, { status: "suspended" });
  await send(EMAIL);
  assert.equal((await verify(EMAIL, lastCode())).user.status, "suspended");
  assert.equal(store.get("Users/u1").status, "suspended");
});

test("an address never confirmed on a used login cannot open it; a login nobody used yet is confirmed by the code", async () => {
  addLogin("sq", { emailVerified: false }); // registered by whoever typed the address
  await send(EMAIL);
  await assert.rejects(verify(EMAIL, lastCode()), (e) => e.details?.reason === "email_not_confirmed" && /Forgot password/.test(e.message));
  assert.equal(tokens.length, 0);
  assert.equal(authUsers.get("sq").emailVerified, false);

  addLogin("new", { email: "new@corp.com", emailVerified: false, metadata: {} }); // made by an admin, never signed in
  await send("new@corp.com");
  assert.equal((await verify("new@corp.com", lastCode())).customToken, "token-for:new");
  assert.equal(authUsers.get("new").emailVerified, true);

  addLogin("goog", { email: "g@corp.com", emailVerified: false, providerData: [{ providerId: "google.com", email: "g@corp.com" }] });
  await send("g@corp.com");
  assert.equal((await verify("g@corp.com", lastCode())).customToken, "token-for:goog");
});

test("no platform email service: refused for everyone; sign-up never uses an emailed code", async () => {
  addLogin("u1");
  await assert.rejects(send(EMAIL, { mode: "signup" }), /signing in to an existing account/);
  platformSender = null;
  for (const email of [EMAIL, "nobody@corp.com"]) {
    await assert.rejects(send(email), (e) => e.code === "failed-precondition" && /not set up/.test(e.message));
  }
  assert.equal(rows("LoginCode").length, 0);
  assert.equal(sentEmails.length, 0);
});

test("sending fails: said so, and an unknown address hears the same", async () => {
  addLogin("u1");
  sendError = Object.assign(new Error("SES: account suspended"), { userMessage: "The email service isn't available right now." });
  const refusals = [];
  for (const email of [EMAIL, "nobody@corp.com"]) {
    await assert.rejects(send(email), (e) => { refusals.push([e.code, e.message]); return e.code === "unavailable"; });
  }
  assert.deepEqual(refusals[0], refusals[1]);
  assert.ok(!refusals[0][1].includes("SES"));
  sendError = null;
  clock += 11 * MIN; // not held against later requests for long
  await send("nobody2@corp.com");
});

test("REST: /auth/otp/send and /auth/otp/verify accept channel email", async () => {
  addLogin("u1");
  const call = async (fn, body) => {
    const out = {};
    const res = { set() {}, status(s) { out.status = s; return res; }, json(b) { out.body = b; }, send() {} };
    await fn({ method: "POST", body, headers: { "x-forwarded-for": "7.7.7.7" } }, res);
    return out;
  };
  const sent = await call(otp.authOtpSend, { channel: "email", email: EMAIL });
  assert.equal(sent.status, 200);
  assert.ok(!JSON.stringify(sent.body).includes(lastCode()));
  const wrong = await call(otp.authOtpVerify, { channel: "email", email: EMAIL, code: otherThan(lastCode()) });
  assert.equal(wrong.status, 400);
  const ok = await call(otp.authOtpVerify, { channel: "email", email: EMAIL, code: lastCode() });
  assert.deepEqual([ok.status, ok.body.customToken], [200, "token-for:u1"]);
  // without the channel an e-mail is not read at all on the REST path, as before
  const phone = await call(otp.authOtpSend, { email: EMAIL });
  assert.match(phone.body.error, /provide your phone number/);
});

test("LoginCode is closed to clients and cleared by a TTL policy", () => {
  const fs = require("node:fs");
  const root = path.join(__dirname, "..", "..");
  assert.match(fs.readFileSync(path.join(root, "firestore.rules"), "utf8"), /match \/LoginCode\/\{docId\} \{ allow read, write: if false; \}/);
  const { fieldOverrides } = JSON.parse(fs.readFileSync(path.join(root, "firestore.indexes.json"), "utf8"));
  assert.ok(fieldOverrides.some((f) => f.collectionGroup === "LoginCode" && f.fieldPath === "expires_at" && f.ttl === true));
});
