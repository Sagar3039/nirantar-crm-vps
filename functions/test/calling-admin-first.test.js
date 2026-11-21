// Run with: cd functions && node --test test/calling-admin-first.test.js
// The browser dialer token (getTwilioVoiceToken) checks admins of the sub-account before the legacy account-wide
// calling.make_calls switch, so a stale switch left from an earlier staff role never locks an agency owner or admin
// out; for everyone else the switch and the role / "Make calls" checkbox INSIDE the sub-account still apply.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { makeDb } = require("./helpers/memoryDb");

const stubMod = (rel, exp) => { const abs = require.resolve(path.join(__dirname, "..", rel)); require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exp }; };

class AccessToken {
  constructor(accountSid, keySid, secret, opts) { this.identity = opts.identity; }
  addGrant() {}
  toJwt() { return `jwt-for-${this.identity}`; }
}
AccessToken.VoiceGrant = class {};
require.cache[require.resolve("twilio")] = { id: "twilio", filename: "twilio", loaded: true, exports: Object.assign(() => ({}), { jwt: { AccessToken } }) };

let db;
stubMod("src/lib/admin", { admin: {}, db: { collection: (...a) => db.collection(...a) } });
stubMod("src/lib/credentialsStore", {
  getTwilioCredDoc: async () => ({ account_sid: "AC1", auth_token: "t", api_key_sid: "SK1", api_secret: "s", twiml_app_sid: "AP1" }),
});
stubMod("src/billing/hooks", { checkCanSend: async () => {} });

const { getTwilioVoiceToken } = require("../src/twilioVoice");

const token = (uid) => getTwilioVoiceToken.run({ auth: { uid, token: {} }, data: { accountId: "S1" } });
const refused = (p, re = /./) => assert.rejects(p, (e) => e.code === "permission-denied" && re.test(e.message));
const off = { permissions: { calling: { make_calls: false } } };

test.beforeEach(() => {
  const member = (extra) => ({ status: "active", agency_id: "A", assigned_subaccounts: ["S1"], ...extra });
  db = makeDb({
    "SubAccount/S1": { agency_id: "A", owner_uid: "boss" },
    "Users/ownerA": { role: "agency_owner", status: "active", agency_id: "A", ...off },
    "Users/scopedAdmin": member({ role: "staff", subaccount_access: { S1: { role: "sub_account_admin" } }, ...off }),
    "Users/boss": member({ role: "staff", ...off }),
    "Users/staff": member({ role: "staff" }),
    "Users/staffOff": member({ role: "staff", ...off }),
    "Users/scopedViewer": member({ role: "staff", subaccount_access: { S1: { role: "viewer" } } }),
    "Users/noCalls": member({ role: "staff", subaccount_access: { S1: { role: "staff", permissions: { conversations: { enabled: true, make_calls: false } } } } }),
  });
});

test("admins of the sub-account get a token despite a stale account-wide calling switch", async () => {
  assert.equal((await token("ownerA")).token, "jwt-for-ownerA");
  assert.equal((await token("scopedAdmin")).token, "jwt-for-scopedAdmin");
  assert.equal((await token("boss")).token, "jwt-for-boss", "the sub-account's owner");
});

test("everyone else: the account-wide switch, a viewer role there and the Make calls checkbox still apply", async () => {
  assert.equal((await token("staff")).token, "jwt-for-staff");
  await refused(token("staffOff"), /Calling is disabled/);
  await refused(token("scopedViewer"));
  await refused(token("noCalls"), /make or take calls/);
});
