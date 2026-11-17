// Run with: cd functions && node --test test/notify.test.js
// lib/notify.js (bell helper), the unassigned fan-out in staffNotify, and lib/notifyEvents.js (forms, payments,
// new sub-accounts, failed subscription payments).
const test = require("node:test");
const assert = require("node:assert");
const { store, stub, stubFirestoreSdk } = require("./helpers/fakeFirestore");
const { queryDb } = require("./helpers/queryDb");

stubFirestoreSdk();
stub("../src/lib/admin.js", { db: queryDb, admin: {} });
const sent = { email: [], sms: [] };
stub("../src/email.js", { sendEmailInternal: async (m) => { sent.email.push(m); } });
stub("../src/twilioMessaging.js", { deliverSms: async (acc, m) => { sent.sms.push({ acc, ...m }); } });

const notify = require("../src/lib/notify");
const { notifyStaff } = require("../src/automation/staffNotify");
const events = require("../src/lib/notifyEvents");

const bell = () => [...store].filter(([k]) => k.startsWith("Notification/")).map(([k, v]) => ({ id: k.split("/")[1], ...v }));
const bellFor = (uid) => bell().filter((d) => d.user_id === uid);

function seed() {
  store.clear();
  sent.email.length = 0; sent.sms.length = 0;
  store.set("SubAccount/s1", { name: "Client One", agency_id: "A", owner_uid: "own1" });
  store.set("SubAccount/s2", { name: "Lonely", agency_id: "A" });
  // Admin of s1 through its per-sub-account role (account-wide role is staff).
  store.set("Users/adm1", { email: "adm@team.test", status: "active", agency_id: "A", role: "staff", assigned_subaccounts: ["s1"], subaccount_access: { s1: { role: "sub_account_admin" } } });
  // The sub-account's owner (owner_uid).
  store.set("Users/own1", { email: "own@team.test", status: "active", agency_id: "A", role: "sub_account_admin", assigned_subaccounts: ["s1"] });
  // Account-wide admin, but only staff in s1: not an admin there.
  store.set("Users/notadm", { email: "na@team.test", status: "active", agency_id: "A", role: "sub_account_admin", assigned_subaccounts: ["s1"], subaccount_access: { s1: { role: "staff" } } });
  store.set("Users/susp", { email: "susp@team.test", status: "suspended", agency_id: "A", role: "sub_account_admin", assigned_subaccounts: ["s1"] });
  store.set("Users/st1", { email: "st@team.test", status: "active", agency_id: "A", role: "staff", assigned_subaccounts: ["s1", "s2"] });
  store.set("Users/ao", { email: "boss@team.test", status: "active", agency_id: "A", role: "agency_owner" });
  store.set("Users/ao_off", { email: "old@team.test", status: "suspended", agency_id: "A", role: "agency_owner" });
  store.set("Users/aoB", { email: "other@team.test", status: "active", agency_id: "B", role: "agency_owner" });
}

// ---- lib/notify.js -------------------------------------------------------------------------------------------

test("writeNotification: writes the bell doc, honours in_app / pref switches and inactive users, never throws", async () => {
  seed();
  store.set("Users/quiet", { status: "active", notifications: { in_app: false } });
  store.set("Users/nounassigned", { status: "active", notifications: { unassigned: false } });
  const entry = { type: "form_submitted", title: "T".repeat(250), body: "B", link: "/account/s1/sites", sub_account_id: "s1", record_id: "r1", extra: { foo: 1 } };
  assert.strictEqual(await notify.writeNotification("adm1", entry, "x/y z"), true);
  const doc = store.get("Notification/x_y_z");
  assert.strictEqual(doc.user_id, "adm1");
  assert.strictEqual(doc.type, "form_submitted");
  assert.strictEqual(doc.title.length, 200);
  assert.strictEqual(doc.read, false);
  assert.strictEqual(doc.link, "/account/s1/sites");
  assert.strictEqual(doc.foo, 1);
  assert.ok(doc.created_at);

  assert.strictEqual(await notify.writeNotification("quiet", entry, "q"), false);
  assert.strictEqual(await notify.writeNotification("susp", entry, "s"), false);
  assert.strictEqual(await notify.writeNotification("ghost", entry, "g"), false);
  assert.strictEqual(await notify.writeNotification("nounassigned", entry, "n1", { pref: "unassigned" }), false);
  assert.strictEqual(await notify.writeNotification("nounassigned", entry, "n2"), true);
  // External / protocol-relative / backslash / whitespace links never get through: the sub-account dashboard instead.
  const bad = ["//evil.test/x", "/\\evil.com", "/\tevil.com", "/\nevil.com", "https://evil.test", "javascript:alert(1)", "/a b", "/a\\b", "/x\u0001y", "", null];
  for (const [i, link] of bad.entries()) {
    await notify.writeNotification("adm1", { ...entry, link }, `l${i}`);
    assert.strictEqual(store.get(`Notification/l${i}`).link, "/account/s1/dashboard", JSON.stringify(link));
  }
  await notify.writeNotification("adm1", { ...entry, sub_account_id: null, link: "//evil" }, "lnone");
  assert.strictEqual(store.get("Notification/lnone").link, "/dashboard");
  for (const good of ["/account/s1/contacts/c1", "/settings?tab=team&request=a_b", "/account/s1/conversations?contactId=c%201"]) {
    assert.strictEqual(notify.cleanLink(good), good);
  }
  assert.strictEqual(notify.cleanLink("/\\evil.com"), null);
  assert.strictEqual(notify.cleanLink("/\tevil.com"), null);

  const broken = notify.createNotifier({ collection: () => { throw new Error("db down"); } });
  assert.strictEqual(await broken.writeNotification("adm1", entry, "z"), false);
  assert.deepStrictEqual(await broken.subAccountAdmins("s1"), []);
  assert.deepStrictEqual(await broken.agencyOwners("A"), []);
});

test("notifyMany dedupes people, skips the excluded (uid or email) and returns who got it", async () => {
  seed();
  const out = await notify.notifyMany(["adm1", "adm1", { uid: "own1", email: "own@team.test", status: "active" }, "st1", "ao"],
    { type: "new_lead", title: "t", body: "b", link: "/x" }, "new_lead_c1", { exclude: ["st1", "OWN@team.test"] });
  assert.deepStrictEqual(out, ["adm1", "ao"]);
  assert.deepStrictEqual(bell().map((d) => d.id).sort(), ["new_lead_c1_adm1", "new_lead_c1_ao"]);
});

test("subAccountAdmins: the sub-account's own role wins, inactive people are left out, owner_uid counts; agencyOwners", async () => {
  seed();
  assert.deepStrictEqual((await notify.subAccountAdmins("s1")).map((u) => u.uid).sort(), ["adm1", "own1"]);
  assert.deepStrictEqual((await notify.subAccountAdmins("s2")).map((u) => u.uid), []);
  assert.deepStrictEqual((await notify.agencyOwners("A")).map((u) => u.uid), ["ao"]);
  assert.deepStrictEqual((await notify.subAccountManagers("s2")).map((u) => u.uid), ["ao"], "no admins -> agency owners");
  store.set("Users/adm1", { ...store.get("Users/adm1"), subaccount_access: { s1: { role: "sub_account_admin", status: "suspended" } } });
  assert.deepStrictEqual((await notify.subAccountAdmins("s1")).map((u) => u.uid), ["own1"]);
});

test("subAccountAdmins also finds admins granted through subaccount_access alone; agencyOwners takes legacy owner roles", async () => {
  seed();
  // Cross-agency admin of s1 without the assignment (server-granted subaccount_access only).
  store.set("Users/xadm", { email: "x@other.test", status: "active", agency_id: "B", role: "staff", assigned_subaccounts: [], subaccount_access: { s1: { role: "sub_account_owner" } } });
  store.set("Users/xstaff", { email: "xs@other.test", status: "active", agency_id: "B", role: "staff", subaccount_access: { s1: { role: "staff" } } });
  store.set("Users/xoff", { email: "xo@other.test", status: "active", agency_id: "B", role: "staff", subaccount_access: { s1: { role: "sub_account_admin", status: "suspended" } } });
  assert.deepStrictEqual((await notify.subAccountAdmins("s1")).map((u) => u.uid).sort(), ["adm1", "own1", "xadm"]);

  store.set("Users/legacy", { email: "l@team.test", status: "active", agency_id: "A", role: "agency_admin" });
  store.set("Users/legacy2", { email: "l2@team.test", status: "active", agency_id: "A", role: "owner" });
  assert.deepStrictEqual((await notify.agencyOwners("A")).map((u) => u.uid).sort(), ["ao", "legacy", "legacy2"]);
});

// ---- staffNotify: nobody assigned ------------------------------------------------------------------------------

test("unassigned new contact / deal / appointment / reply go to the sub-account admins (in-app only, not the actor)", async () => {
  seed();
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Ann" });
  const r = await notifyStaff([
    { type: "contact_created", subAccountId: "s1", contactId: "c9", record: { id: "c9", first_name: "Bo", source: "Website", created_by: "adm1" } },
    { type: "opportunity_created", subAccountId: "s1", contactId: "c1", record: { id: "d1", title: "Big deal" } },
    { type: "appointment_created", subAccountId: "s1", contactId: "c1", record: { id: "ap1", title: "Demo" } },
    { type: "inbound_message_received", subAccountId: "s1", contactId: "c1", record: { id: "m1", type: "sms", description: "Hello?" } },
    { type: "contact_created", subAccountId: "s1", record: { id: "c2", created_source: "import" } },
    { type: "contact_created", subAccountId: "s1", record: { id: "c3", created_source: "form" } },
    { type: "task_added", subAccountId: "s1", contactId: "c1", record: { id: "t1", title: "No owner" } },
  ]);
  assert.deepStrictEqual(r, ["admins", "admins", "admins", "admins", "skipped", "no_assignee", "no_assignee"]);
  assert.strictEqual(sent.email.length + sent.sms.length, 0, "the fan-out never emails or texts");
  // The creator (adm1) is not told about their own contact; the owner is.
  assert.deepStrictEqual(bellFor("adm1").map((d) => d.type).sort(), ["appointment_booked", "client_reply", "new_deal"]);
  assert.deepStrictEqual(bellFor("own1").map((d) => d.type).sort(), ["appointment_booked", "client_reply", "new_deal", "new_lead"]);
  assert.strictEqual(bellFor("st1").length + bellFor("notadm").length + bellFor("susp").length + bellFor("ao").length, 0);
  const lead = bellFor("own1").find((d) => d.type === "new_lead");
  assert.strictEqual(lead.id, "new_lead_c9_own1");
  assert.match(lead.body, /Not assigned to anyone yet · Website/);
  assert.strictEqual(lead.link, "/account/s1/contacts/c9");
  assert.match(bellFor("own1").find((d) => d.type === "new_deal").body, /^Not assigned to anyone yet · Ann/);
  assert.strictEqual(bellFor("own1").find((d) => d.type === "client_reply").link, "/account/s1/conversations?contactId=c1");

  // Same events again -> the same docs (one per kind, record and person).
  const n = bell().length;
  await notifyStaff([{ type: "opportunity_created", subAccountId: "s1", contactId: "c1", record: { id: "d1", title: "Big deal" } }]);
  assert.strictEqual(bell().length, n);
});

test("a gone assignee falls back to the admins; no admins -> agency owners; the unassigned switch mutes it", async () => {
  seed();
  store.set("Users/gone", { email: "gone@team.test", status: "active", agency_id: "A", assigned_subaccounts: [] });
  assert.deepStrictEqual(await notifyStaff([{ type: "contact_created", subAccountId: "s1", record: { id: "c1", assigned_to: "gone@team.test" } }]), ["admins"]);
  assert.deepStrictEqual(bell().map((d) => d.user_id).sort(), ["adm1", "own1"]);

  seed();
  assert.deepStrictEqual(await notifyStaff([{ type: "contact_created", subAccountId: "s2", record: { id: "c5" } }]), ["admins"]);
  assert.deepStrictEqual(bell().map((d) => d.user_id), ["ao"]);

  seed();
  store.set("Users/own1", { ...store.get("Users/own1"), notifications: { unassigned: false } });
  store.set("Users/adm1", { ...store.get("Users/adm1"), notifications: { in_app: false } });
  assert.deepStrictEqual(await notifyStaff([{ type: "contact_created", subAccountId: "s1", record: { id: "c6" } }]), ["no_assignee"]);
  assert.strictEqual(bell().length, 0);
});

test("imports and workflow-made records never reach the admins; the in-app creator (created_by_id) is left out", async () => {
  seed();
  const r = await notifyStaff([
    { type: "opportunity_created", subAccountId: "s1", record: { id: "d1", title: "Imported", import_batch_id: "b1" } },
    { type: "opportunity_created", subAccountId: "s1", record: { id: "d2", title: "Imported", created_source: "import" } },
    { type: "contact_created", subAccountId: "s1", record: { id: "c1", created_source: "workflow_copy" } },
    { type: "contact_created", subAccountId: "s1", record: { id: "c2", automation_meta: { last_run_id: "run1", automation_id: "w1" } } },
    { type: "appointment_created", subAccountId: "s1", record: { id: "ap1", automation_id: "w1" } },
    { type: "opportunity_created", subAccountId: "s1", record: { id: "d3", title: "Mine", created_by_id: "adm1" } },
  ]);
  assert.deepStrictEqual(r, ["no_assignee", "no_assignee", "no_assignee", "no_assignee", "no_assignee", "admins"]);
  assert.deepStrictEqual(bell().map((d) => `${d.record_id}:${d.user_id}`), ["d3:own1"]);
});

test("replies from one contact share one bell entry per hour (latest message, unread again)", async () => {
  seed();
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Ann" });
  const reply = (id, at, text) => ({ type: "inbound_message_received", subAccountId: "s1", contactId: "c1", record: { id, type: "live_chat", description: text, created_date: at } });
  await notifyStaff([reply("m1", "2026-11-18T10:05:00.000Z", "Hi")]);
  store.set("Notification/" + bellFor("own1")[0].id, { ...bellFor("own1")[0], read: true });
  await notifyStaff([reply("m2", "2026-11-18T10:40:00.000Z", "Anyone there?"), reply("m3", "2026-11-18T11:02:00.000Z", "Hello??")]);
  const mine = bellFor("own1").sort((a, b) => a.id.localeCompare(b.id));
  assert.strictEqual(mine.length, 2, "10:xx and 11:xx");
  const hour10 = Math.floor(Date.parse("2026-11-18T10:00:00.000Z") / 3600000);
  assert.strictEqual(mine[0].id, `client_reply_c1_${hour10}_own1`);
  assert.strictEqual(mine[0].body, "Anyone there?");
  assert.strictEqual(mine[0].read, false);
  assert.strictEqual(mine[1].body, "Hello??");
});

test("missed inbound calls: the contact's assignee (in-app only), else the admins; outbound calls are ignored", async () => {
  seed();
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Ann", assigned_to: "st1" });
  store.set("Contact/c2", { sub_account_id: "s1", first_name: "Cy" });
  const r = await notifyStaff([
    { type: "call_missed", subAccountId: "s1", contactId: "c1", record: { id: "call1", type: "call", direction: "inbound", status: "missed", from_number: "+15550001111" } },
    { type: "call_missed", subAccountId: "s1", contactId: "c2", record: { id: "call2", type: "call", direction: "inbound", status: "missed" } },
    { type: "call_missed", subAccountId: "s1", contactId: "c1", record: { id: "call3", type: "call", direction: "outbound", status: "no-answer" } },
  ]);
  assert.deepStrictEqual(r, ["in_app", "admins", "ignored"]);
  assert.strictEqual(sent.email.length + sent.sms.length, 0);
  const mine = bellFor("st1");
  assert.strictEqual(mine.length, 1);
  assert.strictEqual(mine[0].type, "missed_call");
  assert.strictEqual(mine[0].title, "Missed call from Ann");
  assert.strictEqual(mine[0].link, "/account/s1/contacts/c1");
  assert.deepStrictEqual(bell().filter((d) => d.record_id === "call2").map((d) => d.user_id).sort(), ["adm1", "own1"]);
});

// ---- lib/notifyEvents.js ---------------------------------------------------------------------------------------

test("form submissions reach the admins and the contact's assignee", async () => {
  seed();
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Ann", assigned_to: "st@team.test" });
  const written = await events.formSubmitted("fs1", null, {
    sub_account_id: "s1", form_id: "f1", form_name: "Contact us", contact_id: "c1", contact_created: true, contact_fields: { first_name: "Ann", last_name: "Lee" },
  });
  assert.deepStrictEqual(written.sort(), ["adm1", "own1", "st1"]);
  const d = bellFor("adm1")[0];
  assert.strictEqual(d.type, "form_submitted");
  assert.strictEqual(d.title, "Form submitted: Contact us");
  assert.strictEqual(d.body, "Ann Lee · new contact");
  assert.strictEqual(d.link, "/account/s1/contacts/c1");
  assert.strictEqual(d.id, "form_submitted_fs1_adm1");
  // Anonymous, survey, and only on creation.
  await events.formSubmitted("fs2", null, { sub_account_id: "s1", form_name: "NPS", form_kind: "survey" });
  assert.strictEqual(bellFor("own1").find((x) => x.record_id === "fs2").title, "Survey response: NPS");
  assert.strictEqual(bellFor("own1").find((x) => x.record_id === "fs2").link, "/account/s1/sites?tab=forms");
  assert.deepStrictEqual(await events.formSubmitted("fs1", { a: 1 }, { sub_account_id: "s1" }), []);
});

test("payments: succeeded -> payment_received, failed -> payment_failed, manual entries and re-saves stay quiet", async () => {
  seed();
  const tx = { account_id: "s1", amount_cents: 12550, customer_name: "Ann Lee", description: "INV-1 - Website", source: "invoice" };
  assert.deepStrictEqual((await events.paymentWritten("tx1", { ...tx, status: "processing" }, { ...tx, status: "succeeded" })).sort(), ["adm1", "own1"]);
  const got = bellFor("adm1")[0];
  assert.strictEqual(got.type, "payment_received");
  assert.strictEqual(got.title, "Payment received: $125.50");
  assert.strictEqual(got.body, "Ann Lee · INV-1 - Website");
  assert.strictEqual(got.link, "/account/s1/payments?tab=transactions");
  assert.deepStrictEqual(await events.paymentWritten("tx1", { ...tx, status: "succeeded" }, { ...tx, status: "succeeded", note: "x" }), []);
  assert.deepStrictEqual(await events.paymentWritten("tx2", null, { ...tx, source: "manual", status: "succeeded" }), []);
  assert.deepStrictEqual(await events.paymentWritten("tx2b", null, { ...tx, mode: "manual", status: "succeeded" }), [], "invoice marked paid by hand");
  await events.paymentWritten("tx3", null, { ...tx, source: "subscription", status: "failed", failure_message: "Card declined" });
  const failed = bellFor("own1").find((d) => d.record_id === "tx3");
  assert.strictEqual(failed.type, "payment_failed");
  assert.strictEqual(failed.body, "Ann Lee · Card declined");
});

test("a new sub-account tells the agency owners, except whoever created it", async () => {
  seed();
  store.set("Users/ao2", { email: "boss2@team.test", status: "active", agency_id: "A", role: "agency_owner" });
  const out = await events.subAccountCreated("s9", null, { name: "Fresh Co", agency_id: "A", created_by: "ao" });
  assert.deepStrictEqual(out, ["ao2"]);
  const d = bellFor("ao2")[0];
  assert.strictEqual(d.type, "subaccount_created");
  assert.strictEqual(d.title, "New sub-account: Fresh Co");
  assert.strictEqual(d.link, "/account/s9/dashboard");
  assert.deepStrictEqual(await events.subAccountCreated("s8", null, { name: "Via browser", agency_id: "A" }, { actorUid: "ao2" }), ["ao"]);
  assert.deepStrictEqual(await events.subAccountCreated("s1", { name: "x" }, { name: "x", agency_id: "A" }), [], "updates are not new");
  // SaaS onboarding: the agency owner who onboarded the client is left out; without a stamp nobody is told.
  assert.deepStrictEqual(await events.subAccountCreated("s7", null, { name: "Saas", agency_id: "A", created_via: "saas", created_by: "ao" }), ["ao2"]);
  assert.match(bellFor("ao2").find((x) => x.record_id === "s7").body, /SaaS/);
  assert.deepStrictEqual(await events.subAccountCreated("s6", null, { name: "Saas", agency_id: "A", created_via: "saas" }), []);
  assert.strictEqual(bellFor("aoB").length, 0);
});

test("a sub-account's subscription payment failing (or getting locked) tells the agency owners once", async () => {
  seed();
  const before = { scope: "subaccount", owner_id: "s1", agency_id: "A", status: "active", plan_kind: "saas" };
  const after = { ...before, status: "past_due", past_due_since: 1700000000000, last_failure: { message: "Insufficient funds" } };
  assert.deepStrictEqual(await events.billingAccountChanged("sub_s1", before, after), ["ao"]);
  const d = bellFor("ao")[0];
  assert.strictEqual(d.type, "payment_failed");
  assert.strictEqual(d.title, "Client One: subscription payment failed");
  assert.match(d.body, /Insufficient funds/);
  assert.strictEqual(d.link, "/reselling");
  assert.strictEqual(d.sub_account_id, "s1");
  // A retry while still past_due: nothing new.
  assert.deepStrictEqual(await events.billingAccountChanged("sub_s1", after, { ...after, attempt_count: 2 }), []);
  // Locked after the dunning window.
  await events.billingAccountChanged("sub_s1", after, { ...after, status: "unpaid", plan_kind: "platform" });
  const locked = bellFor("ao").find((x) => /locked/.test(x.title));
  assert.strictEqual(locked.link, "/account/s1/settings-account?tab=billing");
  // The agency's own subscription.
  await events.billingAccountChanged("agency_A", { status: "active", agency_id: "A" }, { status: "past_due", agency_id: "A" });
  assert.strictEqual(bellFor("ao").find((x) => x.record_id === "agency_A").link, "/settings?tab=billing");
  assert.deepStrictEqual(await events.billingAccountChanged("sub_s1", null, after), [], "a brand-new account is not a failure");
});
