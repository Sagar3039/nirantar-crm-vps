const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

const store = {
  Users: {},
  SubAccount: {},
  Contact: {},
  EmailTemplate: {},
  SmsTemplate: {},
  Automation: {},
  AutomationRun: {},
  Activity: {},
};

const adminPath = require.resolve(path.join(__dirname, "../src/lib/admin"));
require.cache[adminPath] = {
  id: adminPath,
  filename: adminPath,
  loaded: true,
  exports: {
    db: {
      collection: (name) => ({
        doc: (id) => ({
          get: async () => ({
            exists: Boolean(store[name]?.[id]),
            id,
            data: () => store[name]?.[id],
          }),
          set: async (data) => {
            store[name] = store[name] || {};
            store[name][id] = { ...(store[name][id] || {}), ...data };
          },
          update: async (data) => {
            store[name] = store[name] || {};
            store[name][id] = { ...(store[name][id] || {}), ...data };
          },
          create: async (data) => {
            store[name] = store[name] || {};
            if (store[name][id]) {
              const err = new Error("Document already exists");
              err.code = 6;
              throw err;
            }
            store[name][id] = data;
          },
        }),
        where: (field, op, val) => ({
          where: (f2, op2, val2) => ({
            get: async () => {
              const items = Object.entries(store[name] || {})
                .filter(([_, d]) => d[field] === val && d[f2] === val2)
                .map(([id, d]) => ({ id, data: () => d }));
              return { docs: items };
            },
          }),
          get: async () => {
            const items = Object.entries(store[name] || {})
              .filter(([_, d]) => d[field] === val)
              .map(([id, d]) => ({ id, data: () => d }));
            return { docs: items };
          },
        }),
        add: async (data) => {
          store[name] = store[name] || {};
          const id = `mock_${Date.now()}_${Math.random()}`;
          store[name][id] = data;
          return { id };
        },
      }),
    },
  },
};

const runner = require("../src/automation/runner");

test.beforeEach(() => {
  store.Users = {
    ownerA: { role: "agency_owner", status: "active", agency_id: "agency_1", email: "ownerA@agency1.com" },
    ownerB: { role: "agency_owner", status: "active", agency_id: "agency_2", email: "ownerB@agency2.com" },
    staffA: { role: "staff", status: "active", agency_id: "agency_1", assigned_subaccounts: ["sub_A"], email: "staffA@agency1.com" },
    inactiveUser: { role: "agency_owner", status: "inactive", agency_id: "agency_1", email: "inactive@agency1.com" },
  };

  store.SubAccount = {
    sub_A: { agency_id: "agency_1", name: "Account A" },
    sub_B: { agency_id: "agency_2", name: "Account B" },
  };

  store.Contact = {
    contact_A: { sub_account_id: "sub_A", first_name: "Alice", email: "alice@example.com", phone: "+15551111111", tags: [] },
    contact_B: { sub_account_id: "sub_B", first_name: "Bob", email: "bob@example.com", phone: "+15552222222", tags: [] },
  };

  store.EmailTemplate = {
    tpl_email_A: { sub_account_id: "sub_A", name: "Welcome A", subject: "Hello {{first_name}}", body: "Welcome to A!" },
    tpl_email_B: { sub_account_id: "sub_B", name: "Welcome B", subject: "Hello {{first_name}}", body: "Welcome to B!" },
  };

  store.SmsTemplate = {
    tpl_sms_A: { sub_account_id: "sub_A", name: "SMS A", body: "Hi {{first_name}}, reminder from A" },
    tpl_sms_B: { sub_account_id: "sub_B", name: "SMS B", body: "Hi {{first_name}}, reminder from B" },
  };

  store.Automation = {};
  store.AutomationRun = {};
  store.Activity = {};
});

test("userCanAccessSubAccount enforces agency and assignment boundaries", () => {
  const subA = { id: "sub_A", agency_id: "agency_1" };
  const subB = { id: "sub_B", agency_id: "agency_2" };

  // Owner A can access sub_A, but not sub_B
  assert.strictEqual(runner.userCanAccessSubAccount(store.Users.ownerA, subA), true);
  assert.strictEqual(runner.userCanAccessSubAccount(store.Users.ownerA, subB), false);

  // Inactive user cannot access
  assert.strictEqual(runner.userCanAccessSubAccount(store.Users.inactiveUser, subA), false);

  // Staff A can access assigned sub_A, but not sub_B
  assert.strictEqual(runner.userCanAccessSubAccount(store.Users.staffA, subA), true);
  assert.strictEqual(runner.userCanAccessSubAccount(store.Users.staffA, subB), false);
});

test("userCanAccessSubAccount: the role INSIDE the sub-account decides who may act there (guard rules)", () => {
  const subA = { id: "sub_A", agency_id: "agency_1" };
  const member = (extra) => ({ status: "active", role: "staff", agency_id: "agency_1", assigned_subaccounts: ["sub_A"], ...extra });
  assert.strictEqual(runner.userCanAccessSubAccount(member({ subaccount_access: { sub_A: { role: "viewer" } } }), subA), false, "viewer there");
  assert.strictEqual(runner.userCanAccessSubAccount(member({ role: "viewer", subaccount_access: { sub_A: { role: "staff" } } }), subA), true, "staff there despite a viewer account-wide role");
  assert.strictEqual(runner.userCanAccessSubAccount(member({ role: "viewer", subaccount_access: { sub_A: { role: "sub_account_admin" } } }), subA), true);
  assert.strictEqual(runner.userCanAccessSubAccount(member({ subaccount_access: { sub_A: { role: "staff", status: "suspended" } } }), subA), false, "disabled there");
  // Invited from another agency: a member like requireAccountAccess says, unless a viewer there.
  assert.strictEqual(runner.userCanAccessSubAccount({ status: "active", role: "staff", agency_id: "agency_2", subaccount_access: { sub_A: { role: "staff" } } }, subA), true);
  assert.strictEqual(runner.userCanAccessSubAccount({ status: "active", role: "agency_owner", agency_id: "agency_2", subaccount_access: { sub_A: { role: "viewer" } } }, subA), false);
});

test("tenant isolation: action fails if template belongs to another sub-account", async () => {
  const run = {
    automation: { id: "auto_1", sub_account_id: "sub_A", owner_uid: "ownerA" },
    contact: { ...store.Contact.contact_A, id: "contact_A" },
    subAccount: store.SubAccount.sub_A,
    runId: "run_test_1",
  };

  // Action trying to use template from sub_B
  const actionWithAlienTemplate = {
    type: "send_sms",
    config: { template_id: "tpl_sms_B" },
  };

  await assert.rejects(
    runner.executeAction(actionWithAlienTemplate, run),
    /SMS template not found in this sub-account/
  );
});

test("action add_tag modifies the contact in the correct sub-account", async () => {
  const run = {
    automation: { id: "auto_1", sub_account_id: "sub_A", owner_uid: "ownerA" },
    contact: { ...store.Contact.contact_A, id: "contact_A" },
    subAccount: store.SubAccount.sub_A,
    runId: "run_test_2",
  };

  const addTagAction = {
    type: "add_tag",
    config: { tag: "VIP Member" },
  };

  const result = await runner.executeAction(addTagAction, run);
  assert.ok(result.includes('Tag "VIP Member" added'));
  assert.deepStrictEqual(store.Contact.contact_A.tags, ["VIP Member"]);
});
