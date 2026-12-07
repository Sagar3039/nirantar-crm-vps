/**
 * Bulk SMS / WhatsApp / email end to end on a real PostgreSQL (docs/vps/PARITY_BULK.md), the path the Contacts page
 * takes: dialog payload -> API (start / preview / test) -> job + recipient rows (worked out in SQL) -> job runner /
 * email dispatcher -> deliverSms / the email service -> status callbacks (Twilio, Meta, SES) -> recipient status and
 * job stats -> what the Bulk Actions tab reads (jobs, recipients, batches) and its controls (pause, resume, cancel,
 * run now, retry failed). Twilio, the Meta Graph API and Amazon SES are fakes: nothing is ever really sent.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { createHmac, createSign, generateKeyPairSync } from "node:crypto";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth, SUBS } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { createSecretBox } from "../src/lib/secretBox.js";
import { createConversationsContext } from "../src/conversations/context.js";
import { createJobRunner } from "../src/jobs/runner.js";
import { messagingJobHandlers } from "../src/conversations/messagingRegister.js";
import { twilioSignature } from "../src/conversations/twilio.js";
import * as repo from "../src/conversations/repo.js";
import { NO_SMS_NUMBER, NO_TWILIO, NO_WHATSAPP, NUMBER_PER_MINUTE, sendErrorKind } from "../src/conversations/bulk.js";
import { createFakeTransport } from "../src/email/transport.js";
import { createEmailService } from "../src/email/service.js";
import { createEmailDispatcher } from "../src/email/dispatcher.js";
import { buildCanonicalString } from "../src/email/events.js";
import { insertAccount, newAccountDoc, agencyKey } from "../src/billing/accounts.js";
import { insertContact } from "../src/repo/contacts.js";
import { contactDoc, parseContactInput } from "../src/lib/contactModel.js";

const KEY = "44".repeat(32);
const BASE = "https://crm.test";
const API = "https://crm.test/api";
const hex = (n, len = 32) => n.toString(16).padStart(len, "0");
const AC = `AC${hex(11)}`;
const TOKEN = "bulk-auth-token";
const MAIN = "+15557770001";
const SECOND = "+15557770002";
const AGENCY_NUMBER = "+15557779999";
const box = createSecretBox(KEY);
process.env.PUBLIC_API_URL = API;

// SB: a working sub-account in India time; SNEW: brand new (nothing set up); SNONUM: Twilio connected, no number;
// SW: WhatsApp on the Meta Cloud API.
Object.assign(SUBS, {
  SB: { id: "SB", agency_id: "A1", timezone: "Asia/Kolkata", name: "Bulk Shop" },
  SNEW: { id: "SNEW", agency_id: "A1" },
  SNONUM: { id: "SNONUM", agency_id: "A1" },
  SW: { id: "SW", agency_id: "A1", timezone: "Asia/Kolkata" },
  SBIG: { id: "SBIG", agency_id: "A1", timezone: "Asia/Kolkata" },
});

/* ---- fake Twilio: per-number answers ------------------------------------------------------------------------------ */
const twilio = { calls: [], n: 0, answer: new Map() }; // answer: To -> [status, body] (consumed one by one; last one sticks)
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
async function twilioFetch(url, opts = {}) {
  const body = opts.body ? Object.fromEntries(new URLSearchParams(opts.body)) : null;
  const media = opts.body ? new URLSearchParams(opts.body).getAll("MediaUrl") : [];
  twilio.calls.push({ url, method: opts.method, body, media });
  if (url.endsWith("/Messages.json") && opts.method === "POST") {
    const list = twilio.answer.get(body.To.replace("whatsapp:", ""));
    if (list?.length) {
      const a = list.length > 1 ? list.shift() : list[0];
      if (a === "timeout") throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
      if (a[0] >= 300) return json(a[0], a[1]);
    }
    return json(201, { sid: `SM${hex(++twilio.n)}`, status: "queued" });
  }
  if (/IncomingPhoneNumbers\.json/.test(url)) return json(200, { incoming_phone_numbers: [] });
  return json(404, { message: "not faked" });
}
const sends = () => twilio.calls.filter((c) => c.url.endsWith("/Messages.json") && c.method === "POST");
const sendsTo = (to) => sends().filter((c) => c.body.To === to);

/* ---- fake Meta Graph API (WhatsApp Cloud) ------------------------------------------------------------------------- */
const APP_SECRET = "abcdef0123456789abcdef0123456789";
const graph = [];
let waSent = 0;
function graphFetch(url, init = {}) {
  const u = new URL(url);
  const method = init.method || "GET";
  const body = init.body ? JSON.parse(init.body) : null;
  const path = u.pathname.replace(/^\/v\d+\.\d+\//, "");
  graph.push({ method, path, body });
  let out = { status: 404, json: { error: { message: "no route", code: 100 } } };
  if (/oauth\/access_token$/.test(path)) out = { access_token: "APPTOKEN" };
  else if (/debug_token$/.test(path)) out = { data: { app_id: "1234567", is_valid: true, expires_at: 0, scopes: ["whatsapp_business_messaging", "whatsapp_business_management"], granular_scopes: [{ scope: "whatsapp_business_messaging", target_ids: ["9990001"] }] } };
  else if (/9990001\/phone_numbers$/.test(path)) out = { data: [{ id: "5550001", display_phone_number: "+1 555 000 1111", verified_name: "Shop", quality_rating: "GREEN" }] };
  else if (/9990001\/subscribed_apps$/.test(path)) out = { success: true };
  else if (/9990001\/message_templates$/.test(path)) out = { data: [{ id: "T1", name: "order_update", language: "en", status: "APPROVED", category: "UTILITY", components: [{ type: "BODY", text: "Hi {{1}}, your order is ready." }] }] };
  else if (method === "POST" && /5550001\/messages$/.test(path)) out = { messages: [{ id: `wamid.BULK${++waSent}` }], contacts: [{ wa_id: "919876500001" }] };
  const status = out.status || 200;
  return Promise.resolve({ ok: status < 300, status, text: async () => JSON.stringify(out.json ?? out) });
}

/* ---- SES (signed SNS events) ------------------------------------------------------------------------------------- */
const TOPIC = "arn:aws:sns:ap-southeast-2:123456789012:ses-events";
const CERT_URL = "https://sns.ap-southeast-2.amazonaws.com/SimpleNotificationService-test123.pem";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const snsDeps = { getCertificate: async () => publicKey.export({ type: "spki", format: "pem" }), get: async () => ({ status: 200, body: "" }) };
function snsMessage(message) {
  const p = { Type: "Notification", MessageId: `m-${Math.random().toString(36).slice(2)}`, TopicArn: TOPIC, Timestamp: new Date().toISOString(), SignatureVersion: "2", SigningCertURL: CERT_URL, Message: JSON.stringify(message) };
  p.Signature = createSign("RSA-SHA256").update(buildCanonicalString(p), "utf8").sign(privateKey, "base64");
  return p;
}

/* ---- app ---------------------------------------------------------------------------------------------------------- */
let clock = Date.now(); // the bulk worker's clock (rate-limit windows, retry backoff); moved forward between steps
let db;
let app;
let cx;
let fake;
let email;
let dispatcher;
const config = {
  logger: false, streamSecret: "s", corsOrigins: [BASE], credentialsKey: KEY, publicBaseUrl: BASE, publicApiUrl: API, twilioFetch,
  metaFetch: graphFetch, metaSleep: async () => {}, metaEnv: { APP_ORIGIN: BASE },
  ses: { topics: new Set([TOPIC]), allowUnsigned: false }, snsDeps, emailEnv: { EMAIL_MAX_RATE: "1000" },
};
const handlers = () => messagingJobHandlers(cx, { config, now: () => clock });
const runner = () => createJobRunner({ pool: db.pool, handlers: handlers() });
/** Runs the bulk jobs that are due (as the worker does), with the worker clock a few minutes on. */
async function work({ advance = 3 * 60000 } = {}) {
  clock += advance;
  await db.pool.query("UPDATE jobs SET run_after = now() WHERE type IN ('send_sms', 'send_whatsapp') AND status IN ('queued', 'in_progress') AND run_after > now()");
  await runner().drain();
}
const drainEmail = async () => { for (let i = 0; i < 20 && (await dispatcher.runOnce()) > 0;); };

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  fake = createFakeTransport();
  config.emailTransport = fake;
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
  await app.ready();
  cx = createConversationsContext({ pool: db.pool, config });
  email = createEmailService({ pool: db.pool, transport: fake, env: { EMAIL_MAX_RATE: "1000" } });
  dispatcher = createEmailDispatcher({ pool: db.pool, email, apiUrl: API });
  await repo.upsertTwilioCredDoc(db.pool, box, "tcgSB", { sub_account_id: "SB", agency_id: "A1", account_sid: AC, auth_token: TOKEN, default_number: MAIN, assigned_numbers: [MAIN, SECOND], whatsapp_number: MAIN, default_country_code: "1" });
  await repo.upsertTwilioCredDoc(db.pool, box, "tcgNONUM", { sub_account_id: "SNONUM", agency_id: "A1", account_sid: AC, auth_token: TOKEN, default_country_code: "1" });
  await db.pool.query("INSERT INTO custom_values (id, sub_account_id, agency_id, name, key, value) VALUES ('cvb1', 'SB', 'A1', 'Promo', 'promo', 'SAVE20')");
  const acc = newAccountDoc(agencyKey("A1"), { agencyId: "A1" });
  await insertAccount(db.pool, { ...acc, status: "active", plan_id: "unlimited", current_period_end: Date.now() + 20 * 86400000 });
});
after(async () => {
  await app?.close();
  await db?.stop();
});

const call = (method, url, uid = "agencyOwner", body) => app.inject({ method, url, headers: auth(uid), ...(body !== undefined ? { payload: body } : {}) });
const ok = async (method, url, body, uid = "agencyOwner", code = 200) => {
  const r = await call(method, url, uid, body);
  assert.equal(r.statusCode, code, r.body);
  return r.json();
};
const contact = (account, body) => ok("POST", `/v1/accounts/${account}/contacts`, body, "agencyOwner", 201).then((r) => r.contact);
// A duplicate that already exists (Add Contact would return the existing contact: the duplicate rule, lib/contactMatch.js).
const dupContact = async (account, body) => contactDoc(await insertContact(db.pool, { accountId: account, agencyId: "A1", actorUid: "agencyOwner", input: parseContactInput(body) }));
const jobOf = (id) => db.pool.query("SELECT * FROM jobs WHERE id = $1", [id]).then((r) => r.rows[0]);
const rowsOf = (id) => db.pool.query("SELECT * FROM campaign_recipients WHERE campaign_id = $1 ORDER BY id", [id]).then((r) => r.rows);
const form = (p) => new URLSearchParams(p).toString();
const hook = (path, params) => app.inject({ method: "POST", url: path, payload: form(params), headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": twilioSignature(TOKEN, `${BASE}${path}`, params) } });
// opt_out_footer "off": these tests check the bodies as written (the footer has its own tests: sms-hygiene.test.js)
const bulk = (account, body, code = 201) => ok("POST", `/v1/accounts/${account}/messaging/bulk`, { consent: true, action_name: "Test action", channel: "sms", opt_out_footer: "off", ...body }, "agencyOwner", code);
const control = (account, id, op, code = 200, kind = "messaging") => ok("POST", `/v1/accounts/${account}/${kind}/bulk/${id}/control`, { op }, "agencyOwner", code);

/* ------------------------------------------------------------------------------------------------------------------ */

describe("a brand-new sub-account", () => {
  test("no Twilio anywhere: start, preview and test say exactly what is missing; nothing is created", async () => {
    const c = await contact("SNEW", { first_name: "New", phone: "+15550000101" });
    const r = await call("POST", "/v1/accounts/SNEW/messaging/bulk", "agencyOwner", { channel: "sms", action_name: "Hello", consent: true, contactIds: [c.id], message: "Hi" });
    assert.equal(r.statusCode, 412);
    assert.equal(r.json().error.message, NO_TWILIO);
    const p = await ok("POST", "/v1/accounts/SNEW/messaging/bulk/preview", { channel: "sms", contactIds: [c.id] });
    assert.equal(p.problem, NO_TWILIO);
    assert.equal(p.eligible, 1);
    const w = await call("POST", "/v1/accounts/SNEW/messaging/bulk", "agencyOwner", { channel: "whatsapp", action_name: "Hello", consent: true, contactIds: [c.id], message: "Hi" });
    assert.equal(w.statusCode, 412);
    assert.equal(w.json().error.message, NO_WHATSAPP);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM jobs WHERE sub_account_id = 'SNEW'")).rows[0].n, 0);
  });

  test("Twilio connected but no number assigned: 'No SMS number assigned ... Settings → Phone System'", async () => {
    const c = await contact("SNONUM", { first_name: "NoNum", phone: "+15550000102" });
    const r = await call("POST", "/v1/accounts/SNONUM/messaging/bulk", "agencyOwner", { channel: "sms", action_name: "Hello", consent: true, contactIds: [c.id], message: "Hi" });
    assert.equal(r.statusCode, 412);
    assert.equal(r.json().error.message, NO_SMS_NUMBER);
    assert.match(NO_SMS_NUMBER, /No SMS number assigned to this sub-account — add one in Settings → Phone System/);
  });

  test("with the agency's default Twilio number it sends with no extra setup (empty settings)", async () => {
    await repo.upsertTwilioCredDoc(db.pool, box, "agency_default:A1", { sub_account_id: "agency_default:A1", agency_id: "A1", account_sid: AC, auth_token: TOKEN, default_number: AGENCY_NUMBER, assigned_numbers: [AGENCY_NUMBER], default_country_code: "1" });
    const c = (await db.pool.query("SELECT id FROM contacts WHERE sub_account_id = 'SNEW'")).rows[0];
    const p = await ok("POST", "/v1/accounts/SNEW/messaging/bulk/preview", { channel: "sms", contactIds: [c.id] });
    assert.equal(p.problem, null);
    const r = await bulk("SNEW", { contactIds: [c.id], message: "Welcome {{contact.first_name}}" });
    await work();
    assert.equal((await jobOf(r.actionId)).status, "completed");
    const s = sendsTo("+15550000101").at(-1);
    assert.equal(s.body.From, AGENCY_NUMBER);
    assert.equal(s.body.Body, "Welcome New");
  });
});

describe("bulk SMS: select all N with a filter, skips, merge fields, MMS", () => {
  const people = {};
  before(async () => {
    const add = async (k, body) => { people[k] = await contact("SB", { tags: ["vip"], ...body }); };
    // "Select all" keeps the list's order (newest first): of two contacts with one number, the newer one gets it
    await add("dup", { first_name: "Dup", phone: "+1 (555) 123-0001" }); // Asha's number written differently, older
    people.asha = await dupContact("SB", { tags: ["vip"], first_name: "Asha", last_name: "Rao", phone: "+15551230001" }); // an existing duplicate
    await add("ben", { first_name: "Ben", phone: "+15551230002" });
    await add("dndSms", { first_name: "Dnd", phone: "+15551230003", dnd_settings: { sms: true } });
    await add("dndAll", { first_name: "Old", phone: "+15551230004", dnd: true });
    await add("stop", { first_name: "Stop", phone: "+15551230005" });
    await add("bad", { first_name: "Bad", phone: "12345" });
    await add("none", { first_name: "Nophone", email: "nophone@example.test" });
    await add("notVip", { first_name: "Other", phone: "+15551230009", tags: ["lead"] });
    // Stop replied STOP: recorded by the inbound webhook (messaging_opt_events)
    assert.equal((await hook("/webhooks/sms-inbound", { AccountSid: AC, From: "+15551230005", To: MAIN, Body: "STOP", MessageSid: `SM${hex(70001)}`, NumMedia: "0" })).statusCode, 200);
  });

  test("preview: the filtered list (tag vip) without loading it - counts and skip reasons", async () => {
    const p = await ok("POST", "/v1/accounts/SB/messaging/bulk/preview", { channel: "sms", spec: { tag: "vip" } });
    assert.equal(p.total, 8);
    assert.equal(p.eligible, 2);
    assert.deepEqual(p.skippedBy, { dnd_sms: 2, opted_out_sms: 1, invalid_phone: 1, no_phone: 1, duplicate_address: 1 });
    assert.equal(p.problem, null);
    // the dialog's "Select all N" count matches the Contacts list's own count for the same filter
    assert.equal((await ok("GET", "/v1/accounts/SB/contacts/count?tag=vip")).total, 8);
  });

  test("start with filters: rows for all 8 (6 skipped with reasons), job items for the 2, merge fields + custom values, MMS", async () => {
    const attachments = [{ path: "accounts/SB/conversations/bulk/pic.jpg", url: "https://firebasestorage.googleapis.com/v0/b/x/o/accounts%2FSB%2Fconversations%2Fbulk%2Fpic.jpg?alt=media", name: "pic.jpg", content_type: "image/jpeg", size: 1000 }];
    const r = await bulk("SB", { spec: { tag: "vip" }, message: "Hi {{contact.first_name}}, code {{custom_values.promo}}", from_number: SECOND, attachments });
    assert.equal(r.total, 8);
    assert.equal(r.eligible, 2);
    assert.equal(r.skipped, 6);
    const job = await jobOf(r.actionId);
    assert.equal(job.type, "send_sms");
    assert.equal(job.params.selection.kind, "filters");
    assert.equal(job.errors.length, 6);
    assert.ok(job.errors.some((e) => e.reason === "Replied STOP (SMS opt-out)"));
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM job_items WHERE job_id = $1", [r.actionId])).rows[0].n, 2);
    const rows = await rowsOf(r.actionId);
    assert.equal(rows.length, 8);
    assert.equal(rows.find((x) => x.contact_id === people.stop.id).error, "opted_out_sms");
    assert.equal(rows.find((x) => x.contact_id === people.dndAll.id).error, "dnd_sms");
    assert.ok(!rows.some((x) => x.contact_id === people.notVip.id));

    await work();
    const done = await jobOf(r.actionId);
    assert.equal(done.status, "completed");
    assert.deepEqual([done.stats.sent, done.stats.skipped, done.stats.failed, done.stats.processed], [2, 6, 0, 8]);
    const a = sendsTo("+15551230001").at(-1);
    assert.equal(a.body.Body, "Hi Asha, code SAVE20");
    assert.equal(a.body.From, SECOND);
    assert.deepEqual(a.media, [attachments[0].url]);
    assert.equal(sendsTo("+15551230005").length, 0, "the opted-out number got nothing");
    const act = (await db.pool.query("SELECT * FROM activities WHERE data->>'bulk_action_id' = $1 AND contact_id = $2", [r.actionId, people.asha.id])).rows[0];
    assert.equal(act.title, "MMS Sent to +15551230001");
    people.job = r.actionId;
    people.ashaSid = act.provider_sid;
    people.benSid = (await db.pool.query("SELECT provider_sid FROM activities WHERE data->>'bulk_action_id' = $1 AND contact_id = $2", [r.actionId, people.ben.id])).rows[0].provider_sid;
  });

  test("status callbacks -> recipient delivery status, job stats, replies; the Bulk Actions drawer reads them", async () => {
    assert.equal((await hook("/webhooks/sms-status", { AccountSid: AC, MessageSid: people.ashaSid, MessageStatus: "delivered" })).statusCode, 200);
    await hook("/webhooks/sms-status", { AccountSid: AC, MessageSid: people.ashaSid, MessageStatus: "delivered" }); // twice: counted once
    await hook("/webhooks/sms-status", { AccountSid: AC, MessageSid: people.benSid, MessageStatus: "undelivered", ErrorCode: "30005" });
    await hook("/webhooks/sms-inbound", { AccountSid: AC, From: "+15551230002", To: SECOND, Body: "Yes please", MessageSid: `SM${hex(70002)}`, NumMedia: "0" });
    const job = await jobOf(people.job);
    assert.deepEqual([job.stats.delivered, job.stats.undelivered, job.stats.replied], [1, 1, 1]);
    // the Bulk Actions tab: the job, its recipients with status / reason, filters and counts
    const listed = await ok("GET", "/v1/accounts/SB/jobs?limit=50");
    assert.ok((listed.jobs || listed.items || []).some((j) => j.id === people.job));
    const all = await ok("GET", `/v1/accounts/SB/messaging/bulk/${people.job}/recipients`);
    assert.equal(all.recipients.length, 8);
    assert.deepEqual([all.counts.sent, all.counts.skipped, all.counts.delivered, all.counts.failed, all.counts.replied], [2, 6, 1, 1, 1]);
    const failed = await ok("GET", `/v1/accounts/SB/messaging/bulk/${people.job}/recipients?status=failed`);
    assert.equal(failed.recipients[0].delivery_error_code, "30005");
    const skipped = await ok("GET", `/v1/accounts/SB/messaging/bulk/${people.job}/recipients?status=skipped`);
    assert.ok(skipped.recipients.some((x) => x.reason === "Invalid phone number"));
    assert.equal((await call("GET", `/v1/accounts/SB/messaging/bulk/${people.job}/recipients?status=nope`)).statusCode, 400);
  });

  test("Select All uses the contacts filter engine: the same spec gives the same people to /contacts/query and to a bulk send", async () => {
    // a GHL condition group (any of: first name is Asha, first name starts with "Be") - what the FilterDrawer builds
    const spec = { tag: "vip", conditions: { match: "any", groups: [{ match: "all", conditions: [{ field: "first_name", operator: "is", value: "Asha" }] }, { match: "all", conditions: [{ field: "first_name", operator: "starts_with", value: "Be" }] }] } };
    const q = await ok("POST", "/v1/accounts/SB/contacts/query", { action: "ids", spec });
    assert.deepEqual(new Set(q.ids), new Set([people.asha.id, people.ben.id]));
    const p = await ok("POST", "/v1/accounts/SB/messaging/bulk/preview", { channel: "sms", spec });
    assert.deepEqual([p.total, p.eligible], [2, 2]);
    // the query-string shape of the Contacts list works too
    const f = await ok("POST", "/v1/accounts/SB/messaging/bulk/preview", { channel: "sms", filters: { tag: "vip" } });
    assert.equal(f.total, 8);
  });

  test("MMS from Media Storage ({ media_id } from the media picker) goes out with this server's file link", async () => {
    await db.pool.query("INSERT INTO media_files (id, sub_account_id, name, storage_path, content_type, size) VALUES ('mfbulk1', 'SB', 'flyer.png', 'accounts/SB/media/flyer.png', 'image/png', 2048)");
    const r = await bulk("SB", { contactIds: [people.ben.id], message: "See the flyer", attachments: [{ media_id: "mfbulk1" }] });
    assert.deepEqual(r.skippedBy, {});
    await work();
    const s = sendsTo("+15551230002").at(-1);
    assert.equal(s.media.length, 1);
    assert.match(s.media[0], /\/v1\/files\/accounts\/SB\/media\/flyer\.png/);
    assert.equal((await call("POST", "/v1/accounts/SB/messaging/bulk", "agencyOwner", { channel: "sms", action_name: "x", consent: true, contactIds: [people.ben.id], message: "x", attachments: [{ media_id: "gone" }] })).statusCode, 400);
  });

  test("recipients page 500 at a time (after = the last id)", async () => {
    const ids = [];
    const values = [];
    for (let i = 0; i < 620; i++) { ids.push(`pg${String(i).padStart(4, "0")}`); values.push(`('pg${String(i).padStart(4, "0")}', 'SB', 'A1', 'P${i}', '+1555${String(4000000 + i)}')`); }
    await db.pool.query(`INSERT INTO contacts (id, sub_account_id, agency_id, first_name, phone) VALUES ${values.join(", ")}`);
    const r = await bulk("SB", { contactIds: ids, message: "hi", schedule: { mode: "scheduled", start_at: new Date(Date.now() + 86400000).toISOString() } });
    assert.equal(r.status, "scheduled");
    const p1 = await ok("GET", `/v1/accounts/SB/messaging/bulk/${r.actionId}/recipients`);
    assert.equal(p1.recipients.length, 500);
    assert.ok(p1.has_more);
    const p2 = await ok("GET", `/v1/accounts/SB/messaging/bulk/${r.actionId}/recipients?after=${p1.next}`);
    assert.equal(p2.recipients.length, 120);
    assert.equal(new Set([...p1.recipients, ...p2.recipients].map((x) => x.id)).size, 620);
    await control("SB", r.actionId, "cancel");
    assert.equal((await rowsOf(r.actionId)).filter((x) => x.status === "cancelled").length, 620);
  });

  test("test SMS: one text to the person's phone with merge fields for a chosen contact; nothing recorded", async () => {
    const before = sends().length;
    const t = await ok("POST", "/v1/accounts/SB/messaging/bulk/test", { channel: "sms", to: "+15559990000", message: "Hi {{contact.first_name}} {{custom_values.promo}}", contactId: people.asha.id });
    assert.equal(t.message, "Hi Asha SAVE20\n\nReply STOP to opt out.", "the test shows the opt-out footer a first-time recipient gets");
    assert.equal(sends().length, before + 1);
    assert.equal(sends().at(-1).body.To, "+15559990000");
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM activities WHERE to_number = '+15559990000'")).rows[0].n, 0);
    assert.equal((await call("POST", "/v1/accounts/SB/messaging/bulk/test", "agencyOwner", { to: "nope", message: "x" })).statusCode, 400);
  });
});

describe("provider errors, retries and throughput", () => {
  const p = {};
  before(async () => {
    p.ok = await contact("SB", { first_name: "Fine", phone: "+15552000001" });
    p.flaky = await contact("SB", { first_name: "Flaky", phone: "+15552000002" });
    p.badnum = await contact("SB", { first_name: "Badnum", phone: "+15552000003" });
    p.stopped = await contact("SB", { first_name: "Stopped", phone: "+15552000004" });
    p.down = await contact("SB", { first_name: "Down", phone: "+15552000005" });
    p.slow = await contact("SB", { first_name: "Slow", phone: "+15552000006" });
    twilio.answer.set("+15552000002", [[429, { code: 20429, message: "Too Many Requests" }], [201, {}]]);
    twilio.answer.set("+15552000003", [[400, { code: 21211, message: "The 'To' number is not a valid phone number." }]]);
    twilio.answer.set("+15552000004", [[400, { code: 21610, message: "Attempt to send to unsubscribed recipient" }]]);
    twilio.answer.set("+15552000005", [[503, { code: 20503, message: "Service unavailable" }]]);
    twilio.answer.set("+15552000006", ["timeout"]);
  });

  test("error kinds: 429 / 5xx transient, timeout uncertain, 21610 / 21211 permanent", () => {
    assert.equal(sendErrorKind({ details: { status: 429, code: 20429 } }), "transient");
    assert.equal(sendErrorKind({ details: { status: 503, code: 20503 } }), "transient");
    assert.equal(sendErrorKind({ details: { status: null, code: "ETIMEDOUT" } }), "uncertain");
    assert.equal(sendErrorKind({ details: { status: 400, code: 21211 } }), "permanent");
    assert.equal(sendErrorKind({ details: { code: 21610, opted_out: true } }), "permanent");
  });

  test("transient errors go back in line with backoff; permanent ones fail / skip once; a timeout is never repeated", async () => {
    const r = await bulk("SB", { contactIds: Object.values(p).map((c) => c.id), message: "Hello {{contact.first_name}}" });
    await work();
    let rows = await rowsOf(r.actionId);
    const by = (c) => rows.find((x) => x.contact_id === c.id);
    assert.equal(by(p.ok).status, "sent");
    assert.equal(by(p.flaky).status, "pending");
    assert.match(by(p.flaky).error, /Retrying \(attempt 1 of 3/);
    assert.equal(by(p.badnum).status, "failed");
    assert.equal(by(p.badnum).delivery_error_code, "21211");
    assert.equal(by(p.stopped).status, "skipped");
    assert.equal(by(p.stopped).error, "opted_out_sms");
    assert.equal(by(p.slow).status, "failed");
    assert.equal(by(p.slow).interrupted, true, "a timed-out send is never repeated");
    assert.equal((await jobOf(r.actionId)).status, "in_progress", "waiting for the retries");
    // 21610 recorded the opt-out: the next bulk skips the number up front
    const again = await ok("POST", "/v1/accounts/SB/messaging/bulk/preview", { channel: "sms", contactIds: [p.stopped.id] });
    assert.deepEqual(again.skippedBy, { opted_out_sms: 1 });

    await work({ advance: 2 * 60000 }); // flaky goes through; down fails again (2 of 3)
    await work({ advance: 5 * 60000 }); // down: 3rd failure -> failed for good
    rows = await rowsOf(r.actionId);
    assert.equal(by(p.flaky).status, "sent");
    assert.equal(by(p.down).status, "failed");
    assert.equal(by(p.down).attempts, 3);
    assert.equal(sendsTo("+15552000005").length, 3);
    assert.equal(sendsTo("+15552000003").length, 1, "a permanent error is not retried");
    assert.equal(sendsTo("+15552000006").length, 1);
    const job = await jobOf(r.actionId);
    assert.equal(job.status, "completed_with_errors");
    assert.deepEqual([job.stats.sent, job.stats.failed, job.stats.skipped], [2, 3, 1]);
    p.job = r.actionId;
  });

  test("retry failed: the failed ones go again (not the timed-out one), the job finishes again", async () => {
    twilio.answer.set("+15552000003", [[201, {}]]);
    twilio.answer.set("+15552000005", [[201, {}]]);
    const res = await control("SB", p.job, "retry_failed");
    assert.equal(res.job.status, "queued");
    await work();
    const rows = await rowsOf(p.job);
    const by = (c) => rows.find((x) => x.contact_id === c.id);
    assert.equal(by(p.badnum).status, "sent");
    assert.equal(by(p.down).status, "sent");
    assert.equal(by(p.slow).status, "failed");
    const job = await jobOf(p.job);
    assert.equal(job.status, "completed_with_errors");
    assert.deepEqual([job.stats.sent, job.stats.failed], [4, 1]);
    assert.equal(job.params.retries, 1);
    assert.equal((await call("POST", `/v1/accounts/SB/messaging/bulk/${p.job}/control`, "agencyOwner", { op: "retry_failed" })).statusCode, 409, "only the interrupted one is left");
  });

  test("throughput: a number at its per-minute limit makes the job wait, then it carries on", async () => {
    const c = await contact("SB", { first_name: "Paced", phone: "+15552000010" });
    const r = await bulk("SB", { contactIds: [c.id], message: "Paced", from_number: MAIN });
    clock += 3 * 60000;
    const window = new Date(Math.floor(clock / 60000) * 60000);
    await db.pool.query("INSERT INTO rate_limits (bucket, key, window_start, count) VALUES ('bulk_sms_number', $1, $2, $3)", [MAIN, window, NUMBER_PER_MINUTE]);
    await db.pool.query("UPDATE jobs SET run_after = now() WHERE id = $1", [r.actionId]);
    await runner().drain();
    let job = await jobOf(r.actionId);
    assert.equal(job.stats.sent, 0);
    assert.ok(new Date(job.run_after).getTime() > Date.now(), "deferred to the next minute");
    await work({ advance: 60000 });
    job = await jobOf(r.actionId);
    assert.equal(job.status, "completed");
    assert.equal(job.stats.sent, 1);
  });
});

describe("schedule, drip, windows and controls", () => {
  const ids = [];
  before(async () => {
    for (let i = 0; i < 5; i++) ids.push((await contact("SB", { first_name: `Drip${i}`, phone: `+1555300000${i}` })).id);
  });
  const localParts = (ms, tz) => Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short" }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));

  test("scheduled: the wall-clock time is read in the sub-account's time zone (Asia/Kolkata), not the server's", async () => {
    const day = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
    const r = await bulk("SB", { contactIds: [ids[0]], message: "Later", schedule: { mode: "scheduled", start_local: `${day}T09:30` } });
    assert.equal(r.status, "scheduled");
    assert.equal(r.timezone, "Asia/Kolkata");
    assert.equal(r.next_run_at, new Date(`${day}T04:00:00.000Z`).toISOString(), "09:30 IST = 04:00 UTC");
    await runner().drain();
    assert.equal((await jobOf(r.actionId)).stats.sent, 0, "not before its time");
    const paused = await control("SB", r.actionId, "pause");
    assert.equal(paused.job.status, "paused");
    assert.equal((await control("SB", r.actionId, "resume")).job.status, "queued");
    await control("SB", r.actionId, "cancel");
    assert.equal((await jobOf(r.actionId)).status, "cancelled");
  });

  test("Edit Schedule of a paused action: the waiting recipients are planned again in the account time zone", async () => {
    const day = new Date(Date.now() + 4 * 86400000).toISOString().slice(0, 10);
    const r = await bulk("SB", { contactIds: ids.slice(0, 3), message: "Re-plan", schedule: { mode: "drip", start_local: `${day}T09:00`, batch_size: 1, interval: { value: 1, unit: "days" } } });
    assert.equal(r.batches, 3);
    assert.equal((await call("POST", `/v1/accounts/SB/messaging/bulk/${r.actionId}/control`, "agencyOwner", { op: "update_schedule", schedule: { mode: "now" } })).statusCode, 409, "pause first");
    await control("SB", r.actionId, "pause");
    const day2 = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
    const res = await ok("POST", `/v1/accounts/SB/messaging/bulk/${r.actionId}/control`, { op: "update_schedule", schedule: { mode: "drip", start_local: `${day2}T18:00`, batch_size: 2, interval: { value: 2, unit: "hours" } } });
    assert.equal(res.job.status, "paused");
    const rows = (await rowsOf(r.actionId)).sort((a, b) => a.batch - b.batch);
    assert.deepEqual(rows.map((x) => x.batch), [1, 1, 2]);
    assert.equal(new Date(rows[0].send_after).toISOString(), new Date(`${day2}T12:30:00.000Z`).toISOString(), "18:00 IST");
    const b = await ok("GET", `/v1/accounts/SB/messaging/bulk/${r.actionId}/batches`);
    assert.deepEqual(b.batches.map((x) => [x.n, x.size]), [[1, 2], [2, 1]]);
    await control("SB", r.actionId, "cancel");
  });

  test("drip: batches of 2 every hour, only on chosen days and between chosen hours (account time zone)", async () => {
    // a window that is closed right now in IST: starts 6 h from now, 2 h long
    const nowIst = localParts(Date.now(), "Asia/Kolkata");
    // ...and never runs into midnight: from 22:00 the 2-hour window would be cut to 1 hour and the second batch
    // would rightly move to the next day (this failed when the suite ran at 16:00-17:59 IST)
    const h0 = Number(nowIst.hour);
    const startH = (h0 + 6) % 24 > 21 ? (h0 + 9) % 24 : (h0 + 6) % 24;
    const endH = Math.min(startH + 2, 24);
    const hh = (h) => `${String(h).padStart(2, "0")}:00`;
    const r = await bulk("SB", {
      contactIds: ids, message: "Drip {{contact.first_name}}",
      schedule: { mode: "drip", batch_size: 2, interval: { value: 1, unit: "hours" }, days: [0, 1, 2, 3, 4, 5, 6], window: { start: hh(startH), end: endH === 24 ? "24:00" : hh(endH) } },
    });
    assert.equal(r.batches, 3);
    assert.equal(r.status, "scheduled");
    const first = localParts(Date.parse(r.next_run_at), "Asia/Kolkata");
    assert.equal(Number(first.hour), startH, "the first batch waits for the window, in IST");
    const b = await ok("GET", `/v1/accounts/SB/messaging/bulk/${r.actionId}/batches`);
    assert.deepEqual(b.batches.map((x) => [x.n, x.size]), [[1, 2], [2, 2], [3, 1]]);
    assert.equal(Date.parse(b.batches[1].slot_at) - Date.parse(b.batches[0].slot_at), 3600000);
    // forced to run now, outside the window: the handler waits instead of sending
    await db.pool.query("UPDATE jobs SET status = 'queued', run_after = now() WHERE id = $1", [r.actionId]);
    clock = Date.now();
    await runner().drain();
    let job = await jobOf(r.actionId);
    assert.equal(job.stats.sent, 0);
    assert.ok(new Date(job.run_after).getTime() > Date.now() + 3600000);
    // inside the window (worker clock moved to the first slot): batch 1 only
    clock = Date.parse(r.next_run_at) + 60000;
    await db.pool.query("UPDATE jobs SET run_after = now() WHERE id = $1", [r.actionId]);
    await runner().drain();
    job = await jobOf(r.actionId);
    assert.equal(job.stats.sent, 2);
    // run next batch now, then cancel the rest
    await control("SB", r.actionId, "run_now");
    await db.pool.query("UPDATE jobs SET run_after = now() WHERE id = $1", [r.actionId]);
    clock += 60000;
    await runner().drain();
    assert.equal((await jobOf(r.actionId)).stats.sent, 4);
    const bb = await ok("GET", `/v1/accounts/SB/messaging/bulk/${r.actionId}/batches`);
    assert.deepEqual(bb.batches.map((x) => x.sent), [2, 2, 0]);
    await control("SB", r.actionId, "cancel");
    await runner().drain();
    assert.equal((await jobOf(r.actionId)).status, "cancelled");
    assert.equal((await rowsOf(r.actionId)).filter((x) => x.status === "cancelled").length, 1);
  });
});

describe("a large sub-account (170,000 contacts)", () => {
  test("Select all by filter: ids, preview and start are worked out in PostgreSQL; the worker sends in chunks", async () => {
    await repo.upsertTwilioCredDoc(db.pool, box, "tcgBIG", { sub_account_id: "SBIG", agency_id: "A1", account_sid: AC, auth_token: TOKEN, default_number: "+15557778888", assigned_numbers: ["+15557778888"], default_country_code: "1" });
    // 170,000 contacts: every 10th tagged "big", every 50th without a phone, every 97th with SMS DND
    await db.pool.query(
      `INSERT INTO contacts (id, sub_account_id, agency_id, first_name, phone, dnd_settings, tags, created_at)
       SELECT 'big' || g, 'SBIG', 'A1', 'Big' || g, CASE WHEN g % 50 = 0 THEN NULL ELSE '+1666' || lpad(g::text, 7, '0') END,
              CASE WHEN g % 97 = 0 THEN '{"sms": true}'::jsonb ELSE '{}'::jsonb END,
              CASE WHEN g % 10 = 0 THEN ARRAY['big'] ELSE ARRAY[]::text[] END,
              now() - g * interval '1 second'
         FROM generate_series(1, 170000) AS g`,
    );
    let t = Date.now();
    const ids = await ok("POST", "/v1/accounts/SBIG/contacts/query", { action: "ids", spec: {} });
    assert.equal(ids.ids.length, 170000);
    const idsMs = Date.now() - t;
    t = Date.now();
    const p = await ok("POST", "/v1/accounts/SBIG/messaging/bulk/preview", { channel: "sms", spec: {} });
    const n = async (where) => (await db.pool.query(`SELECT count(*)::int AS n FROM generate_series(1, 170000) g WHERE ${where}`)).rows[0].n;
    assert.deepEqual([p.total, p.skippedBy.no_phone, p.skippedBy.dnd_sms], [170000, 3400, await n("g % 97 = 0 AND g % 50 <> 0")]);
    const previewMs = Date.now() - t;
    t = Date.now();
    const r = await bulk("SBIG", { spec: { tag: "big" }, message: "Hi {{contact.first_name}}" });
    const startMs = Date.now() - t;
    assert.equal(r.total, 17000);
    assert.equal(r.eligible, 17000 - (await n("g % 10 = 0 AND (g % 50 = 0 OR g % 97 = 0)")));
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM job_items WHERE job_id = $1", [r.actionId])).rows[0].n, r.eligible);
    // one worker pass sends at most the per-minute budget, in chunks of 10, then waits (resumable from its cursor)
    await work();
    const job = await jobOf(r.actionId);
    assert.equal(job.stats.sent, 45);
    assert.equal(job.cursor, 44);
    assert.ok(new Date(job.run_after).getTime() > Date.now());
    console.log(`170k: ids ${idsMs} ms, preview ${previewMs} ms, start (17k recipients) ${startMs} ms`);
    await control("SBIG", r.actionId, "cancel");
  });
});

describe("bulk WhatsApp", () => {
  test("Twilio WhatsApp: text with merge fields to whatsapp:+..., WhatsApp DND skipped", async () => {
    const a = await contact("SB", { first_name: "Wa", phone: "+15554100001" });
    const d = await contact("SB", { first_name: "WaDnd", phone: "+15554100002", dnd_settings: { whatsapp: true } });
    const r = await bulk("SB", { channel: "whatsapp", contactIds: [a.id, d.id], message: "Hi {{contact.first_name}}" });
    assert.deepEqual(r.skippedBy, { dnd_whatsapp: 1 });
    await work();
    const s = sends().at(-1);
    assert.equal(s.body.To, "whatsapp:+15554100001");
    assert.equal(s.body.From, `whatsapp:${MAIN}`);
    assert.equal(s.body.Body, "Hi Wa");
    assert.equal((await jobOf(r.actionId)).status, "completed");
  });

  test("Meta WhatsApp Cloud: an approved template is required, variables filled per contact, delivery counted", async () => {
    const sign = (raw) => `sha256=${createHmac("sha256", APP_SECRET).update(raw).digest("hex")}`;
    const cb = (name, uid, payload) => app.inject({ method: "POST", url: `/v1/callables/${name}`, headers: { ...auth(uid), origin: BASE }, payload });
    assert.equal((await cb("metaSaveAppConfig", "platform", { app_id: "1234567", app_secret: APP_SECRET, verify_token: "verify-token-123", graph_version: "v21.0" })).statusCode, 200);
    const conn = await cb("whatsapp", "agencyOwner", { op: "connect_manual", accountId: "SW", phone_number_id: "5550001", waba_id: "9990001", access_token: `EAAG${"y".repeat(60)}` });
    assert.equal(conn.statusCode, 200, conn.body);
    const k = await contact("SW", { first_name: "Kiran", phone: "+919876500001" });
    const free = await call("POST", "/v1/accounts/SW/messaging/bulk", "agencyOwner", { channel: "whatsapp", action_name: "WA", consent: true, contactIds: [k.id], message: "free text" });
    assert.equal(free.statusCode, 400);
    assert.match(free.json().error.message, /approved WhatsApp template/);
    const r = await bulk("SW", { channel: "whatsapp", contactIds: [k.id], wa_template: { template_id: "T1", values: { "body.1": "{{contact.first_name}}" } } });
    await work();
    const job = await jobOf(r.actionId);
    assert.equal(job.status, "completed", JSON.stringify(job.errors));
    const sent = graph.filter((g) => g.method === "POST" && /5550001\/messages$/.test(g.path)).at(-1);
    assert.equal(sent.body.type, "template");
    assert.equal(sent.body.template.components[0].parameters[0].text, "Kiran");
    const wamid = `wamid.BULK${waSent}`;
    const status = { object: "whatsapp_business_account", entry: [{ id: "9990001", changes: [{ field: "messages", value: { metadata: { phone_number_id: "5550001" }, statuses: [{ id: wamid, status: "delivered", timestamp: String(Math.floor(Date.now() / 1000)), recipient_id: "919876500001" }] } }] }] };
    const raw = JSON.stringify(status);
    assert.equal((await app.inject({ method: "POST", url: "/hooks/whatsapp", headers: { "content-type": "application/json", "x-hub-signature-256": sign(raw) }, payload: raw })).statusCode, 200);
    assert.equal((await jobOf(r.actionId)).stats.delivered, 1);
    assert.equal((await rowsOf(r.actionId))[0].delivery_status, "delivered");
  });
});

describe("bulk email", () => {
  const people = {};
  before(async () => {
    people.dup = await contact("SB", { first_name: "Dup", email: "Ana@Example.test", tags: ["news"] }); // older than Ana
    people.ana = await dupContact("SB", { first_name: "Ana", email: "ana@example.test", tags: ["news"] });
    people.bo = await contact("SB", { first_name: "Bo", email: "BO@example.test", tags: ["news"] });
    people.dnd = await contact("SB", { first_name: "Quiet", email: "quiet@example.test", tags: ["news"], dnd_settings: { email: true } });
    people.bad = await contact("SB", { first_name: "Bad", email: "not-an-email", tags: ["news"] });
    people.sup = await contact("SB", { first_name: "Sup", email: "sup@example.test", tags: ["news"] });
    await db.pool.query("INSERT INTO email_suppressions (sub_account_id, email_key, reason, source) VALUES ('SB', 'sup@example.test', 'hard_bounce', 'ses')");
  });

  test("select all (tag news) -> preview, start, the dispatcher sends with merge fields; opens, clicks, bounces, unsubscribes counted", async () => {
    const p = await ok("POST", "/v1/accounts/SB/email/bulk/preview", { spec: { tag: "news" } });
    assert.deepEqual([p.total, p.eligible], [6, 2]);
    assert.deepEqual(p.skippedBy, { unsubscribed_or_dnd_email: 1, no_valid_email: 1, duplicate_address: 1, suppressed: 1 });
    const t = await ok("POST", "/v1/accounts/SB/email/bulk/test", { subject: "Hi {{contact.first_name}}", body: "<p>Code {{custom_values.promo}} <a href=\"https://shop.test/x\">shop</a></p>" });
    assert.match(t.to || t.email || JSON.stringify(t), /agencyowner@example.test/i);
    const r = await ok("POST", "/v1/accounts/SB/email/bulk", { action_name: "News", consent: true, spec: { tag: "news" }, subject: "Hi {{contact.first_name}}", body: "<p>Code {{custom_values.promo}} <a href=\"https://shop.test/x\">shop</a></p>" }, "agencyOwner", 201);
    assert.equal(r.eligible, 2);
    const before = fake.sent.length;
    await drainEmail();
    assert.equal(fake.sent.length, before + 2);
    const ana = fake.sent.find((m) => m.to === "ana@example.test" && m.subject === "Hi Ana");
    assert.ok(ana);
    assert.match(ana.html, /Code SAVE20/);
    let job = await jobOf(r.actionId);
    assert.equal(job.status, "completed");
    assert.deepEqual([job.stats.sent, job.stats.skipped], [2, 4]);

    const rows = await rowsOf(r.actionId);
    const a = rows.find((x) => x.contact_id === people.ana.id);
    const b = rows.find((x) => x.contact_id === people.bo.id);
    const browser = { "user-agent": "Mozilla/5.0 (Windows NT 10.0) Chrome" };
    await app.inject({ method: "GET", url: `/t/o/${a.id}.gif`, headers: browser });
    const clk = await app.inject({ method: "GET", url: `/t/c/${a.id}/0`, headers: browser });
    assert.equal(clk.headers.location, "https://shop.test/x");
    await app.inject({ method: "POST", url: `/unsubscribe/${b.unsub_token}`, payload: "List-Unsubscribe=One-Click", headers: { "content-type": "application/x-www-form-urlencoded" } });
    const bounce = { eventType: "Bounce", mail: { messageId: a.provider_message_id, timestamp: new Date().toISOString(), sendingAccountId: "123456789012", tags: { recipient_id: [a.id], sub_account_id: ["SB"], campaign_id: [r.actionId] } }, bounce: { bounceType: "Permanent", bounceSubType: "General", bouncedRecipients: [{ emailAddress: "ana@example.test", diagnosticCode: "550 gone" }] } };
    const sns = await app.inject({ method: "POST", url: "/hooks/ses-events", payload: JSON.stringify(snsMessage(bounce)), headers: { "content-type": "text/plain; charset=UTF-8" } });
    assert.equal(sns.statusCode, 200, sns.body);
    job = await jobOf(r.actionId);
    assert.deepEqual([job.stats.opened, job.stats.clicked, job.stats.unsubscribed, job.stats.bounced, job.stats.hard_bounced], [1, 1, 1, 1, 1]);
    const list = await ok("GET", `/v1/accounts/SB/email/bulk/${r.actionId}/recipients`);
    const ra = list.recipients.find((x) => x.contact_id === people.ana.id);
    assert.deepEqual([ra.opened, ra.clicked, ra.bounced], [true, true, true]);
    assert.equal(list.recipients.find((x) => x.contact_id === people.bo.id).unsubscribed, true);
    assert.equal(list.counts.skipped, 4);
  });

  test("retry failed email; drip in the account time zone; pause / resume / cancel", async () => {
    const c = await contact("SB", { first_name: "Fail", email: "fail@example.test" });
    const r = await ok("POST", "/v1/accounts/SB/email/bulk", { action_name: "Retry", consent: true, contactIds: [c.id], subject: "S", body: "B" }, "agencyOwner", 201);
    await db.pool.query("UPDATE campaign_recipients SET status = 'failed', error = 'SES rejected it' WHERE campaign_id = $1", [r.actionId]);
    await db.pool.query("UPDATE jobs SET status = 'failed', stats = stats || '{\"failed\": 1, \"processed\": 1}'::jsonb, completed_at = now() WHERE id = $1", [r.actionId]);
    const res = await control("SB", r.actionId, "retry_failed", 200, "email");
    assert.equal(res.job.status, "in_progress");
    const before = fake.sent.length;
    await drainEmail();
    assert.equal(fake.sent.length, before + 1);
    const job = await jobOf(r.actionId);
    assert.equal(job.status, "completed");
    assert.deepEqual([job.stats.sent, job.stats.failed], [1, 0]);

    const ids = [];
    for (let i = 0; i < 3; i++) ids.push((await contact("SB", { first_name: `E${i}`, email: `edrip${i}@example.test` })).id);
    const day = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
    const d = await ok("POST", "/v1/accounts/SB/email/bulk", { action_name: "Drip", consent: true, contactIds: ids, subject: "S", body: "B", schedule: { mode: "drip", start_local: `${day}T10:00`, batch_size: 2, interval: { value: 1, unit: "days" } } }, "agencyOwner", 201);
    assert.equal(d.status, "scheduled");
    assert.equal(d.batches, 2);
    assert.equal(d.next_run_at, new Date(`${day}T04:30:00.000Z`).toISOString(), "10:00 IST");
    assert.equal((await control("SB", d.actionId, "pause", 200, "email")).job.status, "paused");
    assert.equal((await control("SB", d.actionId, "resume", 200, "email")).job.status, "scheduled");
    assert.equal((await control("SB", d.actionId, "cancel", 200, "email")).job.status, "cancelled");
  });

  test("a staff member without bulk permission is refused; an empty selection and a filter that matches nobody are 400", async () => {
    assert.equal((await call("POST", "/v1/accounts/S1/email/bulk", "staffNoBulk", { action_name: "x", consent: true, contactIds: ["a"], subject: "s", body: "b" })).statusCode, 403);
    assert.equal((await call("POST", "/v1/accounts/SB/email/bulk", "agencyOwner", { action_name: "x", consent: true, contactIds: [], subject: "s", body: "b" })).statusCode, 400);
    assert.equal((await call("POST", "/v1/accounts/SB/messaging/bulk", "agencyOwner", { channel: "sms", action_name: "x", consent: true, filters: { tag: "nobody-has-this" }, message: "m" })).statusCode, 400);
  });
});
