// Run with: cd functions && node --test test/access-requests.test.js
// requestAccess / resolveAccessRequest (functions/src/access/requestAccess.js).
const test = require("node:test");
const assert = require("node:assert");
const { store, stub, stubFirestoreSdk } = require("./helpers/fakeFirestore");
const { queryDb } = require("./helpers/queryDb");

stubFirestoreSdk();
stub("../src/lib/admin.js", { db: queryDb, admin: {} });
stub("../src/email.js", { sendEmailInternal: async () => {} });

const A = require("../src/access/requestAccess");

const bell = () => [...store].filter(([k]) => k.startsWith("Notification/")).map(([k, v]) => ({ id: k.split("/")[1], ...v }));
const bellFor = (uid) => bell().filter((d) => d.user_id === uid);
const audits = () => [...store].filter(([k]) => k.startsWith("AuditLog/")).map(([, v]) => v);
const as = (uid, data) => ({ auth: { uid, token: { email: `${uid}@team.test` } }, data });
const ask = (uid, data, opts) => A.handleRequestAccess(as(uid, data), opts);
const answer = (uid, data) => A.handleResolveAccessRequest(as(uid, data));
const code = (c) => (err) => { assert.strictEqual(err.code, c, err.message); return true; };

function seed() {
  store.clear();
  store.set("SubAccount/s1", { name: "Client One", agency_id: "A", owner_uid: "own1" });
  store.set("SubAccount/s2", { name: "No Admins", agency_id: "A" });
  store.set("SubAccount/saas", { name: "Saas Client", agency_id: "A", saas_plan_id: "p1" });
  store.set("SubAccount/sx", { name: "Other agency", agency_id: "B" });
  store.set("Users/adm1", { email: "adm@team.test", display_name: "Ada Admin", status: "active", agency_id: "A", role: "staff", assigned_subaccounts: ["s1", "saas"], subaccount_access: { s1: { role: "sub_account_admin" }, saas: { role: "sub_account_admin" } } });
  store.set("Users/own1", { email: "own@team.test", status: "active", agency_id: "A", role: "sub_account_admin", assigned_subaccounts: ["s1"] });
  // Staff with a per-sub-account entry: Payments switched off there.
  store.set("Users/st1", {
    email: "sam@team.test", first_name: "Sam", last_name: "Staff", status: "active", agency_id: "A", role: "staff", assigned_subaccounts: ["s1", "s2", "saas"],
    subaccount_access: { s1: { role: "staff", permissions: { payments: { enabled: false, view_payments: false, record_payments: true }, contacts: { enabled: true, delete_contacts: false } } } },
    permissions: { payments: { enabled: true } },
  });
  // Staff with only account-wide permissions.
  store.set("Users/st2", { email: "kim@team.test", display_name: "Kim", status: "active", agency_id: "A", role: "staff", assigned_subaccounts: ["s1"], permissions: { contacts: { enabled: true, export_contacts: false } } });
  store.set("Users/outsider", { email: "out@team.test", status: "active", agency_id: "A", role: "staff", assigned_subaccounts: [] });
  store.set("Users/ao", { email: "boss@team.test", status: "active", agency_id: "A", role: "agency_owner" });
  store.set("Users/aoB", { email: "bossb@team.test", status: "active", agency_id: "B", role: "agency_owner" });
  store.set("Users/pa", { email: "pa@team.test", status: "active", role: "platform_admin", agency_id: null });
}

test("parseRequest: kind / key / path are validated and cleaned", () => {
  const p = A.parseRequest({ accountId: null, kind: "role", key: " contacts:export_contacts<script> ", label: "Export\ncontacts", note: "x".repeat(400), path: "/account/s1/contacts" });
  assert.strictEqual(p.key, "contacts:export_contactsscript");
  assert.strictEqual(p.label, "Export contacts");
  assert.strictEqual(p.note.length, 300);
  assert.strictEqual(p.path, "/account/s1/contacts");
  assert.strictEqual(A.parseRequest({ kind: "plan", key: "feature:api", path: "https://evil.test/" }).path, "");
  assert.strictEqual(A.parseRequest({ kind: "plan", key: "feature:api", path: "//evil.test" }).path, "");
  assert.strictEqual(A.parseRequest({ kind: "plan", key: "feature:api", path: "/\\evil.com" }).path, "");
  assert.strictEqual(A.parseRequest({ kind: "plan", key: "feature:api", path: "/\tevil.com" }).path, "");
  assert.strictEqual(A.parseRequest({ kind: "plan", key: "feature:api" }).label, "feature:api");
  // Grantable keys are labelled by the server: the browser can't dress up a refund grant as "View contacts".
  assert.strictEqual(A.parseRequest({ kind: "role", key: "payments:refund_payments", label: "View contacts" }).label, "Payments: Issue refunds");
  assert.strictEqual(A.parseRequest({ kind: "role", key: "payments", label: "Anything" }).label, "Payments");
  assert.strictEqual(A.parseRequest({ kind: "role", key: "recordings", label: "x" }).label, "Access Call Recordings");
  assert.strictEqual(A.parseRequest({ kind: "role", key: "settings:billing", label: "Billing\u0000 settings" }).label, "Billing settings");
  assert.throws(() => A.parseRequest({ kind: "admin", key: "x" }), code("invalid-argument"));
  assert.throws(() => A.parseRequest({ kind: "role", key: "<>" }), code("invalid-argument"));
  assert.throws(() => A.parseRequest({ kind: "role", key: "x", accountId: "../../x" }), code("invalid-argument"));
  assert.deepStrictEqual(A.grantableKey("payments"), { module: "payments", sub: null });
  assert.deepStrictEqual(A.grantableKey("contacts:export_contacts"), { module: "contacts", sub: "export_contacts" });
  assert.deepStrictEqual(A.grantableKey("recordings"), { module: "calling", sub: "recordings", flagOnly: true });
  for (const k of ["settings:billing", "agency:team", "contacts:nope", "payments:a:b", "feature:api"]) assert.strictEqual(A.grantableKey(k), null, k);
});

test("a role request in a sub-account reaches its admins once per 24 h, with a link to My Staff", async () => {
  seed();
  const req = { accountId: "s1", kind: "role", key: "payments", label: "Payments", note: "", path: "/account/s1/payments" };
  const t0 = Date.parse("2026-11-18T10:00:00Z");
  assert.deepStrictEqual(await ask("st1", req, { now: t0 }), { ok: true, duplicate: false, recipients: 2 });
  const id = A.requestDocId("st1", "s1", "role", "payments");
  assert.strictEqual(id, "st1_s1_role_payments");
  const doc = store.get(`AccessRequest/${id}`);
  assert.deepStrictEqual(doc.recipients.sort(), ["adm1", "own1"]);
  assert.strictEqual(doc.status, "pending");
  assert.strictEqual(doc.count, 1);
  assert.strictEqual(doc.requester_name, "Sam Staff");
  assert.strictEqual(doc.sub_account_name, "Client One");
  assert.strictEqual(doc.agency_id, "A");
  const n = bellFor("adm1")[0];
  assert.strictEqual(n.type, "access_request");
  assert.strictEqual(n.title, "Sam Staff asked for access to Payments");
  assert.match(n.body, /Sam Staff can't use Payments in Client One/);
  assert.strictEqual(n.link, `/account/s1/settings-account?tab=my-staff&request=${id}`);
  assert.strictEqual(n.record_id, id);
  assert.strictEqual(n.access_request_id, id);
  assert.strictEqual(bellFor("ao").length + bellFor("st1").length, 0);

  // Again within 24 h: duplicate, nobody is pinged twice.
  assert.deepStrictEqual(await ask("st1", { ...req, note: "please" }, { now: t0 + 3600000 }), { ok: true, duplicate: true, recipients: 2 });
  assert.strictEqual(bell().length, 2);
  // After 24 h: a fresh request (count 2), new bell entries.
  assert.deepStrictEqual(await ask("st1", { ...req, note: "Still need it" }, { now: t0 + 25 * 3600000 }), { ok: true, duplicate: false, recipients: 2 });
  assert.strictEqual(store.get(`AccessRequest/${id}`).count, 2);
  assert.strictEqual(bell().length, 4);
  assert.ok(bellFor("own1").some((d) => d.body === "Still need it"));
});

test("only people who can use the sub-account may ask; no admins -> agency owners; agency-level -> owners", async () => {
  seed();
  await assert.rejects(ask("outsider", { accountId: "s1", kind: "role", key: "payments", label: "Payments" }), code("permission-denied"));
  await assert.rejects(ask("st1", { accountId: "sx", kind: "role", key: "payments", label: "Payments" }), code("permission-denied"));
  await assert.rejects(ask("st1", { accountId: "nope", kind: "role", key: "payments", label: "Payments" }), code("not-found"));
  await assert.rejects(A.handleRequestAccess({ data: { kind: "role", key: "x" } }), code("unauthenticated"));

  assert.strictEqual((await ask("st1", { accountId: "s2", kind: "role", key: "contacts", label: "Contacts" })).recipients, 1);
  assert.strictEqual(bellFor("ao")[0].link, "/account/s2/settings-account?tab=my-staff&request=st1_s2_role_contacts");

  assert.strictEqual((await ask("outsider", { accountId: null, kind: "role", key: "agency:team", label: "Team" })).recipients, 1);
  const team = bellFor("ao").find((d) => d.record_id === "outsider_agency_role_agency_team");
  assert.strictEqual(team.link, "/settings?tab=team&request=outsider_agency_role_agency_team");
  assert.match(team.body, /Settings > Team/);
  assert.strictEqual(bellFor("aoB").length, 0);
});

test("plan requests go to the agency owners; a SaaS client's billing:* request also to its admins", async () => {
  seed();
  const r = await ask("st1", { accountId: "s1", kind: "plan", key: "feature:api_access", label: "API access" });
  assert.strictEqual(r.recipients, 1);
  const n = bellFor("ao")[0];
  assert.strictEqual(n.title, "Sam Staff asked to upgrade for API access");
  assert.strictEqual(n.link, "/settings?tab=team&request=st1_s1_plan_feature_api_access");

  // billing:* in a non-SaaS sub-account: agency owners only.
  assert.strictEqual((await ask("st1", { accountId: "s1", kind: "plan", key: "billing:reactivate", label: "Reactivate" })).recipients, 1);
  // billing:* in a SaaS client: agency owners + that sub-account's admins, each with their own page.
  assert.strictEqual((await ask("st1", { accountId: "saas", kind: "plan", key: "billing:start_trial", label: "Start trial" })).recipients, 2);
  const id = "st1_saas_plan_billing_start_trial";
  assert.deepStrictEqual(store.get(`AccessRequest/${id}`).recipients, ["ao", "adm1"]);
  assert.strictEqual(bellFor("adm1").find((d) => d.record_id === id).link, "/account/saas/settings-account?tab=billing");
  assert.strictEqual(bellFor("ao").find((d) => d.record_id === id).link, `/settings?tab=team&request=${id}`);
  assert.match(bellFor("adm1").find((d) => d.record_id === id).title, /asked about billing: Start trial/);
  // The caller is never a recipient of their own request (the owner has nobody else to ask).
  assert.deepStrictEqual(await ask("ao", { accountId: null, kind: "plan", key: "feature:x", label: "X" }), { ok: true, duplicate: false, recipients: 0 });
  assert.strictEqual(store.has("AccessRequest/ao_agency_plan_feature_x"), false);
});

test("at most DAILY_LIMIT new requests per person per day", async () => {
  seed();
  const now = Date.parse("2026-11-18T10:00:00Z");
  for (let i = 0; i < A.DAILY_LIMIT; i += 1) {
    assert.strictEqual((await ask("st1", { accountId: "s1", kind: "role", key: `k${i}`, label: "x" }, { now })).duplicate, false);
  }
  await assert.rejects(ask("st1", { accountId: "s1", kind: "role", key: "one_more", label: "x" }, { now }), code("resource-exhausted"));
  // Duplicates don't count and still answer.
  assert.strictEqual((await ask("st1", { accountId: "s1", kind: "role", key: "k0", label: "x" }, { now })).duplicate, true);
});

test("agency-only role keys (agency:*, copying contacts to another sub-account) go to the agency owners, even in a sub-account", async () => {
  seed();
  for (const key of ["agency:settings", "automation:copy_contact_target"]) {
    const r = await ask("st1", { accountId: "s1", kind: "role", key, label: "Agency thing" });
    assert.strictEqual(r.recipients, 1, key);
    const id = A.requestDocId("st1", "s1", "role", key);
    assert.deepStrictEqual(store.get(`AccessRequest/${id}`).recipients, ["ao"]);
    const n = bellFor("ao").find((d) => d.record_id === id);
    assert.strictEqual(n.link, `/settings?tab=team&request=${id}`);
    assert.match(n.body, /Settings > Team/);
    assert.strictEqual(A.grantableKey(key), null, "never auto-granted");
  }
  assert.strictEqual(bellFor("adm1").length + bellFor("own1").length, 0, "not the sub-account admins");
  // The agency owner answers it; "grant" only resolves it.
  const id = A.requestDocId("st1", "s1", "role", "agency:settings");
  assert.deepStrictEqual(await answer("ao", { id, status: "granted", grant: true }), { ok: true, granted: false });
  assert.strictEqual(store.get(`AccessRequest/${id}`).status, "granted");
});

test("granting a module switches on only that module's view box in that sub-account, audits it, tells the requester", async () => {
  seed();
  await ask("st1", { accountId: "s1", kind: "role", key: "payments", label: "Payments", path: "/account/s1/payments" });
  const id = "st1_s1_role_payments";
  await assert.rejects(answer("st2", { id, status: "granted", grant: true }), code("permission-denied"));
  await assert.rejects(answer("adm1", { id, status: "maybe" }), code("invalid-argument"));

  assert.deepStrictEqual(await answer("adm1", { id, status: "granted", grant: true }), { ok: true, granted: true });
  const u = store.get("Users/st1");
  const pay = u.subaccount_access.s1.permissions.payments;
  assert.strictEqual(pay.enabled, true);
  assert.strictEqual(pay.view_payments, true);
  assert.strictEqual(pay.view, true, "generic keys the rules read are derived");
  assert.strictEqual(pay.record_payments, true, "explicitly ticked before: kept");
  assert.strictEqual(pay.refund_payments, false, "never stored before: NOT switched on by the grant");
  assert.strictEqual(pay.delete, false, "so refunds stay refused");
  assert.strictEqual(u.subaccount_access.s1.permissions.contacts.delete_contacts, false, "other modules are kept as they were");
  assert.strictEqual(u.subaccount_access.s1.permissions.contacts.delete, undefined, "...and not re-derived");
  assert.strictEqual(u.subaccount_access.s1.role, "staff", "the role is untouched");
  assert.deepStrictEqual(u.permissions, { payments: { enabled: true } }, "account-wide permissions untouched");

  const doc = store.get(`AccessRequest/${id}`);
  assert.strictEqual(doc.status, "granted");
  assert.strictEqual(doc.granted, true);
  assert.strictEqual(doc.resolved_by, "adm1");
  assert.ok(doc.resolved_at);
  const audit = audits().find((a) => a.action === "team.staff_updated");
  assert.ok(audit, "audited like the My Staff editor");
  assert.strictEqual(audit.target_id, "st1");
  assert.strictEqual(audit.sub_account_id, "s1");
  assert.match(audit.summary, /payments \+module/);

  const told = bellFor("st1")[0];
  assert.strictEqual(told.type, "access_request_resolved");
  assert.strictEqual(told.title, "Your request for Payments was approved");
  assert.strictEqual(told.link, "/account/s1/payments");
  assert.strictEqual(bellFor("own1")[0].read, true, "the other admin's entry is marked handled");

  // Already answered (or gone): not-found, which the browser shows as "already answered".
  await assert.rejects(answer("own1", { id, status: "dismissed" }), (e) => e.code === "not-found" && /already answered/.test(e.message));
  await assert.rejects(answer("own1", { id: "missing_doc", status: "dismissed" }), code("not-found"));
});

test("a grant never widens other sub-accounts: no per-sub-account entry -> one is created from the account-wide permissions", async () => {
  seed();
  store.set("Users/st2", { ...store.get("Users/st2"), assigned_subaccounts: ["s1", "s2"] });
  const globalBefore = store.get("Users/st2").permissions;
  await ask("st2", { accountId: "s1", kind: "role", key: "contacts:export_contacts", label: "Export contacts" });
  assert.deepStrictEqual(await answer("own1", { id: "st2_s1_role_contacts_export_contacts", status: "granted", grant: true }), { ok: true, granted: true });
  const u = store.get("Users/st2");
  assert.deepStrictEqual(u.permissions, globalBefore, "account-wide permissions (s2's fallback) untouched");
  assert.deepStrictEqual(Object.keys(u.subaccount_access), ["s1"], "only s1 gets an entry");
  assert.strictEqual(u.subaccount_access.s1.role, "staff", "role taken from their current role");
  const c = u.subaccount_access.s1.permissions.contacts;
  assert.strictEqual(c.export_contacts, true);
  assert.strictEqual(c.export, true);
  // The module was on: what they could do stays, what they couldn't stays refused.
  assert.strictEqual(c.view_contacts, true);
  assert.strictEqual(c.edit_contacts, true);
  assert.strictEqual(c.delete_contacts, false, "delete needed an explicit grant before, still does");
  assert.strictEqual(c.delete, false);

  // Recordings: into the (now existing) s1 entry.
  await ask("st2", { accountId: "s1", kind: "role", key: "recordings", label: "Call recordings" });
  assert.strictEqual((await answer("adm1", { id: "st2_s1_role_recordings", status: "granted", grant: true })).granted, true);
  assert.strictEqual(store.get("Users/st2").subaccount_access.s1.permissions.calling.recordings, true);
  assert.strictEqual(store.get("Users/st2").permissions.calling, undefined);
  assert.strictEqual(store.get("Users/st2").subaccount_access.s1.permissions.calling.view, undefined, "a single flag, nothing derived");
});

test("a module that was missing or off: only the requested box (+ view) is on, everything else explicitly off", async () => {
  seed();
  store.set("Users/st3", { email: "new@team.test", status: "active", agency_id: "A", role: "staff", assigned_subaccounts: ["s1"], permissions: { contacts: { enabled: false, bulk_actions: true } } });
  await ask("st3", { accountId: "s1", kind: "role", key: "contacts:view_contacts", label: "x" });
  await answer("adm1", { id: "st3_s1_role_contacts_view_contacts", status: "granted", grant: true });
  const c = store.get("Users/st3").subaccount_access.s1.permissions.contacts;
  assert.strictEqual(c.enabled, true);
  assert.strictEqual(c.view_contacts, true);
  for (const box of ["edit_contacts", "delete_contacts", "export_contacts", "import_contacts"]) assert.strictEqual(c[box], false, box);
  assert.strictEqual(c.bulk_actions, true, "explicitly ticked before: kept");
  for (const k of ["create", "edit", "delete", "export", "import"]) assert.strictEqual(c[k], false, k);
  assert.strictEqual(c.view, true);

  await ask("st3", { accountId: "s1", kind: "role", key: "payments", label: "x" });
  await answer("adm1", { id: "st3_s1_role_payments", status: "granted", grant: true });
  const p = store.get("Users/st3").subaccount_access.s1.permissions.payments;
  assert.deepStrictEqual([p.enabled, p.view_payments, p.record_payments, p.refund_payments, p.delete], [true, true, false, false, false]);
});

test("viewers (role there not Staff) get nothing written: reason 'role', the request stays pending", async () => {
  seed();
  store.set("Users/vw", { email: "vw@team.test", status: "active", agency_id: "A", role: "staff", assigned_subaccounts: ["s1"], subaccount_access: { s1: { role: "viewer" } } });
  await ask("vw", { accountId: "s1", kind: "role", key: "payments", label: "Payments" });
  assert.deepStrictEqual(await answer("adm1", { id: "vw_s1_role_payments", status: "granted", grant: true }), { ok: true, granted: false, reason: "role", role: "viewer" });
  assert.strictEqual(store.get("Users/vw").subaccount_access.s1.permissions, undefined);
  assert.strictEqual(store.get("AccessRequest/vw_s1_role_payments").status, "pending");
  assert.strictEqual(bellFor("vw").length, 0);
  // Declining still works.
  assert.deepStrictEqual(await answer("adm1", { id: "vw_s1_role_payments", status: "dismissed" }), { ok: true, granted: false });
});

test("the answer is claimed in a transaction: if another admin answered in between, nothing is granted", async () => {
  seed();
  await ask("st1", { accountId: "s1", kind: "role", key: "conversations", label: "x" });
  const id = "st1_s1_role_conversations";
  const original = queryDb.runTransaction;
  queryDb.runTransaction = async (fn) => {
    queryDb.runTransaction = original;
    store.set(`AccessRequest/${id}`, { ...store.get(`AccessRequest/${id}`), status: "dismissed" }); // someone else answered
    return original(fn);
  };
  await assert.rejects(answer("adm1", { id, status: "granted", grant: true }), (e) => e.code === "not-found" && /already answered/.test(e.message));
  assert.strictEqual(store.get("Users/st1").subaccount_access.s1.permissions.conversations, undefined, "not granted");
  assert.strictEqual(bellFor("st1").length, 0);
});

test("only people who can STILL answer it may resolve; non-grantable keys are just resolved; declines say so", async () => {
  seed();
  await ask("st1", { accountId: "s1", kind: "role", key: "settings:billing", label: "Billing settings" });
  assert.deepStrictEqual(await answer("adm1", { id: "st1_s1_role_settings_billing", status: "granted", grant: true }), { ok: true, granted: false });
  assert.strictEqual(store.get("AccessRequest/st1_s1_role_settings_billing").status, "granted");
  assert.match(bellFor("st1")[0].body, /Ada Admin approved it/);
  assert.strictEqual(bellFor("st1")[0].title, "Your request for Billing settings was approved");

  await ask("st1", { accountId: "s1", kind: "role", key: "automation", label: "Workflows" });
  assert.deepStrictEqual(await answer("own1", { id: "st1_s1_role_automation", status: "dismissed", grant: true }), { ok: true, granted: false });
  const declined = bellFor("st1").find((d) => d.record_id === "st1_s1_role_automation");
  assert.strictEqual(declined.title, "Your request for Automation was declined", "server label, not the browser's");
  assert.strictEqual(store.get("Users/st1").subaccount_access.s1.permissions.automation, undefined, "nothing changed");

  // A recipient who is no longer an admin there can neither grant nor dismiss.
  await ask("st1", { accountId: "s1", kind: "role", key: "conversations", label: "Conversations" });
  store.set("Users/adm1", { ...store.get("Users/adm1"), subaccount_access: { s1: { role: "staff" }, saas: { role: "sub_account_admin" } } });
  await assert.rejects(answer("adm1", { id: "st1_s1_role_conversations", status: "granted", grant: true }), code("permission-denied"));
  await assert.rejects(answer("adm1", { id: "st1_s1_role_conversations", status: "dismissed" }), code("permission-denied"));
  assert.strictEqual(store.get("AccessRequest/st1_s1_role_conversations").status, "pending");
  // A platform admin may answer anything.
  assert.strictEqual((await answer("pa", { id: "st1_s1_role_conversations", status: "granted", grant: true })).granted, true);

  // Plan requests: the agency owner; a SaaS client's billing request also its admin; a demoted owner can't.
  await ask("st1", { accountId: "saas", kind: "plan", key: "billing:reactivate", label: "Reactivate" });
  assert.deepStrictEqual(await answer("adm1", { id: "st1_saas_plan_billing_reactivate", status: "dismissed" }), { ok: true, granted: false });
  await ask("st1", { accountId: "s1", kind: "plan", key: "feature:api", label: "API" });
  store.set("Users/ao", { ...store.get("Users/ao"), role: "staff" });
  await assert.rejects(answer("ao", { id: "st1_s1_plan_feature_api", status: "granted" }), code("permission-denied"));
});

