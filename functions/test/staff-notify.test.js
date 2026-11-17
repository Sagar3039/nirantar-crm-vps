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
  assert.deepStrictEqual(sent.email.map((m) => m.subject), ["New contact: Ann", "New opportunity: Big deal", "Appointment booked: Call"]);
  assert.ok(sent.email[0].text.includes("/account/s1/contacts/c1"));

  seed({ new_deal: false });
  assert.deepStrictEqual(await notifyStaff([{ type: "opportunity_created", subAccountId: "s1", record: { id: "d2", assigned_to: "u1" } }]), ["off"]);
  seed({ email: false });
  assert.deepStrictEqual(await notifyStaff([{ type: "contact_created", subAccountId: "s1", record: { id: "c5", assigned_to: "u1" } }]), ["off"]);
});

test("a reply texts the contact's assignee only when they switched SMS alerts on", async () => {
  seed();
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Ann", assigned_to: "u1" });
  const reply = { type: "inbound_message_received", subAccountId: "s1", contactId: "c1", record: { id: "a1", type: "sms", description: "Can we move it to 3pm?" } };
  assert.deepStrictEqual(await notifyStaff([reply]), ["off"]);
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
  assert.deepStrictEqual(r, ["off", "calendar_notifies", "off", "in_app", "in_app", "ignored", "self", "skipped"]);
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
  ]), ["email", "off"]);
  assert.equal(bell().length, 0);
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
  assert.deepStrictEqual(sent.email.map((m) => [m.to, m.subject]), [["pat@team.test", "New opportunity: Big deal"], ["sam@team.test", "Opportunity assigned to you: Renewal"]]);
  assert.ok(sent.email[1].text.includes("/account/s1/opportunities"));
  const entries = bell();
  assert.deepStrictEqual(entries.map((d) => d.type).sort(), ["deal_assigned", "new_deal"]);
  assert.strictEqual(entries.find((d) => d.type === "deal_assigned").title, "Opportunity assigned to you: Renewal");
  assert.strictEqual(entries.find((d) => d.type === "deal_assigned").user_id, "u2");

  // the "new opportunity" switch covers re-assignments too
  seed({ new_deal: false });
  assert.deepStrictEqual(await notifyStaff([{ type: "opportunity_assigned", subAccountId: "s1", record: { id: "d5", owner_id: "u1" } }]), ["off"]);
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
