// Run with: cd functions && node --test test/auth-hardening.test.js
// Account pre-hijack and sign-in hardening:
//  - inviting / assigning an owner never hands access to a pre-registered, unconfirmed login for that address
//  - the real owner is told when an existing login is made sub-account owner
//  - a suspended person signing in stays suspended (and gets no new agency)
//  - linkPhoneNumber never creates a profile; OTP custom tokens carry no role / agency claims
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const stubMod = (rel, exp) => { const abs = require.resolve(path.join(__dirname, "..", rel)); require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exp }; };

// ---- merge-aware in-memory Firestore ----
const store = new Map();
let seq = 0;
const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const ref = (c, id) => ({
  id,
  async get() { const k = `${c}/${id}`; return { id, exists: store.has(k), data: () => clone(store.get(k)), ref: ref(c, id) }; },
  async set(d, o = {}) { const k = `${c}/${id}`; store.set(k, o.merge && store.has(k) ? { ...store.get(k), ...clone(d) } : clone(d)); },
  async update(u) {
    const k = `${c}/${id}`;
    if (!store.has(k)) throw Object.assign(new Error("NOT_FOUND: no document to update"), { code: 5 });
    store.set(k, { ...store.get(k), ...clone(u) });
  },
  async delete() { store.delete(`${c}/${id}`); },
});
const query = (c, f = [], lim = Infinity) => ({
  where: (a, op, v) => query(c, [...f, [a, op, v]], lim),
  limit: (x) => query(c, f, x),
  orderBy: () => query(c, f, lim),
  async get() {
    const docs = [];
    for (const [k, d] of store) {
      if (!k.startsWith(`${c}/`)) continue;
      const id = k.slice(c.length + 1);
      if (f.every(([a, op, v]) => (op === "in" ? v.includes(d[a]) : op === "array-contains" ? (d[a] || []).includes(v) : d[a] === v))) {
        docs.push({ id, data: () => clone(d), ref: ref(c, id) });
      }
    }
    const s = docs.slice(0, lim);
    return { docs: s, empty: !s.length, size: s.length };
  },
});
const db = {
  collection: (c) => ({
    doc: (id) => ref(c, id ?? `auto${++seq}`),
    where: (...a) => query(c).where(...a),
    limit: (n) => query(c).limit(n),
    get: () => query(c).get(),
    async add(d) { const id = `auto${++seq}`; store.set(`${c}/${id}`, clone(d)); return { id }; },
  }),
  async runTransaction(fn) { return fn({ get: (r) => r.get(), set: (r, d, o) => r.set(d, o), update: (r, u) => r.update(u), delete: (r) => r.delete() }); },
};

// ---- Firebase Auth stub ----
const authUsers = new Map();
const notFound = () => Object.assign(new Error("not found"), { code: "auth/user-not-found" });
const tokens = [];
const adminAuth = {
  getUser: async (uid) => { if (!authUsers.has(uid)) throw notFound(); return authUsers.get(uid); },
  getUserByEmail: async (e) => { const u = [...authUsers.values()].find((x) => x.email === e); if (!u) throw notFound(); return u; },
  getUserByPhoneNumber: async (p) => { const u = [...authUsers.values()].find((x) => x.phoneNumber === p); if (!u) throw notFound(); return u; },
  createUser: async (p) => {
    if (p.email && [...authUsers.values()].some((x) => x.email === p.email)) throw Object.assign(new Error("already in use"), { code: "auth/email-already-in-use" });
    const uid = p.uid || `uid${++seq}`; const u = { uid, emailVerified: false, providerData: [], ...p }; authUsers.set(uid, u); return u;
  },
  updateUser: async (uid, p) => { authUsers.set(uid, { ...authUsers.get(uid), ...p }); return authUsers.get(uid); },
  generatePasswordResetLink: async (email) => `https://reset.example/?oobCode=ONE-TIME&email=${encodeURIComponent(email)}`,
  createCustomToken: async (uid, claims) => { tokens.push({ uid, claims }); return `token-for:${uid}`; },
};
stubMod("src/lib/admin", { admin: { auth: () => adminAuth }, db });
const sentEmails = [];
let platformSender = { api_key: "SG.platform" }; // null: production today (no platform SendGrid)
let tenantSenderWorks = true;
stubMod("src/email", {
  sendEmailInternal: async (m) => {
    if (!m.platformSender && !tenantSenderWorks) throw new Error("No SendGrid API key configured. Add one in Email Settings.");
    sentEmails.push(m);
    return true;
  },
  platformEmailSettings: async () => platformSender,
  saveEmailSettings: async () => ({}), getEmailStatus: async () => ({}),
});
stubMod("src/billing/hooks", { checkLimit: async () => {}, requireModule: async () => {}, onUsageEvent: async () => {} });

// Firebase Auth's own email service (Identity Toolkit accounts:sendOobCode) is recorded, never called.
const credentialMail = require("../src/lib/credentialMail");
const oobCalls = [];
let oobError = null;
credentialMail.deps.fetch = async (url, init) => {
  oobCalls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
  if (oobError) return { ok: false, status: 400, json: async () => ({ error: { code: 400, message: oobError } }) };
  return { ok: true, status: 200, json: async () => ({ kind: "identitytoolkit#GetOobConfirmationCodeResponse", email: JSON.parse(init.body).email }) };
};
/** No message that went through a TENANT sender (anything but platformSender) may carry a one-time credential. */
const assertNoCredentialViaTenant = () => {
  for (const m of sentEmails.filter((x) => !x.platformSender)) {
    assert.ok(!/oobCode|reset\.example|Nrt#/.test(JSON.stringify(m)), `credential through a tenant sender: ${m.subject}`);
  }
};

const authFns = require("../src/auth");
const otp = require("../src/otp");

const put = (c, id, d) => store.set(`${c}/${id}`, clone(d));
const get = (c, id) => store.get(`${c}/${id}`);
const asAdmin = (data) => ({ auth: { uid: "subAdmin", token: { email: "admin@agency.com", email_verified: true } }, data });
const invite = (data) => authFns.inviteSubAccountStaff.run(asAdmin({ accountId: "S1", role: "staff", ...data }));
const UNCONFIRMED = /hasn't been confirmed/;

test.beforeEach(() => {
  store.clear(); authUsers.clear(); sentEmails.length = 0; tokens.length = 0;
  platformSender = { api_key: "SG.platform" }; tenantSenderWorks = true; oobCalls.length = 0; oobError = null;
  put("SubAccount", "S1", { name: "Client One", agency_id: "A" });
  put("Users", "subAdmin", { role: "sub_account_admin", status: "active", agency_id: "A", assigned_subaccounts: ["S1"], email: "admin@agency.com" });
  put("Users", "ownerA", { role: "agency_owner", status: "active", agency_id: "A", email: "boss@agency.com" });
});

// --------------------------------------------------------------- invites (inviteSubAccountStaff)

test("invite: a pre-registered, unconfirmed login for the address is NOT handed the role", async () => {
  // attacker: accounts:signUp with the victim's address + their own password (no Users doc)
  authUsers.set("attacker", { uid: "attacker", email: "victim@corp.com", emailVerified: false, providerData: [{ providerId: "password", email: "victim@corp.com" }] });
  await assert.rejects(invite({ email: "victim@corp.com" }), UNCONFIRMED);
  assert.equal(get("Users", "attacker"), undefined, "no profile created for the pre-registered uid");
  assert.equal(sentEmails.length, 0);
});

test("invite: an unconfirmed login whose profile has no agency is not pulled into this agency either", async () => {
  authUsers.set("squat", { uid: "squat", email: "victim@corp.com", emailVerified: false, providerData: [{ providerId: "password" }] });
  put("Users", "squat", { email: "victim@corp.com", role: "staff", status: "active", agency_id: null, assigned_subaccounts: [] });
  await assert.rejects(invite({ email: "victim@corp.com" }), UNCONFIRMED);
  assert.equal(get("Users", "squat").agency_id, null);
  assert.deepEqual(get("Users", "squat").assigned_subaccounts, []);
});

test("invite: a confirmed login (verified address, or Google with the same address) is reused", async () => {
  authUsers.set("real", { uid: "real", email: "real@corp.com", emailVerified: true, providerData: [{ providerId: "password", email: "real@corp.com" }] });
  const res = await invite({ email: "real@corp.com" });
  assert.equal(res.member.uid, "real");
  assert.equal(get("Users", "real").agency_id, "A");
  assert.deepEqual(get("Users", "real").assigned_subaccounts, ["S1"]);

  authUsers.set("goog", { uid: "goog", email: "g@corp.com", emailVerified: false, providerData: [{ providerId: "google.com", email: "g@corp.com" }] });
  assert.equal((await invite({ email: "g@corp.com" })).member.uid, "goog");
});

test("invite: a login with a phone (or provider account) the admin did not name is refused, even once confirmed", async () => {
  // attacker linked their own phone before the victim confirmed the address with "Forgot password"
  authUsers.set("linked", { uid: "linked", email: "v2@corp.com", emailVerified: true, phoneNumber: "+15550001111",
    providerData: [{ providerId: "password", email: "v2@corp.com" }, { providerId: "phone", phoneNumber: "+15550001111" }] });
  await assert.rejects(invite({ email: "v2@corp.com" }), /also signs in with a phone number/);
  await assert.rejects(invite({ email: "v2@corp.com", phoneNumber: "+15550002222" }), /also signs in with a phone number/);
  assert.equal(get("Users", "linked"), undefined);
  // the admin entering the phone the person signs in with proves it
  assert.equal((await invite({ email: "v2@corp.com", phoneNumber: "+15550001111" })).member.uid, "linked");

  authUsers.set("fb", { uid: "fb", email: "v3@corp.com", emailVerified: true, providerData: [{ providerId: "google.com", email: "someone-else@gmail.com" }] });
  await assert.rejects(invite({ email: "v3@corp.com" }), /another account/);
});

test("invite: an OTP login matched by the phone the admin entered is reused (phone proves it)", async () => {
  authUsers.set("otpUser", { uid: "otpUser", email: "otp@corp.com", emailVerified: false, phoneNumber: "+15550003333", providerData: [{ providerId: "phone", phoneNumber: "+15550003333" }] });
  assert.equal((await invite({ email: "otp@corp.com", phoneNumber: "+15550003333" })).member.uid, "otpUser");
});

test("invite: an existing member of THIS agency is still added (no extra check, legit flow unchanged)", async () => {
  put("SubAccount", "S2", { name: "Client Two", agency_id: "A" });
  authUsers.set("teammate", { uid: "teammate", email: "t@corp.com", emailVerified: false, providerData: [{ providerId: "password" }] });
  put("Users", "teammate", { email: "t@corp.com", role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["S2"] });
  const res = await invite({ email: "t@corp.com" });
  assert.equal(res.isNew, false);
  assert.deepEqual(get("Users", "teammate").assigned_subaccounts, ["S2", "S1"]);
});

test("invite: a brand-new address still creates the login and emails a set-password link", async () => {
  const res = await invite({ email: "new@corp.com" });
  assert.equal(res.isNew, true);
  assert.equal(get("Users", res.member.uid).role, "staff");
  assert.equal(sentEmails[0].to, "new@corp.com");
});

// --------------------------------------------------------------- owner assignment

test("owner: a pre-registered, unconfirmed login does not become the sub-account owner", async () => {
  authUsers.set("attacker", { uid: "attacker", email: "client@biz.com", emailVerified: false, providerData: [{ providerId: "password" }] });
  await assert.rejects(authFns.provisionSubAccountOwnerInternal("S1", "client@biz.com", { agencyId: "A" }), UNCONFIRMED);
  assert.equal(get("SubAccount", "S1").owner_uid, undefined);
  assert.equal(get("Users", "attacker"), undefined);
});

test("owner: an existing confirmed login with no profile becomes owner AND the address is told by e-mail", async () => {
  authUsers.set("client", { uid: "client", email: "client@biz.com", emailVerified: true, providerData: [{ providerId: "password", email: "client@biz.com" }] });
  const res = await authFns.provisionSubAccountOwnerInternal("S1", "client@biz.com", { agencyId: "A" });
  assert.equal(res.uid, "client");
  assert.equal(res.emailSent, true);
  assert.equal(get("SubAccount", "S1").owner_uid, "client");
  assert.equal(get("Users", "client").agency_id, "A");
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].to, "client@biz.com");
  assert.match(sentEmails[0].subject, /Client One/);
});

test("owner: an unconfirmed profile with no agency is not made owner; a same-agency member still is", async () => {
  authUsers.set("loose", { uid: "loose", email: "loose@biz.com", emailVerified: false, providerData: [{ providerId: "password" }] });
  put("Users", "loose", { email: "loose@biz.com", role: "staff", status: "active", agency_id: null });
  await assert.rejects(authFns.provisionSubAccountOwnerInternal("S1", "loose@biz.com", { agencyId: "A" }), UNCONFIRMED);
  assert.equal(get("SubAccount", "S1").owner_uid, undefined);

  authUsers.set("member", { uid: "member", email: "member@biz.com", emailVerified: false, providerData: [{ providerId: "password" }] });
  put("Users", "member", { email: "member@biz.com", role: "staff", status: "active", agency_id: "A", assigned_subaccounts: [] });
  assert.equal((await authFns.provisionSubAccountOwnerInternal("S1", "member@biz.com", { agencyId: "A" })).uid, "member");
});

test("owner: if the address gets registered between lookup and create, the same rule applies", async () => {
  const realGet = adminAuth.getUserByEmail;
  let calls = 0;
  // first lookup misses (race), createUser then finds the address taken by an unconfirmed login
  adminAuth.getUserByEmail = async (e) => { calls += 1; if (calls === 1) throw notFound(); return realGet(e); };
  authUsers.set("racer", { uid: "racer", email: "race@biz.com", emailVerified: false, providerData: [{ providerId: "password" }] });
  try {
    await assert.rejects(authFns.provisionSubAccountOwnerInternal("S1", "race@biz.com", { agencyId: "A" }), UNCONFIRMED);
  } finally {
    adminAuth.getUserByEmail = realGet;
  }
  assert.equal(get("SubAccount", "S1").owner_uid, undefined);
  assert.equal(get("Users", "racer"), undefined);
});

// --------------------------------------------------------------- ensureUserProfile

const signIn = (uid, token = {}) => authFns.ensureUserProfile.run({ auth: { uid, token: { email: `${uid}@x.com`, email_verified: true, ...token } }, data: {} });

test("sign-in: a suspended person with no agency stays suspended and gets no agency", async () => {
  put("Users", "sus", { email: "sus@x.com", role: "agency_owner", status: "suspended", agency_id: null, assigned_subaccounts: [] });
  const res = await signIn("sus");
  assert.equal(res.status, "suspended");
  assert.equal(get("Users", "sus").status, "suspended");
  assert.equal(get("Users", "sus").agency_id, null);
  assert.equal([...store.keys()].filter((k) => k.startsWith("Agency/")).length, 0, "no agency created");
  for (const status of ["removed", "disabled"]) {
    put("Users", "gone", { email: "gone@x.com", role: "agency_owner", status, agency_id: null });
    await signIn("gone");
    assert.equal(get("Users", "gone").status, status);
  }
});

test("sign-in: a self-sign-up without an agency still gets one (unchanged)", async () => {
  put("Users", "solo", { email: "solo@x.com", role: "agency_owner", status: "active", agency_id: null, assigned_subaccounts: [] });
  const res = await signIn("solo");
  assert.ok(res.agency_id);
  assert.equal(get("Users", "solo").status, "active");
});

// --------------------------------------------------------------- OTP

test("linkPhoneNumber never creates a profile (no merge-create for chat visitors, portal members, ...)", async () => {
  await assert.rejects(
    otp.linkPhoneNumber.run({ auth: { uid: "noProfile", token: {} }, data: { phoneNumber: "+15550004444", code: "123456" } }),
    /Finish setting up your account/,
  );
  assert.equal(get("Users", "noProfile"), undefined);
});

// --------------------------------------------------------------- review fixes: claiming, invites, credential links

test("1b: a member-portal login never claims a profile, a legacy invite or a sub-account - even after its memberships are revoked", async () => {
  put("Users", "placeholder1", { email: "x@victim.test", role: "sub_account_admin", agency_id: "A", status: "active", assigned_subaccounts: ["S1"] });
  put("User", "legacy", { email: "x@victim.test", role: "staff", agency_id: "A", account_id: "S1" });
  put("SubAccount", "S2", { name: "Two", agency_id: "A", owner_email: "x@victim.test" });
  // portal_login on the Auth record (token minted before the claim, or claim dropped from the token)
  authUsers.set("portalU", { uid: "portalU", email: "x@victim.test", emailVerified: true, customClaims: { portal_login: true }, providerData: [] });
  assert.deepEqual(await signIn("portalU", { email: "x@victim.test" }), { member: true });
  assert.deepEqual(await signIn("portalU", { email: "x@victim.test", portal_login: true }), { member: true });
  // a member created before portal_login existed: a Member bound to the uid is enough
  authUsers.set("oldMember", { uid: "oldMember", email: "x@victim.test", emailVerified: true, customClaims: {}, providerData: [] });
  put("Member", "m1", { uid: "oldMember", email: "x@victim.test", sub_account_id: "S9", status: "revoked" });
  assert.deepEqual(await signIn("oldMember", { email: "x@victim.test" }), { member: true });
  assert.equal(get("Users", "portalU"), undefined);
  assert.equal(get("Users", "oldMember"), undefined);
  assert.ok(get("Users", "placeholder1"), "the placeholder stays where it is");
  assert.equal(get("SubAccount", "S2").owner_uid, undefined);
  // with a staff profile: the owner_email self-heal is skipped for a portal login too
  put("Users", "staffPortal", { email: "y@victim.test", role: "staff", agency_id: "A", status: "active", assigned_subaccounts: [] });
  put("SubAccount", "S3", { name: "Three", agency_id: "A", owner_email: "y@victim.test" });
  await signIn("staffPortal", { email: "y@victim.test", portal_login: true });
  assert.equal(get("SubAccount", "S3").owner_uid, undefined);
  assert.deepEqual(get("Users", "staffPortal").assigned_subaccounts, []);
});

test("1c: a sign-in only takes over a profile that no live login owns, and only with a verified e-mail", async () => {
  // placeholder without an Auth user: a verified sign-in with the address claims it
  put("Users", "ph1", { email: "inv@corp.com", role: "staff", agency_id: "A", status: "active", assigned_subaccounts: ["S1"] });
  const res = await signIn("newUid", { email: "inv@corp.com" });
  assert.equal(res.role, "staff");
  assert.equal(get("Users", "ph1"), undefined);
  assert.equal(get("Users", "newUid").agency_id, "A");
  // a teammate's live login keeps its profile
  authUsers.set("mate", { uid: "mate", email: "mate@corp.com", emailVerified: true, providerData: [] });
  put("Users", "mate", { email: "mate@corp.com", role: "sub_account_admin", agency_id: "A", status: "active", assigned_subaccounts: ["S1"] });
  await assert.rejects(signIn("other", { email: "mate@corp.com" }), (e) => e.code === "failed-precondition" && /already belongs to another login/.test(e.message));
  assert.equal(get("Users", "mate").role, "sub_account_admin");
  assert.equal(get("Users", "other"), undefined);
  // so does a phone-only (phone_*) login matched by phone
  authUsers.set("phone_15550007777", { uid: "phone_15550007777", phoneNumber: "+15550007777", providerData: [] });
  put("Users", "phone_15550007777", { phone_number: "+15550007777", role: "staff", agency_id: "A", status: "active" });
  await assert.rejects(signIn("phoneThief", { email: null, email_verified: false, phone_number: "+15550007777" }), /already belongs to another login/);
  assert.ok(get("Users", "phone_15550007777"));
  // an unverified address (even signed in "with Google") claims nothing: placeholder, legacy invite, owner_email
  put("Users", "ph2", { email: "unv@corp.com", role: "staff", agency_id: "A", status: "active" });
  put("User", "leg2", { email: "unv@corp.com", role: "staff", agency_id: "A", account_id: "S1" });
  put("SubAccount", "S4", { name: "Four", agency_id: "A", owner_email: "unv@corp.com" });
  const r2 = await signIn("unv", { email: "unv@corp.com", email_verified: false, firebase: { sign_in_provider: "google.com" } });
  assert.notEqual(r2.agency_id, "A");
  assert.equal(r2.role, "agency_owner", "an ordinary new sign-up instead");
  assert.ok(get("Users", "ph2"));
  assert.equal(get("SubAccount", "S4").owner_uid, undefined);
});

test("1c: owner_email makes a verified sign-in admin only of an unowned sub-account of its own agency", async () => {
  put("SubAccount", "S5", { name: "Five", agency_id: "A", owner_email: "boss5@corp.com" });
  put("SubAccount", "S6", { name: "Six", agency_id: "B", owner_email: "boss5@corp.com" });
  put("SubAccount", "S7", { name: "Seven", agency_id: "A", owner_email: "boss5@corp.com", owner_uid: "someoneElse" });
  put("Users", "boss5", { email: "boss5@corp.com", role: "staff", agency_id: "A", status: "active", assigned_subaccounts: [] });
  await signIn("boss5", { email: "boss5@corp.com", email_verified: false, firebase: { sign_in_provider: "google.com" } });
  assert.deepEqual(get("Users", "boss5").assigned_subaccounts, [], "unverified: nothing");
  await signIn("boss5", { email: "boss5@corp.com" });
  assert.deepEqual(get("Users", "boss5").assigned_subaccounts, ["S5"]);
  assert.equal(get("SubAccount", "S5").owner_uid, "boss5");
  assert.equal(get("SubAccount", "S6").owner_uid, undefined, "another agency's sub-account");
  assert.equal(get("SubAccount", "S7").owner_uid, "someoneElse");
  // no profile: the unowned sub-account is claimed with a verified address, never one that has an owner
  put("SubAccount", "S8", { name: "Eight", agency_id: "A", owner_email: "fresh8@corp.com", owner_uid: "taken" });
  const r = await signIn("fresh8", { email: "fresh8@corp.com" });
  assert.equal(r.role, "agency_owner");
  assert.equal(get("SubAccount", "S8").owner_uid, "taken");
});

test("2: an invite matched by phone never writes the typed e-mail onto a profile that has none", async () => {
  authUsers.set("phoneMate", { uid: "phoneMate", phoneNumber: "+15550008888", emailVerified: false, providerData: [{ providerId: "phone", phoneNumber: "+15550008888" }] });
  put("Users", "phoneMate", { phone_number: "+15550008888", role: "staff", agency_id: "A", status: "active", assigned_subaccounts: [] });
  const res = await invite({ email: "attacker@evil.test", phoneNumber: "+15550008888" });
  assert.equal(res.member.uid, "phoneMate");
  assert.deepEqual(get("Users", "phoneMate").assigned_subaccounts, ["S1"]);
  assert.equal(get("Users", "phoneMate").email, undefined, "the typed address is not attached");
  assert.equal(sentEmails.length, 0, "nothing mailed to an address nobody confirmed for this login");
  // ...so signing up with that address later claims nothing
  const later = await signIn("attackerUid", { email: "attacker@evil.test" });
  assert.notEqual(later.agency_id, "A");
  assert.ok(get("Users", "phoneMate"));
  // the login's own verified address is filled in
  authUsers.set("phoneMate2", { uid: "phoneMate2", email: "pm2@corp.com", emailVerified: true, phoneNumber: "+15550006666", providerData: [{ providerId: "phone", phoneNumber: "+15550006666" }] });
  put("Users", "phoneMate2", { phone_number: "+15550006666", role: "staff", agency_id: "A", status: "active", assigned_subaccounts: [] });
  await invite({ email: "pm2@corp.com", phoneNumber: "+15550006666" });
  assert.equal(get("Users", "phoneMate2").email, "pm2@corp.com");
  // a phone-only login without a profile (step 4) does not get the typed address either
  authUsers.set("otpOnly", { uid: "otpOnly", phoneNumber: "+15550005151", providerData: [{ providerId: "phone", phoneNumber: "+15550005151" }] });
  sentEmails.length = 0;
  const r3 = await invite({ email: "typed@evil.test", phoneNumber: "+15550005151" });
  assert.equal(r3.member.uid, "otpOnly");
  assert.equal(get("Users", "otpOnly").email, null);
  assert.equal(sentEmails.length, 0);
});

test("3: a reused existing login is told it was added (no set-password link); a new login gets the link through the platform sender", async () => {
  authUsers.set("real", { uid: "real", email: "real@corp.com", emailVerified: true, providerData: [{ providerId: "password", email: "real@corp.com" }], metadata: { lastSignInTime: "2026-01-01T00:00:00Z" } });
  const res = await invite({ email: "real@corp.com" });
  assert.equal(res.isNew, false);
  assert.equal(sentEmails.length, 1);
  assert.ok(!JSON.stringify(sentEmails[0]).includes("oobCode"), "never a reset link for someone's own login");
  assert.equal(sentEmails[0].subject, "You now have access to Client One");
  assert.equal(get("Users", "real").must_change_password, false);
  sentEmails.length = 0;
  const fresh = await invite({ email: "fresh@corp.com" });
  assert.equal(fresh.isNew, true);
  assert.match(sentEmails[0].html, /oobCode=ONE-TIME/);
  assert.equal(sentEmails[0].platformSender, true);
  assert.equal(sentEmails[0].disableTracking, true);
  assert.equal(sentEmails[0].subAccountId, undefined, "never the sub-account's own SendGrid account");
});

test("3: resendStaffInvite only for a never-used login whose address is the profile's, through the platform sender", async () => {
  const resend = (uid) => authFns.resendStaffInvite.run(asAdmin({ accountId: "S1", uid }));
  const backdate = (uid) => put("Users", uid, { ...get("Users", uid), invite_sent_at: new Date(Date.now() - 120000).toISOString() });
  const { member } = await invite({ email: "fresh2@corp.com" });
  backdate(member.uid);
  sentEmails.length = 0;
  await resend(member.uid);
  assert.equal(sentEmails.length, 1);
  assert.match(sentEmails[0].html, /oobCode/);
  assert.equal(sentEmails[0].platformSender, true);
  assert.equal(sentEmails[0].disableTracking, true);
  // signed in since: refused
  authUsers.set(member.uid, { ...authUsers.get(member.uid), metadata: { lastSignInTime: "2026-02-02T00:00:00Z" } });
  backdate(member.uid);
  await assert.rejects(resend(member.uid), /already signed in/);
  // signs in with Google (linked): refused
  authUsers.set(member.uid, { ...authUsers.get(member.uid), metadata: {}, providerData: [{ providerId: "google.com", email: "fresh2@corp.com" }] });
  await assert.rejects(resend(member.uid), /already signed in/);
  // profile address differs from the login's: refused (the link would reset ANOTHER account)
  authUsers.set(member.uid, { ...authUsers.get(member.uid), providerData: [], email: "someone-else@corp.com" });
  await assert.rejects(resend(member.uid), /different email address/);
  assert.equal(sentEmails.length, 1);
});

test("3: a new sub-account owner gets the link through the platform sender; the SMS never carries it; a raced login gets a notice only", async () => {
  const sms = [];
  stubMod("src/twilioMessaging", { deliverSms: async (acc, m) => { sms.push({ acc, ...m }); } });
  const res = await authFns.provisionSubAccountOwnerInternal("S1", "brandnew@biz.com", { agencyId: "A", phoneNumber: "+15550001234" });
  assert.equal(res.isNew, true);
  assert.equal(sentEmails[0].platformSender, true);
  assert.equal(sentEmails[0].disableTracking, true);
  assert.equal(sentEmails[0].subAccountId, undefined);
  assert.match(sentEmails[0].html, /oobCode=ONE-TIME/);
  assert.equal(sms.length, 1);
  assert.ok(!sms[0].message.includes("oobCode") && !sms[0].message.includes("reset.example"), "no credential by SMS");
  assert.match(sms[0].message, /Check brandnew@biz\.com/);
  // the address got registered (and confirmed) between the lookup and createUser: notice only, no link, no password
  sentEmails.length = 0;
  const realGet = adminAuth.getUserByEmail;
  let calls = 0;
  adminAuth.getUserByEmail = async (e) => { calls += 1; if (calls === 1) throw notFound(); return realGet(e); };
  authUsers.set("racer2", { uid: "racer2", email: "race2@biz.com", emailVerified: true, providerData: [{ providerId: "password", email: "race2@biz.com" }] });
  try {
    const r = await authFns.provisionSubAccountOwnerInternal("S1", "race2@biz.com", { agencyId: "A" });
    assert.equal(r.isNew, false);
    assert.equal(r.tempPassword, undefined);
  } finally {
    adminAuth.getUserByEmail = realGet;
  }
  assert.equal(get("SubAccount", "S1").owner_uid, "racer2");
  assert.equal(sentEmails.length, 1);
  assert.ok(!JSON.stringify(sentEmails[0]).includes("oobCode") && !JSON.stringify(sentEmails[0]).includes("Nrt#"));
});

// --------------------------------------------------------------- no platform SendGrid (production today): Firebase Auth email

test("no platform sender: an invite asks Firebase Auth to email the set-password link; the sub-account sends a link-free notice", async () => {
  platformSender = null;
  const res = await invite({ email: "fb@corp.com" });
  assert.equal(res.isNew, true);
  assert.equal(res.emailSent, true);
  assert.equal(res.delivery, "firebase_auth");
  assert.equal(oobCalls.length, 1);
  assert.match(oobCalls[0].url, /^https:\/\/identitytoolkit\.googleapis\.com\/v1\/accounts:sendOobCode\?key=AIza/);
  assert.deepEqual(oobCalls[0].body, { requestType: "PASSWORD_RESET", email: "fb@corp.com", continueUrl: "https://nirantarcrm.web.app/login" });
  assert.equal(oobCalls[0].headers.Referer, "https://nirantarcrm.firebaseapp.com/");
  assert.equal(sentEmails.length, 1, "the branded notice");
  assert.equal(sentEmails[0].subAccountId, "S1", "through the sub-account's own sender");
  assert.equal(sentEmails[0].platformSender, undefined);
  assert.match(sentEmails[0].html, /Reset your password/);
  assertNoCredentialViaTenant();
  const profile = get("Users", res.member.uid);
  assert.equal(profile.must_change_password, false);
  assert.equal(profile.invite_delivery, "firebase_auth");
  // the tenant has no sender either: Firebase's email still counts, the notice is skipped
  tenantSenderWorks = false;
  sentEmails.length = 0;
  const r2 = await invite({ email: "fb2@corp.com" });
  assert.deepEqual([r2.emailSent, r2.delivery, sentEmails.length], [true, "firebase_auth", 0]);
  // Firebase refuses too: reported, never thrown
  oobError = "TOO_MANY_ATTEMPTS_TRY_LATER";
  const r3 = await invite({ email: "fb3@corp.com" });
  assert.equal(r3.emailSent, false);
  assert.equal(r3.delivery, null);
  assert.match(r3.emailError, /rate limiting/);
  assert.equal(get("Users", r3.member.uid).must_change_password, true);
});

test("platform sender fails: the link is not retried through the tenant; Firebase Auth emails it instead", async () => {
  const realSend = require("../src/email").sendEmailInternal;
  const email = require("../src/email");
  email.sendEmailInternal = async (m) => { if (m.platformSender) throw new Error("SendGrid: Unauthorized"); return realSend(m); };
  try {
    const res = await invite({ email: "pf@corp.com" });
    assert.equal(res.delivery, "firebase_auth");
    assert.equal(oobCalls.length, 1);
    assertNoCredentialViaTenant();
  } finally {
    email.sendEmailInternal = realSend;
  }
});

test("no platform sender: resendStaffInvite and a new owner use Firebase Auth's email; nothing credential-bearing via the tenant", async () => {
  platformSender = null;
  const { member } = await invite({ email: "again@corp.com" });
  put("Users", member.uid, { ...get("Users", member.uid), invite_sent_at: new Date(Date.now() - 120000).toISOString() });
  oobCalls.length = 0;
  const r = await authFns.resendStaffInvite.run(asAdmin({ accountId: "S1", uid: member.uid }));
  assert.equal(r.delivery, "firebase_auth");
  assert.deepEqual(oobCalls.map((c) => c.body.requestType), ["PASSWORD_RESET"]);

  const sms = [];
  stubMod("src/twilioMessaging", { deliverSms: async (acc, m) => { sms.push(m.message); } });
  oobCalls.length = 0;
  sentEmails.length = 0;
  const owner = await authFns.provisionSubAccountOwnerInternal("S1", "owner-fb@biz.com", { agencyId: "A", phoneNumber: "+15550001235" });
  assert.equal(owner.isNew, true);
  assert.equal(owner.emailSent, true);
  assert.equal(owner.delivery, "firebase_auth");
  assert.equal(owner.tempPassword, undefined);
  assert.deepEqual(oobCalls.map((c) => [c.body.requestType, c.body.email]), [["PASSWORD_RESET", "owner-fb@biz.com"]]);
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].subAccountId, "S1");
  assert.match(sentEmails[0].html, /Reset your password/);
  assert.ok(!sms.some((s) => /oobCode|reset/i.test(s)));
  assertNoCredentialViaTenant();
});

test("credentialMail: Identity Toolkit errors become readable messages; EMAIL_SIGNIN asks for an in-app link", async () => {
  oobError = "UNAUTHORIZED_DOMAIN : Domain not allowlisted by project";
  await assert.rejects(credentialMail.sendFirebaseAuthEmail({ requestType: "EMAIL_SIGNIN", email: "a@b.c", continueUrl: "https://evil.example/x" }), /authorized domain/);
  assert.deepEqual(oobCalls.at(-1).body, { requestType: "EMAIL_SIGNIN", email: "a@b.c", continueUrl: "https://evil.example/x", canHandleCodeInApp: true });
  oobError = "API_KEY_HTTP_REFERRER_BLOCKED";
  await assert.rejects(credentialMail.sendFirebaseAuthEmail({ requestType: "PASSWORD_RESET", email: "a@b.c" }), /FIREBASE_WEB_API_KEY/);
  oobError = "EMAIL_NOT_FOUND";
  await assert.rejects(credentialMail.sendFirebaseAuthEmail({ requestType: "PASSWORD_RESET", email: "a@b.c" }), /no login for this email/);
  // another project never uses production's key
  const saved = process.env.GCLOUD_PROJECT;
  process.env.GCLOUD_PROJECT = "some-staging";
  try {
    assert.equal(credentialMail.webApiKey(), null);
    process.env.FIREBASE_WEB_API_KEY = "AIzaStaging";
    assert.equal(credentialMail.webApiKey(), "AIzaStaging");
  } finally {
    delete process.env.FIREBASE_WEB_API_KEY;
    if (saved === undefined) delete process.env.GCLOUD_PROJECT; else process.env.GCLOUD_PROJECT = saved;
  }
});

test("8: a Microsoft sign-in does not prove the e-mail address", async () => {
  assert.deepEqual(authFns.EMAIL_PROVING_PROVIDERS, ["google.com", "apple.com"]);
  const ms = { email: "v@corp.com", emailVerified: false, providerData: [{ providerId: "microsoft.com", email: "v@corp.com" }] };
  assert.equal(authFns.existingLoginProblem(ms, { email: "v@corp.com" }), "unconfirmed");
  assert.equal(authFns.existingLoginProblem({ ...ms, providerData: [{ providerId: "apple.com", email: "v@corp.com" }] }, { email: "v@corp.com" }), null);
  authUsers.set("msU", { uid: "msU", ...ms });
  await assert.rejects(invite({ email: "v@corp.com" }), UNCONFIRMED);
  assert.equal(get("Users", "msU"), undefined);
});

test("OTP custom tokens carry the phone only - no role / agency claims", async () => {
  put("Users", "someAdmin", { role: "platform_admin", status: "active" });
  put("Users", "phoneUser", { role: "staff", status: "active", agency_id: "A", phone_number: "+15550005555" });
  authUsers.set("phoneUser", { uid: "phoneUser", phoneNumber: "+15550005555", providerData: [{ providerId: "phone", phoneNumber: "+15550005555" }] });
  await otp.resolveOrCreateOtpUser("+15550005555", { mode: "login" });
  assert.equal(tokens.length, 1);
  assert.deepEqual(tokens[0].claims, { phone: "+15550005555" });
});
