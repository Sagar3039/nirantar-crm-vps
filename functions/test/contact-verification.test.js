// Run with: cd functions && node --test test/contact-verification.test.js
// Verifying my own email and phone (so a password reset code can reach them), and what admins see about it:
// contactStatus (the shared rule), authEmail verify_email_code, linkPhoneNumber moving the login's phone, and
// listUsers' read-only contact_verification.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { makeDb } = require("./helpers/memoryDb");

const stubMod = (rel, exp) => { const abs = require.resolve(path.join(__dirname, "..", rel)); require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exp }; };

// Placeholder Twilio settings: the client below is a fake, nothing reaches Twilio.
process.env.TWILIO_ACCOUNT_SID = "AC-test-placeholder";
process.env.TWILIO_AUTH_TOKEN = "test-placeholder";
process.env.TWILIO_VERIFY_SERVICE_SID = "VA-test-placeholder";

const db = makeDb();
const { store } = db;
const authUsers = new Map();
const notFound = () => Object.assign(new Error("not found"), { code: "auth/user-not-found" });
const adminAuth = {
  getUser: async (uid) => { if (!authUsers.has(uid)) throw notFound(); return authUsers.get(uid); },
  getUsers: async (ids) => ({ users: ids.map(({ uid }) => authUsers.get(uid)).filter(Boolean), notFound: [] }),
  getUserByEmail: async (e) => { const u = [...authUsers.values()].find((x) => x.email === e); if (!u) throw notFound(); return u; },
  getUserByPhoneNumber: async (p) => { const u = [...authUsers.values()].find((x) => x.phoneNumber === p); if (!u) throw notFound(); return u; },
  updateUser: async (uid, p) => {
    if (p.phoneNumber && [...authUsers.values()].some((u) => u.uid !== uid && u.phoneNumber === p.phoneNumber)) {
      throw Object.assign(new Error("taken"), { code: "auth/phone-number-already-exists" });
    }
    authUsers.set(uid, { ...authUsers.get(uid), ...p });
    return authUsers.get(uid);
  },
};
stubMod("src/lib/admin", { admin: { auth: () => adminAuth }, db });
const sentEmails = [];
let platformSender = { provider: "ses", test_mode: false };
stubMod("src/email", {
  platformEmailSettings: async () => platformSender,
  sendEmailInternal: async (m) => { sentEmails.push(m); return { success: true }; },
});
stubMod("src/billing/hooks", { checkLimit: async () => {}, checkModule: async () => {}, requireModule: async () => {}, onUsageEvent: async () => {} });

const GOOD_SMS_CODE = "424242";
const fakeTwilio = () => ({
  verify: { v2: { services: () => ({
    fetch: async () => ({ friendlyName: "Nirantar CRM" }),
    update: async () => ({}),
    verifications: { create: async () => ({ status: "pending" }) },
    verificationChecks: { create: async (p) => ({ status: p.code === GOOD_SMS_CODE ? "approved" : "pending" }) },
  }) } },
});
const twilioPath = require.resolve("twilio", { paths: [path.join(__dirname, "..", "src")] });
require.cache[twilioPath] = { id: twilioPath, filename: twilioPath, loaded: true, exports: fakeTwilio };

require("../src/lib/credentialMail").deps.wait = async () => {};
const { contactStatus } = require("../src/lib/contactVerification");
const { authEmail } = require("../src/authEmail");
const { linkPhoneNumber } = require("../src/otp");
const { listUsers } = require("../src/auth");

const realNow = Date.now;
let clock = realNow();
Date.now = () => clock;
test.after(() => { Date.now = realNow; });

const EMAIL = "pat@corp.com";
const PHONE = "+919876543210";
const rawRequest = { headers: { "x-forwarded-for": "9.9.9.9, 1.1.1.1" } };
const me = (uid = "u1") => ({ auth: { uid, token: {} }, rawRequest });
const verifyEmail = (data, uid) => authEmail.run({ ...me(uid), data: { action: "verify_email_code", ...data } });
const lastCode = () => sentEmails.at(-1).text.match(/^(\d{6})$/m)[1];
const addLogin = (uid, login = {}, profile = {}) => {
  authUsers.set(uid, { uid, email: EMAIL, emailVerified: false, providerData: [{ providerId: "password" }], metadata: {}, ...login });
  store.set(`Users/${uid}`, { email: login.email === undefined ? EMAIL : login.email, role: "staff", agency_id: "agA", status: "active", display_name: "Pat", ...profile });
};

test.beforeEach(() => {
  store.clear(); authUsers.clear(); sentEmails.length = 0;
  platformSender = { provider: "ses", test_mode: false };
  clock += 24 * 3600000;
  store.set("Agency/agA", { name: "Agency A" });
});

test("contactStatus: a confirmed address or a proven number; never a number typed on a profile", () => {
  assert.deepEqual(contactStatus({ email: "Pat@Corp.com", emailVerified: true }, {}), { email: EMAIL, emailVerified: true, phone: null, phoneVerified: false, canResetByCode: true });
  assert.equal(contactStatus({ email: EMAIL, providerData: [{ providerId: "google.com", email: EMAIL }] }, {}).emailVerified, true, "Google proves its address");
  assert.equal(contactStatus({ email: EMAIL, providerData: [{ providerId: "microsoft.com", email: EMAIL }] }, {}).emailVerified, false);
  const typed = contactStatus({ email: EMAIL }, { phone_number: PHONE });
  assert.deepEqual([typed.phone, typed.phoneVerified, typed.canResetByCode], [PHONE, false, false]);
  assert.equal(contactStatus({ email: EMAIL }, { phone_number: PHONE, phone_verified: PHONE }).phoneVerified, true);
  assert.equal(contactStatus({ email: EMAIL, phoneNumber: PHONE }, {}).phoneVerified, true, "the login's own phone");
  assert.equal(contactStatus({ email: EMAIL }, { phone_verified: "98765" }).phoneVerified, false, "only a full E.164 number");
});

test("email by code: emailed through the platform sender, checked once, and the login's address is confirmed", async () => {
  addLogin("u1");
  const sent = await verifyEmail({ step: "send" });
  assert.equal(sent.sent, true);
  const mail = sentEmails.at(-1);
  assert.deepEqual([mail.to, mail.platformSender, mail.category], [EMAIL, true, "verify_email_code"]);
  const code = lastCode();
  assert.ok(!JSON.stringify(sent).includes(code) && !JSON.stringify([...store]).includes(code), "the code is only in the email");
  await assert.rejects(verifyEmail({ step: "check", code: code === "000000" ? "000001" : "000000" }), /not right or has expired/);
  assert.equal(authUsers.get("u1").emailVerified, false);
  assert.deepEqual(await verifyEmail({ step: "check", code }), { ok: true, verified: true });
  assert.equal(authUsers.get("u1").emailVerified, true);
  assert.deepEqual(await verifyEmail({ step: "send" }), { ok: true, verified: true, already_verified: true });
  assert.equal(sentEmails.length, 1, "nothing more to send once confirmed");
});

test("email by code: a code for the old address does not confirm a new one", async () => {
  addLogin("u1");
  await verifyEmail({ step: "send" });
  const code = lastCode();
  authUsers.set("u1", { ...authUsers.get("u1"), email: "new@corp.com" });
  await assert.rejects(verifyEmail({ step: "check", code }), /not right or has expired/);
  assert.equal(authUsers.get("u1").emailVerified, false);
});

test("email by code while AWS is in test mode: refused, pointing to the confirmation link", async () => {
  addLogin("u1");
  platformSender = { provider: "ses", test_mode: true };
  await assert.rejects(verifyEmail({ step: "send" }), (err) => err.details?.reason === "use_link");
  assert.equal(sentEmails.length, 0);
});

test("email by code: only for the signed-in person, and only with an address", async () => {
  await assert.rejects(authEmail.run({ rawRequest, data: { action: "verify_email_code", step: "send" } }), /signed in/);
  addLogin("u2", { email: undefined }, { email: null });
  await assert.rejects(verifyEmail({ step: "send" }, "u2"), /no email address/);
});

test("phone: a texted code proves it; the profile and the login's own phone both move to it", async () => {
  addLogin("u1", { phoneNumber: "+15550001111" }, { phone_number: "+15550001111", phone_verified: "+15550001111" });
  await assert.rejects(linkPhoneNumber.run({ ...me(), data: { phoneNumber: PHONE, code: "111111" } }), /Invalid verification code/);
  assert.equal(store.get("Users/u1").phone_verified, "+15550001111", "a wrong code changes nothing");
  await linkPhoneNumber.run({ ...me(), data: { phoneNumber: "98765 43210", code: GOOD_SMS_CODE, countryCode: "91" } });
  assert.equal(store.get("Users/u1").phone_number, PHONE);
  assert.equal(store.get("Users/u1").phone_verified, PHONE);
  assert.equal(authUsers.get("u1").phoneNumber, PHONE, "texted sign-in and reset codes follow the new number");
});

test("phone: a number another login already has is refused, and nothing changes", async () => {
  addLogin("u1", {}, { phone_number: "+15550002222" });
  authUsers.set("other", { uid: "other", phoneNumber: PHONE }); // a phone-only login without a team profile
  await assert.rejects(linkPhoneNumber.run({ ...me(), data: { phoneNumber: PHONE, code: GOOD_SMS_CODE } }), /already linked to another account/);
  assert.equal(store.get("Users/u1").phone_number, "+15550002222");
  assert.equal(store.get("Users/u1").phone_verified, undefined);
  assert.equal(authUsers.get("u1").phoneNumber, undefined);
});

test("listUsers: each person's verified email / phone, as flags only, for admins", async () => {
  addLogin("admin", { email: "boss@corp.com", emailVerified: true }, { email: "boss@corp.com", role: "agency_owner" });
  addLogin("staffA", { email: "a@corp.com" }, { email: "a@corp.com", phone_number: PHONE }); // typed phone, nothing verified
  addLogin("staffB", { email: "b@corp.com", phoneNumber: "+15550003333" }, { email: "b@corp.com" });
  store.set("Users/ghost", { email: "g@corp.com", role: "staff", agency_id: "agA", status: "pending" }); // no login
  store.set("Users/elsewhere", { email: "x@other.com", role: "staff", agency_id: "agB", status: "active" });
  const { users } = await listUsers.run({ ...me("admin"), data: {} });
  const byId = Object.fromEntries(users.map((u) => [u.id, u.contact_verification]));
  assert.deepEqual(Object.keys(byId).sort(), ["admin", "ghost", "staffA", "staffB"], "only the caller's agency");
  assert.deepEqual(byId.admin, { email: true, phone: false, has_email: true, has_phone: false });
  assert.deepEqual(byId.staffA, { email: false, phone: false, has_email: true, has_phone: true });
  assert.deepEqual(byId.staffB, { email: false, phone: true, has_email: true, has_phone: true });
  assert.equal(byId.ghost, null, "no login to read");
  const b = users.find((u) => u.id === "staffB");
  assert.ok(!JSON.stringify(b).includes("+15550003333"), "the login's own number is not added to what the profile shows");
  await assert.rejects(listUsers.run({ ...me("staffA"), data: {} }), /platform admin or agency owner/);
});
