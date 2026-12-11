/**
 * Email on a real PostgreSQL with a fake SES transport (src/email): the send service (suppression, idempotency,
 * quota, From rules), campaigns (audience, dispatcher, A/B), tracking (open, click, unsubscribe), SES events through
 * signed SNS messages, bulk email jobs, templates, staff notification emails and the workflow services.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, createSign } from "node:crypto";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { createFakeTransport, buildMime } from "../src/email/transport.js";
import { createEmailService, absolutizeFileLinks, createPacer } from "../src/email/service.js";
import { createEmailDispatcher } from "../src/email/dispatcher.js";
import { formNotifyHandler } from "../src/events/formNotify.js";
import { instrumentEmail } from "../src/email/tracking.js";
import { buildCanonicalString, mapEvent, normalizeSesEvent } from "../src/email/events.js";
import { toEmailHtml, htmlToText } from "../src/email/render.js";
import { eventsFromOutbox } from "../src/workflows/sources.js";
import { workflowServices } from "../src/workflows/services.js";
import { filesConfig } from "../src/files/store.js";
import { insertContact } from "../src/repo/contacts.js";
import { parseContactInput } from "../src/lib/contactModel.js";

const API = "https://crm.example.test/api";
const TOPIC = "arn:aws:sns:ap-southeast-2:123456789012:ses-events";
const CERT_URL = "https://sns.ap-southeast-2.amazonaws.com/SimpleNotificationService-test123.pem";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const snsGets = [];
const snsDeps = { getCertificate: async () => publicKey.export({ type: "spki", format: "pem" }), get: async (url) => { snsGets.push(url); return { status: 200, body: "" }; } };

let db;
let app;
let dir;
let fake;
let email;
let dispatcher;
const contacts = {};

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  dir = mkdtempSync(path.join(tmpdir(), "nf-email-"));
  fake = createFakeTransport();
  const files = { ...filesConfig({}, { publicApiUrl: API, streamSecret: "test-secret" }), dir };
  const config = {
    logger: false, streamSecret: "test-secret", corsOrigins: [], publicApiUrl: API, files, emailTransport: fake, emailEnv: { EMAIL_MAX_RATE: "1000" },
    ses: { topics: new Set([TOPIC]), allowUnsigned: false }, snsDeps,
  };
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
  await app.ready();
  email = createEmailService({ pool: db.pool, transport: fake, files, env: { EMAIL_MAX_RATE: "1000" } });
  dispatcher = createEmailDispatcher({ pool: db.pool, email, files, apiUrl: API });
  for (const [k, c] of Object.entries({
    asha: { first_name: "Asha", last_name: "Rao", email: "asha@example.test", tags: ["news"] },
    ben: { first_name: "Ben", email: "BEN@example.test", tags: ["news"] },
    cy: { first_name: "Cy", email: "cy@example.test", tags: ["news"], dnd_settings: { email: true } },
    dup: { first_name: "Dup", email: "asha@example.test", tags: ["news"] },
    noemail: { first_name: "Nomail", phone: "+919800000001", tags: ["news"] },
    other: { first_name: "Other", email: "other@example.test", tags: ["vip"] },
  })) {
    if (k === "dup") { // an existing duplicate of Asha (Add Contact would return Asha: the duplicate rule)
      contacts[k] = (await insertContact(db.pool, { accountId: "S1", agencyId: "A1", actorUid: "owner1", input: parseContactInput(c) })).id;
      continue;
    }
    const r = await app.inject({ method: "POST", url: "/v1/accounts/S1/contacts", headers: auth("owner1"), payload: c });
    assert.equal(r.statusCode, 201, r.body);
    contacts[k] = r.json().contact.id;
  }
});
after(async () => {
  await app?.close();
  await db?.stop();
  rmSync(dir, { recursive: true, force: true });
});

const call = (method, url, payload, who = "subAdmin") => app.inject({ method, url, payload, headers: auth(who) });
const drain = async () => { for (let i = 0; i < 20 && (await dispatcher.runOnce()) > 0;); };
const rowsOf = (campaignId) => db.pool.query("SELECT * FROM campaign_recipients WHERE campaign_id = $1 ORDER BY email NULLS LAST, id", [campaignId]).then((r) => r.rows);

function snsMessage(type, message, extra = {}) {
  const p = { Type: type, MessageId: `m-${Math.random().toString(36).slice(2)}`, TopicArn: TOPIC, Timestamp: new Date().toISOString(), SignatureVersion: "2", SigningCertURL: CERT_URL, ...extra };
  if (type === "Notification") p.Message = JSON.stringify(message);
  else Object.assign(p, { Message: "confirm", Token: "abc123", SubscribeURL: `https://sns.ap-southeast-2.amazonaws.com/?Action=ConfirmSubscription&TopicArn=${encodeURIComponent(TOPIC)}&Token=abc123` });
  p.Signature = createSign("RSA-SHA256").update(buildCanonicalString(p), "utf8").sign(privateKey, "base64");
  return p;
}
const postSns = (p) => app.inject({ method: "POST", url: "/hooks/ses-events", payload: JSON.stringify(p), headers: { "content-type": "text/plain; charset=UTF-8" } });
const sesEvent = (type, messageId, tags, detail) => ({ eventType: type, mail: { messageId, timestamp: new Date().toISOString(), sendingAccountId: "123456789012", tags: Object.fromEntries(Object.entries(tags).map(([k, v]) => [k, [v]])) }, ...detail });

describe("pure parts", () => {
  test("instrumentEmail: links through the redirect, pixel, unsubscribe link; plain text -> HTML", () => {
    const out = instrumentEmail({ html: '<p><a href="https://x.test/a?b=1&amp;c=2">x</a> <a href="mailto:a@b">m</a> {{unsubscribe_link}}</p>', text: "hi", recipientId: "rid123456", unsubToken: "t".repeat(36), apiUrl: API });
    assert.deepEqual(out.links, ["https://x.test/a?b=1&c=2"]);
    assert.match(out.html, /href="https:\/\/crm\.example\.test\/api\/t\/c\/rid123456\/0"/);
    assert.match(out.html, /mailto:a@b/);
    assert.match(out.html, /src="https:\/\/crm\.example\.test\/api\/t\/o\/rid123456\.gif"/);
    assert.match(out.html, /\/api\/unsubscribe\/t{36}/);
    assert.doesNotMatch(out.html, /Don't want these emails/, "the tag replaces the footer");
    assert.match(toEmailHtml("Hello\nsee https://a.test/x."), /<a href="https:\/\/a\.test\/x">/);
    assert.equal(htmlToText('<p>Hi <a href="https://a.test">there</a></p>'), "Hi there (https://a.test)");
  });

  test("SES events normalize; mapEvent is idempotent (a hard bounce is final, a delivery after it changes nothing)", () => {
    const e = normalizeSesEvent(sesEvent("Bounce", "msg-1", { recipient_id: "r1" }, { bounce: { bounceType: "Permanent", bounceSubType: "NoEmail", bouncedRecipients: [{ emailAddress: "Asha <asha@example.test>" }], feedbackId: "f1" } }));
    assert.equal(e.kind, "bounce");
    assert.equal(e.permanent, true);
    assert.deepEqual(e.addresses, ["asha@example.test"]);
    const m = mapEvent(e, { status: "sent", delivered: true });
    assert.deepEqual(m.counters, { bounce_count: 1, hard_bounce_count: 1, delivered_count: -1 });
    assert.equal(m.suppress.reason, "hard_bounce");
    assert.deepEqual(mapEvent(e, { status: "sent", bounced: true, hard_bounced: true }).counters, {});
    assert.deepEqual(mapEvent({ ...e, kind: "delivered" }, { status: "sent", hard_bounced: true }).counters, {});
    assert.equal(normalizeSesEvent(sesEvent("Complaint", "m", {}, { complaint: { complaintFeedbackType: "not-spam" } })), null);
  });

  test("MIME with attachments; file links in a body become absolute (private ones signed)", () => {
    const mime = buildMime({ from: "a@x.test", to: "b@x.test", subject: "Héllo", html: "<p>x</p>", text: "x", attachments: [{ filename: "a.pdf", contentType: "application/pdf", content: Buffer.from("%PDF") }] });
    assert.match(mime, /Subject: =\?UTF-8\?B\?/);
    assert.match(mime, /Content-Disposition: attachment; filename="a.pdf"/);
    const files = filesConfig({}, { publicApiUrl: API, streamSecret: "s" });
    const html = absolutizeFileLinks('<img src="/api/v1/files/accounts/S1/media/root/a%20b.png"><a href="/api/v1/files/accounts/S1/contacts/c1/x.pdf">x</a>', files);
    assert.match(html, /src="https:\/\/crm\.example\.test\/api\/v1\/files\/accounts\/S1\/media\/root\/a%20b\.png"/);
    assert.match(html, /href="https:\/\/crm\.example\.test\/api\/v1\/files\/accounts\/S1\/contacts\/c1\/x\.pdf\?exp=\d+&sig=/);
  });

  test("pacer spaces sends to the rate", async () => {
    let t = 0;
    const waits = [];
    const p = createPacer(2, { now: () => t, sleep: async (ms) => { waits.push(ms); t += ms; } });
    for (let i = 0; i < 4; i++) await p.take();
    assert.equal(waits.reduce((a, b) => a + b, 0), 1000, "2 burst, then 2 more at 2 / s");
  });
});

describe("send service", () => {
  test("suppression list, idempotency key, From only on verified domains", async () => {
    await db.pool.query("INSERT INTO email_suppressions (sub_account_id, email_key, reason) VALUES ('S1', 'blocked@example.test', 'complaint')");
    await assert.rejects(email.send({ accountId: "S1", to: "Blocked@Example.test", subject: "x", text: "x" }), (e) => e.suppressed === "complaint" && e.isStepFailure);
    const n = fake.sent.length;
    const a = await email.send({ accountId: "S1", to: "z@example.test", subject: "Hi", text: "x", idempotencyKey: "k1", from: "boss@gmail.test", fromName: "Boss" });
    const b = await email.send({ accountId: "S1", to: "z@example.test", subject: "Hi", text: "x", idempotencyKey: "k1" });
    assert.equal(fake.sent.length, n + 1, "same key, one email");
    assert.equal(b.duplicate, true);
    assert.equal(b.id, a.id);
    const sent = fake.sent.at(-1);
    assert.equal(sent.from, "no-reply@example.test");
    assert.equal(sent.replyTo, "boss@gmail.test", "an unverified From becomes the Reply-To");
    assert.equal(sent.tags.message_ref, a.messageRef);
    await db.pool.query("UPDATE email_messages SET status = 'sending' WHERE idempotency_key = 'k1'");
    await assert.rejects(email.send({ accountId: "S1", to: "z@example.test", subject: "Hi", text: "x", idempotencyKey: "k1" }), (e) => e.interrupted);
  });

  test("24-hour quota: refused as retryable once used up", async () => {
    const tight = createEmailService({ pool: db.pool, transport: fake, env: { EMAIL_MAX_RATE: "1000", EMAIL_MAX_24H: "1" } });
    await assert.rejects(tight.send({ accountId: "S1", to: "q@example.test", subject: "x", text: "x" }), (e) => e.quota && e.retryable);
    assert.equal(await tight.quotaLeft(), 0);
  });

  test("workflow services: email is this service (idempotent), templates read email_templates", async () => {
    const s = workflowServices();
    assert.equal(s.email.idempotent, true);
    const t = await call("POST", "/v1/accounts/S1/email-templates", { name: "Welcome", subject: "Hi {{contact.first_name}}", body: "Hello", body_format: "plain", snapshot_id: "snap1" });
    assert.equal(t.statusCode, 201, t.body);
    assert.equal(t.json().template.snapshot_id, "snap1");
    const got = await s.templates.get("email", t.json().template.id, "S1");
    assert.equal(got.subject, "Hi {{contact.first_name}}");
    assert.equal(await s.templates.get("email", t.json().template.id, "S2"), null);
  });
});

describe("campaigns", () => {
  let cid;
  test("create, permissions, send builds the audience (DND, duplicates, no address skipped)", async () => {
    const r = await call("POST", "/v1/accounts/S1/campaigns", { name: "Nov news", type: "email", subject: "News for {{contact.first_name}}", content: '<p>Hi {{contact.first_name}} <a href="https://shop.test/sale">Sale</a></p>', target: { mode: "tagged", tag: "News" }, editor: "html", content_blocks: [] });
    assert.equal(r.statusCode, 201, r.body);
    cid = r.json().campaign.id;
    assert.equal(r.json().campaign.status, "draft");
    assert.equal(r.json().campaign.editor, "html");
    assert.equal((await call("POST", `/v1/accounts/S1/campaigns/${cid}/send`, {}, "staff")).statusCode, 403, "dispatch needs an explicit permission");
    assert.equal((await call("GET", "/v1/accounts/S1/campaigns", null, "outsider")).statusCode, 403);
    const reach = (await call("GET", `/v1/accounts/S1/campaigns/${cid}/audience`)).json();
    const s = await call("POST", `/v1/accounts/S1/campaigns/${cid}/send`, {});
    assert.deepEqual([reach.total, reach.eligible], [s.json().total, s.json().total - s.json().skipped], "the count shown before sending is who gets it");
    assert.equal(s.statusCode, 200, s.body);
    assert.equal(s.json().total, 5);
    assert.equal(s.json().queued, 2);
    assert.equal(s.json().skipped, 3);
    assert.equal((await call("POST", `/v1/accounts/S1/campaigns/${cid}/send`, {})).statusCode, 409);
    assert.equal((await call("PATCH", `/v1/accounts/S1/campaigns/${cid}`, { name: "x" })).statusCode, 409, "no edits while sending");
  });

  test("the dispatcher sends with merge tags, tracking and List-Unsubscribe; the campaign completes", async () => {
    const before = fake.sent.length;
    await drain();
    const mine = fake.sent.slice(before);
    assert.equal(mine.length, 2);
    const asha = mine.find((m) => m.to === "asha@example.test");
    assert.equal(asha.subject, "News for Asha");
    assert.match(asha.html, /\/api\/t\/c\/c[0-9a-f]{40}\/0/);
    assert.match(asha.headers["List-Unsubscribe"], /^<https:\/\/crm\.example\.test\/api\/unsubscribe\/[0-9a-f]{36}>$/);
    assert.equal(asha.tags.campaign_id, cid);
    const rows = await rowsOf(cid);
    const key = (r) => `${r[0]}|${r[1]}|${r[2]}`;
    assert.deepEqual(rows.map((r) => key([r.email, r.status, r.error])).sort(), [
      ["asha@example.test", "sent", null], ["ben@example.test", "sent", null], ["asha@example.test", "skipped", "duplicate_address"], ["cy@example.test", "skipped", "unsubscribed_or_dnd_email"], [null, "skipped", "no_valid_email"],
    ].map(key).sort());
    const c = (await call("GET", `/v1/accounts/S1/campaigns/${cid}`)).json().campaign;
    assert.equal(c.status, "completed");
    assert.equal(c.sent_count, 2);
    assert.equal(c.skipped_count, 3);
    assert.equal((await call("POST", `/v1/accounts/S1/campaigns/${cid}/send`, {})).statusCode, 409, "sent once");
  });

  test("open pixel and click redirect count once, scanners do not, workflows see email_opened / email_clicked", async () => {
    const asha = (await rowsOf(cid)).find((r) => r.status === "sent" && r.email === "asha@example.test");
    const px = await app.inject({ method: "GET", url: `/t/o/${asha.id}.gif`, headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0) Chrome" } });
    assert.equal(px.headers["content-type"], "image/gif");
    await app.inject({ method: "GET", url: `/t/o/${asha.id}.gif`, headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0) Chrome" } });
    const scan = await app.inject({ method: "GET", url: `/t/c/${asha.id}/0`, headers: { "user-agent": "Proofpoint URL Defense" } });
    assert.equal(scan.statusCode, 302);
    const clk = await app.inject({ method: "GET", url: `/t/c/${asha.id}/0`, headers: { "user-agent": "Mozilla/5.0 (Macintosh) Safari" } });
    assert.equal(clk.headers.location, "https://shop.test/sale");
    assert.equal((await app.inject({ method: "GET", url: `/t/c/${asha.id}/7` })).statusCode, 404);
    const row = (await db.pool.query("SELECT * FROM campaign_recipients WHERE id = $1", [asha.id])).rows[0];
    assert.equal(row.opened, true);
    assert.equal(row.open_count, 2);
    assert.equal(row.click_count, 1);
    const c = (await call("GET", `/v1/accounts/S1/campaigns/${cid}`)).json().campaign;
    assert.equal(c.open_count, 1);
    assert.equal(c.click_count, 1);
    const { rows: ob } = await db.pool.query("SELECT * FROM outbox WHERE entity_type = 'campaign_recipient' AND entity_id = $1 ORDER BY id", [asha.id]);
    assert.equal(ob.length, 2, "only opened / clicked flips make events");
    const types = ob.flatMap((e) => eventsFromOutbox(e).map((x) => x.type));
    assert.deepEqual(types, ["email_opened", "email_clicked"]);
    const stats = (await call("GET", `/v1/accounts/S1/campaigns/${cid}/stats`)).json();
    assert.equal(stats.opened, 1);
    assert.equal(stats.sent, 2);
    const tl = await db.pool.query("SELECT data FROM contact_activities WHERE contact_id = $1 AND type = 'email_event' ORDER BY created_at", [contacts.asha]);
    assert.deepEqual(tl.rows.map((r) => r.data.event), ["open", "click"]);
  });

  test("unsubscribe: GET asks, POST / one-click unsubscribes (contact DND + suppression), counted once", async () => {
    const ben = (await rowsOf(cid)).find((r) => r.email === "ben@example.test");
    const page = await app.inject({ method: "GET", url: `/unsubscribe/${ben.unsub_token}` });
    assert.match(page.body, /Yes, unsubscribe me/);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM email_suppressions WHERE email_key = 'ben@example.test'")).rows[0].n, 0, "GET changes nothing");
    const one = await app.inject({ method: "POST", url: `/unsubscribe/${ben.unsub_token}`, payload: "List-Unsubscribe=One-Click", headers: { "content-type": "application/x-www-form-urlencoded" } });
    assert.equal(one.statusCode, 200);
    await app.inject({ method: "POST", url: `/unsubscribe/${ben.unsub_token}`, payload: "", headers: { "content-type": "application/x-www-form-urlencoded" } });
    const c = (await call("GET", `/v1/accounts/S1/campaigns/${cid}`)).json().campaign;
    assert.equal(c.unsubscribe_count, 1);
    const sup = (await db.pool.query("SELECT * FROM email_suppressions WHERE sub_account_id = 'S1' AND email_key = 'ben@example.test'")).rows[0];
    assert.equal(sup.reason, "unsubscribe");
    assert.equal(sup.source, "one_click");
    const contact = (await call("GET", `/v1/accounts/S1/contacts/${contacts.ben}`)).json().contact;
    assert.equal(contact.dnd_settings.email, true);
    assert.equal((await app.inject({ method: "GET", url: "/unsubscribe/0123456789abcdef0123456789abcdef" })).statusCode, 404);
    const list = (await call("GET", "/v1/accounts/S1/email/suppressions?q=ben")).json().suppressions;
    assert.equal(list[0].email, "ben@example.test");
  });

  test("SNS: signature, topic and account checks; a permanent bounce suppresses, a duplicate counts once", async () => {
    const asha = (await rowsOf(cid)).find((r) => r.status === "sent" && r.email === "asha@example.test");
    const ev = sesEvent("Bounce", asha.provider_message_id, { recipient_id: asha.id, sub_account_id: "S1", campaign_id: cid }, { bounce: { bounceType: "Permanent", bounceSubType: "General", bouncedRecipients: [{ emailAddress: "asha@example.test", diagnosticCode: "550 no such user" }], feedbackId: "fb-1" } });
    const msg = snsMessage("Notification", ev);
    const bad = { ...msg, Signature: msg.Signature.replace(/^./, (ch) => (ch === "A" ? "B" : "A")) };
    assert.equal((await postSns(bad)).statusCode, 403);
    assert.equal((await postSns({ ...msg, TopicArn: "arn:aws:sns:ap-southeast-2:123456789012:other" })).statusCode, 403);
    const r = await postSns(msg);
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().outcome, "applied");
    assert.equal((await postSns(msg)).json().outcome, "duplicate");
    const row = (await db.pool.query("SELECT * FROM campaign_recipients WHERE id = $1", [asha.id])).rows[0];
    assert.equal(row.hard_bounced, true);
    assert.match(row.bounce_reason, /550 no such user/);
    const c = (await call("GET", `/v1/accounts/S1/campaigns/${cid}`)).json().campaign;
    assert.equal(c.bounce_count, 1);
    assert.equal(c.hard_bounce_count, 1);
    const contact = (await call("GET", `/v1/accounts/S1/contacts/${contacts.asha}`)).json().contact;
    assert.equal(contact.dnd_settings.email, true);
    assert.equal(contact.email_bounced, true);
    assert.equal((await db.pool.query("SELECT reason FROM email_suppressions WHERE email_key = 'asha@example.test'")).rows[0].reason, "hard_bounce");
    const bounced = (await db.pool.query("SELECT * FROM outbox WHERE entity_type = 'campaign_recipient' AND entity_id = $1 ORDER BY id DESC LIMIT 1", [asha.id])).rows[0];
    assert.deepEqual(eventsFromOutbox(bounced).map((e) => e.type), ["email_bounced"]);
    const foreign = snsMessage("Notification", { ...ev, mail: { ...ev.mail, sendingAccountId: "999999999999" } });
    assert.equal((await postSns(foreign)).json().status, "ignored");
  });

  test("SNS subscription confirmation calls the address built from topic + token", async () => {
    const r = await postSns(snsMessage("SubscriptionConfirmation"));
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(snsGets.at(-1), `https://sns.ap-southeast-2.amazonaws.com/?Action=ConfirmSubscription&TopicArn=${encodeURIComponent(TOPIC)}&Token=abc123`);
  });

  test("SES events for email without a recipient row update the send log and the contact", async () => {
    const res = await email.send({ accountId: "S1", to: "other@example.test", subject: "1:1", text: "x", category: "conversation" });
    const r = await postSns(snsMessage("Notification", sesEvent("Complaint", res.id, { message_ref: res.messageRef, sub_account_id: "S1" }, { complaint: { complaintFeedbackType: "abuse", complainedRecipients: [{ emailAddress: "other@example.test" }], feedbackId: "c1" } })));
    assert.equal(r.json().outcome, "applied");
    assert.equal((await db.pool.query("SELECT status FROM email_messages WHERE id = $1", [res.messageRef])).rows[0].status, "complained");
    const contact = (await call("GET", `/v1/accounts/S1/contacts/${contacts.other}`)).json().contact;
    assert.equal(contact.dnd_settings.email, true);
  });

  test("A/B subject test: groups, held rows, the winner by opens goes to the rest", async () => {
    const ids = [];
    for (let i = 0; i < 10; i++) {
      const r = await call("POST", "/v1/accounts/S1/contacts", { first_name: `AB${i}`, email: `ab${i}@example.test`, tags: ["ab"] }, "owner1");
      ids.push(r.json().contact.id);
    }
    const c = (await call("POST", "/v1/accounts/S1/campaigns", { name: "AB", type: "email", subject: "Subject A", content: "Hello", target: { mode: "tagged", tag: "ab" }, ab_test: { enabled: true, subject_b: "Subject B", split_percent: 20, winner_after_hours: 1 } })).json().campaign;
    const s = (await call("POST", `/v1/accounts/S1/campaigns/${c.id}/send`, {})).json();
    assert.equal(s.queued, 4);
    assert.equal(s.held, 6);
    await drain();
    let cur = (await call("GET", `/v1/accounts/S1/campaigns/${c.id}`)).json().campaign;
    assert.equal(cur.ab_status, "testing");
    const rows = await rowsOf(c.id);
    const b = rows.filter((r) => r.variant === "B");
    for (const r of b) await app.inject({ method: "GET", url: `/t/o/${r.id}.gif`, headers: { "user-agent": "Mozilla/5.0 (X11) Firefox" } });
    await db.pool.query("UPDATE campaigns SET ab_test = ab_test || jsonb_build_object('decide_at', now() - interval '1 minute') WHERE id = $1", [c.id]);
    const before = fake.sent.length;
    await drain();
    const rest = fake.sent.slice(before);
    assert.equal(rest.length, 6);
    assert.ok(rest.every((m) => m.subject === "Subject B"));
    cur = (await call("GET", `/v1/accounts/S1/campaigns/${c.id}`)).json().campaign;
    assert.equal(cur.ab_status, "done");
    assert.equal(cur.ab_test.winner, "B");
  });

  test("throttling puts the row back in line; a row left in sending is never resent", async () => {
    const r = await call("POST", "/v1/accounts/S1/contacts", { first_name: "Thr", email: "thr@example.test", tags: ["thr"] }, "owner1");
    let calls = 0;
    const flaky = createFakeTransport({ script: () => { calls += 1; if (calls === 1) throw Object.assign(new Error("Maximum sending rate exceeded"), { retryable: true, throttled: true }); return null; } });
    const d = createEmailDispatcher({ pool: db.pool, email: createEmailService({ pool: db.pool, transport: flaky, env: { EMAIL_MAX_RATE: "1000" } }), apiUrl: API });
    const c = (await call("POST", "/v1/accounts/S1/campaigns", { name: "T", type: "email", subject: "T", content: "x", target: { mode: "tagged", tag: "thr" } })).json().campaign;
    await call("POST", `/v1/accounts/S1/campaigns/${c.id}/send`, {});
    await d.runOnce();
    let row = (await rowsOf(c.id))[0];
    assert.equal(row.status, "pending");
    assert.ok(new Date(row.send_after) > new Date());
    await db.pool.query("UPDATE campaign_recipients SET send_after = now() WHERE id = $1", [row.id]);
    await d.runOnce();
    row = (await rowsOf(c.id))[0];
    assert.equal(row.status, "sent");
    assert.equal(flaky.sent.length, 1);
    assert.ok(r.statusCode === 201);

    const c2 = (await call("POST", "/v1/accounts/S1/campaigns", { name: "T2", type: "email", subject: "T", content: "x", target: { mode: "tagged", tag: "thr" } })).json().campaign;
    await call("POST", `/v1/accounts/S1/campaigns/${c2.id}/send`, {});
    await db.pool.query("UPDATE campaign_recipients SET status = 'sending', claimed_at = now() - interval '1 hour' WHERE campaign_id = $1", [c2.id]);
    await d.runOnce();
    const stale = (await rowsOf(c2.id))[0];
    assert.equal(stale.status, "failed");
    assert.equal(stale.interrupted, true);
    assert.equal(flaky.sent.length, 1, "not resent");
    const failed = (await call("GET", `/v1/accounts/S1/campaigns/${c2.id}`)).json().campaign;
    assert.equal(failed.status, "failed");
    assert.equal(failed.last_error, "No email was sent. Sending was interrupted, so these were not sent again.");
    assert.deepEqual(failed.last_error_info, { text: failed.last_error, code: "interrupted" });
    const stats = (await call("GET", `/v1/accounts/S1/campaigns/${c2.id}/stats`)).json();
    assert.deepEqual(stats.reasons, [{ code: "interrupted", text: "Sending was interrupted, so these were not sent again.", count: 1, status: "failed" }]);
  });

  test("text message campaigns are never scheduled or sent: they become drafts that say how to text people", async () => {
    const c = (await call("POST", "/v1/accounts/S1/campaigns", { name: "Old text", type: "sms", content: "Hi", target: { mode: "all" }, status: "scheduled", scheduled_at: new Date(Date.now() + 3600000).toISOString() })).json().campaign;
    assert.equal(c.status, "draft");
    const send = await call("POST", `/v1/accounts/S1/campaigns/${c.id}/send`, {});
    assert.equal(send.statusCode, 412, send.body);
    assert.match(send.json().error.message, /choose Send SMS/);
    const patch = await call("PATCH", `/v1/accounts/S1/campaigns/${c.id}`, { status: "scheduled", scheduled_at: new Date(Date.now() + 3600000).toISOString() });
    assert.equal(patch.statusCode, 412, patch.body);
    await db.pool.query("UPDATE campaigns SET status = 'scheduled', scheduled_at = now() + interval '1 day' WHERE id = $1", [c.id]);
    await dispatcher.runOnce();
    const cur = (await call("GET", `/v1/accounts/S1/campaigns/${c.id}`)).json().campaign;
    assert.equal(cur.status, "draft");
    assert.match(cur.last_error, /choose Send SMS/);
  });

  test("scheduled campaigns start when due; test sends go to the caller", async () => {
    const c = (await call("POST", "/v1/accounts/S1/campaigns", { name: "Later", type: "email", subject: "Later", content: "x", target: { mode: "ids", contactIds: [contacts.noemail] }, status: "scheduled", scheduled_at: new Date(Date.now() + 3600000).toISOString() })).json().campaign;
    assert.equal(c.status, "scheduled");
    await db.pool.query("UPDATE campaigns SET scheduled_at = now() - interval '1 minute' WHERE id = $1", [c.id]);
    await dispatcher.runOnce();
    const cur = (await call("GET", `/v1/accounts/S1/campaigns/${c.id}`)).json().campaign;
    assert.equal(cur.status, "failed");
    assert.match(cur.last_error, /None of the 1 contacts can be emailed/);
    const t = await call("POST", `/v1/accounts/S1/campaigns/${cid}/test`, {});
    assert.equal(t.statusCode, 200, t.body);
    assert.equal(t.json().to, "subadmin@example.test");
    assert.match(fake.sent.at(-1).subject, /^\[Test\] News for Alex$/);
  });
});

describe("bulk email", () => {
  test("consent, permissions, skips; the job runs in the dispatcher and completes with stats", async () => {
    const body = { action_name: "Promo", subject: "Hi {{contact.first_name}}", body: "Plain text\nline 2", format: "plain", contactIds: [contacts.asha, contacts.cy, contacts.other, contacts.dup, "missing1"], consent: true };
    assert.equal((await call("POST", "/v1/accounts/S1/email/bulk", { ...body, consent: false })).statusCode, 412);
    assert.equal((await call("POST", "/v1/accounts/S1/email/bulk", body, "staffNoBulk")).statusCode, 403);
    await db.pool.query("DELETE FROM email_suppressions WHERE email_key = 'asha@example.test'");
    await db.pool.query("UPDATE contacts SET dnd_settings = '{}'::jsonb WHERE id = $1", [contacts.asha]);
    const r = await call("POST", "/v1/accounts/S1/email/bulk", body);
    assert.equal(r.statusCode, 201, r.body);
    const { actionId } = r.json();
    assert.equal(r.json().eligible, 1);
    assert.deepEqual(r.json().skippedBy, { unsubscribed_or_dnd_email: 2, duplicate_address: 1, contact_not_found: 1 });
    assert.equal(r.json().job.type, "send_email");
    const before = fake.sent.length;
    await drain();
    assert.equal(fake.sent.length, before + 1);
    assert.match(fake.sent.at(-1).html, /white-space:pre-wrap/);
    assert.equal(fake.sent.at(-1).subject, "Hi Asha");
    const job = (await call("GET", `/v1/accounts/S1/jobs/${actionId}`)).json().job;
    assert.equal(job.status, "completed");
    assert.equal(job.stats.sent, 1);
    assert.equal(job.stats.skipped, 4);
    assert.equal(job.stats.processed, 5);
  });

  test("drip schedule spreads batches; pause, resume, run now, cancel", async () => {
    const ids = [];
    for (let i = 0; i < 5; i++) ids.push((await call("POST", "/v1/accounts/S1/contacts", { first_name: `D${i}`, email: `drip${i}@example.test` }, "owner1")).json().contact.id);
    const start = new Date(Date.now() + 3600000).toISOString();
    const r = await call("POST", "/v1/accounts/S1/email/bulk", { action_name: "Drip", subject: "D", body: "<p>x</p>", contactIds: ids, consent: true, schedule: { mode: "drip", start_at: start, batch_size: 2, interval: { value: 1, unit: "days" } } });
    assert.equal(r.statusCode, 201, r.body);
    assert.equal(r.json().status, "scheduled");
    assert.equal(r.json().batches, 3);
    const id = r.json().actionId;
    const rows = await rowsOf(id);
    assert.deepEqual([...new Set(rows.map((x) => x.batch))].sort(), [1, 2, 3]);
    assert.equal(new Set(rows.map((x) => new Date(x.send_after).toISOString())).size, 3);
    assert.equal((await call("POST", `/v1/accounts/S1/email/bulk/${id}/control`, { op: "pause" })).json().job.status, "paused");
    assert.equal((await call("POST", `/v1/accounts/S1/email/bulk/${id}/control`, { op: "resume" })).json().job.status, "scheduled");
    const now = await call("POST", `/v1/accounts/S1/email/bulk/${id}/control`, { op: "run_now" });
    assert.equal(now.json().job.status, "in_progress");
    const before = fake.sent.length;
    await drain();
    assert.equal(fake.sent.length, before + 2, "only the first batch");
    const runner = await db.pool.query("SELECT lease_until FROM jobs WHERE id = $1", [id]);
    assert.equal(runner.rows[0].lease_until, Infinity, "the generic job runner never claims it");
    const cancel = await app.inject({ method: "POST", url: `/v1/accounts/S1/jobs/${id}/cancel`, headers: auth("subAdmin"), payload: {} });
    assert.equal(cancel.statusCode, 200);
    await dispatcher.runOnce();
    const left = await rowsOf(id);
    assert.equal(left.filter((x) => x.status === "cancelled").length, 3);
    assert.equal((await call("GET", `/v1/accounts/S1/jobs/${id}`)).json().job.status, "cancelled");
  });

  test("attachments from Media Storage", async () => {
    mkdirSync(path.join(dir, "accounts/S1/media/root"), { recursive: true });
    writeFileSync(path.join(dir, "accounts/S1/media/root/1_price.pdf"), "%PDF-1.4 test");
    await db.pool.query("INSERT INTO media_files (id, sub_account_id, name, storage_path, content_type, size) VALUES ('mf1', 'S1', 'price.pdf', 'accounts/S1/media/root/1_price.pdf', 'application/pdf', 13)");
    const t = await call("POST", "/v1/accounts/S1/email/bulk/test", { subject: "S", body: "B", attachments: [{ media_id: "mf1" }] });
    assert.equal(t.statusCode, 200, t.body);
    assert.equal(fake.sent.at(-1).attachments[0].filename, "price.pdf");
    assert.equal((await call("POST", "/v1/accounts/S1/email/bulk/test", { subject: "S", body: "B", attachments: [{ media_id: "nope" }] })).statusCode, 412);
  });
});

test("staff notification emails marked pending by the workflow handler are sent once", async () => {
  await db.pool.query("UPDATE users SET email = 'staff@example.test' WHERE id = 'staff'");
  await db.pool.query("INSERT INTO staff_notifications (id, user_id, sub_account_id, sub_account_name, type, title, body, link, email_status) VALUES ('n1', 'staff', 'S1', 'Sub One', 'new_lead', 'New lead: Asha', 'Asha was assigned to you', 'https://app.test/c/1', 'pending')");
  const before = fake.sent.length;
  await dispatcher.runOnce();
  await dispatcher.runOnce();
  assert.equal(fake.sent.length, before + 1);
  assert.equal(fake.sent.at(-1).to, "staff@example.test");
  assert.equal((await db.pool.query("SELECT email_status FROM staff_notifications WHERE id = 'n1'")).rows[0].email_status, "sent");
});

test("form notification emails: one owner (the dispatcher), once per address, a crashed send is not repeated", async () => {
  await db.pool.query(`INSERT INTO forms (id, sub_account_id, name, status, steps, settings) VALUES ('FN1', 'S1', 'Quote', 'published', '[]', '{"notify_emails":["boss@example.test","sales@example.test"]}')`);
  const ins = (id) => db.pool.query(
    `INSERT INTO form_submissions (id, sub_account_id, form_id, form_name, answers_labelled, email, notification) VALUES ($1, 'S1', 'FN1', 'Quote', '[{"label":"Name","value":"Asha"}]', 'visitor@example.test', 'pending')`, [id]);
  await ins("fs1");
  // the outbox handler sends nothing: it only wakes the dispatcher
  const notified = [];
  await formNotifyHandler().handle({ entity_id: "fs1", after: { id: "fs1", notification: "pending" } }, { query: async (sql, p) => { notified.push([sql, p]); return { rows: [] }; } });
  assert.match(notified[0][0], /pg_notify\('crm_email'/);
  const before = fake.sent.length;
  await dispatcher.runOnce();
  await dispatcher.runOnce();
  const mine = fake.sent.slice(before);
  assert.deepEqual(mine.map((m) => m.to).sort(), ["boss@example.test", "sales@example.test"]);
  assert.equal(mine[0].replyTo, "visitor@example.test");
  assert.match(mine[0].subject, /^New submission: Quote/);
  assert.equal((await db.pool.query("SELECT notification FROM form_submissions WHERE id = 'fs1'")).rows[0].notification, "sent");
  // a worker died after sending: the row is still "sending" past the stale time -> claimed again, nothing re-sent
  await db.pool.query("UPDATE form_submissions SET notification = 'sending', notification_at = now() - interval '1 hour' WHERE id = 'fs1'");
  await dispatcher.runOnce();
  assert.equal(fake.sent.length, before + 2, "idempotency keys: no second copy");
  assert.equal((await db.pool.query("SELECT notification FROM form_submissions WHERE id = 'fs1'")).rows[0].notification, "sent");
  const keys = (await db.pool.query("SELECT idempotency_key FROM email_messages WHERE idempotency_key LIKE 'form:fs1:%' ORDER BY 1")).rows.map((r) => r.idempotency_key);
  assert.deepEqual(keys, ["form:fs1:boss@example.test", "form:fs1:sales@example.test"]);
  // suppression list honoured: a suppressed address is skipped, the others still go
  await db.pool.query("INSERT INTO email_suppressions (sub_account_id, email_key, reason) VALUES ('S1', 'sales@example.test', 'hard_bounce') ON CONFLICT DO NOTHING");
  await ins("fs2");
  await dispatcher.runOnce();
  assert.deepEqual(fake.sent.slice(before + 2).map((m) => m.to), ["boss@example.test"]);
  // AUTOMATED_SENDS=off (staging): failed with the reason, nothing sent
  const off = createEmailDispatcher({ pool: db.pool, email, files: null, apiUrl: API, env: { AUTOMATED_SENDS: "off" } });
  await ins("fs3");
  await off.runOnce();
  const r3 = (await db.pool.query("SELECT notification, notification_error FROM form_submissions WHERE id = 'fs3'")).rows[0];
  assert.equal(r3.notification, "failed");
  assert.match(r3.notification_error, /turned off/);
  assert.equal(fake.sent.length, before + 3);
});

test("workflow email: the registered email service is the only one (no second SES path)", async () => {
  const { registerWorkflowService } = await import("../src/workflows/services.js");
  registerWorkflowService("email", null);
  const env = { WORKFLOW_EMAIL_FROM: "no-reply@example.test", AWS_ACCESS_KEY_ID: "AK", AWS_SECRET_ACCESS_KEY: "SK" };
  await assert.rejects(workflowServices({}, env).email.send({ to: "a@x.test", subject: "s", text: "t" }), /not set up/);
  registerWorkflowService("email", email);
  assert.equal(workflowServices({}, env).email, email);
  assert.equal(workflowServices({}, { ...env, AUTOMATED_SENDS: "off" }).email === email, false);
});
