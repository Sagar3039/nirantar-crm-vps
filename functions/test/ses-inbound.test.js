/**
 * Email received on the inbound domain -> Conversations: the SES endpoint (SNS and S3 notifications), the SendGrid
 * Inbound Parse endpoint, reply routing, attachments, automatic mail, and the threading of our answers.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { store, fakeDb, stub, stubFirestoreSdk } = require("./helpers/fakeFirestore");

stubFirestoreSdk();
const saved = []; // files written to Storage
const bucket = { name: "proj.appspot.com", file: (path) => ({ async save(data, opts) { if (bucket.fail) throw new Error("storage down"); saved.push({ path, data, opts }); } }) };
stub("../src/lib/admin.js", { db: fakeDb, admin: { storage: () => ({ bucket: () => bucket }) } });
stub("../src/mailbox.js", { MAILBOX_SECRETS: [], CONNECTIONS: "OAuthConnections", PROVIDERS: {}, encKey: () => "k", getValidAccessToken: async () => "t" });
let rateLimited = false;
stub("../src/lib/rateLimit.js", {
  enforceRateLimit: async () => { if (rateLimited) throw Object.assign(new Error("Too many email_inbound requests"), { code: "resource-exhausted" }); },
});

const ses = require("../src/conversations/sesInbound");
const inbound = require("../src/conversations/inboundEmail");
const domain = require("../src/conversations/inboundDomain");
const { threadHeadersFor } = require("../src/conversations/emailThread");
const H = require("../src/conversations/helpers");
const engine = require("../src/automation/engine");

const REGION = "ap-southeast-2";
const TOPIC = `arn:aws:sns:${REGION}:123456789012:nirantar-ses-inbound`;
const DOMAIN = "in.example.com";
const TOKEN = H.replyRouteToken("s1", "c1");
const REPLY_TO = `reply+${TOKEN}@${DOMAIN}`;
const realDeps = { ...ses.deps };
const realDomainDeps = { ...domain.deps };
let clock = Date.parse("2026-11-26T10:00:00Z");

function seed(sesSettings = {}) {
  store.clear();
  saved.length = 0;
  bucket.fail = false;
  rateLimited = false;
  delete process.env.INBOUND_EMAIL_DOMAIN;
  delete process.env.INBOUND_EMAIL_WEBHOOK_KEY;
  clock = Date.parse("2026-11-26T10:00:00Z");
  ses.resetState();
  domain.clearInboundDomainCache();
  Object.assign(domain.deps, realDomainDeps, { checkMx: () => false });
  Object.assign(ses.deps, realDeps, {
    verify: async (p) => p.Signature === "good",
    awsFetch: async () => { throw new Error("no S3 in this test"); },
    fetch: async () => { throw new Error("no network in this test"); },
    now: () => clock,
  });
  store.set("EmailSettings/platform", {
    sub_account_id: "agency_default", provider: "ses",
    ses: { access_key_id: "AKIATEST", secret_access_key: "secret", inbound_domain: DOMAIN, inbound_topic_arn: TOPIC, ...sesSettings },
  });
  store.set("SubAccount/s1", { agency_id: "ag1", name: "Acme" });
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Ann", last_name: "Lee", email: "ann@x.com" });
  store.set(`EmailReplyRoute/${TOKEN}`, { sub_account_id: "s1", contact_id: "c1" });
}

async function post(body, { method = "POST", handler = ses.sesInboundHandler, headers = {}, query = {}, raw = null } = {}) {
  const out = { status: null, body: null };
  const res = { status(s) { out.status = s; return res; }, json(j) { out.body = j; return res; }, send(b) { out.body = b; return res; }, setHeader() {} };
  const rawBody = raw || Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
  await handler({ method, headers, query, body, rawBody }, res);
  return out;
}

const PASS = { status: "PASS" };
let nextId = 0;
const rawMail = (extra = [], body = "Yes please!\r\n\r\nOn Thu, 26 Nov 2026 at 09:00, Acme <hello@acme.com> wrote:\r\n> Shall we?") => Buffer.from([
  "From: Ann Lee <Ann@X.com>", `To: Acme <${REPLY_TO}>`, "Subject: Re: Quote", `Message-ID: <m${nextId}@x.com>`, "In-Reply-To: <out1@amazonses.com>",
  "References: <out0@amazonses.com> <out1@amazonses.com>", ...extra, ...(extra.some((h) => /^content-type/i.test(h)) ? [] : ["Content-Type: text/plain; charset=utf-8"]), "", body,
].join("\r\n"));

function received({ raw = rawMail(), encoding = "UTF8", action = null, receipt = {}, mail = {}, sesId = `ses-${++nextId}` } = {}) {
  const content = action ? {} : { content: raw.toString(encoding === "BASE64" ? "base64" : "utf8") };
  return {
    Type: "Notification", MessageId: "sns-1", TopicArn: TOPIC, Signature: "good", Timestamp: "2026-11-26T10:00:00Z",
    Message: JSON.stringify({
      notificationType: "Received",
      mail: { messageId: sesId, source: "ann@x.com", timestamp: "2026-11-26T09:59:58.000Z", destination: [REPLY_TO], commonHeaders: { from: ["Ann Lee <ann@x.com>"] }, ...mail },
      receipt: {
        recipients: [REPLY_TO], spamVerdict: PASS, virusVerdict: PASS, spfVerdict: PASS, dkimVerdict: PASS, dmarcVerdict: PASS,
        action: action || { type: "SNS", topicArn: TOPIC, encoding }, ...receipt,
      },
      ...content,
    }),
  };
}

const activities = () => [...store.entries()].filter(([k]) => k.startsWith("Activity/")).map(([k, v]) => ({ id: k.slice(9), ...v }));
const seen = () => [...store.entries()].filter(([k]) => k.startsWith("MetaSeen/")).map(([, v]) => v);
const platform = () => store.get("EmailSettings/platform").ses;

// ---- the SNS wrapper -----------------------------------------------------------------------------

test("only POSTs of SNS JSON are read", async () => {
  seed();
  assert.equal((await post({}, { method: "GET" })).status, 405);
  assert.equal((await post("not json")).status, 400);
  assert.equal((await post("[1]")).status, 400);
  assert.equal((await post({ Type: "Something", TopicArn: TOPIC })).status, 400);
  assert.equal((await post(`"${"x".repeat(3 * 1024 * 1024)}"`)).status, 400, "far larger than any SNS post");
  assert.equal(activities().length, 0);
});

test("another topic, no topic set up, or an agency's record: refused before anything is read", async () => {
  seed();
  const other = { ...received(), TopicArn: "arn:aws:sns:ap-southeast-2:999999999999:mine" };
  assert.equal((await post(other)).status, 403);
  seed({ inbound_topic_arn: "" });
  assert.equal((await post(received())).status, 403);
  seed();
  store.set("EmailSettings/platform", { ...store.get("EmailSettings/platform"), agency_id: "ag1" });
  assert.equal((await post(received())).status, 403);
  seed();
  store.delete("EmailSettings/platform");
  assert.equal((await post({ ...received(), TopicArn: "" })).status, 403);
  assert.equal(activities().length, 0);
});

test("a topic set up a moment ago is recognised without waiting for the remembered setup to expire", async () => {
  seed({ inbound_topic_arn: "" });
  assert.equal((await post(received())).status, 403);
  store.set("EmailSettings/platform", { ...store.get("EmailSettings/platform"), ses: { ...platform(), inbound_topic_arn: TOPIC } });
  clock += 6000;
  assert.equal((await post(received())).status, 200);
});

test("a bad signature is refused; the shared SNS check is what decides", async () => {
  seed();
  assert.equal((await post({ ...received(), Signature: "forged" })).status, 403);
  ses.deps.verify = realDeps.verify; // the real helper: no certificate URL, no signature
  const { Signature, ...unsigned } = received();
  assert.equal(Signature, "good");
  assert.equal((await post(unsigned)).status, 403);
  ses.deps.verify = async () => { throw new Error("certificate could not be fetched"); };
  assert.equal((await post(received())).status, 503, "could not check: SNS delivers it again");
  assert.equal(activities().length, 0);
});

test("the subscription is confirmed only with Amazon's own link for our topic", async () => {
  seed();
  const url = (over = {}) => {
    const u = new URL(over.base || `https://sns.${REGION}.amazonaws.com/`);
    u.searchParams.set("Action", over.action || "ConfirmSubscription");
    u.searchParams.set("TopicArn", over.topic || TOPIC);
    u.searchParams.set("Token", "t");
    return u.toString();
  };
  const confirm = (SubscribeURL) => post({ Type: "SubscriptionConfirmation", TopicArn: TOPIC, Signature: "good", SubscribeURL });
  const calls = [];
  ses.deps.fetch = async (u, opts) => { calls.push([u, opts.redirect]); return { ok: true, status: 200 }; };
  for (const bad of ["", "nope", url({ base: "http://sns.ap-southeast-2.amazonaws.com/" }), url({ base: "https://sns.ap-southeast-2.amazonaws.com.evil.com/" }), url({ base: "https://evil.com/" }),
    url({ base: "https://sns.us-east-1.amazonaws.com/" }), url({ action: "Unsubscribe" }), url({ topic: "arn:aws:sns:ap-southeast-2:1:x" })]) {
    assert.equal((await confirm(bad)).status, 400, bad);
  }
  assert.equal(calls.length, 0);
  const ok = await confirm(url());
  assert.deepEqual([ok.status, ok.body.status], [200, "subscribed"]);
  assert.deepEqual(calls, [[url(), "error"]]);
  assert.ok(platform().inbound_confirmed_at);
  ses.deps.fetch = async () => ({ ok: false, status: 500 });
  assert.equal((await confirm(url())).status, 503);
  assert.equal((await post({ Type: "UnsubscribeConfirmation", TopicArn: TOPIC, Signature: "good" })).status, 200);
});

test("notices that are not received mail are acknowledged and ignored", async () => {
  seed();
  const base = { Type: "Notification", TopicArn: TOPIC, Signature: "good" };
  for (const Message of ["Successfully validated SNS topic for Amazon SES event publishing.", "null", "{}", JSON.stringify({ notificationType: "Bounce", mail: { messageId: "x" } }), JSON.stringify({ notificationType: "Received", mail: {} })]) {
    const r = await post({ ...base, Message });
    assert.deepEqual([r.status, r.body.status], [200, "ignored"], Message);
  }
});

// ---- a reply, stored ------------------------------------------------------------------------------

test("a reply lands in its conversation: trimmed text, thread ids, unread, who it is from", async () => {
  seed();
  const r = await post(received());
  assert.deepEqual([r.status, r.body.status], [200, "stored"]);
  const [a] = activities();
  assert.equal(activities().length, 1);
  assert.equal(a.type, "email");
  assert.equal(a.direction, "inbound");
  assert.equal(a.sub_account_id, "s1");
  assert.equal(a.contact_id, "c1");
  assert.equal(a.contact_name, "Ann Lee");
  assert.equal(a.title, "Re: Quote");
  assert.equal(a.description, "Yes please!");
  assert.match(a.email_text_full, /Shall we\?/);
  assert.equal(a.from_email, "ann@x.com");
  assert.equal(a.to_email, REPLY_TO);
  assert.equal(a.read, false);
  assert.equal(a.email_provider, "ses");
  assert.match(a.provider_message_id, /^<m\d+@x\.com>$/);
  assert.equal(a.email_in_reply_to, "<out1@amazonses.com>");
  assert.equal(a.email_references, "<out0@amazonses.com> <out1@amazonses.com>");
  assert.equal(a.created_date, "2026-11-26T09:59:58.000Z");
  for (const absent of ["automated", "auto_reply", "sender_verified", "attachments"]) assert.equal(a[absent], undefined, absent);
  assert.ok(platform().inbound_last_email_at);
  const events = engine.detectActivityEvents(a.id, null, a);
  assert.deepEqual(events.map((e) => [e.type, e.payload.channel, e.payload.body]), [[engine.TRIGGER_TYPES.INBOUND_MESSAGE_RECEIVED, "email", "Yes please!"]]);
});

test("Base64 notifications, HTML bodies and attachments: files in Storage, real ones before inline images", async () => {
  seed();
  const raw = rawMail(["MIME-Version: 1.0", "Content-Type: multipart/mixed; boundary=m"], [
    "--m", "Content-Type: multipart/related; boundary=r", "", "--r", "Content-Type: text/html; charset=utf-8", "", "<p>See the <b>file</b> ₹500</p><img src=cid:logo><script>alert(1)</script>",
    "--r", "Content-Type: image/png; name=logo.png", "Content-ID: <logo>", "Content-Disposition: inline; filename=logo.png", "Content-Transfer-Encoding: base64", "", Buffer.from("PNG").toString("base64"), "--r--",
    "--m", "Content-Type: application/pdf", "Content-Disposition: attachment; filename*=utf-8''r%C3%A9sum%C3%A9.pdf", "Content-Transfer-Encoding: base64", "", Buffer.from("%PDF").toString("base64"),
    "--m", "Content-Type: text/html", "Content-Disposition: attachment; filename=page.html", "", "<script>evil()</script>", "--m--",
  ].join("\r\n"));
  assert.equal((await post(received({ raw, encoding: "BASE64" }))).body.status, "stored");
  const [a] = activities();
  assert.equal(a.description, "See the file ₹500", "text only: no markup or script is kept");
  assert.equal(JSON.stringify(a).includes("alert(1)"), false);
  assert.deepEqual(a.attachments.map((f) => [f.name, f.content_type, f.size]), [["résumé.pdf", "application/pdf", 4], ["page.html", "text/html", 23], ["logo.png", "image/png", 3]]);
  assert.ok(saved.every((f) => f.path.startsWith("accounts/s1/conversations/inbound/")));
  assert.match(a.attachments[0].url, /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/proj\.appspot\.com\/o\//);
  assert.equal(saved[0].opts.metadata.contentDisposition, undefined);
  assert.equal(saved[1].opts.metadata.contentDisposition, "attachment", "a web page someone sent is downloaded, not shown");
});

test("attachment limits: 10 files and 10 MB are stored, the rest is listed without its content; a Storage failure loses no message", async () => {
  seed();
  const part = (name, size) => [`--m`, "Content-Type: application/pdf", `Content-Disposition: attachment; filename=${name}`, "Content-Transfer-Encoding: base64", "", Buffer.alloc(size, 1).toString("base64")];
  const big = rawMail(["Content-Type: multipart/mixed; boundary=m"], [...part("a.pdf", 6 * 1024 * 1024), ...part("b.pdf", 6 * 1024 * 1024), ...part("c.pdf", 100), "--m--"].join("\r\n"));
  ses.deps.awsFetch = async () => new Response(big);
  await post(received({ action: { type: "S3", bucketName: "nirantar-inbound", objectKey: "abc123" } }));
  const [a] = activities();
  assert.deepEqual(a.attachments.map((f) => [f.name, Boolean(f.url)]), [["a.pdf", true], ["b.pdf", false], ["c.pdf", true]]);

  seed();
  const many = rawMail(["Content-Type: multipart/mixed; boundary=m"], [...Array.from({ length: 14 }, (_, i) => part(`f${i}.pdf`, 10)).flat(), "--m--"].join("\r\n"));
  await post(received({ raw: many }));
  assert.equal(activities()[0].attachments.length, 10);

  seed();
  bucket.fail = true;
  assert.equal((await post(received({ raw: many }))).body.status, "stored");
  assert.equal(activities()[0].attachments[0].url, null);
});

test("each message is recorded once: the same SES id, and the same Message-ID in another delivery", async () => {
  seed();
  const raw = rawMail(["Content-Type: multipart/mixed; boundary=m"], "--m\r\nContent-Type: application/pdf; name=a.pdf\r\n\r\nx\r\n--m--");
  const n = received({ raw });
  assert.equal((await post(n)).body.status, "stored");
  assert.equal((await post(n)).body.status, "duplicate");
  assert.equal((await post(received({ raw, sesId: "another-delivery" }))).body.status, "duplicate");
  assert.equal(activities().length, 1);
  assert.equal(saved.length, 1, "its files are not stored again");
  assert.deepEqual(seen().map((s) => [s.channel, s.state, s.outcome]), [["email", "done", "stored"], ["email", "done", "duplicate"]]);
  // Without a Message-ID the SES id takes its place.
  seed();
  const bare = Buffer.from(`From: ann@x.com\r\nTo: ${REPLY_TO}\r\nSubject: Hi\r\n\r\nNo id`);
  await post(received({ raw: bare, sesId: "ses-bare" }));
  assert.equal(activities()[0].provider_message_id, "ses:ses-bare");
});

test("a repeat while the first delivery is still working is told to come back; an abandoned one is taken over", async () => {
  seed();
  let release;
  const gate = new Promise((r) => { release = r; });
  const raw = rawMail();
  ses.deps.awsFetch = async () => { await gate; return new Response(raw); };
  const n = received({ action: { type: "S3", bucketName: "nirantar-inbound", objectKey: "k1" } });
  const firstTry = post(n);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([(await post(n)).status], [503]);
  release();
  assert.equal((await firstTry).body.status, "stored");
  assert.equal((await post(n)).body.status, "duplicate");

  seed();
  ses.deps.awsFetch = () => new Promise(() => {}); // an instance that died in the middle
  post(n);
  await new Promise((r) => setTimeout(r, 20));
  ses.deps.awsFetch = async () => new Response(raw);
  assert.equal((await post(n)).status, 503);
  clock += 80 * 1000;
  assert.equal((await post(n)).body.status, "stored");
});

// ---- verdicts --------------------------------------------------------------------------------------

test("spam and viruses are dropped; uncertain verdicts are kept", async () => {
  seed();
  assert.equal((await post(received({ receipt: { spamVerdict: { status: "FAIL" } } }))).body.status, "spam");
  assert.equal((await post(received({ receipt: { virusVerdict: { status: "FAIL" } } }))).body.status, "virus");
  assert.equal(activities().length, 0);
  assert.equal(seen().length, 0);
  assert.equal((await post(received({ receipt: { spamVerdict: { status: "GRAY" }, virusVerdict: { status: "PROCESSING_FAILED" } } }))).body.status, "stored");
});

test("mail whose sender could not be verified is kept and marked", async () => {
  const v = (status) => ({ status });
  const check = (receipt, from = "ann@x.com", envelope = "ann@x.com") => ses.senderVerified(receipt, from, envelope);
  assert.equal(check({ dmarcVerdict: v("PASS") }), true);
  assert.equal(check({ dmarcVerdict: v("FAIL"), spfVerdict: PASS, dkimVerdict: PASS }), false);
  assert.equal(check({ dmarcVerdict: v("GRAY"), dkimVerdict: PASS }), true);
  assert.equal(check({ dmarcVerdict: v("GRAY"), dkimVerdict: v("GRAY"), spfVerdict: PASS }), true);
  assert.equal(check({ dmarcVerdict: v("GRAY"), dkimVerdict: v("GRAY"), spfVerdict: PASS }, "ceo@bank.com", "x@evil.com"), false, "SPF of somebody else's domain proves nothing");
  assert.equal(check({ spfVerdict: PASS }, "ann@x.com", "bounces@mail.x.com"), true);
  assert.equal(check({ spfVerdict: v("FAIL"), dkimVerdict: v("FAIL") }), false);
  assert.equal(check(undefined), false);
  seed();
  assert.equal((await post(received({ receipt: { dmarcVerdict: v("FAIL"), dmarcPolicy: "reject" } }))).body.status, "stored");
  assert.equal(activities()[0].sender_verified, false);
});

// ---- routing ---------------------------------------------------------------------------------------

test("only our domain and known reply addresses are recorded", async () => {
  seed();
  const to = (address) => ({ receipt: { recipients: [address] }, mail: { destination: [address] } });
  assert.equal((await post(received(to(`reply+${TOKEN}@other.com`)))).body.status, "not_our_domain");
  assert.equal((await post(received(to(`hello@${DOMAIN}`)))).body.status, "no_route");
  assert.equal((await post(received(to(`reply+${"a".repeat(24)}@${DOMAIN}`)))).body.status, "unknown_route");
  assert.equal((await post(received({ receipt: { recipients: [`hello@${DOMAIN}`] } }))).body.status, "no_route", "a To: header does not route what was delivered elsewhere");
  store.delete("Contact/c1");
  assert.equal((await post(received())).body.status, "contact_gone");
  store.set("Contact/c1", { sub_account_id: "s2", email: "ann@x.com" });
  assert.equal((await post(received())).body.status, "contact_gone", "a contact of another sub-account is never used");
  assert.equal(activities().length, 0);
  assert.equal(seen().length, 0, "nothing was claimed or fetched for mail that goes nowhere");
});

test("a merged contact: the reply follows the sender's address inside the same sub-account", async () => {
  seed();
  store.delete("Contact/c1");
  store.set("Contact/c9", { sub_account_id: "s1", first_name: "Ann", email: "ann@x.com" });
  store.set("Contact/x9", { sub_account_id: "s2", first_name: "Other tenant", email: "ann@x.com" });
  assert.equal((await post(received())).body.status, "stored");
  assert.equal(activities()[0].contact_id, "c9");
});

test("one email to two of our conversations is recorded in both accounts", async () => {
  seed();
  const other = H.replyRouteToken("s2", "d1");
  store.set("Contact/d1", { sub_account_id: "s2", first_name: "Ann", email: "ann@x.com" });
  store.set(`EmailReplyRoute/${other}`, { sub_account_id: "s2", contact_id: "d1" });
  await post(received({ receipt: { recipients: [REPLY_TO.toUpperCase(), `reply+${other}@${DOMAIN}`] } }));
  assert.deepEqual(activities().map((a) => a.sub_account_id).sort(), ["s1", "s2"]);
});

test("INBOUND_EMAIL_DOMAIN is the domain when the platform record names none", async () => {
  seed({ inbound_domain: "" });
  assert.equal((await post(received())).body.status, "not_our_domain");
  ses.resetState();
  process.env.INBOUND_EMAIL_DOMAIN = DOMAIN;
  assert.equal((await post(received())).body.status, "stored");
});

test("two systems answering each other: mail from one of our own reply addresses goes nowhere", async () => {
  seed();
  const raw = Buffer.from(`From: ${REPLY_TO}\r\nTo: ${REPLY_TO}\r\nSubject: Re: Re: Re:\r\nMessage-ID: <l@x>\r\n\r\nloop`);
  assert.equal((await post(received({ raw }))).body.status, "loop");
  assert.equal(activities().length, 0);
});

test("too much mail for one account this minute: SNS is told to come back", async () => {
  seed();
  rateLimited = true;
  const n = received();
  assert.deepEqual([(await post(n)).status, seen().length], [429, 0]);
  rateLimited = false;
  assert.equal((await post(n)).body.status, "stored");
});

// ---- S3 --------------------------------------------------------------------------------------------

test("S3 notifications: the message is fetched with the platform's own keys from the topic's region", async () => {
  seed();
  const calls = [];
  const raw = rawMail();
  ses.deps.awsFetch = async (args) => { calls.push(args); return new Response(raw, { headers: { "content-length": String(raw.length) } }); };
  const r = await post(received({ action: { type: "S3", topicArn: TOPIC, bucketName: "nirantar-inbound-123", objectKey: "inbound/abc+1=/x" } }));
  assert.equal(r.body.status, "stored");
  const { credentials, ...asked } = calls[0];
  assert.deepEqual([calls.length, asked], [1, { service: "s3", region: REGION, method: "GET", url: "https://nirantar-inbound-123.s3.ap-southeast-2.amazonaws.com/inbound/abc%2B1%3D/x" }]);
  assert.deepEqual(await credentials(), { accessKeyId: "AKIATEST", secretAccessKey: "secret" });
  assert.equal(activities()[0].description, "Yes please!");
});

test("S3 trouble: temporary failures are retried, files that are not ours are refused", async () => {
  seed();
  const n = received({ action: { type: "S3", bucketName: "nirantar-inbound", objectKey: "k1" } });
  ses.deps.awsFetch = async () => new Response("<Error/>", { status: 403 });
  assert.deepEqual([(await post(n)).status, seen().length, activities().length], [503, 0, 0]);
  ses.deps.awsFetch = async () => { throw new Error("socket hang up"); };
  assert.equal((await post(n)).status, 503);
  const raw = rawMail();
  ses.deps.awsFetch = async () => new Response(raw);
  assert.equal((await post(n)).body.status, "stored", "the retry gets it");

  seed({ access_key_id: "" });
  assert.equal((await post(received({ action: { type: "S3", bucketName: "nirantar-inbound", objectKey: "k1" } }))).status, 503, "no platform keys");

  seed({ inbound_bucket: "nirantar-inbound" });
  ses.deps.awsFetch = async () => { throw new Error("must not be called"); };
  for (const action of [{ bucketName: "someone-else", objectKey: "k" }, { bucketName: "nirantar-inbound", objectKey: "../k" }, { bucketName: "nirantar-inbound", objectKey: "" }, { bucketName: "a.b@evil.com/", objectKey: "k" }, { bucketName: "nirantar-inbound", objectKey: "k?x" }]) {
    const r = await post(received({ action: { type: "S3", ...action } }));
    assert.deepEqual([r.status, r.body.status], [200, "refused"], JSON.stringify(action));
  }
  ses.deps.awsFetch = async () => new Response("x", { headers: { "content-length": String(60 * 1024 * 1024) } });
  assert.equal((await post(received({ action: { type: "S3", bucketName: "nirantar-inbound", objectKey: "k" } }))).body.status, "refused");
  assert.equal((await post(received({ action: { type: "Lambda" } }))).body.status, "no_content");
});

test("S3: a key given without the rule's prefix is found too", async () => {
  seed();
  const raw = rawMail();
  const urls = [];
  ses.deps.awsFetch = async ({ url }) => { urls.push(url); return url.endsWith("/mail/abc") ? new Response(raw) : new Response("", { status: 403 }); };
  assert.equal((await post(received({ action: { type: "S3", bucketName: "nirantar-inbound", objectKeyPrefix: "mail/", objectKey: "abc" } }))).body.status, "stored");
  assert.equal(urls.length, 2);
});

// ---- automatic mail --------------------------------------------------------------------------------

test("out-of-office replies and bounces are kept, marked automatic, and start nothing", async () => {
  const cases = [
    [["Auto-Submitted: auto-replied"], {}, "auto_reply"],
    [["X-Autoreply: yes"], {}, "auto_reply"],
    [["Precedence: bulk"], {}, "auto_reply"],
    [[], { mail: { source: "<>" } }, "auto_reply"],
    [["X-Failed-Recipients: b@c.com"], {}, "bounce"],
    [["Content-Type: multipart/report; report-type=delivery-status; boundary=r"], {}, "bounce"],
  ];
  for (const [headers, extra, kind] of cases) {
    seed();
    nextId++;
    assert.equal((await post(received({ raw: rawMail(headers), ...extra }))).body.status, "stored");
    const [a] = activities();
    assert.deepEqual([a.automated, a.auto_reply], [true, kind], headers.join());
    assert.deepEqual(engine.detectActivityEvents(a.id, null, a), []);
  }
  seed();
  await post(received({ raw: rawMail(["Auto-Submitted: no"]) }));
  assert.equal(activities()[0].automated, undefined);
});

test("autoReplyKind: machines by header, sender or subject; people are people", () => {
  const kind = (o) => H.autoReplyKind({ header: (n) => o.headers?.[n] || "", ...o });
  assert.equal(kind({ subject: "Automatic reply: Re: Quote" }), "auto_reply");
  assert.equal(kind({ subject: "Out of Office: back Monday" }), "auto_reply");
  assert.equal(kind({ subject: "Undeliverable: Quote" }), "bounce");
  assert.equal(kind({ from: "MAILER-DAEMON@mx.example.com" }), "bounce");
  assert.equal(kind({ contentType: "multipart/report; report-type=disposition-notification" }), "auto_reply");
  assert.equal(kind({ headers: { "x-auto-response-suppress": "All" }, subject: "Re: Quote" }), "", "normal mail may carry this header");
  assert.equal(kind({ subject: "Re: Quote", from: "ann@x.com" }), "");
  assert.equal(kind({ subject: "About the auto reply button" }), "");
  assert.equal(H.autoReplyKind(), "");
});

// ---- SendGrid Inbound Parse --------------------------------------------------------------------------

function inboundParse(fields, files = []) {
  const b = "XyZ";
  const parts = Object.entries(fields).map(([k, v]) => Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  for (const [name, filename, type, data] of files) parts.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${name}"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n`), data, Buffer.from("\r\n"));
  parts.push(Buffer.from(`--${b}--\r\n`));
  return { raw: Buffer.concat(parts), headers: { "content-type": `multipart/form-data; boundary=${b}` } };
}

test("SendGrid Inbound Parse takes the same path and keeps its answers", async () => {
  const fields = {
    headers: "Message-ID: <sg1@x.com>\nIn-Reply-To: <out@sg>\nReferences: <a@sg>\n <out@sg>\nDate: Thu, 26 Nov 2026 09:00:00 +0000", from: "Ann <ann@x.com>", to: REPLY_TO, subject: "Re: Quote",
    text: "Sure\n\nOn Thu, Acme wrote:\n> Quote", envelope: JSON.stringify({ to: [REPLY_TO], from: "ann@x.com" }),
  };
  const send = (f = fields, files = [], opts = {}) => post("", { handler: inbound.emailInboundHandler, ...inboundParse(f, files), ...opts });
  seed();
  assert.equal((await send()).body, "inbound email not configured", "the SES domain alone does not open this endpoint");
  process.env.INBOUND_EMAIL_DOMAIN = DOMAIN;
  assert.equal((await send(fields, [], { method: "GET" })).status, 405);
  process.env.INBOUND_EMAIL_WEBHOOK_KEY = "k1";
  assert.equal((await send()).status, 403);
  assert.equal((await send(fields, [["attachment1", "a.pdf", "application/pdf", Buffer.from("%PDF")], ["other", "b.pdf", "application/pdf", Buffer.from("x")]], { query: { key: "k1" } })).body, "ok");
  const [a] = activities();
  assert.equal(a.email_provider, "inbound_parse");
  assert.equal(a.description, "Sure");
  assert.equal(a.provider_message_id, "<sg1@x.com>");
  assert.equal(a.email_references, "<a@sg> <out@sg>");
  assert.equal(a.sender_verified, undefined, "not judged by this endpoint");
  assert.deepEqual(a.attachments.map((f) => f.name), ["a.pdf"]);
  delete process.env.INBOUND_EMAIL_WEBHOOK_KEY;
  assert.equal((await send()).status, 200);
  assert.equal(activities().length, 1, "once per Message-ID");
  const sameEmail = Buffer.from(rawMail().toString().replace(/<m\d+@x\.com>/, "<sg1@x.com>"));
  assert.equal((await post(received({ raw: sameEmail }))).body.status, "duplicate", "also when SES delivers it as well");
  assert.equal((await send({ ...fields, to: "a@b.com", envelope: "{}" })).body, "no route");
  assert.equal((await send({ ...fields, to: `reply+${"b".repeat(24)}@${DOMAIN}`, envelope: "not json" })).body, "unknown route");
  store.delete("Contact/c1");
  assert.equal((await send()).body, "contact gone");
  seed();
  process.env.INBOUND_EMAIL_DOMAIN = DOMAIN;
  rateLimited = true;
  assert.equal((await send()).status, 429);
  delete process.env.INBOUND_EMAIL_DOMAIN;
});

// ---- the inbound domain ------------------------------------------------------------------------------

test("getInboundDomain: the SES domain when its topic and MX record exist, else the environment's, remembered for 5 minutes", async () => {
  seed();
  let reads = 0;
  let now = 1000;
  domain.deps.settings = async () => { reads++; return { id: "platform", ...store.get("EmailSettings/platform") }; };
  domain.deps.now = () => now;
  assert.equal(await domain.getInboundDomain(), DOMAIN);
  assert.equal(await domain.getInboundDomain(), DOMAIN);
  assert.equal(reads, 1);
  store.set("EmailSettings/platform", { ...store.get("EmailSettings/platform"), ses: { inbound_domain: " NEW.example.com ", inbound_topic_arn: TOPIC } });
  now += 5 * 60 * 1000;
  assert.equal(await domain.getInboundDomain(), "new.example.com");

  const fresh = async (settings, mx) => {
    domain.clearInboundDomainCache();
    domain.deps.settings = async () => settings;
    domain.deps.checkMx = () => Boolean(mx);
    domain.deps.resolveMx = mx;
    return domain.getInboundDomain();
  };
  const ready = { sub_account_id: "agency_default", ses: { inbound_domain: DOMAIN, inbound_topic_arn: TOPIC } };
  const fails = (code) => async () => { throw Object.assign(new Error(code), { code }); };
  assert.equal(await fresh(ready, async () => [{ priority: 10, exchange: "inbound-smtp.ap-southeast-2.amazonaws.com" }]), DOMAIN);
  assert.equal(await fresh(ready, async () => [{ priority: 1, exchange: "mx.sendgrid.net" }]), "", "mail for it goes elsewhere: replies would be lost");
  assert.equal(await fresh(ready, fails("ENODATA")), "", "no MX record yet: replies would bounce");
  assert.equal(await fresh(ready, fails("ETIMEOUT")), DOMAIN, "a DNS hiccup changes nothing");
  assert.equal(await fresh({ ses: { inbound_domain: DOMAIN } }), "", "not set up yet");
  assert.equal(await fresh({ ses: { inbound_domain: "not a domain", inbound_topic_arn: TOPIC } }), "");
  assert.equal(await fresh({ ...ready, agency_id: "ag1" }), "", "an agency's record is not the platform's");
  process.env.INBOUND_EMAIL_DOMAIN = "Parse.Example.com";
  assert.equal(await fresh(null), "parse.example.com");
  assert.equal(await fresh(ready, fails("ENOTFOUND")), "parse.example.com");
  assert.equal(await fresh(ready), DOMAIN);
  domain.clearInboundDomainCache();
  domain.deps.settings = async () => { throw new Error("firestore down"); };
  assert.equal(await domain.getInboundDomain(), "parse.example.com");
  delete process.env.INBOUND_EMAIL_DOMAIN;
});

// ---- threading ----------------------------------------------------------------------------------------

test("our answer carries the thread of the latest inbound email with the same subject", async () => {
  seed();
  const act = (id, over) => store.set(`Activity/${id}`, { type: "email", sub_account_id: "s1", contact_id: "c1", direction: "inbound", title: "Re: Quote", created_date: `2026-11-0${id.slice(1)}T00:00:00Z`, ...over });
  act("a1", { provider_message_id: "<old@x>" });
  act("a2", { provider_message_id: "<new@x>", email_in_reply_to: "<out2@crm>", email_references: "<out1@crm> <old@x> <out2@crm>" });
  act("a3", { provider_message_id: "<other@x>", title: "Invoice" });
  act("a4", { provider_message_id: "<auto@x>", auto_reply: "auto_reply" });
  act("a5", { direction: "outbound", provider_message_id: "ses-1" });
  act("a6", { provider_message_id: "<tenant@x>", sub_account_id: "s2" });
  assert.deepEqual(await threadHeadersFor("s1", "c1", "RE: Fwd: quote "), { "In-Reply-To": "<new@x>", References: "<out1@crm> <old@x> <out2@crm> <new@x>" });
  assert.deepEqual(await threadHeadersFor("s1", "c1", "Something new"), {});
  assert.deepEqual(await threadHeadersFor("s1", "", "Quote"), {});
  act("a7", { provider_message_id: "gmail:123" });
  assert.deepEqual(await threadHeadersFor("s1", "c1", "Quote"), {}, "no real Message-ID, no thread headers");
});

test("thread headers: one line SES accepts, the first message and the latest ones kept", () => {
  const id = (n) => `<${String(n).padStart(30, "0")}@mail.example.com>`;
  const h = H.threadHeaders({ provider_message_id: id(99), email_references: Array.from({ length: 40 }, (_, i) => id(i)).join(" "), email_in_reply_to: id(39) });
  assert.equal(h["In-Reply-To"], id(99));
  assert.ok(h.References.length <= 850);
  const refs = h.References.split(" ");
  assert.equal(refs[0], id(0));
  assert.deepEqual(refs.slice(-3), [id(38), id(39), id(99)]);
  assert.equal(new Set(refs).size, refs.length);
  const long = `<${"a".repeat(390)}@x>`;
  assert.ok(H.threadHeaders({ provider_message_id: long, email_references: `<${"b".repeat(390)}@x>` }).References.length <= 850);
  assert.deepEqual(H.threadHeaders({ provider_message_id: "<a@x>\r\nBcc: evil@x.com" }), { "In-Reply-To": "<a@x>", References: "<a@x>" });
  assert.deepEqual(H.threadHeaders({ provider_message_id: "ses:abc" }), {});
  assert.deepEqual(H.threadHeaders(null), {});
  assert.equal(H.baseSubject("Re[2]: AW: fwd: Re: Hello  World"), "hello world");
  assert.equal(H.baseSubject("Regarding the quote"), "regarding the quote");
});
