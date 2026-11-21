// Run with: cd functions && node --test test/twilio-takeover.test.js
// Twilio account / number takeover:
//  - saveTwilioCredentials stores an Account SID only when its Auth Token really opens that Twilio account
//  - assignTwilioNumber assigns only numbers the sub-account's Twilio account holds, and takes a number away only from
//    the same agency's other sub-accounts (never from another agency that happens to carry the same SID)
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { makeDb } = require("./helpers/memoryDb");

const stubMod = (rel, exp) => { const abs = require.resolve(path.join(__dirname, "..", rel)); require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exp }; };

// ---- fake Twilio: which tokens open which accounts, and the numbers each account holds ----
const ACCOUNTS = { AC1: "token1", AC2: "token2" };
const NUMBERS = { AC1: ["+15550000001", "+15550000002"], AC2: ["+15559999999"] };
const calls = { fetch: 0, configured: [] };
const twilioErr = () => Object.assign(new Error("Authenticate"), { status: 401, code: 20003 });
function fakeTwilio(user, pass, opts = {}) {
  const sid = opts.accountSid || user;
  const ok = ACCOUNTS[sid] === pass || (opts.accountSid && pass === `secret-${sid}`);
  return {
    api: { v2010: { accounts: (want) => ({ fetch: async () => { calls.fetch += 1; if (!ok || want !== sid) throw twilioErr(); return { sid: want, status: "active" }; } }) } },
    newKeys: { create: async () => ({ sid: "SKnew", secret: `secret-${sid}` }) },
    applications: { create: async () => ({ sid: "APnew" }) },
    verify: { v2: { services: { list: async () => [{ sid: "VA1", friendlyName: "Nirantar CRM" }], create: async () => ({ sid: "VA1" }) } } },
    incomingPhoneNumbers: Object.assign((numberSid) => ({ update: async () => { calls.configured.push(numberSid); } }), {
      list: async ({ phoneNumber } = {}) => {
        if (!ok) throw twilioErr();
        return (NUMBERS[sid] || []).filter((n) => !phoneNumber || n === phoneNumber).map((n) => ({ sid: `PN${n.slice(-4)}`, phoneNumber: n }));
      },
    }),
  };
}
require.cache[require.resolve("twilio")] = { id: "twilio", filename: "twilio", loaded: true, exports: Object.assign(fakeTwilio, { jwt: {} }) };

let db;
stubMod("src/lib/admin", { admin: {}, db: { collection: (...a) => db.collection(...a) } });

const creds = require("../src/twilioCredentials");
const numbers = require("../src/twilioNumbers");

const call = (fn, uid, data) => fn.run({ auth: { uid, token: {} }, data });
const credOf = (accountId) => [...db.store.entries()].find(([k, v]) => k.startsWith("TwilioCredentials/") && v.sub_account_id === accountId)?.[1];
const failed = (p, re = /./) => assert.rejects(p, (e) => e.code === "failed-precondition" && re.test(e.message));

test.beforeEach(() => {
  calls.fetch = 0; calls.configured.length = 0;
  db = makeDb({
    "SubAccount/S1": { agency_id: "A" },
    "SubAccount/S2": { agency_id: "A" },
    "SubAccount/S3": { agency_id: "B" },
    "Users/ownerA": { role: "agency_owner", status: "active", agency_id: "A" },
    "Users/ownerB": { role: "agency_owner", status: "active", agency_id: "B" },
  });
});

test("saveTwilioCredentials refuses a SID whose token does not open it, and stores nothing", async () => {
  await failed(call(creds.saveTwilioCredentials, "ownerB", { accountId: "S3", account_sid: "AC1", auth_token: "guessed" }), /did not accept/);
  assert.equal(credOf("S3"), undefined);
  // A token that opens a DIFFERENT account than the SID it is saved with is refused too.
  await failed(call(creds.saveTwilioCredentials, "ownerB", { accountId: "S3", account_sid: "AC1", auth_token: "token2" }));
  assert.equal(credOf("S3"), undefined);
});

test("saveTwilioCredentials stores verified credentials; re-saving other fields does not ask Twilio again", async () => {
  const res = await call(creds.saveTwilioCredentials, "ownerA", { accountId: "S1", account_sid: "AC1", auth_token: "token1" });
  assert.equal(res.connected, true);
  assert.equal(credOf("S1").account_sid, "AC1");
  assert.equal(calls.fetch, 1);
  await call(creds.saveTwilioCredentials, "ownerA", { accountId: "S1", whatsapp_number: "+15550000001" });
  assert.equal(calls.fetch, 1, "SID and token unchanged: no new check");
  assert.equal(credOf("S1").whatsapp_number, "+15550000001");
  // Changing the token checks again (and a wrong one is refused, leaving the saved one in place).
  await failed(call(creds.saveTwilioCredentials, "ownerA", { accountId: "S1", auth_token: "wrong" }));
  assert.equal(credOf("S1").auth_token, "token1");
});

test("assignTwilioNumber: only numbers the sub-account's Twilio account holds", async () => {
  db.store.set("TwilioCredentials/c1", { sub_account_id: "S1", agency_id: "A", account_sid: "AC1", auth_token: "token1", assigned_numbers: [] });
  await failed(call(numbers.assignTwilioNumber, "ownerA", { accountId: "S1", phoneNumber: "+15559999999" }), /not a number of this sub-account's Twilio account/);
  assert.deepEqual(credOf("S1").assigned_numbers, []);
  await call(numbers.assignTwilioNumber, "ownerA", { accountId: "S1", phoneNumber: "+15550000001" });
  assert.deepEqual(credOf("S1").assigned_numbers, ["+15550000001"]);
  assert.deepEqual(calls.configured, ["PN0001"]);
  // Credentials Twilio refuses can't confirm anything.
  db.store.set("TwilioCredentials/c1", { ...db.store.get("TwilioCredentials/c1"), auth_token: "revoked" });
  await failed(call(numbers.assignTwilioNumber, "ownerA", { accountId: "S1", phoneNumber: "+15550000002" }));
  // setDefaultTwilioNumber assigns too: same check for a number not assigned yet.
  db.store.set("TwilioCredentials/c1", { ...db.store.get("TwilioCredentials/c1"), auth_token: "token1" });
  await failed(call(numbers.setDefaultTwilioNumber, "ownerA", { accountId: "S1", phoneNumber: "+15559999999" }));
  await call(numbers.setDefaultTwilioNumber, "ownerA", { accountId: "S1", phoneNumber: "+15550000002" });
  assert.equal(credOf("S1").default_number, "+15550000002");
});

test("assignTwilioNumber takes the number from the same agency's sub-accounts only", async () => {
  const shared = { account_sid: "AC1", auth_token: "token1", assigned_numbers: ["+15550000001"], default_number: "+15550000001" };
  db.store.set("TwilioCredentials/c1", { sub_account_id: "S1", agency_id: "A", account_sid: "AC1", auth_token: "token1", assigned_numbers: [] });
  db.store.set("TwilioCredentials/c2", { sub_account_id: "S2", agency_id: "A", ...shared });
  db.store.set("TwilioCredentials/c3", { sub_account_id: "S3", agency_id: "B", ...shared });
  db.store.set("TwilioCredentials/c4", { sub_account_id: "S2x", ...shared }); // unstamped: its agency comes from its key (unknown here)
  await call(numbers.assignTwilioNumber, "ownerA", { accountId: "S1", phoneNumber: "+15550000001" });
  assert.deepEqual(credOf("S1").assigned_numbers, ["+15550000001"]);
  assert.deepEqual(credOf("S2").assigned_numbers, [], "same agency: moved to S1");
  assert.equal(credOf("S2").default_number, "");
  assert.deepEqual(credOf("S3").assigned_numbers, ["+15550000001"], "another agency's record is never changed");
  assert.equal(credOf("S3").default_number, "+15550000001");
  assert.deepEqual(credOf("S2x").assigned_numbers, ["+15550000001"]);
});
