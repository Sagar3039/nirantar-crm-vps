const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

// In-memory store for Firestore & Auth
const store = {
  Users: {},
  SubAccount: {},
  Auth: {},
};

const adminPath = require.resolve(path.join(__dirname, "../src/lib/admin"));
require.cache[adminPath] = {
  id: adminPath,
  filename: adminPath,
  loaded: true,
  exports: {
    admin: {
      auth: () => ({
        getUserByEmail: async (email) => {
          const u = Object.values(store.Auth).find((x) => x.email.toLowerCase() === email.toLowerCase());
          if (!u) throw new Error("user not found");
          return u;
        },
        getUser: async (uid) => {
          if (!store.Auth[uid]) throw Object.assign(new Error("user not found"), { code: "auth/user-not-found" });
          return store.Auth[uid];
        },
        createUser: async ({ email, displayName, password, phoneNumber }) => {
          const uid = `uid_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          const user = { uid, email, displayName, phoneNumber, password };
          store.Auth[uid] = user;
          return user;
        },
      }),
    },
    db: {
      collection: (name) => ({
        doc: (id) => ({
          get: async () => ({
            exists: Boolean(store[name]?.[id]),
            id,
            data: () => store[name]?.[id],
          }),
          set: async (data, opts = {}) => {
            if (!store[name]) store[name] = {};
            if (opts.merge && store[name][id]) {
              store[name][id] = { ...store[name][id], ...data };
            } else {
              store[name][id] = { ...data };
            }
          },
        }),
        where: (field, op, val) => ({
          limit: () => ({
            get: async () => {
              const matches = Object.entries(store[name] || {})
                .filter(([_, doc]) => doc[field] === val)
                .map(([id, doc]) => ({ id, data: () => doc }));
              return { empty: matches.length === 0, docs: matches, size: matches.length };
            },
          }),
        }),
      }),
    },
  },
};

// Stub email sending
const emailPath = require.resolve(path.join(__dirname, "../src/email"));
require.cache[emailPath] = {
  id: emailPath,
  filename: emailPath,
  loaded: true,
  exports: {
    sendEmailInternal: async () => true,
    platformEmailSettings: async () => null, // production today: no platform SendGrid
    saveEmailSettings: async () => ({ success: true }),
    getEmailStatus: async () => ({ configured: true }),
  },
};
// Firebase Auth's own email service (accounts:sendOobCode) is recorded, never called.
const oobCalls = [];
require("../src/lib/credentialMail").deps.fetch = async (url, init) => {
  oobCalls.push(JSON.parse(init.body));
  return { ok: true, status: 200, json: async () => ({}) };
};

const guard = require("../src/lib/guard");
const { provisionSubAccountOwnerInternal } = require("../src/auth");
const { subAccountOnWrite, handleSubAccountWrite } = require("../src/subAccountTriggers");

test.beforeEach(() => {
  store.Users = {
    owner1: {
      email: "owner@agency1.com",
      role: "agency_owner",
      agency_id: "agency_1",
      status: "active",
      assigned_subaccounts: [],
    },
    staff1: {
      email: "staff@agency1.com",
      role: "staff",
      agency_id: "agency_1",
      status: "active",
      assigned_subaccounts: ["sub_old"],
    },
    foreignUser: {
      email: "other@agency2.com",
      role: "sub_account_admin",
      agency_id: "agency_2",
      status: "active",
      assigned_subaccounts: ["sub_other"],
    },
  };

  store.SubAccount = {
    sub_1: {
      name: "Acme Dental",
      agency_id: "agency_1",
      email: "newclient@acmedental.com",
      first_name: "Alice",
      last_name: "Acme",
      phone: "+15551234567",
    },
  };

  store.Auth = {
    owner1: { uid: "owner1", email: "owner@agency1.com", displayName: "Agency Owner" },
    staff1: { uid: "staff1", email: "staff@agency1.com", displayName: "Staff Member" },
    foreignUser: { uid: "foreignUser", email: "other@agency2.com", displayName: "Other Agency User" },
  };
});

test("guard.isSubAccountAdmin recognizes sub_account_admin, sub_account_owner, and subaccount_admin", () => {
  assert.strictEqual(guard.isSubAccountAdmin({ role: "sub_account_admin" }), true);
  assert.strictEqual(guard.isSubAccountAdmin({ role: "sub_account_owner" }), true);
  assert.strictEqual(guard.isSubAccountAdmin({ role: "subaccount_admin" }), true);
  assert.strictEqual(guard.isSubAccountAdmin({ role: "staff" }), false);
  assert.strictEqual(guard.isSubAccountAdmin({ role: "viewer" }), false);
});

test("provisionSubAccountOwnerInternal: brand new email automatically creates Auth user and DB Users record", async () => {
  const result = await provisionSubAccountOwnerInternal("sub_1", "newclient@acmedental.com", {
    firstName: "Alice",
    lastName: "Acme",
    phoneNumber: "+15551234567",
    agencyId: "agency_1",
  });

  assert.strictEqual(result.success, true);
  assert.strictEqual(result.isNew, true);
  assert.ok(result.emailSent ? result.tempPassword === undefined : result.tempPassword, "temporary password only handed back when the e-mail failed");
  assert.strictEqual(result.delivery, "firebase_auth", "no platform sender: Firebase Auth emails the set-password link");
  assert.deepStrictEqual(oobCalls.at(-1), { requestType: "PASSWORD_RESET", email: "newclient@acmedental.com", continueUrl: "https://nirantarcrm.web.app/login" });
  assert.ok(result.uid, "Should return new user uid");

  // Check Firestore Users record was created
  const createdUserDoc = store.Users[result.uid];
  assert.ok(createdUserDoc, "Users record must be created in db");
  assert.strictEqual(createdUserDoc.email, "newclient@acmedental.com");
  assert.strictEqual(createdUserDoc.role, "sub_account_admin");
  assert.strictEqual(createdUserDoc.agency_id, "agency_1");
  assert.deepStrictEqual(createdUserDoc.assigned_subaccounts, ["sub_1"]);
  assert.strictEqual(createdUserDoc.status, "active");
  assert.strictEqual(createdUserDoc.phone_number, "+15551234567");

  // Check SubAccount document was stamped with owner_uid and owner_email
  const subDoc = store.SubAccount["sub_1"];
  assert.strictEqual(subDoc.owner_uid, result.uid);
  assert.strictEqual(subDoc.owner_email, "newclient@acmedental.com");
});

test("provisionSubAccountOwnerInternal: existing staff member in same agency is promoted to sub_account_admin and assigned", async () => {
  const result = await provisionSubAccountOwnerInternal("sub_1", "staff@agency1.com", {
    agencyId: "agency_1",
  });

  assert.strictEqual(result.success, true);
  assert.strictEqual(result.isNew, false);
  assert.strictEqual(result.uid, "staff1");

  // Check existing Users doc updated
  const updatedStaff = store.Users["staff1"];
  // Admin of THIS sub-account only - their account-wide role is untouched.
  assert.strictEqual(updatedStaff.subaccount_access.sub_1.role, "sub_account_admin");
  assert.notStrictEqual(updatedStaff.role, "sub_account_admin");
  assert.ok(updatedStaff.assigned_subaccounts.includes("sub_1"));
  assert.ok(updatedStaff.assigned_subaccounts.includes("sub_old"));

  // Check SubAccount document stamped
  const subDoc = store.SubAccount["sub_1"];
  assert.strictEqual(subDoc.owner_uid, "staff1");
  assert.strictEqual(subDoc.owner_email, "staff@agency1.com");
});

test("provisionSubAccountOwnerInternal: agency owner entering their own email stamps ownership", async () => {
  const result = await provisionSubAccountOwnerInternal("sub_1", "owner@agency1.com", {
    agencyId: "agency_1",
  });

  assert.strictEqual(result.success, true);
  assert.strictEqual(result.isNew, false);
  assert.strictEqual(result.uid, "owner1");

  const subDoc = store.SubAccount["sub_1"];
  assert.strictEqual(subDoc.owner_uid, "owner1");
  assert.strictEqual(subDoc.owner_email, "owner@agency1.com");
  assert.ok(store.Users["owner1"].assigned_subaccounts.includes("sub_1"), "Agency owner must have subaccount in assigned_subaccounts");
});

test("provisionSubAccountOwnerInternal: someone from another agency must prove the address before owning it", async () => {
  // Their login's address is not verified: nobody can be made owner of a sub-account by typing their email.
  await assert.rejects(
    provisionSubAccountOwnerInternal("sub_1", "other@agency2.com", { agencyId: "agency_1" }),
    (err) => err.code === "permission-denied" || err.code === "failed-precondition"
  );
  assert.ok(!store.Users.foreignUser.assigned_subaccounts.includes("sub_1"));
});

test("provisionSubAccountOwnerInternal: someone from another agency becomes admin of THIS sub-account only (several roles)", async () => {
  store.Auth.foreignUser = { ...store.Auth.foreignUser, emailVerified: true };
  const res = await provisionSubAccountOwnerInternal("sub_1", "other@agency2.com", { agencyId: "agency_1" });
  assert.strictEqual(res.uid, "foreignUser");
  const u = store.Users.foreignUser;
  assert.strictEqual(u.agency_id, "agency_2", "their own agency stays theirs");
  assert.strictEqual(u.role, "sub_account_admin", "their account-wide role is untouched");
  assert.ok(u.assigned_subaccounts.includes("sub_1") && u.assigned_subaccounts.includes("sub_other"));
  assert.strictEqual(u.subaccount_access.sub_1.role, "sub_account_admin");
  assert.strictEqual(store.SubAccount.sub_1.owner_uid, "foreignUser");
});

test("subAccountOnWrite: the business e-mail alone never creates a login", async () => {
  store.SubAccount["sub_biz"] = { name: "Biz", agency_id: "agency_1", email: "front-desk@biz.com" };
  await handleSubAccountWrite("sub_biz", store.SubAccount["sub_biz"]);
  assert.strictEqual(store.SubAccount["sub_biz"].owner_uid, undefined);
});

test("subAccountOnWrite trigger automatically provisions owner when SubAccount is created without owner_uid", async () => {
  store.SubAccount["sub_auto"] = {
    name: "Auto Client",
    agency_id: "agency_1",
    email: "client_auto@example.com",
    owner_email: "client_auto@example.com",
    first_name: "Auto",
    last_name: "Client",
    phone: "+15559876543",
  };

  await handleSubAccountWrite("sub_auto", store.SubAccount["sub_auto"]);

  const subDoc = store.SubAccount["sub_auto"];
  assert.ok(subDoc.owner_uid, "Trigger must stamp owner_uid");
  assert.strictEqual(subDoc.owner_email, "client_auto@example.com");

  const userDoc = store.Users[subDoc.owner_uid];
  assert.ok(userDoc, "Users record must be created automatically by trigger");
  assert.strictEqual(userDoc.email, "client_auto@example.com");
  assert.strictEqual(userDoc.role, "sub_account_admin");
  assert.strictEqual(userDoc.agency_id, "agency_1");
  assert.deepStrictEqual(userDoc.assigned_subaccounts, ["sub_auto"]);
});
