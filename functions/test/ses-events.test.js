/**
 * AWS SES events through SNS: which messages are accepted (topic, signature, certificate, subscription), how every event
 * becomes the CRM's statuses, and that each counts once, only on the right workspace's records.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { store, fakeDb, stub, stubFirestoreSdk } = require("./helpers/fakeFirestore");

stubFirestoreSdk();
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });
stub("../src/mailbox.js", { MAILBOX_SECRETS: [], resolveSendingMailbox: async () => null, sendFromMailbox: async () => ({}) });

const sns = require("../src/growth/snsVerify");
const topics = require("../src/growth/sesTopics");
const { normalizeSesEvent, sesEventsHandler } = require("../src/growth/sesEvents");
const { applyEvent } = require("../src/growth/emailEvents");

// ---- a signed SNS message -------------------------------------------------------------------------------------

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = publicKey.export({ type: "spki", format: "pem" });
const ACCOUNT = "111122223333";
const ARN = `arn:aws:sns:ap-southeast-2:${ACCOUNT}:nirantar-ses-events`;
const certUrl = (region = "ap-southeast-2") => `https://sns.${region}.amazonaws.com/SimpleNotificationService-9c6465fa7f48f5cacd23014631ec1136.pem`;

function sign(payload, { version = "1", key = privateKey, region } = {}) {
  const p = { SignatureVersion: version, SigningCertURL: certUrl(region || String(payload.TopicArn).split(":")[3]), Timestamp: "2026-11-26T10:00:00.000Z", MessageId: crypto.randomUUID(), ...payload };
  const text = sns.buildCanonicalString(p);
  return { ...p, Signature: crypto.createSign(version === "2" ? "RSA-SHA256" : "RSA-SHA1").update(text || "", "utf8").sign(key, "base64") };
}
const notification = (message, over = {}) => sign({ Type: "Notification", TopicArn: ARN, Message: typeof message === "string" ? message : JSON.stringify(message), ...over.payload }, over);
const subscription = (arn = ARN, over = {}) => {
  const region = arn.split(":")[3];
  const token = "2336412f37fb687f5d51e6e2425c464de7c8";
  return sign({
    Type: "SubscriptionConfirmation", TopicArn: arn, Message: "You have chosen to subscribe", Token: token,
    SubscribeURL: `https://sns.${region}.amazonaws.com/?Action=ConfirmSubscription&TopicArn=${encodeURIComponent(arn)}&Token=${token}`, ...over,
  });
};

function post(payload, { raw = false } = {}) {
  return new Promise((resolve) => {
    const res = { headers: {}, statusCode: 200 };
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (b) => { res.body = b; resolve(res); };
    res.send = (b) => { res.body = b; resolve(res); };
    res.setHeader = (k, v) => { res.headers[k] = v; };
    const text = typeof payload === "string" ? payload : JSON.stringify(payload);
    Promise.resolve(sesEventsHandler({ method: "POST", body: raw ? text : undefined, rawBody: raw ? undefined : Buffer.from(text) }, res)).catch((e) => { res.error = e; resolve(res); });
  });
}

// ---- records and SES payloads ---------------------------------------------------------------------------------

const MSG = "0108019a5c6d7e8f-aaaa1111-2222-3333-4444-555566667777-000000";
const mail = (over = {}) => ({
  timestamp: "2026-11-26T10:00:00.000Z", messageId: MSG, sendingAccountId: ACCOUNT, source: "news@shop.com", destination: ["jane@x.com"],
  tags: { recipient_id: ["rec12345"], campaign_id: ["k1"], sub_account_id: ["s1"], "ses:configuration-set": ["nirantar-private"] }, ...over,
});
const T = (s) => `2026-11-26T10:00:${String(s).padStart(2, "0")}.123Z`;
const sesEvent = {
  send: () => ({ eventType: "Send", mail: mail(), send: {} }),
  delivery: (s = 2) => ({ eventType: "Delivery", mail: mail(), delivery: { timestamp: T(s), recipients: ["jane@x.com"] } }),
  delay: () => ({ eventType: "DeliveryDelay", mail: mail(), deliveryDelay: { timestamp: T(3), delayType: "MailboxFull", delayedRecipients: [{ emailAddress: "jane@x.com", diagnosticCode: "452 4.2.2 mailbox full" }] } }),
  bounce: (type = "Permanent", subType = "NoEmail", over = {}) => ({ eventType: "Bounce", mail: mail(over.mail), bounce: { bounceType: type, bounceSubType: subType, timestamp: T(4), feedbackId: `fb-${type}-${subType}`, bouncedRecipients: [{ emailAddress: over.address || "Jane <jane@x.com>", diagnosticCode: "smtp; 550 5.1.1 user unknown" }] } }),
  complaint: (feedback = "abuse", over = {}) => ({ eventType: "Complaint", mail: mail(over.mail), complaint: { timestamp: T(9), feedbackId: "fb-c", complaintFeedbackType: feedback, complainedRecipients: [{ emailAddress: over.address || "jane@x.com" }] } }),
  reject: () => ({ eventType: "Reject", mail: mail(), reject: { reason: "Bad content" } }),
  rendering: () => ({ eventType: "Rendering Failure", mail: mail(), failure: { errorMessage: "Attribute 'name' is missing", templateName: "t" } }),
  open: (s = 20, ua = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", over = {}) => ({ eventType: "Open", mail: mail(over.mail), open: { timestamp: T(s), userAgent: ua, ipAddress: "1.2.3.4" } }),
  click: (s = 30, link = "https://shop.com/x", ua = "Mozilla/5.0 (Windows NT 10.0)", over = {}) => ({ eventType: "Click", mail: mail(over.mail), click: { timestamp: T(s), userAgent: ua, link } }),
  subscription: (unsubscribeAll = true) => ({ eventType: "Subscription", mail: mail(), subscription: { timestamp: T(40), newTopicPreferences: { unsubscribeAll, topicSubscriptionStatus: [{ topicName: "News", subscriptionStatus: "OptOut" }, { topicName: "Offers", subscriptionStatus: "OptIn" }] } } }),
};

function seed({ platformArn = ARN, platform = {} } = {}) {
  store.clear();
  topics.reset();
  sns.certCache.clear();
  for (const r of ["ap-southeast-2", "us-east-1"]) sns.certCache.set(certUrl(r), { pem: PEM, fetchedAt: Date.now() });
  sns.deps.get = async (url) => { throw new Error(`unexpected request to ${url}`); };
  store.set("EmailSettings/platform", { sub_account_id: "agency_default", provider: "ses", ...platform, ses: { ...(platformArn ? { events_topic_arn: platformArn } : {}), ...platform.ses } });
  store.set("SubAccount/s1", { agency_id: "ag1" });
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Jane", email: "jane@x.com" });
  store.set("Campaign/k1", { sub_account_id: "s1", type: "email", status: "completed", sent_count: 1 });
  store.set("CampaignRecipient/rec12345", { campaign_id: "k1", sub_account_id: "s1", contact_id: "c1", email: "jane@x.com", subject: "Spring", status: "sent", provider: "ses", provider_message_id: MSG, email_account: "platform", unsub_token: "t".repeat(36), delivered: false, opened: false, clicked: false, bounced: false, open_count: 0, click_count: 0 });
}
const rec = () => store.get("CampaignRecipient/rec12345");
const campaign = () => store.get("Campaign/k1");
const contact = () => store.get("Contact/c1");
const apply = (event, opts) => applyEvent(normalizeSesEvent(event), opts);
const stats = () => store.get(`EmailDailyStats/s1_${new Date().toISOString().slice(0, 10)}`) || {};

// ---- SNS: signature, certificate, subscription ----------------------------------------------------------------

test("certificate address: only SNS itself, https, its own file name, the topic's region", () => {
  const ok = (u, region) => sns.isValidSigningCertUrl(u, region);
  assert.equal(ok(certUrl()), true);
  assert.equal(ok("https://sns.us-gov-west-1.amazonaws.com/SimpleNotificationService-456.pem"), true);
  assert.equal(ok("https://sns.cn-north-1.amazonaws.com.cn/SimpleNotificationService-789.pem"), true);
  assert.equal(ok(certUrl("us-east-1"), "ap-southeast-2"), false, "another region");
  for (const bad of [
    "http://sns.us-east-1.amazonaws.com/SimpleNotificationService-1.pem",
    "https://sns.us-east-1.amazonaws.com.evil.com/SimpleNotificationService-1.pem",
    "https://evil.com/SimpleNotificationService-1.pem",
    "https://sns.us-east-1.amazonaws.com@evil.com/SimpleNotificationService-1.pem",
    "https://user:pw@sns.us-east-1.amazonaws.com/SimpleNotificationService-1.pem",
    "https://sns.us-east-1.amazonaws.com:8443/SimpleNotificationService-1.pem",
    "https://sns.us-east-1.amazonaws.com/SimpleNotificationService-1.pem?x=1",
    "https://sns.us-east-1.amazonaws.com/a/../SimpleNotificationService-1.pem/evil",
    "https://sns.us-east-1.amazonaws.com/other.pem",
    "https://sns.us-east-1.amazonaws.com.cn/SimpleNotificationService-1.pem",
    "https://bucket.sns.us-east-1.amazonaws.com/SimpleNotificationService-1.pem",
    "https://sns.us-east-1.s3.amazonaws.com/SimpleNotificationService-1.pem",
    "not-a-url", "", null,
  ]) assert.equal(ok(bad), false, String(bad));
});

test("topic ARNs", () => {
  assert.deepEqual(sns.parseTopicArn(ARN), { arn: ARN, region: "ap-southeast-2", accountId: ACCOUNT, name: "nirantar-ses-events" });
  for (const bad of ["", null, "arn:aws:sns:ap-southeast-2:123:x", `${ARN}:sub-id`, "arn:aws:sqs:ap-southeast-2:111122223333:x", `x${ARN}`, "arn:aws:sns:evil.com/:111122223333:x"]) assert.equal(sns.parseTopicArn(bad), null, String(bad));
});

test("signatures: versions 1 and 2, and nothing else", async () => {
  seed();
  assert.equal(await sns.verifySnsSignature(notification(sesEvent.delivery())), true);
  assert.equal(await sns.verifySnsSignature(notification(sesEvent.delivery(), { version: "2" })), true);
  assert.equal(await sns.verifySnsSignature(subscription()), true);
  const good = notification(sesEvent.delivery());
  assert.equal(await sns.verifySnsSignature({ ...good, Message: good.Message.replace("jane", "eve1") }), false, "tampered");
  assert.equal(await sns.verifySnsSignature({ ...good, SignatureVersion: "2" }), false, "declared as another algorithm");
  for (const SignatureVersion of ["3", "", undefined, "constructor", "SHA256"]) assert.equal(await sns.verifySnsSignature({ ...good, SignatureVersion }), false);
  assert.equal(await sns.verifySnsSignature({ ...good, SigningCertURL: certUrl("us-east-1") }), false, "certificate of another region");
  assert.equal(await sns.verifySnsSignature({ ...good, Signature: "" }), false);
  assert.equal(await sns.verifySnsSignature({ ...good, MessageId: 7 }), false);
  const other = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  assert.equal(await sns.verifySnsSignature(notification(sesEvent.delivery(), { key: other.privateKey })), false);
});

test("the certificate is fetched from SNS only, must be a certificate, and a redirect is not followed", async () => {
  seed();
  const asked = [];
  sns.certCache.clear();
  sns.deps.get = async (url) => { asked.push(url); return { status: 302, body: "" }; };
  assert.equal(await sns.verifySnsSignature(notification(sesEvent.delivery())), false);
  sns.deps.get = async (url) => { asked.push(url); return { status: 200, body: PEM }; }; // a bare key is not a certificate
  assert.equal(await sns.verifySnsSignature(notification(sesEvent.delivery())), false);
  assert.deepEqual(asked, [certUrl(), certUrl()]);
});

test("confirmation address: rebuilt from the topic and token, refused when the message points anywhere else", () => {
  const p = subscription();
  assert.equal(sns.confirmationUrl(p), `https://sns.ap-southeast-2.amazonaws.com/?Action=ConfirmSubscription&TopicArn=${encodeURIComponent(ARN)}&Token=${p.Token}`);
  const with_ = (SubscribeURL, over = {}) => sns.confirmationUrl({ ...p, ...over, SubscribeURL });
  assert.equal(with_("https://evil.com/?Action=ConfirmSubscription"), null);
  assert.equal(with_(p.SubscribeURL.replace("https:", "http:")), null);
  assert.equal(with_(p.SubscribeURL.replace("ap-southeast-2.amazonaws", "us-east-1.amazonaws")), null, "another region");
  assert.equal(with_(p.SubscribeURL.replace("ConfirmSubscription", "DeleteTopic")), null);
  assert.equal(with_(p.SubscribeURL.replace(p.Token, "abc")), null, "another token");
  assert.equal(with_(p.SubscribeURL.replace("/?", "/path?")), null);
  assert.equal(with_(p.SubscribeURL, { Token: "a&Action=DeleteTopic" }), null);
});

// ---- which topics are accepted --------------------------------------------------------------------------------

test("only registered topics: the platform's own is accepted, any other AWS account's is refused before anything else", async () => {
  seed();
  const ok = await post(notification(sesEvent.delivery()));
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.body.outcome, "applied");
  assert.equal(rec().delivered, true);
  for (const arn of ["arn:aws:sns:ap-southeast-2:999988887777:nirantar-ses-events", "arn:aws:sns:us-east-1:111122223333:nirantar-ses-events", `arn:aws:sns:ap-southeast-2:${ACCOUNT}:other`]) {
    seed();
    const res = await post(notification(sesEvent.bounce(), { payload: { TopicArn: arn } }));
    assert.equal(res.statusCode, 403, arn);
    assert.equal(rec().bounced, false);
  }
  assert.equal((await post("not json")).statusCode, 400);
  assert.equal((await post("[1]")).statusCode, 400);
  assert.equal((await post({ Type: "Whatever", TopicArn: ARN })).statusCode, 400);
  seed();
  const forged = await post({ ...notification(sesEvent.bounce()), Signature: "AAAA" });
  assert.equal(forged.statusCode, 403);
  assert.equal(contact().dnd_settings, undefined);
});

test("no topic registered yet: the usual topic is recorded once; a second one with the same name is refused", async () => {
  seed({ platformArn: "" });
  const attacker = "arn:aws:sns:ap-southeast-2:999988887777:nirantar-ses-events";
  assert.equal((await post(notification(sesEvent.delivery(), { payload: { TopicArn: `arn:aws:sns:ap-southeast-2:${ACCOUNT}:something-else` } }))).statusCode, 403);
  assert.equal((await post({ ...notification(sesEvent.delivery()), Signature: "AAAA" })).statusCode, 403, "recorded only with a valid signature");
  assert.equal(store.get("EmailSettings/platform").ses.events_topic_arn, undefined);
  assert.equal((await post(notification(sesEvent.delivery()))).statusCode, 200);
  assert.equal(store.get("EmailSettings/platform").ses.events_topic_arn, ARN);
  assert.equal((await post(notification(sesEvent.bounce(), { payload: { TopicArn: attacker } }))).statusCode, 403);
  assert.equal((await post(subscription(attacker))).statusCode, 403);
  assert.equal(store.get("EmailSettings/platform").ses.events_topic_arn, ARN);
});

test("no topic registered yet, but the platform's AWS keys are known: only that AWS account's topic is recorded", async () => {
  assert.equal(topics.awsAccountOfKey("ASIAQNZGKIQY56JQ7WML"), "029608264753");
  assert.equal(topics.awsAccountOfKey("AKIAIOSFODNN7EXAMPLE"), null, "old keys do not carry the account");
  assert.equal(topics.awsAccountOfKey(""), null);
  seed({ platformArn: "", platform: { ses: { access_key_id: "AKIAQNZGKIQY56JQ7WML" } } });
  assert.equal((await post(notification(sesEvent.delivery()))).statusCode, 403);
  const own = "arn:aws:sns:ap-southeast-2:029608264753:nirantar-ses-events";
  const res = await post(notification({ ...sesEvent.delivery(), mail: mail({ sendingAccountId: "029608264753" }) }, { payload: { TopicArn: own } }));
  assert.equal(res.statusCode, 200);
  assert.equal(store.get("EmailSettings/platform").ses.events_topic_arn, own);
  // signed in with an IAM role: the account is in the role's name
  seed({ platformArn: "", platform: { ses: { auth_mode: "role", role_arn: "arn:aws:iam::999988887777:role/nirantar-email" } } });
  assert.equal((await post(notification(sesEvent.delivery()))).statusCode, 403);
  seed({ platformArn: "", platform: { ses: { auth_mode: "role", role_arn: `arn:aws:iam::${ACCOUNT}:role/nirantar-email` } } });
  assert.equal((await post(notification(sesEvent.delivery()))).statusCode, 200);
});

test("an agency's record is never the platform's, and without a platform record nothing is accepted", async () => {
  seed({ platformArn: "", platform: { agency_id: "ag1" } });
  assert.equal((await post(notification(sesEvent.delivery()))).statusCode, 403);
  assert.equal(store.get("EmailSettings/platform").ses.events_topic_arn, undefined);
  store.delete("EmailSettings/platform");
  topics.reset();
  assert.equal((await post(notification(sesEvent.delivery()))).statusCode, 403);
});

test("a workspace's own topic touches only that workspace's emails; an agency's only its sub-accounts'", async () => {
  const own = `arn:aws:sns:ap-southeast-2:${ACCOUNT}:own-topic`;
  const fromOwn = (event) => post(notification(event, { payload: { TopicArn: own } }));
  seed();
  store.set("EmailSettings/e2", { sub_account_id: "s2", provider: "ses", ses: { events_topic_arn: own, access_key_id: "AKIA2" } });
  topics.reset();
  const foreign = await fromOwn(sesEvent.bounce());
  assert.deepEqual([foreign.statusCode, foreign.body.outcome], [200, "not_allowed"]);
  assert.equal(rec().bounced, false);
  assert.equal(contact().dnd_settings, undefined);
  store.set("EmailSettings/e2", { sub_account_id: "s1", provider: "ses", ses: { events_topic_arn: own, access_key_id: "AKIA2" } });
  topics.reset();
  assert.equal((await fromOwn(sesEvent.bounce())).body.outcome, "applied");
  // its events do not stand for the platform's
  assert.equal(store.get("EmailSettings/platform").ses.last_event_at, undefined);

  seed();
  store.set("EmailSettings/e3", { sub_account_id: "agency_default:ag1", provider: "ses", ses: { events_topic_arn: own, access_key_id: "AKIA3" } });
  topics.reset();
  assert.equal((await fromOwn(sesEvent.delivery())).body.outcome, "applied");
  store.set("SubAccount/s1", { agency_id: "ag2" });
  assert.equal((await fromOwn(sesEvent.bounce())).body.outcome, "not_allowed");

  // a record without keys of its own registers nothing
  seed();
  store.set("EmailSettings/e4", { sub_account_id: "s1", provider: "ses", ses: { events_topic_arn: own } });
  topics.reset();
  assert.equal((await fromOwn(sesEvent.delivery())).statusCode, 403);
});

test("subscriptions: confirmed for an allowed topic only, at SNS only", async () => {
  seed();
  const asked = [];
  sns.deps.get = async (url) => { asked.push(url); return { status: 200, body: "" }; };
  assert.equal((await post(subscription("arn:aws:sns:ap-southeast-2:999988887777:nirantar-ses-events"))).statusCode, 403);
  assert.equal((await post({ ...subscription(), SubscribeURL: "https://evil.com/?Action=ConfirmSubscription" })).statusCode, 403, "the address is signed too");
  assert.deepEqual(asked, []);
  const res = await post(subscription());
  assert.deepEqual([res.statusCode, res.body], [200, { status: "subscribed" }]);
  assert.equal(asked.length, 1);
  assert.match(asked[0], /^https:\/\/sns\.ap-southeast-2\.amazonaws\.com\/\?Action=ConfirmSubscription&/);
  // SNS asks again later when it did not work
  sns.deps.get = async () => ({ status: 302, body: "" });
  assert.equal((await post(subscription())).statusCode, 500);
  // somebody removed the subscription: noted, never re-subscribed
  sns.deps.get = async () => { throw new Error("must not be called"); };
  const gone = await post(sign({ Type: "UnsubscribeConfirmation", TopicArn: ARN, Message: "x", Token: "abc", SubscribeURL: subscription().SubscribeURL }));
  assert.deepEqual([gone.statusCode, gone.body.status], [200, "unsubscribed"]);
});

test("events another AWS account sent through our topic are ignored", async () => {
  seed();
  const res = await post(notification({ ...sesEvent.bounce(), mail: mail({ sendingAccountId: "999988887777" }) }));
  assert.deepEqual([res.statusCode, res.body.status], [200, "ignored"]);
  assert.equal(rec().bounced, false);
});

test("unsigned messages pass only on a developer's machine, and never for a topic that is not registered", async () => {
  seed();
  process.env.SES_EVENTS_ALLOW_UNSIGNED = "true";
  const unsigned = { ...notification(sesEvent.delivery()), Signature: "" };
  try {
    process.env.K_SERVICE = "sesevents"; // Cloud Run sets it
    assert.equal((await post(unsigned)).statusCode, 403);
    delete process.env.K_SERVICE;
    assert.equal((await post(unsigned)).statusCode, 200);
    assert.equal((await post({ ...unsigned, TopicArn: "arn:aws:sns:ap-southeast-2:999988887777:x" })).statusCode, 403);
  } finally {
    delete process.env.SES_EVENTS_ALLOW_UNSIGNED;
    delete process.env.K_SERVICE;
  }
  assert.equal((await post(unsigned)).statusCode, 403);
});

test("SNS posts text/plain: a string body works; SES's plain-text test message and unused events are acknowledged", async () => {
  seed();
  assert.equal((await post(notification(sesEvent.delivery()), { raw: true })).body.outcome, "applied");
  assert.deepEqual((await post(notification("Successfully validated SNS topic for Amazon SES event publishing."))).body, { status: "ignored" });
  assert.deepEqual((await post(notification({ eventType: "SomethingNew", mail: mail() }))).body, { status: "ignored" });
  const res = { setHeader() {}, status(c) { this.code = c; return this; }, send() { return this; } };
  await sesEventsHandler({ method: "GET" }, res);
  assert.equal(res.code, 405);
});

test("the platform's last event time is written at most once a minute", async () => {
  seed();
  await post(notification(sesEvent.send()));
  const first = store.get("EmailSettings/platform").ses.last_event_at;
  assert.ok(first);
  store.get("EmailSettings/platform").ses.last_event_at = "2026-01-01T00:00:00.000Z";
  await post(notification(sesEvent.delivery()));
  assert.equal(store.get("EmailSettings/platform").ses.last_event_at, "2026-01-01T00:00:00.000Z", "same minute: not written again");
  topics.reset(); // another instance, a fresh time on the record
  store.get("EmailSettings/platform").ses.last_event_at = new Date(Date.now() - 5000).toISOString();
  const recent = store.get("EmailSettings/platform").ses.last_event_at;
  await post(notification(sesEvent.delay()));
  assert.equal(store.get("EmailSettings/platform").ses.last_event_at, recent);
  assert.equal(store.get("EmailSettings/platform").ses.events_topic_arn, ARN);
});

test("a storage error makes SNS deliver the event again", async () => {
  seed();
  const real = fakeDb.runTransaction;
  fakeDb.runTransaction = async () => { throw new Error("deadline exceeded"); };
  try {
    assert.equal((await post(notification(sesEvent.delivery()))).statusCode, 500);
  } finally {
    fakeDb.runTransaction = real;
  }
  assert.equal((await post(notification(sesEvent.delivery()))).body.outcome, "applied");
});

// ---- what each event means ------------------------------------------------------------------------------------

test("every SES event type is mapped", () => {
  const n = (e) => normalizeSesEvent(e);
  assert.deepEqual(
    [sesEvent.send(), sesEvent.delivery(), sesEvent.delay(), sesEvent.bounce(), sesEvent.bounce("Transient", "MailboxFull"), sesEvent.bounce("Undetermined", "Undetermined"), sesEvent.complaint(), sesEvent.reject(), sesEvent.rendering(), sesEvent.open(), sesEvent.click(), sesEvent.subscription()].map((e) => n(e).event),
    ["sent", "delivered", "delayed", "bounce", "bounce", "bounce", "spamreport", "rejected", "rejected", "open", "click", "unsubscribe"]
  );
  const b = n(sesEvent.bounce());
  assert.deepEqual([b.permanent, b.type, b.sub_type, b.addresses, b.recipient_id, b.campaign_id, b.sub_account_id, b.sg_message_id], [true, "Permanent", "NoEmail", ["jane@x.com"], "rec12345", "k1", "s1", MSG]);
  assert.equal(n(sesEvent.bounce("Transient", "MailboxFull")).permanent, false);
  assert.equal(n(sesEvent.bounce("Undetermined", "Undetermined")).permanent, false);
  assert.equal(n({ ...sesEvent.rendering(), eventType: "RenderingFailure" }).event, "rejected");
  assert.equal(n({ notificationType: "Bounce", ...sesEvent.bounce(), eventType: undefined }).event, "bounce", "identity feedback notifications");
  assert.equal(n(sesEvent.complaint("not-spam")), null, "marked as not spam is no complaint");
  assert.equal(n(sesEvent.complaint("auth-failure")), null);
  assert.equal(n(sesEvent.subscription(false)), null, "still subscribed to a topic");
  assert.equal(n(sesEvent.click(1, "https://x.com", "Mozilla/5.0 (compatible; Barracuda link scanner)")), null);
  assert.equal(n(sesEvent.open(1, "Mozilla/5.0")).machine, true, "Apple Mail fetches every image");
  assert.equal(n(null), null);
  assert.equal(n({ eventType: "Delivery" }), null);
  // the same event has the same id, two events of one kind do not
  assert.equal(n(sesEvent.open(20)).sg_event_id, n(sesEvent.open(20)).sg_event_id);
  assert.notEqual(n(sesEvent.open(20)).sg_event_id, n(sesEvent.open(21)).sg_event_id);
  assert.notEqual(n(sesEvent.click(30, "https://a.com")).sg_event_id, n(sesEvent.click(30, "https://b.com")).sg_event_id);
  assert.match(n(sesEvent.open()).sg_event_id, /^ses_[0-9a-f]{40}$/);
});

test("delivered, delayed, rejected: counted once, whatever the order", async () => {
  seed();
  assert.equal(await apply(sesEvent.send()), "no_change");
  assert.equal(await apply(sesEvent.delay()), "applied");
  assert.equal(rec().delay_reason, "452 4.2.2 mailbox full");
  assert.equal(await apply(sesEvent.delivery()), "applied");
  assert.equal(await apply(sesEvent.delivery()), "no_change");
  assert.equal(await apply(sesEvent.delivery(5)), "no_change");
  assert.equal(campaign().delivered_count, 1);
  assert.equal(rec().delivered_at, T(2).replace("123Z", "123Z"));
  await apply(sesEvent.delay()); // late
  assert.equal(rec().delivered, true);
  seed();
  assert.equal(await apply(sesEvent.reject()), "applied");
  assert.equal(await apply(sesEvent.reject()), "no_change");
  assert.deepEqual([rec().status, rec().error, campaign().sent_count, campaign().failed_count], ["failed", "AWS SES refused to send this email (Bad content).", 0, 1]);
  seed();
  await apply(sesEvent.rendering());
  assert.match(rec().error, /could not build this email/);
});

test("permanent bounce: final, email DND once, counted once, also when the delivery report comes late or came first", async () => {
  seed();
  assert.equal(await apply(sesEvent.bounce()), "applied");
  assert.equal(await apply(sesEvent.bounce()), "no_change");
  assert.deepEqual([rec().bounced, rec().hard_bounced, rec().delivered, rec().bounce_type, rec().bounce_sub_type], [true, true, false, "Permanent", "NoEmail"]);
  assert.equal(rec().bounce_reason, "The email address doesn't exist.");
  assert.deepEqual([campaign().bounce_count, campaign().hard_bounce_count], [1, 1]);
  assert.deepEqual([contact().dnd_settings, contact().email_bounced], [{ email: true }, true]);
  assert.deepEqual([stats().hard_bounces, stats().sent], [1, undefined]);
  assert.equal(await apply(sesEvent.delivery()), "no_change", "a late delivery report hides nothing");
  assert.equal(rec().delivered, false);
  assert.equal(campaign().delivered_count, undefined);
  assert.equal([...store.values()].filter((v) => v.type === "email_event" && v.event === "bounce").length, 1);
  // delivered to the server first, bounced afterwards
  seed();
  await apply(sesEvent.delivery());
  await apply(sesEvent.bounce());
  assert.deepEqual([campaign().delivered_count, campaign().bounce_count, rec().delivered], [0, 1, false]);
});

test("temporary and undetermined bounces: no DND, no guard, give way to a delivery; after a delivery they are an auto-reply", async () => {
  for (const type of ["Transient", "Undetermined"]) {
    seed();
    assert.equal(await apply(sesEvent.bounce(type, "General")), "applied");
    assert.deepEqual([rec().bounced, rec().hard_bounced, rec().bounce_type], [true, false, type]);
    assert.deepEqual([contact().dnd_settings, contact().email_bounced, stats().hard_bounces], [undefined, undefined, undefined]);
    assert.deepEqual([campaign().bounce_count, campaign().hard_bounce_count], [1, undefined]);
    await apply(sesEvent.delivery());
    assert.deepEqual([rec().delivered, rec().bounced, campaign().bounce_count, campaign().delivered_count], [true, false, 0, 1]);
    assert.equal(await apply(sesEvent.bounce(type, "General")), "no_change", "redelivered by SNS");
    assert.deepEqual([rec().bounced, campaign().bounce_count], [false, 0]);
  }
  seed();
  await apply(sesEvent.bounce("Transient", "MailboxFull"));
  await apply(sesEvent.bounce());
  assert.deepEqual([campaign().bounce_count, campaign().hard_bounce_count, contact().dnd_settings], [1, 1, { email: true }]);
});

test("complaint and list unsubscribe: DND, counted once", async () => {
  seed();
  store.set("Contact/c1", { ...contact(), dnd_settings: { sms: true } });
  assert.equal(await apply(sesEvent.complaint()), "applied");
  await apply(sesEvent.complaint());
  assert.deepEqual([rec().spam_reported, campaign().spam_count, stats().complaints], [true, 1, 1]);
  assert.deepEqual(contact().dnd_settings, { sms: true, email: true });
  seed();
  await apply(sesEvent.subscription());
  await apply(sesEvent.subscription());
  assert.deepEqual([rec().unsubscribed, campaign().unsubscribe_count, contact().dnd_settings], [true, 1, { email: true }]);
});

test("DND never reaches another workspace's contact, a changed address, or a Cc'd one", async () => {
  seed();
  store.set("Contact/c1", { sub_account_id: "s2", email: "jane@x.com" }); // the row names a contact of another workspace
  await apply(sesEvent.bounce());
  assert.equal(rec().hard_bounced, true);
  assert.equal(contact().dnd_settings, undefined);
  seed();
  store.set("Contact/c1", { ...contact(), email: "jane.new@x.com" });
  await apply(sesEvent.bounce());
  assert.equal(contact().dnd_settings, undefined, "the address that bounced is not theirs any more");
  seed();
  await apply(sesEvent.complaint("abuse", { address: "boss@x.com" }));
  assert.equal(contact().dnd_settings, undefined);
  assert.equal(rec().spam_reported, true);
});

test("the event's own tags are checked against the record, never trusted", async () => {
  seed();
  const as = (tags, over = {}) => apply(sesEvent.bounce("Permanent", "NoEmail", { mail: { tags: { ...mail().tags, ...tags }, ...over } }));
  assert.equal(await as({ sub_account_id: ["s2"] }), "account_mismatch");
  assert.equal(await as({ campaign_id: ["k9"] }), "campaign_mismatch");
  assert.equal(await as({}, { messageId: "0108019a-other-message" }), "message_mismatch", "another email of this recipient");
  assert.equal(await as({ recipient_id: ["nobody00"] }), "applied", "found by its message id");
  seed();
  assert.equal(await as({ recipient_id: ["nobody00"] }, { messageId: "0108019a-unknown-000", timestamp: "2026-01-01T00:00:00Z" }), "unknown_recipient");
  assert.equal(rec().bounced, false);
});

test("opens and clicks of email the CRM tracks itself come from the CRM's own pixel and links only", async () => {
  seed();
  assert.equal(await apply(sesEvent.open()), "tracked_by_crm");
  assert.equal(await apply(sesEvent.click()), "tracked_by_crm");
  assert.deepEqual([rec().opened, rec().open_count, rec().click_count, campaign().open_count], [false, 0, 0, undefined]);
  // the same holds for SendGrid's reports about a tracked row
  assert.equal(await applyEvent({ provider: "sendgrid", event: "open", sg_event_id: "sgo1", recipient_id: "rec12345", timestamp: 1 }), "tracked_by_crm");
});

test("accepted proof: a row still sending keeps it, one failed by a dead worker becomes sent, counted once", async () => {
  seed();
  store.set("CampaignRecipient/rec12345", { ...rec(), status: "sending", provider_message_id: null });
  assert.equal(await apply(sesEvent.send()), "applied");
  assert.deepEqual([rec().status, rec().accepted_at, rec().provider_message_id], ["sending", "2026-11-26T10:00:00.000Z", MSG]);
  assert.equal(campaign().sent_count, 1, "its worker counts it");
  seed();
  store.set("Campaign/k1", { ...campaign(), sent_count: 4, failed_count: 1 });
  store.set("CampaignRecipient/rec12345", { ...rec(), status: "failed", interrupted: true, error: "Interrupted", provider_message_id: null });
  await apply(sesEvent.delivery());
  await apply(sesEvent.send());
  await apply(sesEvent.delivery());
  assert.deepEqual([rec().status, rec().error, rec().delivered], ["sent", null, true]);
  assert.deepEqual([campaign().sent_count, campaign().failed_count, campaign().delivered_count], [5, 0, 1]);
});

test("bulk email rows change their job's stats and drip batch", async () => {
  seed();
  store.set("CampaignRecipient/rec12345", { ...rec(), parent_collection: "BulkAction", bulk: true, batch: 2, campaign_id: "b1" });
  store.set("BulkAction/b1", { stats: { sent: 3, succeeded: 3, delivered: 0, bounced: 0 } });
  store.set("BulkActionBatch/b1_b2", { delivered: 0, bounced: 0 });
  const ev = (e) => apply({ ...e, mail: mail({ tags: { ...mail().tags, campaign_id: ["b1"] } }) });
  await ev(sesEvent.delivery());
  assert.deepEqual([store.get("BulkAction/b1").stats.delivered, store.get("BulkActionBatch/b1_b2").delivered], [1, 1]);
  await ev(sesEvent.bounce());
  assert.deepEqual(store.get("BulkAction/b1").stats, { sent: 3, succeeded: 3, delivered: 0, bounced: 1, hard_bounced: 1 });
  assert.deepEqual([store.get("BulkActionBatch/b1_b2").delivered, store.get("BulkActionBatch/b1_b2").bounced], [0, 1]);
  seed();
  store.set("CampaignRecipient/rec12345", { ...rec(), parent_collection: "BulkAction", bulk: true, batch: 0, campaign_id: "b1" });
  store.set("BulkAction/b1", { stats: { sent: 3, succeeded: 3, failed: 0 } });
  await ev(sesEvent.reject());
  assert.deepEqual(store.get("BulkAction/b1").stats, { sent: 2, succeeded: 2, failed: 1 });
});

// ---- one-to-one email -----------------------------------------------------------------------------------------

const oneToOne = (over = {}) => ({ tags: { sub_account_id: ["s1"], category: ["conversation"] }, ...over });
function seedActivity(over = {}) {
  seed();
  store.delete("CampaignRecipient/rec12345");
  store.set("Activity/act12345", { type: "email", direction: "outbound", status: "sent", title: "Quote", contact_id: "c1", contact_email: "jane@x.com", sub_account_id: "s1", email_provider: "ses", provider_message_id: MSG, created_date: "2026-11-26T10:00:00.000Z", ...over });
}
const act = () => store.get("Activity/act12345");
const one = (e, over = {}) => apply({ ...e, mail: mail(oneToOne(over)) });

test("one-to-one email (Activity by message id): delivered, opened, clicked, bounced, reported, each once and in any order", async () => {
  seedActivity();
  assert.equal(await one(sesEvent.delay()), "applied");
  assert.equal(await one(sesEvent.delivery()), "applied");
  assert.equal(await one(sesEvent.delivery()), "no_change");
  assert.deepEqual([act().status, act().delivered_at], ["delivered", T(2)]);
  assert.equal(await one(sesEvent.open(20)), "applied");
  assert.equal(await one(sesEvent.open(20)), "duplicate");
  assert.equal(await one(sesEvent.open(25)), "applied");
  assert.deepEqual([act().opened_at, act().last_opened_at, act().open_count], [T(20), T(25), 2]);
  await one(sesEvent.open(26, "Mozilla/5.0")); // Apple Mail's proxy after a real open
  assert.equal(act().open_count, 2);
  await one(sesEvent.click(30));
  await one(sesEvent.click(30));
  assert.deepEqual([act().clicked_at, act().click_count], [T(30), 1]);
  assert.equal(act().status, "delivered");
  assert.equal(await one(sesEvent.bounce("Transient", "General")), "no_change", "an auto-reply");
  await one(sesEvent.complaint());
  assert.ok(act().spam_reported_at);
  assert.deepEqual(contact().dnd_settings, { email: true });
  await one(sesEvent.bounce()); // asynchronous bounce after acceptance
  assert.deepEqual([act().status, act().bounce_type, act().error], ["undelivered", "Permanent", "The email address doesn't exist."]);
  await one(sesEvent.delivery());
  assert.equal(act().status, "undelivered");
  assert.equal(stats().hard_bounces, undefined, "the guard counts email sent in volume only");
});

test("one-to-one email: a click before any open implies it; a temporary bounce gives way to a delivery; rejected is failed", async () => {
  seedActivity();
  await one(sesEvent.click(30));
  assert.deepEqual([act().opened_at, act().open_count, act().click_count], [T(30), 1, 1]);
  seedActivity();
  await one(sesEvent.bounce("Transient", "MailboxFull"));
  assert.deepEqual([act().status, act().error, act().bounce_type], ["undelivered", "The recipient's mailbox is full.", "Transient"]);
  assert.equal(contact().dnd_settings, undefined);
  await one(sesEvent.delivery());
  assert.deepEqual([act().status, act().error, act().bounce_type], ["delivered", null, null]);
  seedActivity();
  await one(sesEvent.reject());
  assert.equal(act().status, "failed");
});

test("one-to-one email: a Cc'd address that bounced leaves the message and the contact alone", async () => {
  seedActivity();
  await one(sesEvent.bounce("Permanent", "NoEmail", { address: "cc@x.com" }), {});
  assert.equal(act().status, "sent");
  assert.equal(contact().dnd_settings, undefined);
});

test("one-to-one email: other workspaces and other kinds of records are out of reach", async () => {
  seedActivity();
  assert.equal(await one(sesEvent.bounce(), { tags: { sub_account_id: ["s2"] } }), "account_mismatch");
  assert.equal(await applyEvent(normalizeSesEvent({ ...sesEvent.bounce(), mail: mail(oneToOne()) }), { allows: async (id) => id === "s2" }), "not_allowed");
  assert.equal(act().status, "sent");
  store.set("Contact/c1", { ...contact(), sub_account_id: "s2" });
  await one(sesEvent.bounce());
  assert.equal(contact().dnd_settings, undefined);
  seedActivity({ direction: "inbound" });
  assert.equal(await one(sesEvent.bounce(), { timestamp: "2026-01-01T00:00:00Z" }), "unknown_recipient");
  // message_ref names our own record; a record of another message is not taken
  seedActivity({ provider_message_id: null });
  assert.equal(await one(sesEvent.delivery(), { tags: { sub_account_id: ["s1"], message_ref: ["act12345"] } }), "applied");
  seedActivity({ provider_message_id: "0108019a-another" });
  assert.equal(await one(sesEvent.delivery(), { tags: { sub_account_id: ["s1"], message_ref: ["act12345"] }, timestamp: "2026-01-01T00:00:00Z" }), "unknown_recipient");
});

test("a bounce that beats its own record is asked for again; other unknown emails are not", async () => {
  seed();
  store.delete("CampaignRecipient/rec12345");
  const now = new Date().toISOString();
  const bounce = () => post(notification({ ...sesEvent.bounce(), mail: mail(oneToOne({ timestamp: now })) }));
  assert.equal((await bounce()).statusCode, 503);
  store.set("Activity/act12345", { type: "email", direction: "outbound", status: "sent", contact_id: "c1", contact_email: "jane@x.com", sub_account_id: "s1", provider_message_id: MSG });
  assert.equal((await bounce()).body.outcome, "applied");
  store.delete("Activity/act12345");
  assert.equal((await post(notification({ ...sesEvent.delivery(), mail: mail(oneToOne({ timestamp: now })) }))).statusCode, 200, "a delivery is not worth it");
  const expected = { tags: { sub_account_id: ["s1"], message_ref: ["act12345"] }, timestamp: now };
  assert.equal((await post(notification({ ...sesEvent.delivery(), mail: mail(oneToOne(expected)) }))).statusCode, 503, "its record is on the way");
  assert.equal((await post(notification({ ...sesEvent.send(), mail: mail(oneToOne(expected)) }))).statusCode, 200);
  assert.equal((await post(notification({ ...sesEvent.bounce(), mail: mail({ tags: { sub_account_id: ["platform"], category: ["password_reset"] }, timestamp: now }) }))).statusCode, 200, "the platform's own emails have no record");
  assert.equal((await post(notification({ ...sesEvent.bounce(), mail: mail(oneToOne({ timestamp: "2026-11-01T00:00:00Z" })) }))).statusCode, 200, "old");
});

test("a campaign email that bounces is not delivered in the conversation either", async () => {
  seed();
  store.set("Activity/act12345", { type: "email", direction: "outbound", status: "sent", contact_id: "c1", contact_email: "jane@x.com", sub_account_id: "s1", campaign_id: "k1", campaign_recipient_id: "rec12345", provider_message_id: MSG });
  await apply(sesEvent.delivery());
  assert.equal(act().status, "sent", "delivery and opens stay on the recipient row");
  await apply(sesEvent.bounce());
  assert.deepEqual([act().status, act().error], ["undelivered", "The email address doesn't exist."]);
  assert.equal(campaign().bounce_count, 1);
});
