/**
 * Messaging parity on a real PostgreSQL (docs/vps/MESSAGING_GAPS.md): call recordings page, MSG91 / India DLT,
 * bulk SMS / WhatsApp through the job runner with delivery / reply counters, merge tags (custom values, custom fields,
 * trigger links) and the trigger-link click, per-sub-account email sender identities, hourly inbound recovery,
 * "Message Sent" audit entries and premium workflow action metering. Twilio, MSG91 and Amazon SES are fakes.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth, USERS, SUBS } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { createSecretBox } from "../src/lib/secretBox.js";
import { createConversationsContext } from "../src/conversations/context.js";
import { createJobRunner } from "../src/jobs/runner.js";
import { messagingJobHandlers } from "../src/conversations/messagingRegister.js";
import { twilioSignature } from "../src/conversations/twilio.js";
import * as repo from "../src/conversations/repo.js";
import { runRetentionSweep, validateRecordingSettingsInput } from "../src/recordings/index.js";
import { runCheck, recoveryPeriod } from "../src/conversations/inboundHealth.js";
import { createEmailService } from "../src/email/service.js";
import { createFakeTransport } from "../src/email/transport.js";
import { dnsRecords, domainOf } from "../src/email/identities.js";
import { meterPremiumAction } from "../src/billing/metering.js";
import { insertAccount, newAccountDoc, agencyKey } from "../src/billing/accounts.js";
import { BillingError } from "../src/billing/core.js";
import { loadAccountMergeData, render } from "../src/lib/mergeData.js";
import { insertContact } from "../src/repo/contacts.js";
import { contactDoc, parseContactInput } from "../src/lib/contactModel.js";

process.env.PUBLIC_API_URL = "https://crm.test/api";
const KEY = "33".repeat(32);
const BASE = "https://crm.test";
const hex = (n, len = 32) => n.toString(16).padStart(len, "0");
const AC = `AC${hex(7)}`;
const TOKEN = "gaps-auth-token";
const S1_MAIN = "+15550001111";
const IN_NUM = "+919800000001";
const box = createSecretBox(KEY);

Object.assign(USERS, {
  recStaff: { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], permissions: { calling: { recordings: true } } },
});
Object.assign(SUBS, { S4: { id: "S4", agency_id: "A1" } });

const twilio = { calls: [], n: 0, numbers: [], messages: [], recordings: {} };
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
async function twilioFetch(url, opts = {}) {
  const body = opts.body ? Object.fromEntries(new URLSearchParams(opts.body)) : null;
  twilio.calls.push({ url, method: opts.method, body });
  if (url.endsWith("/Messages.json") && opts.method === "POST") return json(201, { sid: `SM${hex(++twilio.n)}`, status: "queued" });
  if (/\/Messages\.json\?/.test(url)) {
    const q = new URL(url).searchParams;
    const list = twilio.messages.filter((m) => (!q.get("To") || m.to === q.get("To")) && (!q.get("From") || m.from === q.get("From")));
    return json(200, { messages: list, next_page_uri: null });
  }
  if (/\/Media\.json/.test(url)) return json(200, { media_list: [] });
  if (/IncomingPhoneNumbers\.json/.test(url)) return json(200, { incoming_phone_numbers: twilio.numbers });
  const rec = /\/Recordings\/(RE\w+)\.json$/.exec(url);
  if (rec && opts.method === "DELETE") return twilio.recordings[rec[1]] === "gone" ? json(404, { code: 20404, message: "not found" }) : new Response(null, { status: 204 });
  if (rec) return json(200, { sid: rec[1], status: twilio.recordings[rec[1]] || "completed", duration: "12" });
  if (/\/Recordings\/RE\w+\.mp3$/.test(url)) return new Response(Buffer.from("ID3-audio"), { status: 200, headers: { "content-type": "audio/mpeg" } });
  return json(404, { message: "not faked" });
}

const msg91 = { calls: [], n: 0 };
async function msg91Fetch(url, opts = {}) {
  msg91.calls.push({ url, method: opts.method, body: opts.body ? JSON.parse(opts.body) : null, authkey: opts.headers?.authkey });
  if (url.endsWith("/flow")) return json(200, { type: "success", message: `req${++msg91.n}abc` });
  if (url.endsWith("/flows")) return json(200, { data: [{ flow_id: "msgtpl00001", flow_name: "OTP" }] });
  return json(404, {});
}

const ses = { identities: {} };
const sesIdentityClient = {
  region: "ap-southeast-2",
  async createIdentity(d) { ses.identities[d] ||= { verified: false, dkim_status: "PENDING", dkim_tokens: ["tok1", "tok2", "tok3"] }; return ses.identities[d]; },
  async getIdentity(d) { return ses.identities[d] || null; },
};
const txt = {};
const dnsTxtResolver = async (name) => (txt[name] ? [[txt[name]]] : []);

let clock = Date.parse("2026-11-20T06:30:00Z"); // 12:00 IST
let db;
let app;
let cx;
const config = {
  logger: false, streamSecret: "s", corsOrigins: [], credentialsKey: KEY, publicBaseUrl: BASE, publicApiUrl: "https://crm.test/api",
  twilioFetch, msg91Fetch, sesIdentityClient, dnsTxtResolver, emailTransport: createFakeTransport(), now: () => new Date(clock),
};

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
  await app.ready();
  cx = createConversationsContext({ pool: db.pool, config });
  await repo.upsertTwilioCredDoc(db.pool, box, "tcg1", { sub_account_id: "S1", agency_id: "A1", account_sid: AC, auth_token: TOKEN, default_number: S1_MAIN, assigned_numbers: [S1_MAIN], whatsapp_number: S1_MAIN, default_country_code: "1" });
  await repo.upsertTwilioCredDoc(db.pool, box, "tcg4", { sub_account_id: "S4", agency_id: "A1", account_sid: AC, auth_token: TOKEN, default_number: IN_NUM, assigned_numbers: [IN_NUM], default_country_code: "91" });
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
const makeContact = (body, account = "S1") => ok("POST", `/v1/accounts/${account}/contacts`, body, "agencyOwner", 201).then((r) => r.contact);
const form = (p) => new URLSearchParams(p).toString();
const hook = (path, params) => app.inject({ method: "POST", url: path, payload: form(params), headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": twilioSignature(TOKEN, `${BASE}${path}`, params) } });
const lastTwilioSend = () => [...twilio.calls].reverse().find((c) => c.url.endsWith("/Messages.json") && c.method === "POST");
const audit = (action) => db.pool.query("SELECT * FROM audit_entries WHERE action = $1 ORDER BY created_at DESC", [action]).then((r) => r.rows);
let reN = 100;
const reSid = () => `RE${hex(++reN)}`;

/* ---------------------------------------------------------------------------------------------------------------- */

describe("call recordings page", () => {
  const sids = [];
  before(async () => {
    const c = await makeContact({ first_name: "Rita", phone: "+15557770001" });
    for (let i = 0; i < 4; i += 1) {
      const sid = reSid();
      sids.push(sid);
      await repo.upsertRecording(db.pool, sid, { accountId: "S1", callSid: `CA${hex(500 + i)}`, kind: i === 3 ? "voicemail" : "call", status: "completed", direction: i % 2 ? "outbound" : "inbound",
        fromNumber: i === 0 ? "+15557770001" : "+15550009999", toNumber: S1_MAIN, durationSeconds: 10 * (i + 1), twilioAccountSid: AC, startedAt: new Date(Date.now() - (i + 1) * 86400000).toISOString() });
    }
    await db.pool.query("UPDATE call_recordings SET contact_id = $1 WHERE recording_sid = $2", [c.id, sids[0]]);
  });

  test("list newest first with filters, cursor paging, stats; staff need the recordings permission", async () => {
    const all = await ok("GET", "/v1/accounts/S1/recordings?limit=2");
    assert.equal(all.recordings.length, 2);
    assert.equal(all.recordings[0].recording_sid, sids[0]);
    const next = await ok("GET", `/v1/accounts/S1/recordings?limit=2&cursor=${all.nextCursor}`);
    assert.deepEqual(next.recordings.map((r) => r.recording_sid), [sids[2], sids[3]]);
    assert.equal((await ok("GET", "/v1/accounts/S1/recordings?kind=voicemail")).recordings.length, 1);
    assert.equal((await ok("GET", "/v1/accounts/S1/recordings?direction=outbound")).recordings.length, 1); // the voicemail is inbound
    assert.deepEqual((await ok("GET", "/v1/accounts/S1/recordings?phone=(555)%20777-0001")).recordings.map((r) => r.recording_sid), [sids[0]]);
    const st = await ok("GET", "/v1/accounts/S1/recordings/stats");
    assert.deepEqual(st, { total: 4, seconds: 100, average: 25, voicemails: 1 });
    assert.equal((await call("GET", "/v1/accounts/S1/recordings", "staff")).statusCode, 403);
    assert.equal((await call("GET", "/v1/accounts/S1/recordings", "recStaff")).statusCode, 200);
  });

  test("signed audio link plays once signed, is audited once per day, and refuses a tampered link", async () => {
    const r = await ok("GET", `/v1/accounts/S1/recordings/${sids[0]}/link`, undefined, "recStaff");
    const audio = await app.inject({ method: "GET", url: r.url });
    assert.equal(audio.statusCode, 200);
    assert.equal(audio.body, "ID3-audio");
    await ok("GET", `/v1/accounts/S1/recordings/${sids[0]}/link`, undefined, "recStaff");
    assert.equal((await audit("subaccount.recording_played")).length, 1);
    assert.equal((await app.inject({ method: "GET", url: r.url.replace(/s=[^&]+/, "s=AAAA") })).statusCode, 403);
    assert.equal((await app.inject({ method: "GET", url: r.url.replace(/a=S1/, "a=S2") })).statusCode, 403);
  });

  test("settings: validated, saved on the sub-account, audited only when changed; admins only", () => {
    assert.throws(() => validateRecordingSettingsInput({ mode: "x", notice: true }));
    assert.throws(() => validateRecordingSettingsInput({ mode: "all", notice: true, retentionDays: 45 }));
  });
  test("settings save", async () => {
    const body = { accountId: "S1", settings: { mode: "all", notice: true, noticeText: "Recorded.", retentionDays: 30 } };
    assert.equal((await call("POST", "/v1/callables/saveRecordingSettings", "staff", body)).statusCode, 403);
    const r = await ok("POST", "/v1/callables/saveRecordingSettings", body);
    assert.equal(r.changed.length, 4);
    assert.equal((await ok("POST", "/v1/callables/saveRecordingSettings", body)).changed.length, 0);
    const { rows } = await db.pool.query("SELECT settings FROM sub_accounts WHERE id = 'S1'");
    assert.equal(rows[0].settings.call_recording_retention_days, 30);
    assert.equal((await audit("subaccount.recording_settings_changed")).length, 1);
  });

  test("legal hold blocks delete; delete removes at Twilio first, then the row, and relinks the call", async () => {
    await ok("POST", "/v1/callables/setRecordingLegalHold", { accountId: "S1", recordingSid: sids[1], hold: true, reason: "Dispute 42" });
    const held = await call("POST", "/v1/callables/deleteCallRecording", "agencyOwner", { accountId: "S1", recordingSid: sids[1] });
    assert.equal(held.statusCode, 412);
    assert.match(held.json().error.message, /legal hold/);
    const r = await ok("POST", "/v1/callables/deleteCallRecording", { accountId: "S1", recordingSids: [sids[1], sids[2]] });
    assert.equal(r.success, false);
    assert.deepEqual(r.deletedSids, [sids[2]]);
    assert.deepEqual(r.held, [sids[1]]);
    assert.ok(twilio.calls.some((c) => c.method === "DELETE" && c.url.includes(sids[2])));
    assert.ok(!twilio.calls.some((c) => c.method === "DELETE" && c.url.includes(sids[1])));
    assert.equal((await db.pool.query("SELECT 1 FROM call_recordings WHERE recording_sid = $1", [sids[2]])).rowCount, 0);
    assert.equal((await call("POST", "/v1/callables/deleteCallRecording", "agencyOwner", { accountId: "S2", recordingSid: sids[0] })).statusCode, 403);
    assert.equal((await audit("subaccount.recording_deleted")).length, 1);
    assert.equal((await audit("subaccount.recording_legal_hold_set")).length, 1);
    const rel = await ok("POST", "/v1/callables/setRecordingLegalHold", { accountId: "S1", recordingSid: sids[1], hold: false });
    assert.equal(rel.changed, true);
  });

  test("retention sweep deletes old recordings (not held / pending) and the stuck reconcile settles pending ones", async () => {
    const old = reSid();
    const stuck = reSid();
    const heldOld = reSid();
    await repo.upsertRecording(db.pool, old, { accountId: "S1", status: "completed", twilioAccountSid: AC, startedAt: new Date(Date.now() - 60 * 86400000).toISOString() });
    await repo.upsertRecording(db.pool, heldOld, { accountId: "S1", status: "completed", twilioAccountSid: AC, startedAt: new Date(Date.now() - 60 * 86400000).toISOString() });
    await db.pool.query("UPDATE call_recordings SET legal_hold = true WHERE recording_sid = $1", [heldOld]);
    await repo.upsertRecording(db.pool, stuck, { accountId: "S1", status: "processing", twilioAccountSid: AC });
    await db.pool.query("UPDATE call_recordings SET updated_at = now() - interval '2 days' WHERE recording_sid = $1", [stuck]);
    twilio.recordings[stuck] = "absent";
    const r = await runRetentionSweep(cx);
    assert.equal(r.stuck.absent, 1);
    assert.equal(r.deleted, 1);
    assert.equal(r.held, 1);
    assert.equal((await db.pool.query("SELECT 1 FROM call_recordings WHERE recording_sid = $1", [old])).rowCount, 0);
    assert.equal((await db.pool.query("SELECT status FROM call_recordings WHERE recording_sid = $1", [stuck])).rows[0].status, "absent");
    assert.equal((await audit("subaccount.recordings_retention_purged")).length, 1);
  });
});

/* ---------------------------------------------------------------------------------------------------------------- */

describe("MSG91 / India DLT", () => {
  let contact;
  before(async () => {
    contact = await makeContact({ first_name: "Asha", phone: "+919811112222" }, "S4");
  });

  test("settings: save provider (key sealed, masked), registry, templates; status shows the webhook URL to admins", async () => {
    const st = await ok("POST", "/v1/callables/smsSettings", { accountId: "S4", action: "save_provider", provider: "msg91", auth_key: "abcdef1234567890" });
    assert.equal(st.provider, "msg91");
    assert.equal(st.msg91.key_masked, "abcd••••7890");
    assert.match(st.webhook_url, /^https:\/\/crm\.test\/api\/v1\/hooks\/msg91\?account=S4&token=[0-9a-f]{48}$/);
    const raw = (await db.pool.query("SELECT msg91_auth_key_enc FROM sms_provider_configs WHERE sub_account_id = 'S4'")).rows[0].msg91_auth_key_enc;
    assert.ok(raw.startsWith("v1.") && !raw.includes("abcdef"));
    await ok("POST", "/v1/callables/smsSettings", { accountId: "S4", action: "save_registry", entity_id: "1201160000000000001", headers: "ACMEIN" });
    await ok("POST", "/v1/callables/smsSettings", { accountId: "S4", action: "save_template", template: { name: "OTP", template_id: "1207160000000000001", category: "transactional", content: "Your code is {#var#}. Acme", headers: ["ACMEIN"], msg91_template_id: "msgtpl00001", msg91_vars: ["otp"], active: true } });
    await ok("POST", "/v1/callables/smsSettings", { accountId: "S4", action: "save_template", template: { name: "Promo", template_id: "1207160000000000002", category: "promotional", content: "Sale today {#var#} off. Acme", headers: ["ACMEIN"], msg91_template_id: "msgtpl00002", active: true } });
    const staffView = await call("POST", "/v1/callables/smsSettings", "staff", { accountId: "S4", action: "save_registry", entity_id: "1" });
    assert.equal(staffView.statusCode, 403);
    const test1 = await ok("POST", "/v1/callables/smsSettings", { accountId: "S4", action: "test_connection" });
    assert.equal(test1.ok, true);
    assert.equal(test1.missing.length, 1); // the promo template points to an MSG91 id the account does not have
  });

  test("a text matching a DLT template goes through MSG91 (never Twilio); a non-matching text is refused", async () => {
    const before = twilio.calls.length;
    const r = await ok("POST", "/v1/accounts/S4/messages/sms", { to: "+919811112222", contactId: contact.id, message: "Your code is 4821. Acme" });
    assert.equal(r.sid, "req1abc");
    const sent = msg91.calls.find((c) => c.url.endsWith("/flow"));
    assert.deepEqual(sent.body, { template_id: "msgtpl00001", short_url: "0", recipients: [{ mobiles: "919811112222", otp: "4821" }] });
    assert.equal(twilio.calls.length, before);
    const act = (await db.pool.query("SELECT * FROM activities WHERE provider_sid = 'req1abc'")).rows[0];
    assert.equal(act.data.provider, "msg91");
    assert.equal(act.data.dlt_template_id, "1207160000000000001");
    const no = await call("POST", "/v1/accounts/S4/messages/sms", "agencyOwner", { to: "+919811112222", message: "hello there" });
    assert.equal(no.statusCode, 412);
    assert.match(no.json().error.message, /^Not sent:/);
  });

  test("delivery reports: token checked, status only forward, refund path; bad token 403", async () => {
    const st = await ok("POST", "/v1/callables/smsSettings", { accountId: "S4", action: "status" });
    const url = st.webhook_url.replace("https://crm.test/api", "");
    assert.equal((await app.inject({ method: "POST", url: url.replace(/token=\w+/, "token=nope"), payload: {} })).statusCode, 403);
    const res = await app.inject({ method: "POST", url, payload: { requestId: "req1abc", telNum: "919811112222", status: "1" } });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().updated, 1);
    assert.equal((await db.pool.query("SELECT status FROM activities WHERE provider_sid = 'req1abc'")).rows[0].status, "delivered");
    const again = await app.inject({ method: "POST", url, payload: { requestId: "req1abc", status: "2" } });
    assert.equal(again.json().updated, 0, "a final status never moves");
  });

  test("promotional text outside 10:00-21:00 IST waits in the queue and the drain sends it when the window opens", async () => {
    clock = Date.parse("2026-11-20T16:00:00Z"); // 21:30 IST
    const r = await ok("POST", "/v1/accounts/S4/messages/sms", { to: "+919811112222", contactId: contact.id, message: "Sale today 20% off. Acme" });
    assert.equal(r.queued, true);
    assert.match(r.sid, /^dltq_/);
    const placeholder = r.sid;
    assert.equal((await db.pool.query("SELECT status FROM activities WHERE provider_sid = $1", [placeholder])).rows[0].status, "queued");
    await db.pool.query("UPDATE sms_queue SET send_after = now() - interval '1 minute'");
    clock = Date.parse("2026-11-21T05:00:00Z"); // 10:30 IST
    const d = await cx.smsProvider.drainQueue();
    assert.equal(d.sent, 1);
    const act = (await db.pool.query("SELECT * FROM activities WHERE data->>'dlt_template_id' = '1207160000000000002'")).rows[0];
    assert.equal(act.status, "sent");
    assert.match(act.provider_sid, /^req\d+abc$/);
    clock = Date.parse("2026-11-20T06:30:00Z");
  });
});

/* ---------------------------------------------------------------------------------------------------------------- */

describe("bulk SMS / WhatsApp through the job runner", () => {
  const runner = () => createJobRunner({ pool: db.pool, handlers: messagingJobHandlers(cx, { now: () => Date.now() }) });
  let contacts;
  before(async () => {
    contacts = [
      await makeContact({ first_name: "B1", phone: "+15551110001" }),
      await makeContact({ first_name: "B2", phone: "+15551110002" }),
      contactDoc(await insertContact(db.pool, { accountId: "S1", agencyId: "A1", actorUid: "agencyOwner", input: parseContactInput({ first_name: "B3", phone: "+15551110001" }) })), // same number as B1 (an existing duplicate)
      await makeContact({ first_name: "B4" }),
    ];
  });

  test("start: consent, eligibility (duplicates, no phone) and the job record", async () => {
    const base = { channel: "sms", action_name: "Promo", contactIds: contacts.map((c) => c.id), message: "Hi {{contact.first_name}}" };
    assert.equal((await call("POST", "/v1/accounts/S1/messaging/bulk", "agencyOwner", { ...base, consent: false })).statusCode, 412);
    assert.equal((await call("POST", "/v1/accounts/S1/messaging/bulk", "staffNoBulk", { ...base, consent: true })).statusCode, 403);
    const r = await ok("POST", "/v1/accounts/S1/messaging/bulk", { ...base, consent: true }, "agencyOwner", 201);
    assert.equal(r.eligible, 2);
    assert.deepEqual(r.skippedBy, { duplicate_address: 1, no_phone: 1 });
    await runner().drain();
    const job = (await db.pool.query("SELECT * FROM jobs WHERE id = $1", [r.actionId])).rows[0];
    assert.equal(job.status, "completed");
    assert.equal(job.stats.sent, 2);
    assert.equal(job.stats.skipped, 2);
    assert.equal(lastTwilioSend().body.Body, "Hi B2\n\nReply STOP to opt out.", "first text to the number: the default opt-out footer");
    const acts = (await db.pool.query("SELECT * FROM activities WHERE data->>'bulk_action_id' = $1", [r.actionId])).rows;
    assert.equal(acts.length, 2);
    assert.ok(acts.every((a) => a.data.automated === true && a.data.bulk_recipient_id));

    // delivery (once) and a reply within 7 days
    const sid = acts.find((a) => a.contact_id === contacts[0].id).provider_sid;
    for (let i = 0; i < 2; i += 1) assert.equal((await hook("/webhooks/sms-status", { AccountSid: AC, MessageSid: sid, MessageStatus: "delivered" })).statusCode, 200);
    await hook("/webhooks/sms-inbound", { AccountSid: AC, From: "+15551110001", To: S1_MAIN, Body: "Interested!", MessageSid: `SM${hex(9001)}`, NumMedia: "0" });
    await hook("/webhooks/sms-inbound", { AccountSid: AC, From: "+15551110001", To: S1_MAIN, Body: "again", MessageSid: `SM${hex(9002)}`, NumMedia: "0" });
    const after = (await db.pool.query("SELECT stats FROM jobs WHERE id = $1", [r.actionId])).rows[0].stats;
    assert.equal(after.delivered, 1);
    assert.equal(after.replied, 1);
    const recips = await ok("GET", `/v1/accounts/S1/messaging/bulk/${r.actionId}/recipients`);
    assert.equal(recips.recipients.filter((x) => x.replied).length, 1);
  });

  test("drip: batches wait for their slot; pause / cancel through control", async () => {
    const r = await ok("POST", "/v1/accounts/S1/messaging/bulk", {
      channel: "whatsapp", action_name: "Drip", consent: true, contactIds: [contacts[0].id, contacts[1].id], message: "Hello",
      schedule: { mode: "drip", batch_size: 1, interval: { value: 1, unit: "days" } },
    }, "agencyOwner", 201);
    assert.equal(r.batches, 2);
    await runner().drain();
    const job = (await db.pool.query("SELECT * FROM jobs WHERE id = $1", [r.actionId])).rows[0];
    assert.equal(job.stats.sent, 1, "only the first batch went");
    assert.ok(new Date(job.run_after).getTime() > Date.now() + 3600000);
    assert.equal(lastTwilioSend().body.To, "whatsapp:+15551110001");
    const b = await ok("GET", `/v1/accounts/S1/messaging/bulk/${r.actionId}/batches`);
    assert.deepEqual(b.batches.map((x) => [x.n, x.sent, x.size]), [[1, 1, 1], [2, 0, 1]]);
    await ok("POST", `/v1/accounts/S1/messaging/bulk/${r.actionId}/control`, { op: "pause" });
    const c = await ok("POST", `/v1/accounts/S1/messaging/bulk/${r.actionId}/control`, { op: "cancel" });
    assert.equal(c.job.status, "cancelled");
  });
});

/* ---------------------------------------------------------------------------------------------------------------- */

describe("merge tags and trigger links", () => {
  let link;
  let contact;
  before(async () => {
    await db.pool.query("INSERT INTO custom_values (id, sub_account_id, agency_id, name, key, value) VALUES ('cv1', 'S1', 'A1', 'Promo Code', 'promo_code', 'SAVE10')");
    await db.pool.query("INSERT INTO custom_field_defs (id, sub_account_id, object_type, name, data) VALUES ('cfColor', 'S1', 'contact', 'Favorite Color', '{}')");
    contact = await makeContact({ first_name: "Mia", phone: "+15551112233" });
    await db.pool.query("UPDATE contacts SET custom_fields = '{\"cfColor\": \"teal\"}' WHERE id = $1", [contact.id]);
    link = (await ok("POST", "/v1/accounts/S1/trigger-links", { name: "Offer", target_url: "https://example.com/offer" }, "agencyOwner", 201)).link;
    assert.match(link.key, /^[0-9a-f]{12}$/);
  });

  test("an SMS renders custom values, custom fields and the personal trigger link; unknown links render empty", async () => {
    await ok("POST", "/v1/accounts/S1/messages/sms", { to: "+15551112233", contactId: contact.id, message: `{{custom_values.promo_code}} {{contact.favorite_color}} {{custom_fields.cfColor}} {{trigger_link.${link.key}}} [{{trigger_link.nope}}]` });
    assert.equal(lastTwilioSend().body.Body, `SAVE10 teal teal https://crm.test/api/v1/hooks/links/${link.key}?c=${contact.id} []`);
  });

  test("loadAccountMergeData reads only what the text needs", async () => {
    const none = await loadAccountMergeData(db.pool, "S1", ["plain {{contact.first_name}}"]);
    assert.deepEqual(none, { customValues: {}, customFieldKeys: null, triggerLinks: null });
    const all = await loadAccountMergeData(db.pool, "S1", ["{{custom_values.promo_code}} {{contact.favorite_color}} {{trigger_link.x}}"]);
    assert.equal(all.customValues.promo_code, "SAVE10");
    assert.equal(all.customFieldKeys.favorite_color, "cfColor");
    assert.ok(all.triggerLinks.has(link.key));
    assert.equal(render.renderTemplate("{{custom_values.promo_code}}", { contact: {}, ...all }), "SAVE10");
  });

  test("a click redirects, counts once per contact as unique, notes it and emits the workflow event; scanners do not count", async () => {
    const url = `/v1/hooks/links/${link.key}?c=${contact.id}`;
    const r1 = await app.inject({ method: "GET", url, headers: { "user-agent": "Mozilla/5.0" } });
    assert.equal(r1.statusCode, 302);
    assert.equal(r1.headers.location, "https://example.com/offer");
    await app.inject({ method: "GET", url, headers: { "user-agent": "Mozilla/5.0" } });
    await app.inject({ method: "GET", url, headers: { "user-agent": "Slackbot-LinkExpanding" } });
    const l = (await db.pool.query("SELECT click_count, unique_click_count FROM trigger_links WHERE id = $1", [link.id])).rows[0];
    assert.deepEqual(l, { click_count: 2, unique_click_count: 1 });
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM outbox WHERE entity_type = 'link_click'")).rows[0].n, 2);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM activities WHERE contact_id = $1 AND title = 'Clicked trigger link'", [contact.id])).rows[0].n, 2);
    assert.equal((await app.inject({ method: "GET", url: "/v1/hooks/links/000000000000" })).statusCode, 404);
  });
});

/* ---------------------------------------------------------------------------------------------------------------- */

describe("email sender identities", () => {
  test("pure: domain checks and DNS records", () => {
    assert.equal(domainOf("Info@Acme.IO"), "acme.io");
    assert.throws(() => domainOf("me@gmail.com"), /own domain/);
    assert.deepEqual(dnsRecords("acme.io", ["t1"], "abc").map((r) => r.name), ["t1._domainkey.acme.io", "_nirantar.acme.io", "_dmarc.acme.io"]);
  });

  test("claim -> DKIM records; verified only with SES + TXT token; then the saved From is used; else platform + Reply-To", async () => {
    const svc = createEmailService({ pool: db.pool, transport: config.emailTransport, billing: null });
    await ok("POST", "/v1/callables/saveEmailSettings", { subAccountId: "S1", mode: "platform", from_email: "hello@acme.io", sender_name: "Acme Team" });
    let sent = await svc.send({ accountId: "S1", to: "x@example.org", subject: "a", text: "b" });
    let msg = config.emailTransport.sent.at(-1);
    assert.equal(msg.from, "no-reply@example.test");
    assert.equal(msg.replyTo, "hello@acme.io");
    assert.equal(msg.fromName, "Acme Team");

    const c = await ok("POST", "/v1/callables/createEmailIdentity", { subAccountId: "S1", domainOrEmail: "hello@acme.io" });
    assert.equal(c.verified, false);
    assert.equal(c.records.filter((r) => r.type === "CNAME").length, 3);
    const own = c.records.find((r) => r.name === "_nirantar.acme.io");
    assert.equal((await call("POST", "/v1/callables/createEmailIdentity", "staff", { subAccountId: "S1", domainOrEmail: "acme.io" })).statusCode, 403);
    ses.identities["acme.io"].verified = true;
    assert.equal((await ok("POST", "/v1/callables/getEmailIdentityStatus", { subAccountId: "S1" })).verified, false, "TXT token still missing");
    txt["_nirantar.acme.io"] = own.value;
    assert.equal((await ok("POST", "/v1/callables/getEmailIdentityStatus", { subAccountId: "S1" })).verified, true);
    svc.senders.clear();
    sent = await svc.send({ accountId: "S1", to: "x@example.org", subject: "a", text: "b" });
    msg = config.emailTransport.sent.at(-1);
    assert.equal(msg.from, "hello@acme.io");
    assert.ok(sent.id);
    const st = await ok("POST", "/v1/callables/getEmailStatus", { subAccountId: "S1" });
    assert.equal(st.effective_from, "hello@acme.io");
    // another workspace cannot take a verified domain
    assert.equal((await call("POST", "/v1/callables/createEmailIdentity", "otherOwner", { subAccountId: "S2", domainOrEmail: "acme.io" })).statusCode, 409);
    // own AWS keys are offered now (src/email/ownProviders.js): without keys typed or saved the choice is refused
    assert.equal((await call("POST", "/v1/callables/saveEmailSettings", "agencyOwner", { subAccountId: "S1", mode: "own_ses" })).statusCode, 400);
  });
});

/* ---------------------------------------------------------------------------------------------------------------- */

describe("hourly inbound recovery", () => {
  test("period rules", () => {
    const now = Date.parse("2026-11-20T00:00:00Z");
    assert.throws(() => recoveryPeriod({ from: "2026-11-10", to: "2026-11-01" }, now), /before/);
    assert.throws(() => recoveryPeriod({ from: "2024-01-01", to: "2026-11-01" }, now), /400 days/);
    assert.equal(recoveryPeriod({ days: 500 }, now).fromMs, now - 90 * 86400000);
  });

  test("first pass sets the cursor; a missed text is saved (recovered, no workflow) on the next pass; numbers elsewhere are left alone", async () => {
    twilio.numbers = [{ phone_number: S1_MAIN, sms_url: `${BASE}/webhooks/sms-inbound` }, { phone_number: IN_NUM, sms_url: "https://us-central1-x.cloudfunctions.net/smsInbound" }];
    const first = await runCheck(cx);
    assert.equal(first[0].recovered, 0);
    const health = (await db.pool.query("SELECT numbers FROM sms_inbound_health WHERE account_sid = $1", [AC])).rows[0].numbers;
    assert.equal(health[S1_MAIN].state, "ok");
    assert.equal(health[IN_NUM].state, "elsewhere");
    await db.pool.query("UPDATE sms_inbound_health SET numbers = jsonb_set(numbers, $2, to_jsonb($3::text)) WHERE account_sid = $1", [AC, `{${S1_MAIN},checked_until}`, new Date(Date.now() - 3600000).toISOString()]);
    const missed = `SM${hex(77001)}`;
    twilio.messages = [
      { sid: missed, direction: "inbound", from: "+15553334444", to: S1_MAIN, body: "did you get this?", num_media: "0", date_sent: new Date(Date.now() - 20 * 60000).toUTCString() },
      { sid: `SM${hex(77002)}`, direction: "inbound", from: "+15553334444", to: IN_NUM, body: "firebase's", num_media: "0", date_sent: new Date(Date.now() - 20 * 60000).toUTCString() },
    ];
    const second = await runCheck(cx);
    assert.equal(second[0].recovered, 1);
    const act = (await db.pool.query("SELECT * FROM activities WHERE id = $1", [`msg_${missed}`])).rows[0];
    assert.equal(act.data.recovered, true);
    assert.equal(act.direction, "inbound");
    assert.equal((await runCheck(cx))[0].recovered, 0, "never twice");
    assert.equal((await db.pool.query("SELECT 1 FROM activities WHERE id = $1", [`msg_SM${hex(77002)}`])).rowCount, 0);
  });

  test("recoverMissedTexts (admins): received and sent texts of the sub-account's numbers", async () => {
    const c = await makeContact({ first_name: "Out", phone: "+15556667777" });
    twilio.messages = [{ sid: `SM${hex(77010)}`, direction: "outbound-api", from: S1_MAIN, to: "+15556667777", body: "sent from the Twilio console", status: "delivered", num_media: "0", date_sent: new Date(Date.now() - 86400000).toUTCString() }];
    assert.equal((await call("POST", "/v1/callables/recoverMissedTexts", "staff", { accountId: "S1", days: 3 })).statusCode, 403);
    const r = await ok("POST", "/v1/callables/recoverMissedTexts", { accountId: "S1", days: 3 });
    assert.equal(r.sent, 1);
    const act = (await db.pool.query("SELECT * FROM activities WHERE id = $1", [`msg_SM${hex(77010)}`])).rows[0];
    assert.equal(act.contact_id, c.id);
    assert.equal(act.status, "delivered");
    assert.equal((await ok("POST", "/v1/callables/recoverMissedTexts", { accountId: "S1", days: 3 })).sent, 0);
  });
});

/* ---------------------------------------------------------------------------------------------------------------- */

describe("audit and premium metering", () => {
  test("a person's SMS writes one Message Sent entry", async () => {
    const before = (await audit("message.sent")).length;
    await ok("POST", "/v1/accounts/S1/messages/sms", { to: "+15559998888", message: "hi" });
    const rows = await audit("message.sent");
    assert.equal(rows.length, before + 1);
    assert.equal(rows[0].summary, "SMS sent to +15559998888");
    assert.equal(rows[0].metadata.channel, "sms");
    assert.equal(rows[0].actor_uid, "agencyOwner");
  });

  test("premium actions need the add-on, then are prepaid once per step key", async () => {
    const key = agencyKey("A1");
    const base = newAccountDoc(key, { agencyId: "A1", now: Date.now() });
    await insertAccount(db.pool, { ...base, status: "active", plan_id: "unlimited", current_period_end: Date.now() + 20 * 86400000, wallet: { ...base.wallet, balance_micros: 5_000_000 } }, { replace: true });
    await assert.rejects(meterPremiumAction(db.pool, "S1", "wf:k1"), (e) => e instanceof BillingError && e.code === "permission-denied");
    await insertAccount(db.pool, { ...base, status: "active", plan_id: "unlimited", addons: { workflow_premium: { since: Date.now() } }, current_period_end: Date.now() + 20 * 86400000, wallet: { ...base.wallet, balance_micros: 5_000_000 } }, { replace: true });
    const r = await meterPremiumAction(db.pool, "S1", "wf:k1");
    assert.equal(r.status, "authorized");
    assert.equal(r.charged_micros, 10000);
    assert.equal((await meterPremiumAction(db.pool, "S1", "wf:k1")).skipped, "duplicate");
  });
});
