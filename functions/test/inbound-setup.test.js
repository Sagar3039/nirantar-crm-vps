// "Set up replies": the AWS calls in order, what is saved and when, running it twice, the permission that is missing.
// Run with: cd functions && node --test test/inbound-setup.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { makeDb } = require("./helpers/memoryDb");

const stub = (abs, exp) => { require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exp }; };
const stubMod = (rel, exp) => stub(require.resolve(path.join(__dirname, "..", rel)), exp);
let mem = makeDb();
stubMod("src/lib/admin", { admin: {}, db: { collection: (n) => mem.collection(n), getAll: (...r) => mem.getAll(...r), runTransaction: (fn) => mem.runTransaction(fn) } });
stubMod("src/lib/audit", { writeAudit: async () => {} });

class SESv2Client { async send(cmd) { return cmd.constructor.name === "GetEmailIdentityCommand" ? { IdentityType: "DOMAIN", VerifiedForSendingStatus: false, DkimAttributes: { Status: "PENDING", Tokens: ["k1"] } } : {}; } }
const sdk = { SESv2Client };
for (const n of ["GetEmailIdentityCommand", "CreateEmailIdentityCommand", "SendEmailCommand"]) sdk[n] = ({ [n]: class { constructor(input) { this.input = input; } } })[n];
stub(require.resolve("@aws-sdk/client-sesv2"), sdk);

const awsReq = require("../src/lib/awsRequest");
const { setupInbound } = require("../src/conversations/inboundSetup");

const calls = [];
let deny = null;
awsReq.deps.fetch = async (url, init = {}) => {
  const params = init.method === "POST" ? Object.fromEntries(new URLSearchParams(init.body)) : {};
  const name = params.Action || `S3 ${new URL(url).search || "create"}`;
  calls.push({ name, url, params, init, saved: mem.store.get("EmailSettings/plat")?.ses?.inbound_topic_arn || null });
  const xml = (text, ok = true, status = 200) => ({ ok, status, text: async () => text });
  if (deny === name) return xml("<Error><Code>AccessDenied</Code><Message>User is not authorized to perform: sns:CreateTopic on resource</Message></Error>", false, 403);
  if (name === "GetCallerIdentity") return xml("<r><Account>123456789012</Account></r>");
  if (name === "CreateTopic") return xml("<r><TopicArn>arn:aws:sns:ap-southeast-2:123456789012:nirantar-ses-inbound</TopicArn></r>");
  if (name === "DescribeActiveReceiptRuleSet") return xml("<r></r>");
  return xml("<ok/>");
};

const caller = { uid: "admin" };
test.beforeEach(() => {
  mem = makeDb();
  calls.length = 0;
  deny = null;
  mem.store.set("EmailSettings/plat", { sub_account_id: "agency_default", provider: "ses", from_email: "no-reply@platform.test", ses: { auth_mode: "keys", access_key_id: "AKIAABCDEFGHIJKLMNOP", secret_access_key: "s".repeat(40), region: "ap-southeast-2", last_event_at: "x" } });
});

test("all steps, in an order that loses no mail: the topic is saved before AWS is told to report", async () => {
  const r = await setupInbound({ domain: "reply.platform.test" }, caller);
  assert.deepEqual(r.steps.filter((s) => !s.ok), []);
  assert.deepEqual(calls.map((c) => c.name), ["GetCallerIdentity", "CreateTopic", "SetTopicAttributes", "DescribeActiveReceiptRuleSet", "CreateReceiptRuleSet", "S3 create", "S3 ?policy", "S3 ?lifecycle", "CreateReceiptRule", "SetActiveReceiptRuleSet", "Subscribe"]);
  const sub = calls.at(-1);
  assert.equal(sub.saved, "arn:aws:sns:ap-southeast-2:123456789012:nirantar-ses-inbound");
  assert.match(sub.params.Endpoint, /^https:\/\/.+\/webhooks\/ses-inbound$/);
  const policy = JSON.parse(calls.find((c) => c.name === "S3 ?policy").init.body).Statement[0];
  assert.equal(policy.Condition.StringEquals["AWS:SourceArn"], "arn:aws:ses:ap-southeast-2:123456789012:receipt-rule-set/nirantar-inbound:receipt-rule/nirantar-inbound");
  assert.match(calls.find((c) => c.name === "S3 ?lifecycle").init.body, /<Days>14<\/Days>/);
  assert.deepEqual(r.records[0], { type: "MX", name: "reply.platform.test", value: "10 inbound-smtp.ap-southeast-2.amazonaws.com" });
  const ses = mem.store.get("EmailSettings/plat").ses;
  assert.deepEqual([ses.inbound_domain, ses.inbound_bucket, ses.last_event_at], ["reply.platform.test", "nirantar-ses-inbound-123456789012-ap-southeast-2", "x"]);
});

test("the sending domain itself is refused: its mailboxes would stop working", async () => {
  await assert.rejects(setupInbound({ domain: "platform.test" }, caller), /subdomain such as reply\.platform\.test/);
  assert.equal(calls.length, 0);
});

test("a missing permission is named and nothing half-set-up is saved", async () => {
  deny = "CreateTopic";
  const r = await setupInbound({ domain: "reply.platform.test" }, caller);
  assert.equal(r.ok, false);
  assert.match(r.steps.find((s) => s.key === "topic").error, /Add sns:CreateTopic/);
  assert.equal(mem.store.get("EmailSettings/plat").ses.inbound_domain, undefined);
});
