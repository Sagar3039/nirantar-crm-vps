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

// ---- requireActiveUser: explicit approval, known role, no chat tokens ------------------------------

test("a profile with NO status is refused (a missing status no longer counts as active)", async () => {
  store.Users.noStatus = { role: "agency_owner", agency_id: "A" };
  await assert.rejects(guard.requireActiveUser(req("noStatus")), (e) => e.code === "permission-denied");
  await denied(guard.requireAccountAccess(req("noStatus"), "a1"));
  store.Users.oddStatus = { role: "staff", status: "Active", agency_id: "A", assigned_subaccounts: ["a1"] };
  await assert.rejects(guard.requireActiveUser(req("oddStatus")), (e) => e.code === "permission-denied");
});

test("a profile with no role, or a role nobody grants, is refused", async () => {
  store.Users.noRole = { status: "active", agency_id: "A", assigned_subaccounts: ["a1"] };
  store.Users.madeUp = { status: "active", role: "superuser", agency_id: "A" };
  await assert.rejects(guard.requireActiveUser(req("noRole")), /no role/);
  await assert.rejects(guard.requireActiveUser(req("madeUp")), /no role/);
  await denied(guard.requireAccountAccess(req("noRole"), "a1"));
});

test("website chat tokens are refused even if a profile exists under their uid", async () => {
  store.Users.chat_abc = { role: "agency_owner", status: "active", agency_id: "A" };
  store.Users.visitor = { role: "agency_owner", status: "active", agency_id: "A" };
  await assert.rejects(guard.requireActiveUser(req("chat_abc")), /website chat/);
  await assert.rejects(guard.requireActiveUser({ auth: { uid: "visitor", token: { chat_session: "sess1" } } }), /website chat/);
  await denied(guard.requireAccountAccess({ auth: { uid: "visitor", token: { chat_session: "sess1" } } }, "a1"));
});

test("legacy role names are still accepted, and staff who are also course members keep access", async () => {
  for (const role of ["platformAdmin", "agency_admin", "admin", "owner", "subaccount_admin", "sub_account_owner"]) {
    store.Users[`legacy_${role}`] = { role, status: "active", agency_id: "A", assigned_subaccounts: ["a1"] };
    const caller = await guard.requireActiveUser(req(`legacy_${role}`));
    assert.strictEqual(caller.profile.role, role);
  }
  assert.strictEqual(await guard.requireAccountAccess(req("legacy_agency_admin"), "a2"), "a2");
  assert.strictEqual(await guard.requireAccountAccess(req("legacy_platformAdmin"), "b1"), "b1");
  const member = { auth: { uid: "staffA", token: { member_of: ["a1"] } } };
  assert.strictEqual(await guard.requireAccountAccess(member, "a1"), "a1");
});

test("staffCan recognises the owner only by the server-supplied uid, never a stored id / uid field", () => {
  const sub = { agency_id: "A", owner_uid: "realOwner" };
  const viewerProfile = { role: "viewer", status: "active", agency_id: "A", assigned_subaccounts: ["a2"] };
  // a forged copy of the owner's uid stored on the profile (or a doc id) does not make you the owner
  assert.strictEqual(guard.staffCan({ ...viewerProfile, id: "realOwner" }, "a2", "contacts", "edit", sub), false);
  assert.strictEqual(guard.staffCan({ ...viewerProfile, uid: "someoneElse", id: "realOwner" }, "a2", "contacts", "edit", sub), false);
  assert.strictEqual(guard.staffCan({ ...viewerProfile, uid: "realOwner" }, "a2", "contacts", "edit", sub), true);
});

// ---- agency owners are admins of their OWN agency's sub-accounts only --------------------------------------------

test("staffCan: an agency owner passes in their own agency's sub-accounts, and is a member like any other elsewhere", () => {
  const subA = { agency_id: "A" };
  const subB = { agency_id: "B" };
  const ownerA = { role: "agency_owner", status: "active", agency_id: "A", uid: "ownerA" };
  // Own agency: everything, even with every checkbox off on a stale entry.
  assert.strictEqual(guard.staffCan(ownerA, "a1", "contacts", "delete_contacts", subA), true);
  assert.strictEqual(guard.staffCan({ ...ownerA, subaccount_access: { a1: { role: "viewer" } } }, "a1", "conversations", "send_sms", subA), true);
  // Another agency's sub-account they were invited to: their role and checkboxes THERE decide.
  const invited = (entry) => ({ ...ownerA, assigned_subaccounts: ["b1"], subaccount_access: { b1: entry } });
  assert.strictEqual(guard.staffCan(invited({ role: "viewer" }), "b1", "contacts", "edit_contacts", subB), false);
  assert.strictEqual(guard.staffCan(invited({ role: "staff", permissions: { conversations: { enabled: true, send_sms: false } } }), "b1", "conversations", "send_sms", subB), false);
  assert.strictEqual(guard.staffCan(invited({ role: "staff" }), "b1", "conversations", "send_sms", subB), true);
  assert.strictEqual(guard.staffCan(invited({ role: "sub_account_admin" }), "b1", "payments", "refund_payments", subB), true);
  // No sub-account at hand: an agency owner is not recognised as its admin.
  assert.strictEqual(guard.staffCan(invited({ role: "staff", permissions: { payments: { refund_payments: false } } }), "b1", "payments", "refund_payments", null), false);
  assert.strictEqual(guard.isAgencyOwnerOf(ownerA, subB), false);
  assert.strictEqual(guard.isAgencyOwnerOf({ ...ownerA, agency_id: null }, { agency_id: null }), false);
});

test("staffCan / isAdminOf: someone disabled in the sub-account never passes, a scoped admin role included", () => {
  const sub = { agency_id: "A", owner_uid: "boss" };
  const disabled = { role: "staff", status: "active", agency_id: "A", uid: "u1", subaccount_access: { a1: { role: "sub_account_admin", status: "suspended" } } };
  assert.strictEqual(guard.isAdminOf(disabled, "a1", sub), false);
  assert.strictEqual(guard.staffCan(disabled, "a1", "contacts", "edit_contacts", sub), false);
  assert.strictEqual(guard.staffCan({ ...disabled, uid: "boss" }, "a1", "contacts", "edit_contacts", sub), false, "the owner too");
  // The owner of the sub-account's agency and platform admins are not held by the flag (as requireAccountAccess).
  assert.strictEqual(guard.staffCan({ ...disabled, role: "agency_owner" }, "a1", "contacts", "edit_contacts", sub), true);
  assert.strictEqual(guard.staffCan({ ...disabled, role: "platform_admin" }, "a1", "contacts", "edit_contacts", sub), true);
});

test("canSendMessages: admins before the legacy account-wide switch; staff need the channel's checkbox", () => {
  const sub = { agency_id: "A", owner_uid: "own" };
  const stale = { permissions: { conversations: { send: false } } };
  assert.strictEqual(guard.canSendMessages({ role: "agency_owner", agency_id: "A", ...stale }, "a1", "sms", sub), true);
  assert.strictEqual(guard.canSendMessages({ role: "staff", uid: "own", ...stale }, "a1", "email", sub), true);
  assert.strictEqual(guard.canSendMessages({ role: "staff", subaccount_access: { a1: { role: "sub_account_admin" } }, ...stale }, "a1", "sms", sub), true);
  assert.strictEqual(guard.canSendMessages({ role: "staff", ...stale }, "a1", "sms", sub), false);
  const staff = (perms) => ({ role: "staff", subaccount_access: { a1: { role: "staff", permissions: { conversations: { enabled: true, ...perms } } } } });
  assert.strictEqual(guard.canSendMessages(staff({ send_sms: false }), "a1", "sms", sub), false);
  assert.strictEqual(guard.canSendMessages(staff({ send_sms: false }), "a1", "whatsapp", sub), false, "WhatsApp rides on Send SMS");
  assert.strictEqual(guard.canSendMessages(staff({ send_sms: false }), "a1", "email", sub), true);
  assert.strictEqual(guard.canSendMessages(staff({ send_email: false }), "a1", "email", sub), false);
  assert.strictEqual(guard.canSendMessages({ role: "viewer" }, "a1", "email", sub), false);
  assert.strictEqual(guard.canSendMessages({ role: "agency_owner", agency_id: "B", subaccount_access: { a1: { role: "viewer" } } }, "a1", "sms", sub), false);
  assert.throws(() => guard.assertCanSendMessages({ role: "staff", ...stale }, "a1", "sms", sub), /Outbound messaging is disabled/);
  assert.throws(() => guard.assertCanSendMessages(staff({ send_email: false }), "a1", "email", sub), /send emails/);
});

test("canReachSubAccount mirrors requireAccountAccess for a stored profile", () => {
  const a1 = { id: "a1", agency_id: "A", owner_uid: "own" };
  const b1 = { id: "b1", agency_id: "B" };
  assert.strictEqual(guard.canReachSubAccount(store.Users.ownerA, a1), true);
  assert.strictEqual(guard.canReachSubAccount(store.Users.ownerA, b1), false);
  assert.strictEqual(guard.canReachSubAccount(store.Users.staffA, a1), true);
  assert.strictEqual(guard.canReachSubAccount(store.Users.forged, b1), false);
  assert.strictEqual(guard.canReachSubAccount(store.Users.pa, b1), true);
  assert.strictEqual(guard.canReachSubAccount(store.Users.pending, a1), false);
  const invited = { role: "staff", status: "active", agency_id: "B", subaccount_access: { a1: { role: "staff" } } };
  assert.strictEqual(guard.canReachSubAccount(invited, a1), true);
  assert.strictEqual(guard.canReachSubAccount({ ...invited, subaccount_access: { a1: { role: "staff", status: "suspended" } } }, a1), false);
  assert.strictEqual(guard.canReachSubAccount({ role: "staff", status: "active", agency_id: "A" }, a1, "own"), true, "its owner");
  assert.strictEqual(guard.canReachSubAccount({ role: "staff", status: "active", agency_id: "A", subaccount_access: { a1: { status: "suspended" } } }, a1, "own"), false);
});
