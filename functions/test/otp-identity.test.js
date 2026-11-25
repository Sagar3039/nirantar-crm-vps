// Run with: cd functions && node --test test/otp-identity.test.js
// OTP sign-in identity rules: the VERIFIED PHONE is the identity. An e-mail typed into the SMS form
// must never log you in as (or merge you into) somebody else's account.
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

const store = new Map();
let seq = 0;
const clone = (d) => JSON.parse(JSON.stringify(d));
const ref = (c, id) => ({
  id,
  async get() { const k = `${c}/${id}`; return { id, exists: store.has(k), data: () => (store.has(k) ? clone(store.get(k)) : undefined) }; },
  async set(d, o = {}) { const k = `${c}/${id}`; store.set(k, o.merge && store.has(k) ? { ...store.get(k), ...clone(d) } : clone(d)); },
  async delete() { store.delete(`${c}/${id}`); },
});
const query = (c, filters = [], lim = Infinity) => ({
  where: (f, op, v) => query(c, [...filters, [f, v]], lim),
  limit: (n) => query(c, filters, n),
  async get() {
    const docs = [];
    for (const [k, v] of store) {
      if (!k.startsWith(`${c}/`)) continue;
      if (filters.every(([f, val]) => v[f] === val)) docs.push({ id: k.slice(c.length + 1), data: () => clone(v), ref: ref(c, k.slice(c.length + 1)) });
    }
    const sliced = docs.slice(0, lim);
    return { docs: sliced, empty: sliced.length === 0, size: sliced.length };
  },
});
const db = {
  collection: (c) => ({
    doc: (id) => ref(c, id ?? `auto${++seq}`),
    add: async (d) => { const id = `auto${++seq}`; store.set(`${c}/${id}`, clone(d)); return { id }; },
    where: (...a) => query(c).where(...a),
    limit: (n) => query(c).limit(n),
    get: () => query(c).get(),
  }),
};
const authUsers = new Map();
const notFound = () => Object.assign(new Error("not found"), { code: "auth/user-not-found" });
const adminAuth = {
  getUserByPhoneNumber: async (p) => { const u = [...authUsers.values()].find((x) => x.phoneNumber === p); if (!u) throw notFound(); return u; },
  getUserByEmail: async (e) => { const u = [...authUsers.values()].find((x) => x.email === e); if (!u) throw notFound(); return u; },
  getUser: async (uid) => { if (!authUsers.has(uid)) throw notFound(); return authUsers.get(uid); },
  createUser: async (p) => { const uid = p.uid || `uid${++seq}`; const u = { uid, ...p }; authUsers.set(uid, u); return u; },
  updateUser: async (uid, p) => { authUsers.set(uid, { ...authUsers.get(uid), ...p }); return authUsers.get(uid); },
  createCustomToken: async (uid) => `token-for:${uid}`,
};
const adminPath = require.resolve(path.join(__dirname, "../src/lib/admin"));
require.cache[adminPath] = { id: adminPath, filename: adminPath, loaded: true, exports: { db, admin: { auth: () => adminAuth } } };

const { resolveOrCreateOtpUser, computeAuthConfig } = require("../src/otp");
let platformSender = null;
require("../src/lib/credentialMail").deps.platformSettings = async () => platformSender;

test.beforeEach(() => { store.clear(); authUsers.clear(); platformSender = null; });

test("typing a victim's e-mail with YOUR phone never logs you in as the victim", async () => {
  authUsers.set("victim", { uid: "victim", email: "ceo@corp.com" }); // password / Google account, no phone
  store.set("Users/victim", { email: "ceo@corp.com", role: "agency_owner", agency_id: "agV", status: "active" });
  store.set("Users/someAdmin", { role: "platform_admin", status: "active" });
  await assert.rejects(
    resolveOrCreateOtpUser("+15550001234", { email: "ceo@corp.com", mode: "signup" }),
    /already belongs to an account/,
  );
  assert.equal(authUsers.get("victim").phoneNumber, undefined, "victim account untouched");
});

test("an invite addressed to someone's e-mail cannot be claimed through the SMS form", async () => {
  store.set("Users/someAdmin", { role: "platform_admin", status: "active" });
  store.set("Users/placeholder", { email: "hire@corp.com", role: "sub_account_admin", agency_id: "agX", status: "pending" });
  await assert.rejects(resolveOrCreateOtpUser("+15550009999", { email: "hire@corp.com", mode: "signup" }), /already belongs to an account/);
});

test("signing IN with an unknown phone does not create an account", async () => {
  store.set("Users/someAdmin", { role: "platform_admin", status: "active" });
  await assert.rejects(resolveOrCreateOtpUser("+15550004444", { mode: "login" }), /No account is registered/);
  assert.equal(authUsers.size, 0);
});

test("signing UP with a new phone creates an agency owner, never a platform admin once the app is set up", async () => {
  store.set("Users/suspendedAdmin", { role: "platform_admin", status: "suspended" }); // even if every admin is inactive
  const r = await resolveOrCreateOtpUser("+15550005555", { email: "new@shop.com", mode: "signup", firstName: "New" });
  assert.equal(r.user.role, "agency_owner");
  assert.ok(r.user.agency_id);
});

test("the owner of the phone signs in to THEIR account, whatever e-mail is typed", async () => {
  authUsers.set("me", { uid: "me", phoneNumber: "+15550006666", email: "me@x.com" });
  store.set("Users/me", { email: "me@x.com", phone_number: "+15550006666", role: "staff", agency_id: "agA", status: "active" });
  const r = await resolveOrCreateOtpUser("+15550006666", { mode: "login" });
  assert.equal(r.uid, "me");
  assert.equal(r.customToken, "token-for:me");
});

test("authConfig: 'make me admin' is offered only on a brand-new install; SMS off without credentials", async () => {
  const t0 = Date.now() + 10 * 60 * 1000; // bypass the 60s cache between calls
  delete process.env.TWILIO_ACCOUNT_SID; delete process.env.TWILIO_AUTH_TOKEN; delete process.env.TWILIO_VERIFY_SERVICE_SID;
  let cfg = await computeAuthConfig(t0);
  assert.deepEqual(cfg, { sms_enabled: false, email_code_enabled: false, needs_bootstrap: true });
  store.set("Users/root", { role: "platform_admin", status: "active" });
  cfg = await computeAuthConfig(t0 + 120000);
  assert.equal(cfg.needs_bootstrap, false);
  store.delete("Users/root");
  store.set("System/bootstrap", { uid: "root" }); // admin later suspended/removed: still never offered again
  cfg = await computeAuthConfig(t0 + 240000);
  assert.equal(cfg.needs_bootstrap, false);
  process.env.TWILIO_ACCOUNT_SID = "AC1"; process.env.TWILIO_AUTH_TOKEN = "t"; process.env.TWILIO_VERIFY_SERVICE_SID = "VA1";
  cfg = await computeAuthConfig(t0 + 360000);
  assert.equal(cfg.sms_enabled, true);
  assert.equal(cfg.email_code_enabled, false);
  platformSender = { provider: "ses" }; // the platform can send email: sign-in codes by email are offered
  cfg = await computeAuthConfig(t0 + 480000);
  assert.equal(cfg.email_code_enabled, true);
  delete process.env.TWILIO_ACCOUNT_SID; delete process.env.TWILIO_AUTH_TOKEN; delete process.env.TWILIO_VERIFY_SERVICE_SID;
});

test("two-step verification: a texted code cannot replace the authenticator app", async () => {
  authUsers.set("totp", { uid: "totp", phoneNumber: "+15550007777", email: "t@x.com", multiFactor: { enrolledFactors: [{ factorId: "totp" }] } });
  store.set("Users/totp", { email: "t@x.com", phone_number: "+15550007777", role: "staff", agency_id: "agA", status: "active" });
  await assert.rejects(resolveOrCreateOtpUser("+15550007777", { mode: "login" }), (err) => {
    assert.equal(err.code, "failed-precondition");
    assert.equal(err.details.reason, "two_factor_required");
    return /authenticator app/.test(err.message);
  });
});
