// Run with: cd functions && node --test test/staff-notify.test.js
const test = require("node:test");
const assert = require("node:assert");
const { store, fakeDb, stub, stubFirestoreSdk } = require("./helpers/fakeFirestore");

stubFirestoreSdk();
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });
const sent = { email: [], sms: [] };
stub("../src/email.js", { sendEmailInternal: async (m) => { sent.email.push(m); } });
stub("../src/twilioMessaging.js", { deliverSms: async (acc, m) => { sent.sms.push({ acc, ...m }); } });
const { notifyStaff } = require("../src/automation/staffNotify");
const { createNotificationMailer } = require("../src/lib/notifyEmail");

const quiet = { warn() {}, error() {} };
/** Sends the queued notification emails, as the minute job does (each of them on its own: a new window every time). */
const deliver = () => createNotificationMailer({ db: fakeDb, send: async (m) => { sent.email.push(m); }, appOrigin: () => "https://app.test", logger: quiet }).flush();
const queued = () => [...store].filter(([k, v]) => k.startsWith("NotificationEmail/") && v.type).map(([, v]) => v);

function seed(notifications = {}) {
  store.clear();
  sent.email.length = 0; sent.sms.length = 0;
  store.set("SubAccount/s1", { name: "Client One", agency_id: "A" });
  store.set("Users/u1", { email: "pat@team.test", status: "active", assigned_subaccounts: ["s1"], phone_number: "+15550001111", notifications });
  store.set("Users/out", { email: "gone@team.test", status: "active", assigned_subaccounts: [] });
}

test("assigned contact / deal / appointment email the assignee; switches and imports are respected", async () => {
  seed();
  const r = await notifyStaff([
    { type: "contact_created", subAccountId: "s1", contactId: "c1", record: { id: "c1", first_name: "Ann", assigned_to: "pat@team.test" } },
    { type: "opportunity_created", subAccountId: "s1", record: { id: "d1", title: "Big deal", assigned_to: "u1" } },
    { type: "appointment_created", subAccountId: "s1", record: { id: "ap1", title: "Call", owner_uid: "u1", start_time: "2026-12-01T10:00:00.000Z" } },
    { type: "appointment_created", subAccountId: "s1", record: { id: "ap2", owner_uid: "u1", booking_calendar_id: "cal" } },
    { type: "contact_created", subAccountId: "s1", record: { id: "c2", assigned_to: "u1", created_source: "import" } },
    { type: "contact_created", subAccountId: "s1", record: { id: "c3", assigned_to: "gone@team.test" } },
    { type: "contact_created", subAccountId: "s1", record: { id: "c4", assigned_to: "u1", created_by: "u1" } },
  ]);
  assert.deepStrictEqual(r, ["email", "email", "email", "calendar_notifies", "skipped", "no_assignee", "self"]);
  assert.equal(sent.email.length, 0, "nothing is sent while the event is handled");
  await deliver();
  assert.deepStrictEqual(sent.email.map((m) => m.subject).sort(), ["Appointment booked: Call", "New contact: Ann", "New opportunity: Big deal"]);
  const lead = sent.email.find((m) => m.subject === "New contact: Ann");
  assert.ok(lead.text.includes("https://app.test/account/s1/contacts/c1"));
  assert.deepStrictEqual([lead.to, lead.subAccountId, lead.senderName, lead.category, lead.disableTracking], ["pat@team.test", "s1", "Client One", "notification", true]);

  seed({ new_deal: false });
  assert.deepStrictEqual(await notifyStaff([{ type: "opportunity_created", subAccountId: "s1", record: { id: "d2", assigned_to: "u1" } }]), ["in_app"]);
  seed({ email: false });
  assert.deepStrictEqual(await notifyStaff([{ type: "contact_created", subAccountId: "s1", record: { id: "c5", assigned_to: "u1" } }]), ["in_app"]);
  assert.equal(queued().length, 0);
});

test("a reply texts the contact's assignee only when they switched SMS alerts on", async () => {
  seed();
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Ann", assigned_to: "u1" });
  const reply = { type: "inbound_message_received", subAccountId: "s1", contactId: "c1", record: { id: "a1", type: "sms", description: "Can we move it to 3pm?" } };
  assert.deepStrictEqual(await notifyStaff([reply]), ["in_app"]);
  seed({ email_messages: true });
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Ann", assigned_to: "u1" });
  assert.deepStrictEqual(await notifyStaff([reply]), ["email"], "replies are emailed to people who switched that on");
  seed({ sms: true });
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Ann", assigned_to: "u1" });
  assert.deepStrictEqual(await notifyStaff([reply]), ["sms"]);
  assert.equal(sent.sms[0].to, "+15550001111");
  assert.match(sent.sms[0].message, /Ann replied by SMS: "Can we move it to 3pm\?"/);
});

const bell = () => [...store].filter(([k]) => k.startsWith("Notification/")).map(([k, v]) => ({ id: k.split("/")[1], ...v }));

test("every notification also lands in the in-app bell (unless in_app is off), deduped per record", async () => {
  seed({ email: false });
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Ann", assigned_to: "u1" });
  const r = await notifyStaff([
    { type: "contact_created", subAccountId: "s1", contactId: "c9", record: { id: "c9", first_name: "Bo", assigned_to: "u1" } },
    { type: "appointment_created", subAccountId: "s1", contactId: "c1", record: { id: "ap2", title: "Demo", owner_uid: "u1", booking_calendar_id: "cal" } },
    { type: "inbound_message_received", subAccountId: "s1", contactId: "c1", record: { id: "a1", type: "whatsapp", description: "Hi there" } },
    { type: "task_added", subAccountId: "s1", contactId: "c1", record: { id: "t1", type: "task", title: "Call back", assignee_id: "u1" } },
    { type: "appointment_status_changed", subAccountId: "s1", contactId: "c1", record: { id: "ap3", title: "Demo", owner_uid: "u1", status: "cancelled" } },
    { type: "appointment_status_changed", subAccountId: "s1", contactId: "c1", record: { id: "ap4", owner_uid: "u1", status: "confirmed" } },
    { type: "appointment_status_changed", subAccountId: "s1", contactId: "c1", record: { id: "ap5", owner_uid: "u1", status: "cancelled", cancelled_by: "u1" } },
    { type: "contact_created", subAccountId: "s1", record: { id: "c2", assigned_to: "u1", created_source: "import" } },
  ]);
  assert.deepStrictEqual(r, ["in_app", "calendar_notifies", "in_app", "in_app", "in_app", "ignored", "self", "skipped"]);
  const docs = bell();
  assert.deepStrictEqual(docs.map((d) => d.type).sort(), ["appointment_booked", "appointment_cancelled", "client_reply", "new_lead", "task_assigned"]);
  for (const d of docs) {
    assert.equal(d.user_id, "u1"); assert.equal(d.sub_account_id, "s1"); assert.equal(d.read, false);
    assert.ok(d.link.startsWith("/account/s1/")); assert.ok(d.created_at);
  }
  const reply = docs.find((d) => d.type === "client_reply");
  assert.equal(reply.title, "New WhatsApp from Ann");
  assert.equal(reply.link, "/account/s1/conversations?contactId=c1");
  assert.equal(docs.find((d) => d.type === "task_assigned").link, "/account/s1/contacts/c1");

  // Same record again -> same doc, not a second one.
  await notifyStaff([{ type: "task_added", subAccountId: "s1", contactId: "c1", record: { id: "t1", type: "task", title: "Call back", assignee_id: "u1" } }]);
  assert.equal(bell().length, 5);

  seed({ in_app: false });
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Ann", assigned_to: "u1" });
  assert.deepStrictEqual(await notifyStaff([
    { type: "contact_created", subAccountId: "s1", record: { id: "c5", assigned_to: "u1" } },
    { type: "task_added", subAccountId: "s1", contactId: "c1", record: { id: "t2", assignee_id: "u1" } },
  ]), ["email", "email"]);
  assert.equal(bell().length, 0);
  assert.deepStrictEqual(queued().map((q) => q.type).sort(), ["new_lead", "task_assigned"], "the bell is off, the emails are not");
});

test("opportunities: owner_id comes first, re-assignment notifies the new owner, imports without workflows stay quiet", async () => {
  seed();
  store.set("Users/u2", { email: "sam@team.test", status: "active", assigned_subaccounts: ["s1"] });
  const r = await notifyStaff([
    // owner_id wins over the legacy assigned_to
    { type: "opportunity_created", subAccountId: "s1", record: { id: "d1", title: "Big deal", owner_id: "u1", assigned_to: "u2" } },
    // owner changed on an existing deal
    { type: "opportunity_assigned", subAccountId: "s1", record: { id: "d2", title: "Renewal", owner_id: "u2" } },
    // re-assigned by the new owner themselves
    { type: "opportunity_assigned", subAccountId: "s1", record: { id: "d3", title: "Mine", owner_id: "u1", updated_by: "u1" } },
    // CSV import with "Don't trigger workflows"
    { type: "opportunity_created", subAccountId: "s1", record: { id: "d4", title: "Imported", owner_id: "u1", skip_automation: true } },
  ]);
  assert.deepStrictEqual(r, ["email", "email", "self", "skipped"]);
  await deliver();
  const mails = sent.email.map((m) => [m.to, m.subject]).sort();
  assert.deepStrictEqual(mails, [["pat@team.test", "New opportunity: Big deal"], ["sam@team.test", "Opportunity assigned to you: Renewal"]]);
  assert.ok(sent.email.every((m) => m.text.includes("/account/s1/opportunities")));
  const entries = bell();
  assert.deepStrictEqual(entries.map((d) => d.type).sort(), ["deal_assigned", "new_deal"]);
  assert.strictEqual(entries.find((d) => d.type === "deal_assigned").title, "Opportunity assigned to you: Renewal");
  assert.strictEqual(entries.find((d) => d.type === "deal_assigned").user_id, "u2");

  // the "new opportunity" switch covers re-assignments too
  seed({ new_deal: false });
  assert.deepStrictEqual(await notifyStaff([{ type: "opportunity_assigned", subAccountId: "s1", record: { id: "d5", owner_id: "u1" } }]), ["in_app"]);
});

test("a contact handed to someone (by a person or a workflow) is announced to them, bulk actions and imports are not", async () => {
  seed();
  const handed = (record) => ({ type: "contact_assigned", subAccountId: "s1", contactId: "c1", record: { id: "c1", first_name: "Ann", phone: "+919800000000", assigned_to: "u1", ...record } });
  assert.deepStrictEqual(await notifyStaff([
    handed({ updated_by: "boss", updated_by_source: "web", updated_by_at: "2026-11-26T10:00:00.000Z" }),
    handed({ updated_by: "wf1", updated_by_source: "workflow", updated_by_at: "2026-11-26T11:00:00.000Z" }),
    handed({ updated_by: "u1", updated_by_source: "web" }),
    handed({ updated_by: "boss", updated_by_source: "bulk_action" }),
    handed({ assigned_to: "" }),
  ]), ["email", "email", "self", "skipped", "no_assignee"]);
  assert.equal(bell().length, 1, "one bell entry per contact");
  assert.equal(queued().length, 2, "being handed it again later is another email");
  // A redelivered trigger adds nothing.
  await notifyStaff([handed({ updated_by: "boss", updated_by_source: "web", updated_by_at: "2026-11-26T10:00:00.000Z" })]);
  assert.equal(queued().length, 2);
  await deliver();
  assert.equal(sent.email.length, 1, "together in one email");
  assert.equal(sent.email[0].subject, "2 contacts for you in Client One");
});

test("followers of a contact hear about it too: team members only, once, not the assignee or whoever did it", async () => {
  seed();
  store.set("Users/fol", { email: "fol@team.test", status: "active", assigned_subaccounts: ["s1"], notifications: { email_messages: true } });
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Ann", assigned_to: "u1", followers: ["fol@team.test", "gone@team.test", "stranger@else.test", "pat@team.test"] });
  const reply = { type: "inbound_message_received", subAccountId: "s1", contactId: "c1", record: { id: "a1", type: "sms", description: "Hi", created_date: "2026-11-18T09:15:00.000Z" } };
  await notifyStaff([reply]);
  await notifyStaff([reply]);
  assert.deepStrictEqual(bell().map((d) => d.user_id).sort(), ["fol", "u1"]);
  assert.deepStrictEqual(queued().map((q) => q.user_id), ["fol"]);
  await notifyStaff([{ type: "opportunity_created", subAccountId: "s1", contactId: "c1", record: { id: "d1", title: "Deal", owner_id: "u1", created_by: "fol" } }]);
  assert.equal(bell().filter((d) => d.type === "new_deal").length, 1, "not to whoever made it");
  await notifyStaff([{ type: "opportunity_created", subAccountId: "s1", contactId: "c1", record: { id: "d2", title: "Deal 2", owner_id: "u1", import_batch_id: "b1" } }]);
  assert.equal(bell().filter((d) => d.user_id === "fol" && d.type === "new_deal").length, 0, "imports stay quiet");
});

test("the booking calendar emails its own cancellations; a cancellation by the team is emailed here", async () => {
  seed();
  const cancelled = (record) => ({ type: "appointment_status_changed", subAccountId: "s1", record: { title: "Demo", owner_uid: "u1", status: "cancelled", booking_calendar_id: "cal", start_time: "2026-12-01T10:00:00.000Z", ...record } });
  assert.deepStrictEqual(await notifyStaff([cancelled({ id: "a1", cancelled_by: "contact" }), cancelled({ id: "a2", cancelled_by: "boss" })]), ["in_app", "email"]);
  assert.equal(queued().length, 1);
});

test("website chat / Facebook / Instagram replies notify the assignee like texts (bell + opt-in SMS)", async () => {
  seed({ sms: true });
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Ann", assigned_to: "u1" });
  // A different hour each (one bell entry per contact per hour - see staffNotify.dedupePrefix).
  const reply = (id, type, description, hour) => ({ type: "inbound_message_received", subAccountId: "s1", contactId: "c1", record: { id, type, description, created_date: `2026-11-18T${hour}:15:00.000Z` } });
  const r = await notifyStaff([
    reply("m1", "live_chat", "Is anyone there?", "09"),
    reply("m2", "facebook", "Saw your ad", "10"),
    reply("m3", "instagram", "Price?", "11"),
  ]);
  assert.deepStrictEqual(r, ["sms", "sms", "sms"]);
  assert.deepStrictEqual(sent.sms.map((m) => m.message.split(":")[0]), ["Ann replied in website chat", "Ann replied on Facebook", "Ann replied on Instagram"]);
  const titles = bell().filter((d) => d.type === "client_reply").map((d) => d.title).sort();
  assert.deepStrictEqual(titles, ["New Facebook message from Ann", "New Instagram message from Ann", "New chat message from Ann"]);
});
