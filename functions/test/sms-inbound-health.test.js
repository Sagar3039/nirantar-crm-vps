// Run with: cd functions && node --test test/sms-inbound-health.test.js
// Texts sent to the CRM's Twilio numbers are never silently lost (src/sms/inboundHealth.js):
//  - the hourly check re-points numbers whose address is ours but wrong, and tells admins about one pointed elsewhere
//  - a text that reached Twilio but not the CRM is saved (recovered, at its own time), once, and the admins are told
//  - a text that was saved and then deleted never comes back; outbound texts and very new texts are left alone
//  - recovered texts start no workflow, staff alert or AI reply, and a recovered STOP turns DND on without a reply
//  - recoverMissedTexts recovers only the asking sub-account's texts
//  - no code builds a Twilio address from the region it happens to run in (the bug that lost replies)
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { makeDb } = require("./helpers/memoryDb");

process.env.GCLOUD_PROJECT = "nirantarcrm";
process.env.FUNCTION_REGION = "us-east1";

const stubMod = (rel, exp) => { const abs = require.resolve(path.join(__dirname, "..", rel)); require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exp }; };

let db;
stubMod("src/lib/admin", { admin: {}, db: { collection: (...a) => db.collection(...a), runTransaction: (...a) => db.runTransaction(...a) } });
const usage = [];
stubMod("src/billing/hooks", { recordInboundSms: async (accountId, m) => { usage.push({ accountId, sid: m.sid }); } });

const RIGHT = "https://us-central1-nirantarcrm.cloudfunctions.net/smsInbound";
const WRONG = "https://us-east1-nirantarcrm.cloudfunctions.net/smsInbound";
const AC = "AC" + "a".repeat(32);
const HOUR = 3600000;

// ---- fake Twilio: numbers on the account and its message log ----
let NUMBERS = [];
let LOG = [];
let KEYS_OK = true;
const updates = [];
function fakeTwilio() {
  const refuse = () => Object.assign(new Error("Authenticate"), { status: 401, code: 20003 });
  return {
    incomingPhoneNumbers: Object.assign((sid) => ({ update: async (patch) => { updates.push({ sid, patch }); const n = NUMBERS.find((x) => x.sid === sid); Object.assign(n, patch); } }), {
      list: async () => { if (!KEYS_OK) throw refuse(); return NUMBERS.map((n) => ({ ...n })); },
    }),
    messages: Object.assign((sid) => ({ media: { list: async () => (LOG.find((m) => m.sid === sid)?.media || []) } }), {
      list: async ({ to, from, dateSentAfter, dateSentBefore }) => LOG.filter((m) => (to ? m.to === to : m.from === from)
        && new Date(m.dateSent) > dateSentAfter && (!dateSentBefore || new Date(m.dateSent) < dateSentBefore)),
    }),
    applications: () => ({ fetch: async () => ({ voiceUrl: "https://us-central1-nirantarcrm.cloudfunctions.net/voiceOutbound" }), update: async () => {} }),
  };
}

const health = require("../src/sms/inboundHealth");
const notices = [];
const logs = [];
health.deps.twilio = () => fakeTwilio;
health.deps.notify = () => ({
  subAccountManagers: async (accountId) => [{ uid: `admin_${accountId}` }],
  notifyMany: async (people, entry, dedupe) => { notices.push({ to: people.map((p) => p.uid), entry, dedupe }); return people.map((p) => p.uid); },
});
health.deps.logger = () => ({ error: (m, d) => logs.push({ level: "error", m, d }), warn: (m, d) => logs.push({ level: "warn", m, d }) });
let NOW = Date.parse("2026-11-26T12:00:00Z");
health.deps.now = () => NOW;

const engine = require("../src/automation/engine");
const ai = require("../src/growth/aiAgents");
const inbound = require("../src/smsWebhooks");

const text = (sid, at, extra = {}) => ({ sid, direction: "inbound", from: "+15550001111", to: "+19792432642", body: "Yes please call me", dateSent: new Date(at).toISOString(), numMedia: "0", ...extra });
const activity = (sid) => db.store.get(`Activity/msg_${sid}`);

test.beforeEach(() => {
  NOW = Date.parse("2026-11-26T12:00:00Z");
  updates.length = 0; notices.length = 0; logs.length = 0; usage.length = 0;
  KEYS_OK = true;
  NUMBERS = [{ sid: "PN1", phoneNumber: "+19792432642", smsUrl: RIGHT, statusCallback: "https://us-central1-nirantarcrm.cloudfunctions.net/smsStatusCallback", voiceUrl: "https://us-central1-nirantarcrm.cloudfunctions.net/voiceInbound" }];
  LOG = [];
  db = makeDb({
    "SubAccount/F2": { name: "F2 Franchising", agency_id: "A" },
    "SubAccount/Y": { name: "Your Road", agency_id: "A" },
    "TwilioCredentials/c1": { sub_account_id: "F2", account_sid: AC, auth_token: "t", assigned_numbers: ["+19792432642"] },
    "TwilioCredentials/c2": { sub_account_id: "Y", account_sid: AC, auth_token: "t", assigned_numbers: ["+18283839454"] },
    "Contact/k1": { sub_account_id: "F2", first_name: "Dana", last_name: "Lee", phone: "+15550001111" },
  });
});

test("the first check only starts the clock: nothing old is imported", async () => {
  LOG = [text("SM1", NOW - 5 * HOUR)];
  await health.runCheck();
  assert.equal(activity("SM1"), undefined);
  const state = db.store.get(`SmsInboundHealth/${AC}`);
  assert.equal(state.numbers["+19792432642"].state, "ok");
  assert.equal(state.numbers["+19792432642"].checked_until, new Date(NOW - health.LAG_MS).toISOString());
});

test("a text that reached Twilio but not the CRM is recovered once, at its own time, and the admins are told", async () => {
  await health.runCheck(); // starts the clock
  NOW += HOUR;
  const sentAt = NOW - 30 * 60000;
  LOG = [text("SM2", sentAt), { ...text("SMout", sentAt), direction: "outbound-api" }, text("SMnew", NOW - 60000)];
  await health.runCheck();
  const a = activity("SM2");
  assert.ok(a, "recovered");
  assert.equal(a.recovered, true);
  assert.equal(a.direction, "inbound");
  assert.equal(a.contact_id, "k1"); // matched the existing contact
  assert.equal(a.sub_account_id, "F2");
  assert.equal(a.created_date, new Date(sentAt).toISOString());
  assert.equal(activity("SMout"), undefined, "outbound texts are not ours to save");
  assert.equal(activity("SMnew"), undefined, "a text younger than the lag is the webhook's");
  assert.ok(db.store.get("SmsInboundSeen/SM2"));
  assert.deepEqual(usage, [{ accountId: "F2", sid: "SM2" }]);
  const told = notices.find((n) => n.entry.title.includes("missed text"));
  assert.deepEqual(told.to, ["admin_F2"]);
  assert.match(told.entry.link, /\/account\/F2\/conversations/);
  assert.ok(logs.some((l) => l.level === "error" && /reached Twilio but not the CRM/.test(l.m)));

  // The next check sees the young text now, and recovers nothing twice.
  NOW += HOUR;
  notices.length = 0;
  await health.runCheck();
  assert.ok(activity("SMnew"));
  assert.equal(usage.filter((u) => u.sid === "SM2").length, 1);
});

test("a text saved by the webhook and then deleted never comes back", async () => {
  await health.runCheck();
  NOW += HOUR;
  const cred = { sub_account_id: "F2", account_sid: AC };
  await inbound.saveInboundSms({ cred, from: "+15550001111", to: "+19792432642", body: "hello", messageSid: "SM3" });
  db.store.delete("Activity/msg_SM3"); // someone deleted the conversation
  LOG = [text("SM3", NOW - 20 * 60000)];
  await health.runCheck();
  assert.equal(activity("SM3"), undefined);
  assert.equal(notices.length, 0);
});

test("a number pointed at a wrong address of ours is re-pointed; one pointed elsewhere is reported, not taken over", async () => {
  NUMBERS = [
    { sid: "PN1", phoneNumber: "+19792432642", smsUrl: WRONG, statusCallback: "", voiceUrl: "" },
    { sid: "PN2", phoneNumber: "+18283839454", smsUrl: "https://services.example-crm.com/twilio/sms" },
  ];
  const [report] = await health.runCheck();
  assert.deepEqual(report.repaired, ["+19792432642"]);
  assert.equal(NUMBERS[0].smsUrl, RIGHT);
  assert.equal(NUMBERS[1].smsUrl, "https://services.example-crm.com/twilio/sms");
  assert.deepEqual(report.elsewhere, ["+18283839454"]);
  const told = notices.find((n) => n.entry.title.includes("+18283839454"));
  assert.deepEqual(told.to, ["admin_Y"]);
  assert.match(told.entry.body, /services\.example-crm\.com/);
});

test("keys Twilio refuses: the admins hear it once, the state says so", async () => {
  KEYS_OK = false;
  await health.runCheck();
  await health.runCheck();
  const told = notices.filter((n) => /refused your keys/.test(n.entry.title));
  assert.equal(told.length, 2); // one per sub-account on that Twilio account, once
  assert.deepEqual(told.map((n) => n.to[0]).sort(), ["admin_F2", "admin_Y"]);
  assert.equal(db.store.get(`SmsInboundHealth/${AC}`).error, "keys_refused");
});

test("a recovered STOP turns Do Not Disturb on, sends nothing back and says so", async () => {
  await health.runCheck();
  NOW += HOUR;
  LOG = [text("SM4", NOW - 10 * 60000, { body: "STOP" })];
  await health.runCheck();
  assert.equal(db.store.get("Contact/k1").dnd_settings.sms, true);
  assert.equal(activity("SM4").opt_keyword, "stop");
  const note = [...db.store.values()].find((v) => v.dnd_event === "stop");
  assert.match(note.description, /no confirmation was sent/);
});

test("recovered texts start no workflow, staff alert or AI reply", async () => {
  const base = { type: "sms", direction: "inbound", sub_account_id: "F2", contact_id: "k1", description: "hi" };
  assert.equal(engine.detectActivityEvents("a1", null, base).length, 1);
  assert.equal(engine.detectActivityEvents("a2", null, { ...base, recovered: true }).length, 0);
  assert.equal(await ai.handleInboundActivity("a2", { ...base, recovered: true }), "ignored");
});

test("recoverMissedTexts: a sub-account admin recovers only its own texts", async () => {
  db.store.set("Users/adminF2", { role: "sub_account_admin", status: "active", agency_id: "A", assigned_subaccounts: ["F2"] });
  NUMBERS.push({ sid: "PN2", phoneNumber: "+18283839454", smsUrl: RIGHT });
  LOG = [
    text("SM5", NOW - 5 * 86400000),
    { ...text("SM6", NOW - 2 * 86400000), to: "+18283839454" }, // Y's number
  ];
  const res = await health.recoverMissedTexts.run({ auth: { uid: "adminF2", token: {} }, data: { accountId: "F2", days: 30 } });
  assert.equal(res.received, 1);
  assert.ok(activity("SM5"));
  assert.equal(activity("SM6"), undefined);
  // Again: nothing new.
  const again = await health.recoverMissedTexts.run({ auth: { uid: "adminF2", token: {} }, data: { accountId: "F2", days: 30 } });
  assert.equal(again.received, 0);
  assert.equal(again.already, 1);
});

const sent = (sid, at, extra = {}) => ({ sid, direction: "outbound-api", from: "+19792432642", to: "+15550001111", body: "Thanks, we will call you at 4", dateSent: new Date(at).toISOString(), numMedia: "0", status: "delivered", ...extra });
const asAdmin = (data) => health.recoverMissedTexts.run({ auth: { uid: "adminF2", token: {} }, data: { accountId: "F2", ...data } });

test("recoverMissedTexts: only the picked period comes back", async () => {
  db.store.set("Users/adminF2", { role: "sub_account_admin", status: "active", agency_id: "A", assigned_subaccounts: ["F2"] });
  LOG = [text("SMa", NOW - 20 * 86400000), text("SMb", NOW - 10 * 86400000), text("SMc", NOW - 2 * 86400000)];
  const res = await asAdmin({ from: new Date(NOW - 12 * 86400000).toISOString(), to: new Date(NOW - 5 * 86400000).toISOString() });
  assert.equal(res.received, 1);
  assert.ok(activity("SMb"));
  assert.equal(activity("SMa"), undefined);
  assert.equal(activity("SMc"), undefined);
  assert.equal(res.from, new Date(NOW - 12 * 86400000).toISOString());
});

test("recoverMissedTexts: a period that makes no sense is refused in plain words", async () => {
  db.store.set("Users/adminF2", { role: "sub_account_admin", status: "active", agency_id: "A", assigned_subaccounts: ["F2"] });
  const refused = (data, re) => assert.rejects(asAdmin(data), (e) => e.code === "invalid-argument" && re.test(e.message));
  await refused({ from: new Date(NOW - 86400000).toISOString(), to: new Date(NOW - 5 * 86400000).toISOString() }, /before the To date/);
  await refused({ from: new Date(NOW - 500 * 86400000).toISOString(), to: new Date(NOW).toISOString() }, /400 days/);
  await refused({ from: "soon", to: new Date(NOW).toISOString() }, /Pick a From and a To date/);
});

test("recoverMissedTexts brings back both sides: received texts and the texts sent back", async () => {
  db.store.set("Users/adminF2", { role: "sub_account_admin", status: "active", agency_id: "A", assigned_subaccounts: ["F2"] });
  LOG = [
    text("SMin1", NOW - 3 * 86400000, { from: "+15550002222" }), // a new person: becomes a contact
    sent("SMout1", NOW - 3 * 86400000 + 60000, { to: "+15550002222", body: "Hi! Yes we can" }),
    sent("SMout2", NOW - 2 * 86400000), // to Dana (k1), sent from another system
    sent("SMstaff", NOW - 2 * 86400000, { to: "+15559990000", body: "New lead assigned to you" }), // not a contact: a staff alert
    sent("SMlogged", NOW - 86400000, { body: "Already in the CRM" }), // the CRM logged it without its Twilio id
    sent("SMknown", NOW - 86400000, { body: "Logged with its id" }), // the CRM logged it with its Twilio id
  ];
  db.store.set("Activity/crm1", { sub_account_id: "F2", contact_id: "k1", direction: "outbound", type: "sms", description: "Already in the CRM", created_date: new Date(NOW - 86400000 + 120000).toISOString() });
  db.store.set("Activity/crm2", { sub_account_id: "F2", contact_id: "k1", direction: "outbound", type: "sms", description: "Logged with its id", provider_sid: "SMknown", created_date: new Date(NOW - 86400000).toISOString() });

  const res = await asAdmin({ from: new Date(NOW - 7 * 86400000).toISOString(), to: new Date(NOW).toISOString() });
  assert.equal(res.received, 1);
  assert.equal(res.sent, 2);
  assert.equal(res.skipped, 1);
  const newContact = activity("SMin1").contact_id;
  const out1 = activity("SMout1");
  assert.equal(out1.direction, "outbound");
  assert.equal(out1.contact_id, newContact, "the reply lands in the same conversation");
  assert.equal(out1.recovered, true);
  assert.equal(out1.status, "delivered");
  assert.equal(out1.created_date, new Date(NOW - 3 * 86400000 + 60000).toISOString());
  assert.equal(activity("SMout2").contact_id, "k1");
  assert.equal(activity("SMstaff"), undefined, "staff alerts never become conversations");
  assert.equal(activity("SMlogged"), undefined, "a text the CRM shows already is not doubled");
  assert.equal(activity("SMknown"), undefined);
  assert.deepEqual(usage.map((u) => u.sid), ["SMin1"], "recovered sent texts are never billed");
  // Again: nothing new on either side.
  const again = await asAdmin({ from: new Date(NOW - 7 * 86400000).toISOString(), to: new Date(NOW).toISOString() });
  assert.equal(again.received + again.sent, 0);
});

test("the webhook leaves the seen marker too", async () => {
  await inbound.saveInboundSms({ cred: { sub_account_id: "F2", account_sid: AC }, from: "+15550001111", to: "+19792432642", body: "hi", messageSid: "SM7" });
  assert.ok(db.store.get("SmsInboundSeen/SM7"));
  assert.ok(activity("SM7"));
  assert.equal(activity("SM7").recovered, undefined);
  const again = await inbound.saveInboundSms({ cred: { sub_account_id: "F2", account_sid: AC }, from: "+15550001111", to: "+19792432642", body: "hi", messageSid: "SM7" });
  assert.equal(again.duplicate, true);
});

test("guard: no code builds a Twilio address from the region it runs in", () => {
  const src = path.join(__dirname, "..", "src");
  const files = [];
  const walk = (dir) => { for (const f of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, f.name); if (f.isDirectory()) walk(p); else if (f.name.endsWith(".js")) files.push(p); } };
  walk(src);
  // Building a URL needs the TARGET function's region (lib/functionUrl.directFunctionUrl). Only signature checking may
  // look at every region, and appUrls / functionUrl themselves define the origins.
  // lib/twilioWebhooks.js only RECOGNISES our addresses in every region, to repair them.
  const allowed = new Set(["lib/appUrls.js", "lib/functionUrl.js", "lib/twilioSignature.js", "lib/twilioWebhooks.js"].map((f) => path.join(src, f)));
  const offenders = [];
  for (const f of files) {
    if (allowed.has(f)) continue;
    const s = fs.readFileSync(f, "utf8");
    if (/functionsOrigin\s*\(/.test(s) || /FUNCTION_REGION/.test(s)) offenders.push(path.relative(src, f));
  }
  assert.deepEqual(offenders, [], `use directFunctionUrl(name) for any address Twilio or another service calls back: ${offenders.join(", ")}`);
  // And only lib/twilioWebhooks.js writes a number's or the dialer app's addresses.
  const setters = files
    .filter((f) => !f.endsWith(path.join("lib", "twilioWebhooks.js")))
    .filter((f) => /\b(smsUrl|voiceUrl|statusCallback)\s*:/.test(fs.readFileSync(f, "utf8")))
    .map((f) => path.relative(src, f));
  assert.deepEqual(setters, [], `set Twilio addresses through lib/twilioWebhooks.js: ${setters.join(", ")}`);
});
