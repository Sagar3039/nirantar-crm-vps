/**
 * Team / My Staff permission toggles are enforced (docs/audit/TEAM_PERMISSIONS_2026-11-22.md):
 * guard.staffCan / requirePermission read the granular My Staff boxes AND the agency Team page's legacy keys, honour
 * the module switch, keep admins first and never pass a suspended entry; AI agent callables check ai_agents.manage_agents.
 */
const test = require("node:test");
const assert = require("node:assert");
const { store, fakeDb, stub, stubFirestoreSdk } = require("./helpers/fakeFirestore");

stubFirestoreSdk();
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });
stub("../src/lib/rateLimit.js", { enforceRateLimit: async () => {} });

const guard = require("../src/lib/guard");
const ai = require("../src/growth/aiAgents");
ai.deps.checkModule = async () => {};

const SUB = { id: "s1", agency_id: "ag1", owner_uid: "subOwner" };
const staff = (permissions, extra = {}) => ({ uid: "u1", role: "staff", status: "active", agency_id: "ag1", assigned_subaccounts: ["s1"], permissions, ...extra });
const scoped = (permissions, extra = {}) => staff({}, { subaccount_access: { s1: { role: "staff", permissions, ...extra } } });
const can = (p, mod, box) => guard.staffCan(p, "s1", mod, box, SUB);

test("staffCan: agency Team page legacy keys are read when the My Staff box was never stored", () => {
  assert.equal(can(staff({ contacts: { export_import: false } }), "contacts", "bulk_actions"), false);
  assert.equal(can(staff({ contacts: { export_import: true } }), "contacts", "bulk_actions"), true);
  assert.equal(can(staff({ conversations: { send: false } }), "conversations", "send_email"), false);
  assert.equal(can(staff({ calling: { make_calls: false } }), "conversations", "make_calls"), false, "ringing / dialer");
  assert.equal(can(staff({ calendars: { book: false } }), "calendars", "book_appointments"), false);
  // the granular box wins over the legacy key
  assert.equal(can(staff({ contacts: { export_import: false, bulk_actions: true } }), "contacts", "bulk_actions"), true);
});

test("staffCan: module switch, destructive defaults, viewer, suspended, admins first", () => {
  assert.equal(can(staff({ ai_agents: { enabled: false, manage_agents: true } }), "ai_agents", "manage_agents"), false);
  assert.equal(can(staff({ ai_agents: false }), "ai_agents", "manage_agents"), false);
  assert.equal(can(staff({}), "contacts", "edit_contacts"), true, "never configured: allowed");
  assert.equal(can(staff({}), "contacts", "delete_contacts"), false, "never configured destructive box: not allowed");
  assert.equal(can(staff({ contacts: { delete: true } }), "contacts", "delete_contacts"), true);
  assert.equal(can(staff({}, { role: "viewer" }), "contacts", "edit_contacts"), false);
  assert.equal(can(scoped({ contacts: { enabled: true } }, { status: "suspended" }), "contacts", "edit_contacts"), false);
  // per module: the sub-account's own map wins for modules it stores, the account-wide map covers the rest
  const mixed = { ...scoped({ contacts: { enabled: true, bulk_actions: true } }), permissions: { contacts: { export_import: false }, conversations: { send: false } } };
  assert.equal(can(mixed, "contacts", "bulk_actions"), true);
  assert.equal(can(mixed, "conversations", "send_sms"), false);
  // admins first, whatever stale staff limits say
  const off = { contacts: { enabled: false } };
  assert.equal(can({ ...staff(off), uid: "subOwner" }, "contacts", "edit_contacts"), true);
  assert.equal(can({ ...staff(off), role: "agency_owner" }, "contacts", "edit_contacts"), true);
  assert.equal(can({ ...staff(off), role: "platform_admin" }, "contacts", "edit_contacts"), true);
  assert.equal(can(staff(off, { subaccount_access: { s1: { role: "sub_account_admin" } } }), "contacts", "edit_contacts"), true);
});

function seedCaller(profile) {
  store.clear();
  store.set("SubAccount/s1", { agency_id: "ag1", owner_uid: "subOwner", name: "Acme" });
  store.set("Users/u1", profile);
}
// A fresh request each time: guard memoises the caller profile per request.
const req = () => ({ auth: { uid: "u1", token: {} } });
const allowed = (moduleName, action) => guard.requirePermission(req(), "s1", moduleName, action).then(() => true, (e) => {
  if (e.code !== "permission-denied") throw e;
  return false;
});

test("requirePermission: generic actions fall back to My Staff boxes and Team page keys", async () => {
  seedCaller(staff({ calendars: { view: true, book: false, delete: false } }));
  assert.equal(await allowed("calendars", "edit"), false, "Team page 'Book Appointments' off");
  assert.equal(await allowed("calendars", "view"), true);

  seedCaller(staff({ marketing: { view: true, edit: true } }));
  assert.equal(await allowed("marketing", "dispatch"), true, "'Edit & Send Campaigns' on sends");
  seedCaller(staff({ marketing: { view: true, edit: false } }));
  assert.equal(await allowed("marketing", "dispatch"), false);
  assert.equal(await allowed("marketing", "edit"), false);

  seedCaller(scoped({ contacts: { enabled: true, delete_contacts: true } }));
  assert.equal(await allowed("contacts", "delete"), true, "granular-only document");
  seedCaller(scoped({ contacts: { enabled: false, edit_contacts: true } }));
  assert.equal(await allowed("contacts", "edit"), false, "module switched off");
  seedCaller(staff({}));
  assert.equal(await allowed("contacts", "delete"), false, "delete still needs an explicit grant");
  assert.equal(await allowed("contacts", "edit"), true);

  seedCaller({ ...staff({ contacts: { enabled: false } }), subaccount_access: { s1: { role: "sub_account_admin" } } });
  assert.equal(await allowed("contacts", "delete"), true, "admin first");
});

test("AI agent callables need ai_agents.manage_agents (admins first)", async () => {
  const save = (uid) => ai.cloudFunctions.aiAgentSave.run({ auth: { uid, token: {} }, data: { accountId: "s1", agent: { name: "Desk", channels: ["sms"], mode: "suggest", prompt: "Hi" } } });
  seedCaller(scoped({ ai_agents: { enabled: true, manage_agents: false } }));
  await assert.rejects(save("u1"), (e) => e.code === "permission-denied" && /AI agents/.test(e.message));
  seedCaller(scoped({ ai_agents: { enabled: false, manage_agents: true } }));
  await assert.rejects(save("u1"), (e) => e.code === "permission-denied");
  seedCaller(scoped({ ai_agents: { enabled: true, manage_agents: true } }));
  assert.equal((await save("u1")).success, true);
  seedCaller(scoped({ ai_agents: { enabled: false } }, { status: "suspended" }));
  await assert.rejects(save("u1"), (e) => e.code === "permission-denied");
  store.set("Users/subOwner", staff({ ai_agents: { enabled: false } }));
  assert.equal((await save("subOwner")).success, true, "the sub-account owner passes first");
});
