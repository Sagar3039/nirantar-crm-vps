// Run with: cd functions && node --test test/guard-isolation.test.js
// Verifies strict agency isolation in requireAccountAccess using an in-memory Firestore stub.
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

const store = { Users: {}, SubAccount: {} };
const adminPath = require.resolve(path.join(__dirname, "../src/lib/admin"));
require.cache[adminPath] = {
  id: adminPath,
  filename: adminPath,
  loaded: true,
  exports: {
    db: {
      collection: (name) => ({
        doc: (id) => ({
          get: async () => ({ exists: Boolean(store[name]?.[id]), id, data: () => store[name]?.[id] }),
        }),
      }),
    },
  },
};
const guard = require("../src/lib/guard");

const req = (uid) => ({ auth: { uid } });
const denied = async (p) => assert.rejects(p, (e) => e.code === "permission-denied" || e.code === "not-found");

test.beforeEach(() => {
  store.Users = {
    pa: { role: "platform_admin", status: "active" },
    ownerA: { role: "agency_owner", status: "active", agency_id: "A" },
    ownerB: { role: "agency_owner", status: "active", agency_id: "B" },
    adminA: { role: "sub_account_admin", status: "active", agency_id: "A", assigned_subaccounts: ["a1"] },
    adminNone: { role: "sub_account_admin", status: "active", agency_id: "A", assigned_subaccounts: [] },
    staffA: { role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["a1"] },
    forged: { role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["b1"] },
    noAgency: { role: "agency_owner", status: "active" },
    pending: { role: "agency_owner", status: "pending", agency_id: "A" },
  };
  store.SubAccount = {
    a1: { agency_id: "A" },
    a2: { agency_id: "A" },
    b1: { agency_id: "B" },
    orphan: {},
  };
});

test("agency owner reaches every sub-account of their OWN agency (regression: ReferenceError)", async () => {
  assert.strictEqual(await guard.requireAccountAccess(req("ownerA"), "a1"), "a1");
  assert.strictEqual(await guard.requireAccountAccess(req("ownerA"), "a2"), "a2");
});

test("agency owner cannot reach another agency's sub-account or orphans", async () => {
  await denied(guard.requireAccountAccess(req("ownerA"), "b1"));
  await denied(guard.requireAccountAccess(req("ownerB"), "a1"));
  await denied(guard.requireAccountAccess(req("ownerA"), "orphan"));
});

test("platform admin reaches everything", async () => {
  for (const id of ["a1", "b1", "orphan"]) assert.strictEqual(await guard.requireAccountAccess(req("pa"), id), id);
});

test("sub-account admin / staff only reach assigned sub-accounts", async () => {
  assert.strictEqual(await guard.requireAccountAccess(req("adminA"), "a1"), "a1");
  await denied(guard.requireAccountAccess(req("adminA"), "a2"));
  await denied(guard.requireAccountAccess(req("adminNone"), "a1"));
  assert.strictEqual(await guard.requireAccountAccess(req("staffA"), "a1"), "a1");
  await denied(guard.requireAccountAccess(req("staffA"), "a2"));
});

test("a forged cross-agency assignment is refused", async () => {
  await denied(guard.requireAccountAccess(req("forged"), "b1"));
});

test("users without an agency / inactive users are refused", async () => {
  await denied(guard.requireAccountAccess(req("noAgency"), "a1"));
  await assert.rejects(guard.requireAccountAccess(req("pending"), "a1"));
});

test("agency_default: owners get THEIR OWN key, never the platform record", async () => {
  assert.strictEqual(await guard.requireAccountAccess(req("ownerA"), "agency_default"), "agency_default:A");
  assert.strictEqual(await guard.requireAccountAccess(req("ownerB"), "agency_default"), "agency_default:B");
  assert.strictEqual(await guard.requireAccountAccess(req("pa"), "agency_default"), "agency_default");
  await denied(guard.requireAccountAccess(req("ownerA"), "agency_default:B"));
  await denied(guard.requireAccountAccess(req("adminA"), "agency_default"));
  await denied(guard.requireAccountAccess(req("staffA"), "agency_default"));
});

test("validate pseudo-account is for owners / platform admins only", async () => {
  assert.strictEqual(await guard.requireAccountAccess(req("ownerA"), "validate"), "validate");
  await denied(guard.requireAccountAccess(req("staffA"), "validate"));
});

// ---- sign-in identity hardening -------------------------------------------------------------

test("an e-mail on your profile never makes you owner of a sub-account (any agency)", async () => {
  // Users.email used to be user-editable and matched against SubAccount.email / owner_email.
  store.Users.squatter = { role: "staff", status: "active", agency_id: "A", email: "owner@client-b.com", assigned_subaccounts: [] };
  store.SubAccount.b1 = { agency_id: "B", email: "owner@client-b.com", owner_email: "owner@client-b.com" };
  store.SubAccount.a2 = { agency_id: "A", email: "owner@client-b.com" };
  await denied(guard.requireAccountAccess(req("squatter"), "b1"));
  await denied(guard.requireAccountAccess(req("squatter"), "a2"));
  await denied(guard.requireSubAccountAdmin(req("squatter"), "a2"));
});

test("the server-stamped owner_uid is what makes someone the sub-account owner", async () => {
  store.Users.realOwner = { role: "staff", status: "active", agency_id: "A", assigned_subaccounts: [] };
  store.SubAccount.a2 = { agency_id: "A", owner_uid: "realOwner" };
  assert.strictEqual(await guard.requireAccountAccess(req("realOwner"), "a2"), "a2");
  const res = await guard.requireSubAccountAdmin(req("realOwner"), "a2");
  assert.strictEqual(res.accountId, "a2");
});

test("admin of sub-account A is NOT admin of B where they are only staff", async () => {
  store.Users.mixed = {
    role: "sub_account_admin", status: "active", agency_id: "A", assigned_subaccounts: ["a1", "a2"],
    subaccount_access: { a1: { role: "sub_account_admin" }, a2: { role: "staff" } },
  };
  assert.strictEqual(guard.isSubAccountAdmin(store.Users.mixed, "a1"), true);
  assert.strictEqual(guard.isSubAccountAdmin(store.Users.mixed, "a2"), false);
  await denied(guard.requireSubAccountAdmin(req("mixed"), "a2"));
});

test("a member disabled in a sub-account loses access there, even with a scoped admin role", async () => {
  store.Users.disabledAdmin = {
    role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["a2"],
    subaccount_access: { a1: { role: "sub_account_admin", status: "suspended" }, a2: { role: "staff", status: "active" } },
  };
  await denied(guard.requireAccountAccess(req("disabledAdmin"), "a1"));
  await denied(guard.requireSubAccountAdmin(req("disabledAdmin"), "a1"));
  assert.strictEqual(await guard.requireAccountAccess(req("disabledAdmin"), "a2"), "a2", "other sub-accounts are untouched");
  store.SubAccount.a1 = { agency_id: "A", owner_uid: "disabledAdmin" };
  await denied(guard.requireAccountAccess(req("disabledAdmin"), "a1"));
});
