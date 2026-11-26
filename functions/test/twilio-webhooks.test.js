// Run with: cd functions && node --test test/twilio-webhooks.test.js
// Twilio numbers point at the webhook functions' own addresses, never the region of the callable that set them up:
//  - numberWebhooks / voiceAppUrl are us-central1 addresses even when the caller runs in us-east1
//  - numberRepair fixes our own wrong addresses (other region, hosting route, empty, Twilio demo) and leaves someone
//    else's address alone
//  - repairNumberWebhooks touches only the sub-account's own numbers; repairVoiceApp only an app that is ours
//  - getTwilioNumbers repairs a sub-account's numbers when it loads them (the replies that were being lost)
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { makeDb } = require("./helpers/memoryDb");

process.env.GCLOUD_PROJECT = "nirantarcrm";
process.env.FUNCTION_REGION = "us-east1"; // the setup callables' region: must not leak into the addresses

const stubMod = (rel, exp) => { const abs = require.resolve(path.join(__dirname, "..", rel)); require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exp }; };

const updates = [];
const appUpdates = [];
let LIVE = [];
let APP = { voiceUrl: "" };
function fakeTwilio() {
  return {
    incomingPhoneNumbers: Object.assign((sid) => ({ update: async (patch) => { updates.push({ sid, patch }); } }), {
      list: async ({ phoneNumber } = {}) => LIVE.filter((n) => !phoneNumber || n.phoneNumber === phoneNumber),
    }),
    applications: (sid) => ({ fetch: async () => ({ sid, ...APP }), update: async (patch) => { appUpdates.push({ sid, patch }); } }),
  };
}
require.cache[require.resolve("twilio")] = { id: "twilio", filename: "twilio", loaded: true, exports: Object.assign(fakeTwilio, { jwt: {} }) };

let db;
stubMod("src/lib/admin", { admin: {}, db: { collection: (...a) => db.collection(...a) } });

const hooks = require("../src/lib/twilioWebhooks");
const numbers = require("../src/twilioNumbers");

const RIGHT = {
  sms: "https://us-central1-nirantarcrm.cloudfunctions.net/smsInbound",
  status: "https://us-central1-nirantarcrm.cloudfunctions.net/smsStatusCallback",
  voice: "https://us-central1-nirantarcrm.cloudfunctions.net/voiceInbound",
  dialer: "https://us-central1-nirantarcrm.cloudfunctions.net/voiceOutbound",
};
const WRONG = {
  sms: "https://us-east1-nirantarcrm.cloudfunctions.net/smsInbound",
  status: "https://us-east1-nirantarcrm.cloudfunctions.net/smsStatusCallback",
  voice: "https://us-east1-nirantarcrm.cloudfunctions.net/voiceInbound",
  dialer: "https://us-east1-nirantarcrm.cloudfunctions.net/voiceOutbound",
};
const right = { smsUrl: RIGHT.sms, statusCallback: RIGHT.status, voiceUrl: RIGHT.voice };

test.beforeEach(() => {
  updates.length = 0;
  appUpdates.length = 0;
  LIVE = [];
  APP = { voiceUrl: "" };
});

test("the addresses are the webhook functions' own (us-central1), not the caller's region", () => {
  const w = hooks.numberWebhooks();
  assert.equal(w.smsUrl, RIGHT.sms);
  assert.equal(w.statusCallback, RIGHT.status);
  assert.equal(w.voiceUrl, RIGHT.voice);
  assert.equal(w.smsMethod, "POST");
  assert.equal(hooks.voiceAppUrl(), RIGHT.dialer);
});

test("numberRepair re-points our wrong addresses and nothing else", () => {
  assert.equal(hooks.numberRepair(right), null);
  assert.deepEqual(hooks.numberRepair({ smsUrl: WRONG.sms, statusCallback: WRONG.status, voiceUrl: WRONG.voice }), {
    smsUrl: RIGHT.sms, smsMethod: "POST", statusCallback: RIGHT.status, statusCallbackMethod: "POST", voiceUrl: RIGHT.voice, voiceMethod: "POST",
  });
  // The hosting route drops Twilio's POST body: ours, and wrong.
  assert.deepEqual(hooks.numberRepair({ ...right, smsUrl: "https://nirantarcrm.web.app/webhooks/sms-inbound" }), { smsUrl: RIGHT.sms, smsMethod: "POST" });
  // The run.app form of the same function.
  assert.deepEqual(hooks.numberRepair({ ...right, voiceUrl: "https://voiceinbound-ojwxefaueq-uc.a.run.app" }), { voiceUrl: RIGHT.voice, voiceMethod: "POST" });
  // Empty, or Twilio's demo reply: nobody receives these, so they become ours.
  assert.deepEqual(hooks.numberRepair({ ...right, smsUrl: "" }), { smsUrl: RIGHT.sms, smsMethod: "POST" });
  assert.deepEqual(hooks.numberRepair({ ...right, smsUrl: "https://demo.twilio.com/welcome/sms/reply" }), { smsUrl: RIGHT.sms, smsMethod: "POST" });
  // Someone else's system (another CRM, another project) is never taken over.
  assert.equal(hooks.numberRepair({ ...right, smsUrl: "https://services.leadconnectorhq.com/twilio/sms" }), null);
  assert.equal(hooks.numberRepair({ ...right, smsUrl: "https://us-east1-otherproject.cloudfunctions.net/smsInbound" }), null);
  assert.equal(hooks.numberRepair({ ...right, voiceUrl: "https://handler.twilio.com/twiml/EH123" }), null);
});

test("repairNumberWebhooks updates only the sub-account's own numbers that need it", async () => {
  const client = fakeTwilio();
  const live = [
    { sid: "PN1", phoneNumber: "+19792432642", smsUrl: WRONG.sms, statusCallback: WRONG.status, voiceUrl: WRONG.voice },
    { sid: "PN2", phoneNumber: "+18128073133", ...right },
    { sid: "PN3", phoneNumber: "+15550000003", smsUrl: WRONG.sms }, // another sub-account's number on the shared account
  ];
  const res = await hooks.repairNumberWebhooks(client, live, ["(979) 243-2642", "+18128073133"]);
  assert.deepEqual(res, { repaired: ["+19792432642"], failed: [] });
  assert.deepEqual(updates.map((u) => u.sid), ["PN1"]);
  assert.equal(updates[0].patch.smsUrl, RIGHT.sms);
});

test("repairNumberWebhooks reports a number Twilio refuses and carries on", async () => {
  const client = fakeTwilio();
  client.incomingPhoneNumbers = Object.assign((sid) => ({ update: async () => { if (sid === "PN1") throw new Error("20404"); updates.push({ sid }); } }), { list: async () => [] });
  const res = await hooks.repairNumberWebhooks(client, [
    { sid: "PN1", phoneNumber: "+15550000001", smsUrl: WRONG.sms },
    { sid: "PN2", phoneNumber: "+15550000002", smsUrl: WRONG.sms },
  ], ["+15550000001", "+15550000002"]);
  assert.deepEqual(res, { repaired: ["+15550000002"], failed: ["+15550000001"] });
});

test("repairVoiceApp re-points our own wrong dialer app and leaves another one alone", async () => {
  const client = fakeTwilio();
  APP = { voiceUrl: WRONG.dialer };
  assert.equal(await hooks.repairVoiceApp(client, "AP1"), true);
  assert.deepEqual(appUpdates, [{ sid: "AP1", patch: { voiceUrl: RIGHT.dialer, voiceMethod: "POST" } }]);
  appUpdates.length = 0;
  APP = { voiceUrl: RIGHT.dialer };
  assert.equal(await hooks.repairVoiceApp(client, "AP1"), true);
  APP = { voiceUrl: "https://example.com/my-own-twiml" };
  assert.equal(await hooks.repairVoiceApp(client, "AP1"), true);
  assert.equal(appUpdates.length, 0);
});

test("getTwilioNumbers repairs the sub-account's numbers and its dialer app once", async () => {
  db = makeDb({
    "SubAccount/S1": { agency_id: "A" },
    "Users/ownerA": { role: "agency_owner", status: "active", agency_id: "A" },
    "TwilioCredentials/C1": { sub_account_id: "S1", agency_id: "A", account_sid: "AC1", auth_token: "t", twiml_app_sid: "AP1", assigned_numbers: ["+19792432642"] },
  });
  LIVE = [
    { sid: "PN1", phoneNumber: "+19792432642", friendlyName: "Main", smsUrl: WRONG.sms, statusCallback: WRONG.status, voiceUrl: WRONG.voice },
    { sid: "PN9", phoneNumber: "+15550000009", friendlyName: "Not ours", smsUrl: WRONG.sms },
  ];
  APP = { voiceUrl: WRONG.dialer };
  const res = await numbers.getTwilioNumbers.run({ auth: { uid: "ownerA", token: {} }, data: { accountId: "S1" } });
  assert.deepEqual(res.assigned, ["+19792432642"]);
  assert.deepEqual(updates.map((u) => u.sid), ["PN1"]);
  assert.equal(appUpdates.length, 1);
  assert.equal(db.store.get("TwilioCredentials/C1").voice_app_checked, 2);

  // Next load: the app is not fetched again.
  appUpdates.length = 0;
  APP = { voiceUrl: WRONG.dialer };
  await numbers.getTwilioNumbers.run({ auth: { uid: "ownerA", token: {} }, data: { accountId: "S1" } });
  assert.equal(appUpdates.length, 0);
});

test("assignTwilioNumber sets a number up with the right addresses", async () => {
  db = makeDb({
    "SubAccount/S1": { agency_id: "A" },
    "Users/ownerA": { role: "agency_owner", status: "active", agency_id: "A" },
    "TwilioCredentials/C1": { sub_account_id: "S1", agency_id: "A", account_sid: "AC1", auth_token: "t", assigned_numbers: [] },
  });
  LIVE = [{ sid: "PN1", phoneNumber: "+19792432642" }];
  await numbers.assignTwilioNumber.run({ auth: { uid: "ownerA", token: {} }, data: { accountId: "S1", phoneNumber: "+19792432642" } });
  const set = updates.find((u) => u.patch.smsUrl);
  assert.equal(set.patch.smsUrl, RIGHT.sms);
  assert.equal(set.patch.voiceUrl, RIGHT.voice);
  assert.equal(set.patch.statusCallback, RIGHT.status);
});
