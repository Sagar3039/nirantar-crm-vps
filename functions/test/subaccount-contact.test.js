// Run with: cd functions && node --test test/subaccount-contact.test.js
// A sub-account's main email (= its owner / admin) and main phone change only after a code sent to the CURRENT one:
//  - only the sub-account's admins, its agency's owner and platform admins may start it; staff can't
//  - the code goes to the current main email (or is texted to the current main phone); a wrong code changes nothing
//  - the confirmation is one use, for this person and this sub-account only
//  - a new main email: its person becomes the admin (owner provisioning), the previous owner stays as staff, both told,
//    and it is in Audit Logs
//  - without a code: only the agency owner / platform admin, with a reason, logged
//  - assignSubAccountOwner can no longer be used to swap the owner around the code
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { makeDb } = require("./helpers/memoryDb");

const stubMod = (rel, exp) => { const abs = require.resolve(path.join(__dirname, "..", rel)); require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exp }; };

let db;
stubMod("src/lib/admin", { admin: { auth: () => ({}) }, db: { collection: (...a) => db.collection(...a), runTransaction: (...a) => db.runTransaction(...a), batch: (...a) => db.batch(...a) } });

const contact = require("../src/subAccountContact");
const sent = [];
const texted = [];
const provisioned = [];
const GOOD_SMS = "424242";
contact.deps.sendEmail = async (m) => { sent.push(m); return { success: true }; };
contact.deps.provisionOwner = async (accountId, email) => {
  provisioned.push({ accountId, email });
  const uid = email === "known@new.com" ? "uKnown" : `u_${email.split("@")[0]}`;
  await db.collection("SubAccount").doc(accountId).set({ owner_uid: uid, owner_email: email }, { merge: true });
  return { success: true, uid, isNew: email !== "known@new.com" };
};
contact.deps.otp = () => ({
  normalizePhoneNumber: (raw, cc) => { const d = String(raw).replace(/\D/g, ""); return String(raw).trim().startsWith("+") ? `+${d}` : `+${cc}${d}`; },
  enforceOtpSendRateLimit: async () => {},
  deliverSmsCode: async (phone) => { texted.push(phone); },
  checkSmsCode: async (phone, code) => { if (code !== GOOD_SMS) throw Object.assign(new Error("wrong"), { code: "invalid-argument" }); },
});

const call = (uid, data) => contact.subAccountContact.run({ auth: { uid, token: {} }, data, rawRequest: { headers: {}, ip: "127.0.0.1" } });
const lastCode = () => (String(sent[sent.length - 1]?.text || "").match(/\b(\d{6})\b/) || [])[1];
const audits = () => [...db.store.entries()].filter(([k]) => k.startsWith("AuditLog/")).map(([, v]) => v);

test.beforeEach(() => {
  sent.length = 0; texted.length = 0; provisioned.length = 0;
  db = makeDb({
    "SubAccount/S1": { name: "F2 Franchising", agency_id: "A", email: "old@owner.com", owner_email: "old@owner.com", owner_uid: "uOld", phone: "+19792432642", country: "US" },
    "Users/uOld": { role: "sub_account_admin", status: "active", agency_id: "A", assigned_subaccounts: ["S1"], subaccount_access: { S1: { role: "sub_account_admin" } } },
    "Users/uAdmin": { role: "sub_account_admin", status: "active", agency_id: "A", assigned_subaccounts: ["S1"], subaccount_access: { S1: { role: "sub_account_admin" } } },
    "Users/uStaff": { role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["S1"], subaccount_access: { S1: { role: "staff" } } },
    "Users/uOwnerA": { role: "agency_owner", status: "active", agency_id: "A" },
    "Users/uOwnerB": { role: "agency_owner", status: "active", agency_id: "B" },
  });
});

test("staff and other agencies can't touch the main contact", async () => {
  await assert.rejects(call("uStaff", { action: "options", accountId: "S1" }), (e) => e.code === "permission-denied");
  await assert.rejects(call("uOwnerB", { action: "options", accountId: "S1" }), (e) => e.code === "permission-denied");
  const opts = await call("uAdmin", { action: "options", accountId: "S1" });
  assert.deepEqual(opts.channels, { email: true, sms: true });
  assert.equal(opts.canOverride, false);
  assert.match(opts.phone, /42$/);
  assert.equal((await call("uOwnerA", { action: "options", accountId: "S1" })).canOverride, true);
});

test("new main email: code to the CURRENT email, new owner, previous owner kept as staff, both told, logged", async () => {
  const started = await call("uAdmin", { action: "start", accountId: "S1", channel: "email" });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "old@owner.com", "the code goes to the current main email");
  assert.equal(sent[0].subAccountId, "S1");
  assert.ok(started.sentTo && !started.sentTo.includes("old@owner.com"), "masked");
  const code = lastCode();
  await assert.rejects(call("uAdmin", { action: "verify", accountId: "S1", channel: "email", code: code === "000000" ? "111111" : "000000" }), /not right/);
  const { changeToken } = await call("uAdmin", { action: "verify", accountId: "S1", channel: "email", code });
  const done = await call("uAdmin", { action: "complete", accountId: "S1", changeToken, email: "New@Owner.com" });
  assert.equal(done.email, "new@owner.com");
  assert.deepEqual(provisioned, [{ accountId: "S1", email: "new@owner.com" }]);
  const sub = db.store.get("SubAccount/S1");
  assert.equal(sub.email, "new@owner.com");
  assert.equal(sub.owner_email, "new@owner.com");
  assert.equal(db.store.get("Users/uOld").subaccount_access.S1.role, "staff");
  assert.ok(db.store.get("Users/uOld").assigned_subaccounts.includes("S1"), "the previous owner keeps access as staff");
  assert.equal(done.owner.previousOwnerKeptAsStaff, true);
  assert.ok(sent.some((m) => m.to === "old@owner.com" && /main email was changed/i.test(m.subject)), "the old address is told");
  const log = audits().find((a) => a.action === "subaccount.main_email_changed");
  assert.ok(log, "audit entry");
  // One use only.
  await assert.rejects(call("uAdmin", { action: "complete", accountId: "S1", changeToken, email: "other@x.com" }), (e) => e.details?.reason === "token_invalid");
});

test("the confirmation is bound to the person and the sub-account", async () => {
  await call("uAdmin", { action: "start", accountId: "S1", channel: "email" });
  const { changeToken } = await call("uAdmin", { action: "verify", accountId: "S1", channel: "email", code: lastCode() });
  await assert.rejects(call("uOwnerA", { action: "complete", accountId: "S1", changeToken, email: "x@y.com" }), (e) => e.details?.reason === "token_invalid");
  assert.equal(db.store.get("SubAccount/S1").email, "old@owner.com");
});

test("new main phone: code texted to the CURRENT phone", async () => {
  await call("uAdmin", { action: "start", accountId: "S1", channel: "sms" });
  assert.deepEqual(texted, ["+19792432642"]);
  await assert.rejects(call("uAdmin", { action: "verify", accountId: "S1", channel: "sms", code: "111111" }), /not right/);
  const { changeToken } = await call("uAdmin", { action: "verify", accountId: "S1", channel: "sms", code: GOOD_SMS });
  const done = await call("uAdmin", { action: "complete", accountId: "S1", changeToken, phone: "+1 (555) 010-2030" });
  assert.equal(done.phone, "+15550102030");
  assert.equal(db.store.get("SubAccount/S1").phone, "+15550102030");
  assert.equal(provisioned.length, 0, "a phone change never changes the owner");
  assert.ok(audits().some((a) => a.action === "subaccount.main_phone_changed"));
});

test("without a code: only the agency owner, with a reason, and it is logged as an override", async () => {
  await assert.rejects(call("uAdmin", { action: "complete", accountId: "S1", override: { reason: "lost the mailbox" }, email: "a@b.com" }), (e) => e.code === "permission-denied");
  await assert.rejects(call("uOwnerA", { action: "complete", accountId: "S1", override: { reason: "no" }, email: "a@b.com" }), /reason|why/i);
  const done = await call("uOwnerA", { action: "complete", accountId: "S1", override: { reason: "the old mailbox was deleted" }, email: "known@new.com" });
  assert.equal(done.email, "known@new.com");
  const log = audits().find((a) => a.action === "subaccount.main_email_changed");
  assert.match(log.summary, /override/);
  assert.equal(log.metadata.confirmed_by, "override");
  assert.ok(sent.some((m) => m.to === "known@new.com" && /now the admin/i.test(m.subject)), "an existing login is told it is the admin now");
});

test("the same email, or a bad one, changes nothing", async () => {
  await assert.rejects(call("uOwnerA", { action: "complete", accountId: "S1", override: { reason: "testing reasons" }, email: "OLD@owner.com" }), /already the main email/);
  await assert.rejects(call("uOwnerA", { action: "complete", accountId: "S1", override: { reason: "testing reasons" }, email: "not-an-email" }), /valid/);
  await assert.rejects(call("uOwnerA", { action: "complete", accountId: "S1", override: { reason: "testing reasons" } }), /either the email or the phone/);
  assert.equal(provisioned.length, 0);
});

test("currentContact reads the main email and phone", () => {
  assert.deepEqual(contact.currentContact({ email: " A@B.com ", phone: "+1 555 010 2030" }), { email: "a@b.com", phone: "+1 555 010 2030" });
  assert.deepEqual(contact.currentContact({ owner_email: "o@b.com" }), { email: "o@b.com", phone: "" });
  assert.deepEqual(contact.currentContact({ email: "nope", phone: "12" }), { email: "", phone: "" });
});
