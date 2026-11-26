// Run with: cd functions && node --test test/team-scope.test.js
// Managing people from a sub-account (My Staff) and from the Team page:
//  - the owner of ANOTHER agency who joined a sub-account is managed there like any member, but only their entry for
//    that sub-account: never their profile, account-wide role or agency; the owner of the sub-account's OWN agency
//    stays off-limits to its admins
//  - becoming a platform admin / agency owner clears per-sub-account limits that would otherwise outrank the new role
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { makeDb, FieldValue } = require("./helpers/memoryDb");

const stubMod = (rel, exp) => { const abs = require.resolve(path.join(__dirname, "..", rel)); require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exp }; };

let db;
const proxyDb = {
  collection: (...a) => db.collection(...a),
  runTransaction: (...a) => db.runTransaction(...a),
  getAll: (...a) => db.getAll(...a),
  batch() {
    const ops = [];
    return {
      set: (ref, data, opts) => { ops.push(() => ref.set(data, opts)); },
      update: (ref, data) => { ops.push(() => ref.update(data)); },
      delete: (ref) => { ops.push(() => ref.delete()); },
      async commit() { for (const op of ops) await op(); },
    };
  },
};
require.cache[require.resolve("firebase-admin/firestore")] = { id: "fs", filename: "fs", loaded: true, exports: { FieldValue } };
stubMod("src/lib/admin", { admin: { auth: () => ({}) }, db: proxyDb });
stubMod("src/email", { sendEmailInternal: async () => true, platformEmailSettings: async () => null });
stubMod("src/billing/hooks", { checkLimit: async () => {} });

const authFns = require("../src/auth");

const call = (fn, uid, data) => authFns[fn].run({ auth: { uid, token: {} }, data });
const user = (uid) => db.store.get(`Users/${uid}`);
const refused = (p, re = /./) => assert.rejects(p, (e) => e.code === "permission-denied" && re.test(e.message));

test.beforeEach(() => {
  db = makeDb({
    "SubAccount/S1": { name: "One", agency_id: "A" },
    "SubAccount/S2": { name: "Two", agency_id: "A" },
    "SubAccount/S3": { name: "Three", agency_id: "B" },
    "Users/pa": { role: "platform_admin", status: "active" },
    "Users/ownerA": { role: "agency_owner", status: "active", agency_id: "A", email: "a@a.com" },
    "Users/coOwnerA": { role: "agency_owner", status: "active", agency_id: "A", email: "co@a.com", assigned_subaccounts: ["S1"] },
    "Users/adminS1": { role: "sub_account_admin", status: "active", agency_id: "A", assigned_subaccounts: ["S1"] },
    "Users/staffA": { role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["S1"], display_name: "Sam" },
    // Owner of agency B, invited into S1 as staff.
    "Users/ownerB": {
      role: "agency_owner", status: "active", agency_id: "B", email: "b@b.com", display_name: "Bea",
      assigned_subaccounts: ["S1"], subaccount_access: { S1: { role: "staff" } },
    },
  });
});

test("an S1 admin can change and disable the S1 entry of another agency's owner, never their profile, role or agency", async () => {
  await call("updateSubAccountStaff", "adminS1", {
    accountId: "S1", uid: "ownerB", role: "viewer", status: "suspended",
    permissions: { contacts: { enabled: true, delete_contacts: false } },
    profile: { display_name: "Renamed", restrict_assigned_data: true, phone_number: "+15550001111" },
  });
  const b = user("ownerB");
  assert.equal(b.subaccount_access.S1.role, "viewer");
  assert.equal(b.subaccount_access.S1.status, "suspended");
  assert.equal(b.subaccount_access.S1.permissions.contacts.delete, false);
  assert.deepEqual(b.assigned_subaccounts, [], "no longer assigned to S1");
  assert.equal(b.role, "agency_owner");
  assert.equal(b.agency_id, "B");
  assert.equal(b.display_name, "Bea", "account-wide profile fields belong to their own agency");
  assert.equal(b.restrict_assigned_data, undefined);
  assert.equal(b.phone_number, undefined);
});

test("the owner of the sub-account's agency removes another agency's owner from S1; their own agency is untouched", async () => {
  await call("removeSubAccountStaff", "ownerA", { accountId: "S1", uid: "ownerB" });
  const b = user("ownerB");
  assert.equal(b.subaccount_access.S1, undefined);
  assert.deepEqual(b.assigned_subaccounts, []);
  assert.equal(b.role, "agency_owner");
  assert.equal(b.agency_id, "B");
});

test("the owner of THIS sub-account's agency stays managed from the agency Team page only", async () => {
  await refused(call("updateSubAccountStaff", "adminS1", { accountId: "S1", uid: "coOwnerA", status: "suspended" }), /agency Team page/);
  await refused(call("removeSubAccountStaff", "adminS1", { accountId: "S1", uid: "coOwnerA" }), /agency Team page/);
  assert.equal(user("coOwnerA").subaccount_access, undefined);
  // Their own agency's owner can.
  await call("updateSubAccountStaff", "ownerA", { accountId: "S1", uid: "coOwnerA", role: "staff" });
  assert.equal(user("coOwnerA").subaccount_access.S1.role, "staff");
});

test("members of the sub-account's own agency keep getting their profile edited from My Staff", async () => {
  await call("updateSubAccountStaff", "adminS1", { accountId: "S1", uid: "staffA", profile: { display_name: "Samuel", restrict_assigned_data: true } });
  assert.equal(user("staffA").display_name, "Samuel");
  assert.equal(user("staffA").restrict_assigned_data, true);
});

test("becoming platform admin clears per-sub-account roles, permissions and 'only assigned data'", async () => {
  db.store.set("Users/staffA", {
    ...user("staffA"), permissions: { contacts: { delete: false } }, restrict_assigned_data: true,
    subaccount_access: { S1: { role: "viewer" } },
  });
  await call("setUserStatus", "pa", { uid: "staffA", role: "platform_admin", permissions: { contacts: { delete: false } } });
  const p = user("staffA");
  assert.equal(p.role, "platform_admin");
  assert.equal(p.agency_id, null);
  assert.equal(p.subaccount_access, undefined);
  assert.equal(p.permissions, undefined);
  assert.equal(p.restrict_assigned_data, undefined);
});

test("becoming agency owner clears the entries for their own agency's sub-accounts, keeps other agencies' ones", async () => {
  db.store.set("Users/staffA", {
    ...user("staffA"),
    subaccount_access: { S1: { role: "viewer" }, S2: { role: "staff", permissions: { contacts: { enabled: false } } }, S3: { role: "staff" } },
  });
  await call("setUserStatus", "pa", { uid: "staffA", role: "agency_owner" });
  const p = user("staffA");
  assert.equal(p.role, "agency_owner");
  assert.deepEqual(Object.keys(p.subaccount_access), ["S3"]);
  // Moved to agency B at the same time: then B's sub-accounts are their own.
  db.store.set("Users/staffA", { ...p, role: "staff", subaccount_access: { S1: { role: "staff" }, S3: { role: "viewer" } } });
  await call("setUserStatus", "pa", { uid: "staffA", role: "agency_owner", agency_id: "B" });
  assert.deepEqual(Object.keys(user("staffA").subaccount_access), ["S1"]);
});

test("other role changes leave per-sub-account entries alone", async () => {
  db.store.set("Users/staffA", { ...user("staffA"), subaccount_access: { S1: { role: "viewer" } } });
  await call("setUserStatus", "ownerA", { uid: "staffA", role: "sub_account_admin" });
  assert.deepEqual(user("staffA").subaccount_access, { S1: { role: "viewer" } });
});

test("a per-sub-account role applies exactly to the chosen sub-accounts of the chosen agency; other agencies' roles stay", async () => {
  db.store.set("Users/staffA", {
    ...user("staffA"), assigned_subaccounts: ["S1", "S3"],
    subaccount_access: { S1: { role: "viewer", permissions: { contacts: { delete: false } }, assigned_at: "t0" }, S3: { role: "staff" } },
  });
  await call("setUserStatus", "pa", { uid: "staffA", role: "sub_account_admin", agency_id: "A", assigned_subaccounts: ["S2"], scoped_role: true });
  const p = user("staffA");
  assert.equal(p.role, "sub_account_admin");
  assert.deepEqual([...p.assigned_subaccounts].sort(), ["S2", "S3"], "S1 (agency A, not chosen) is dropped, S3 (agency B) kept");
  assert.deepEqual(Object.keys(p.subaccount_access).sort(), ["S2", "S3"]);
  assert.equal(p.subaccount_access.S2.role, "sub_account_admin");
  assert.equal(p.subaccount_access.S3.role, "staff", "their role in another agency's sub-account is untouched");

  // Back to staff in S1 and S2: S1 gets the role; permissions they had in a chosen one are kept.
  db.store.set("Users/staffA", { ...user("staffA"), subaccount_access: { ...user("staffA").subaccount_access, S2: { role: "sub_account_admin", permissions: { x: 1 }, assigned_at: "t1" } } });
  await call("setUserStatus", "pa", { uid: "staffA", role: "staff", agency_id: "A", assigned_subaccounts: ["S1", "S2"], scoped_role: true });
  const q = user("staffA");
  assert.equal(q.subaccount_access.S1.role, "staff");
  assert.deepEqual(q.subaccount_access.S2, { role: "staff", permissions: { x: 1 }, assigned_at: "t1" });
});

test("a per-sub-account role needs an agency and at least one of its sub-accounts", async () => {
  const bad = (data, re) => assert.rejects(call("setUserStatus", "pa", { uid: "staffA", ...data }), (e) => re.test(e.message));
  await bad({ role: "staff", agency_id: "A", assigned_subaccounts: [], scoped_role: true }, /at least one sub-account/);
  await bad({ role: "staff", assigned_subaccounts: ["S1"], scoped_role: true }, /Choose the agency/);
  await bad({ role: "agency_owner", agency_id: "A", assigned_subaccounts: ["S1"], scoped_role: true }, /Sub-Account Admin, Staff or Viewer/);
  await bad({ role: "staff", agency_id: "A", assigned_subaccounts: ["S3"], scoped_role: true }, /does not belong to this agency/);
  // An agency owner can't hand out another agency's sub-accounts either.
  await assert.rejects(call("setUserStatus", "ownerA", { uid: "staffA", role: "staff", agency_id: "B", assigned_subaccounts: ["S3"], scoped_role: true }), (e) => e.code === "permission-denied");
});
