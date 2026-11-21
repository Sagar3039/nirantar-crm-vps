// Run with: cd functions && node --test test/payments-access.test.js
// Who may open Payments (paymentsHub and the legacy billing `payments` callable). Regression: someone promoted to
// platform admin / agency owner who still carried an old staff entry for the sub-account (with Payments unticked) was
// refused "Payments is disabled for your user." The admin roles must win, as in guard.staffCan.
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

const { _paymentsCaller } = require("../src/wave/payments");
const { _paymentsTarget } = require("../src/billing/api");

const req = (uid) => ({ auth: { uid } });
const staleStaff = { a1: { role: "staff", permissions: { payments: false } } };

test.beforeEach(() => {
  store.Users = {
    promotedPa: { role: "platform_admin", status: "active", subaccount_access: staleStaff, assigned_subaccounts: ["a1"] },
    promotedOwner: { role: "agency_owner", status: "active", agency_id: "A", subaccount_access: staleStaff },
    otherOwner: { role: "agency_owner", status: "active", agency_id: "B", subaccount_access: staleStaff },
    subOwner: { role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["a1"], subaccount_access: staleStaff },
    staffOff: { role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["a1"], subaccount_access: staleStaff },
    staffOn: { role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["a1"], subaccount_access: { a1: { role: "staff", permissions: { payments: { enabled: true } } } } },
    viewer: { role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["a1"], subaccount_access: { a1: { role: "viewer" } } },
  };
  store.SubAccount = { a1: { agency_id: "A", owner_uid: "subOwner" } };
});

const disabled = (e) => e.code === "permission-denied" && /disabled for your user/.test(e.message);
const notAllowed = (e) => e.code === "permission-denied";

for (const [name, check] of [["paymentsHub", (uid) => _paymentsCaller(req(uid), "a1")], ["legacy payments", (uid) => _paymentsTarget(req(uid), "a1")]]) {
  test(`${name}: a platform admin with an old staff entry (Payments off) still gets in`, async () => {
    const out = await check("promotedPa");
    if (name === "paymentsHub") assert.strictEqual(out.admin, true);
    else assert.strictEqual(out, "a1");
  });

  test(`${name}: the agency's owner with an old staff entry gets in; another agency's owner does not`, async () => {
    await check("promotedOwner");
    await assert.rejects(check("otherOwner"), notAllowed);
  });

  test(`${name}: the sub-account's stamped owner gets in despite a staff entry`, async () => {
    await check("subOwner");
  });

  test(`${name}: staff still follow the Payments checkbox; viewers stay out`, async () => {
    await assert.rejects(check("staffOff"), disabled);
    await check("staffOn");
    await assert.rejects(check("viewer"), notAllowed);
  });
}
