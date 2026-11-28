// Run with: cd functions && node --test test/conversation-number.test.js
// A contact's conversation number (src/conversations/conversationNumber.js): the sub-account number it last talked with
// is the default sender for that contact.
//  - an inbound text / call to one of the sub-account's numbers sets it; an older (recovered) text does not override
//  - a number picked by hand in the composer (fromChosen) and sent from sets it; a plain send from the default does not
//  - deliverSms with no `from` prefers it while it is still assigned, else the sub-account default
//  - every outbound Activity stores its sender (from_number), so Message info shows From
//  - delivery reports on a Twilio account shared by several sub-accounts reach the sub-account that sent the message
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { makeDb } = require("./helpers/memoryDb");

const stubMod = (rel, exp) => { const abs = require.resolve(path.join(__dirname, "..", rel)); require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exp }; };

let db;
stubMod("src/lib/admin", { admin: {}, db: { collection: (...a) => db.collection(...a), runTransaction: (...a) => db.runTransaction(...a), batch: () => db.batch() } });
stubMod("src/billing/hooks", { checkCanSend: async () => null, recordSms: async () => {}, recordInboundSms: async () => {}, releaseUsage: async () => {}, refundFailedMessage: async () => {} });
stubMod("src/lib/rateLimit", { enforceRateLimit: async () => {} });
stubMod("src/audit/events", { messageSent: async () => {} });
stubMod("src/sms/routing", { routeOutboundSms: async () => null });

const AC = "AC" + "b".repeat(32);
const CREDS = {
  YRTF: { sub_account_id: "YRTF", account_sid: AC, auth_token: "t", assigned_numbers: ["+18283839454", "+15722241423"] },
  F2: { sub_account_id: "F2", account_sid: AC, auth_token: "t", default_number: "", assigned_numbers: ["+19792432642", "+18128073133", "+19108078058"] },
};
stubMod("src/lib/credentialsStore", {
  getTwilioCredDoc: async (id) => (CREDS[id] ? { ...CREDS[id] } : null),
  // Like the real one when nothing matches `toPhone`: the first sub-account on that Twilio account.
  getTwilioCredDocForInbound: async (sid, toPhone) => {
    const d = String(toPhone || "").replace(/\D/g, "");
    const all = Object.values(CREDS).filter((c) => c.account_sid === sid);
    return all.find((c) => c.assigned_numbers.some((n) => n.replace(/\D/g, "") === d)) || all[0] || null;
  },
});
const sent = [];
require.cache[require.resolve("twilio")] = {
  id: "twilio", filename: "twilio", loaded: true,
  exports: Object.assign(() => ({ messages: { create: async (m) => { sent.push(m); return { sid: `SM${sent.length}`, status: "queued" }; } } }), { twiml: { VoiceResponse: function () {} } }),
};

const cn = require("../src/conversations/conversationNumber");
const { deliverSms, performSmsSend } = require("../src/twilioMessaging");
const inbound = require("../src/smsWebhooks");

const sender = { uid: "u1", profile: { email: "me@x.com", display_name: "Me" }, token: {} };
const contact = () => db.store.get("Contact/c507");

test.beforeEach(() => {
  sent.length = 0;
  db = makeDb({
    "Contact/c507": { sub_account_id: "F2", first_name: "Ann", phone: "+15075550100" },
    "Contact/other": { sub_account_id: "YRTF", first_name: "Bob", phone: "+15075550199" },
  });
});

test("pure: only the sub-account's own numbers, newest event wins", () => {
  const cred = CREDS.F2;
  assert.equal(cn.ownNumberOf(cred, "18128073133"), "+18128073133");
  assert.equal(cn.ownNumberOf(cred, "+18283839454"), null); // another sub-account's number
  assert.equal(cn.conversationNumberPatch({}, { cred, number: "+18283839454", source: "inbound_sms" }), null);
  assert.equal(cn.conversationNumberPatch({}, { cred, number: "+18128073133", source: "nonsense" }), null);
  const newer = { conversation_number: { number: "+19108078058", source: "manual_sms", at: "2026-11-28T10:00:00.000Z" } };
  assert.equal(cn.conversationNumberPatch(newer, { cred, number: "+18128073133", source: "inbound_sms", at: "2026-11-28T09:00:00.000Z" }), null);
  assert.deepEqual(cn.conversationNumberPatch(newer, { cred, number: "+18128073133", source: "inbound_sms", at: "2026-11-28T11:00:00.000Z" }),
    { conversation_number: { number: "+18128073133", source: "inbound_sms", at: "2026-11-28T11:00:00.000Z" } });
  assert.equal(cn.conversationSenderFor(cred, newer), "+19108078058");
  assert.equal(cn.conversationSenderFor({ ...cred, assigned_numbers: ["+19792432642"] }, newer), null); // unassigned since
});

test("an inbound text to 812 makes 812 the contact's number; a recovered older text does not override", async () => {
  await inbound.saveInboundSms({ cred: CREDS.F2, from: "+15075550100", to: "+18128073133", body: "hi", messageSid: "SMin1" });
  assert.equal(contact().conversation_number.number, "+18128073133");
  assert.equal(contact().conversation_number.source, "inbound_sms");

  await inbound.saveInboundSms({ cred: CREDS.F2, from: "+15075550100", to: "+19792432642", body: "old", messageSid: "SMold", recovered: { at: "2020-01-01T00:00:00Z" } });
  assert.equal(contact().conversation_number.number, "+18128073133");

  // WhatsApp has its own sender: it never changes the conversation number.
  await inbound.saveInboundSms({ cred: CREDS.F2, from: "whatsapp:+15075550100", to: "whatsapp:+19792432642", body: "wa", messageSid: "SMwa" });
  assert.equal(contact().conversation_number.number, "+18128073133");
});

test("deliverSms with no from: the conversation number while assigned, else the sub-account's number", async () => {
  db.store.set("Contact/c507", { ...contact(), conversation_number: { number: "+18128073133", source: "inbound_sms", at: "2026-01-01T09:00:00Z" } });
  const a = await deliverSms("F2", { to: "+15075550100", message: "hello", contactId: "c507" });
  assert.equal(sent[0].from, "+18128073133");
  assert.equal(a.fromSource, "conversation");
  assert.equal(a.formattedFrom, "+18128073133");

  // A chosen sender still wins.
  const b = await deliverSms("F2", { to: "+15075550100", from: "+19108078058", message: "hello", contactId: "c507" });
  assert.equal(sent[1].from, "+19108078058");
  assert.equal(b.fromSource, "chosen");

  // The number was unassigned since: the sub-account's first number.
  CREDS.F2.assigned_numbers = ["+19792432642", "+19108078058"];
  try {
    const c = await deliverSms("F2", { to: "+15075550100", message: "hello", contactId: "c507" });
    assert.equal(sent[2].from, "+19792432642");
    assert.equal(c.fromSource, "default");
  } finally {
    CREDS.F2.assigned_numbers = ["+19792432642", "+18128073133", "+19108078058"];
  }

  // Another sub-account's contact id is never read for this one.
  db.store.set("Contact/other", { ...db.store.get("Contact/other"), conversation_number: { number: "+18128073133", source: "inbound_sms", at: "2026-01-01T09:00:00Z" } });
  const d = await deliverSms("YRTF", { to: "+15075550199", message: "hello", contactId: "c507" });
  assert.equal(d.fromSource, "default");
});

test("sending from a number picked by hand makes it the contact's number; a default send does not", async () => {
  db.store.set("Contact/c507", { ...contact(), conversation_number: { number: "+18128073133", source: "inbound_sms", at: "2026-01-01T09:00:00Z" } });
  // The composer default (the conversation number), not picked by hand: nothing changes.
  await performSmsSend("F2", sender, { to: "+15075550100", from: "+18128073133", message: "hello", contactId: "c507" });
  assert.equal(contact().conversation_number.source, "inbound_sms");
  // A different number, not flagged as chosen by hand: nothing changes either.
  await performSmsSend("F2", sender, { to: "+15075550100", from: "+19108078058", message: "hello", contactId: "c507" });
  assert.equal(contact().conversation_number.number, "+18128073133");

  // Picked by hand: 910 from now on.
  await performSmsSend("F2", sender, { to: "+15075550100", from: "+19108078058", fromChosen: true, message: "hello", contactId: "c507" });
  assert.equal(contact().conversation_number.number, "+19108078058");
  assert.equal(contact().conversation_number.source, "manual_sms");

  // A number of another sub-account is refused, and never recorded.
  await assert.rejects(performSmsSend("F2", sender, { to: "+15075550100", from: "+18283839454", fromChosen: true, message: "x", contactId: "c507" }), /not assigned/);
  assert.equal(contact().conversation_number.number, "+19108078058");

  // The contact replies to 910: it stays 910; replies to 979 later: 979.
  await inbound.saveInboundSms({ cred: CREDS.F2, from: "+15075550100", to: "+19792432642", body: "reply", messageSid: "SMin2" });
  assert.equal(contact().conversation_number.number, "+19792432642");
});

test("every outbound SMS Activity stores its sender (Message info From)", async () => {
  const res = await performSmsSend("F2", sender, { to: "+15075550100", message: "hello", contactId: "c507" });
  const act = db.store.get(`Activity/${res.activityId}`);
  assert.equal(act.from_number, "+19792432642");
  assert.equal(act.to_number, "+15075550100");
});

test("delivery reports on a shared Twilio account reach the sub-account that sent the message", async () => {
  // F2 sent SM9; its report's To is the customer, which matched no sub-account and used to fall back to the first one.
  db.store.set("Activity/a9", { sub_account_id: "F2", provider_sid: "SM9", status: "sent", direction: "outbound", to_number: "+15075550100" });
  const cred = await inbound.statusReportCred({ MessageSid: "SM9", AccountSid: AC, To: "+15075550100", From: "+18128073133" });
  assert.equal(cred.sub_account_id, "F2");
  await inbound.applyTwilioStatus({ accountId: cred.sub_account_id, messageSid: "SM9", status: "delivered", from: "+18128073133" });
  assert.equal(db.store.get("Activity/a9").status, "delivered");
  assert.equal(db.store.get("Activity/a9").from_number, "+18128073133");

  // A report from another Twilio account never adopts the Activity's sub-account.
  const foreign = await inbound.statusReportCred({ MessageSid: "SM9", AccountSid: "AC" + "c".repeat(32), To: "+15075550100", From: "+18128073133" });
  assert.equal(foreign, null);

  // No Activity yet (the report raced the send): matched by our sending number (From), not the customer's.
  const early = await inbound.statusReportCred({ MessageSid: "SM10", AccountSid: AC, To: "+15075550100", From: "+18128073133" });
  assert.equal(early.sub_account_id, "F2");
});
