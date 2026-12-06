/**
 * WhatsApp opt-out (STOP on WhatsApp) as every WhatsApp send path enforces it (src/conversations/optOut.js
 * assertWhatsappNotOptedOut, docs/vps/CONVERSATIONS.md): the latest channel 'whatsapp' row of messaging_opt_events
 * per number decides, not the contact's DND toggle; START / UNSTOP clears it; SMS and WhatsApp opt-outs are
 * independent; other sub-accounts are not affected. Twilio is a fake fetch: nothing leaves the machine.
 * (The Meta Cloud API path - webhook STOP, template sends - is in meta.test.js.)
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { createSecretBox } from "../src/lib/secretBox.js";
import { createConversationsContext } from "../src/conversations/context.js";
import { createWorkflowSmsService } from "../src/conversations/workflowSms.js";
import { deliverSms } from "../src/conversations/send.js";
import { audienceCounts } from "../src/conversations/bulkAudience.js";
import { optedOutSkip } from "../src/conversations/bulk.js";
import { twilioSignature } from "../src/conversations/twilio.js";
import * as repo from "../src/conversations/repo.js";
import * as M from "../src/conversations/model.js";

const KEY = "55".repeat(32);
const BASE = "https://crm.test";
const hex = (n, len = 32) => n.toString(16).padStart(len, "0");
const AC = `AC${hex(21)}`;
const TOKEN = "wa-optout-auth-token";
const S1_MAIN = "+15550003333";
const S2_MAIN = "+15550004444";
const box = createSecretBox(KEY);
const WA_OPTED_OUT = "This contact replied STOP on WhatsApp. WhatsApp messages are blocked until they reply START.";
const SMS_OPTED_OUT = M.SMS_OPTED_OUT_MESSAGE;

const twilio = { calls: [], n: 0 };
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
async function twilioFetch(url, opts = {}) {
  const body = opts.body ? Object.fromEntries(new URLSearchParams(opts.body)) : null;
  twilio.calls.push({ url, method: opts.method, body });
  if (url.endsWith("/Messages.json") && opts.method === "POST") return json(201, { sid: `SM${hex(++twilio.n)}`, status: "queued" });
  return json(404, { message: "not faked" });
}

let db;
let app;
let cx;
const config = { logger: false, streamSecret: "s", corsOrigins: [], credentialsKey: KEY, publicBaseUrl: BASE, twilioFetch, billing: null };

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
  await app.ready();
  cx = createConversationsContext({ pool: db.pool, config });
  await repo.upsertTwilioCredDoc(db.pool, box, "tcw1", { sub_account_id: "S1", agency_id: "A1", account_sid: AC, auth_token: TOKEN, default_number: S1_MAIN, assigned_numbers: [S1_MAIN], whatsapp_number: S1_MAIN, default_country_code: "1" });
  await repo.upsertTwilioCredDoc(db.pool, box, "tcw2", { sub_account_id: "S2", agency_id: "A2", account_sid: AC, auth_token: TOKEN, default_number: S2_MAIN, assigned_numbers: [S2_MAIN], whatsapp_number: S2_MAIN, default_country_code: "1" });
});
after(async () => {
  await app?.close();
  await db?.stop();
});

const call = (method, url, uid = "agencyOwner", body) => app.inject({ method, url, headers: auth(uid), ...(body !== undefined ? { payload: body } : {}) });
const makeContact = async (body, account = "S1") => {
  const r = await call("POST", `/v1/accounts/${account}/contacts`, "agencyOwner", body);
  assert.equal(r.statusCode, 201, r.body);
  return r.json().contact;
};
const form = (p) => new URLSearchParams(p).toString();
const hook = (path, params) => app.inject({ method: "POST", url: path, payload: form(params), headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": twilioSignature(TOKEN, `${BASE}${path}`, params) } });
let sidN = 9000;
const nextSid = () => `SM${hex(++sidN)}`;
const waInbound = (phone, body, to = S1_MAIN) => hook("/webhooks/sms-inbound", { AccountSid: AC, From: `whatsapp:${phone}`, To: `whatsapp:${to}`, Body: body, MessageSid: nextSid(), NumMedia: "0" });
const smsInbound = (phone, body, to = S1_MAIN) => hook("/webhooks/sms-inbound", { AccountSid: AC, From: phone, To: to, Body: body, MessageSid: nextSid(), NumMedia: "0" });
const dndOff = (id) => db.pool.query("UPDATE contacts SET dnd_settings = coalesce(dnd_settings, '{}'::jsonb) || '{\"sms\": false, \"whatsapp\": false}'::jsonb WHERE id = $1", [id]);
const optEvents = (phone, channel) => db.pool.query("SELECT * FROM messaging_opt_events WHERE right(phone_digits, 10) = right($1, 10) AND channel = $2 ORDER BY id", [phone.replace(/\D/g, ""), channel]).then((r) => r.rows);
const twilioSends = () => twilio.calls.filter((c) => c.url.endsWith("/Messages.json") && c.method === "POST");
const waRefusal = (e) => e.statusCode === 412 && e.code === "failed-precondition" && e.message === WA_OPTED_OUT && e.details?.opted_out === true && e.details?.channel === "whatsapp";

describe("STOP on WhatsApp", () => {
  const PHONE = "+15554550100";
  let c;
  before(async () => {
    c = await makeContact({ first_name: "WaStop", phone: PHONE });
    const r = await waInbound(PHONE, "STOP");
    assert.equal(r.statusCode, 200, r.body);
    // someone turns WhatsApp DND off by hand afterwards: the STOP still stands
    await dndOff(c.id);
  });

  test("the opt event carries source 'keyword' and the business WhatsApp number as sender", async () => {
    const [ev] = await optEvents(PHONE, "whatsapp");
    assert.equal(ev.keyword, "stop");
    assert.equal(ev.source, "keyword");
    assert.equal(ev.sender, S1_MAIN);
  });

  test("the composer refuses a WhatsApp message even with DND off (412, opted_out, channel whatsapp)", async () => {
    const n = twilioSends().length;
    for (const body of [{ to: `whatsapp:${PHONE}`, message: "hi", contactId: c.id }, { to: "whatsapp:(555) 455-0100", message: "hi" }]) {
      const r = await call("POST", "/v1/accounts/S1/messages/sms", "agencyOwner", body);
      assert.equal(r.statusCode, 412, r.body);
      assert.equal(r.json().error.message, WA_OPTED_OUT);
    }
    await assert.rejects(deliverSms(cx, "S1", { to: `whatsapp:${PHONE}`, message: "ai reply" }), waRefusal);
    assert.equal(twilioSends().length, n, "Twilio was never called");
  });

  test("the workflow \"Send WhatsApp\" step fails (not retried)", async () => {
    const wa = createWorkflowSmsService(cx);
    await assert.rejects(wa.send({ accountId: "S1", contactId: c.id, to: PHONE, channel: "whatsapp", message: "drip", idempotencyKey: `wf-wa-optout-${Date.now()}` }),
      (e) => e.message === WA_OPTED_OUT && e.isStepFailure === true && !e.retryable);
  });

  test("bulk WhatsApp skips the number as opted_out_whatsapp; bulk SMS does not", async () => {
    const other = await makeContact({ first_name: "WaFine", phone: "+15554550101" });
    const selection = { kind: "ids", ids: [c.id, other.id] };
    const wa = await audienceCounts(db.pool, "S1", selection, "whatsapp");
    assert.deepEqual(wa.skippedBy, { opted_out_whatsapp: 1 });
    assert.equal(wa.eligible, 1);
    const sms = await audienceCounts(db.pool, "S1", selection, "sms");
    assert.deepEqual(sms.skippedBy, {});
    assert.equal(sms.eligible, 2);
  });

  test("a WhatsApp STOP does not block SMS to the same number", async () => {
    await assert.rejects(deliverSms(cx, "S1", { to: `whatsapp:${PHONE}`, message: "wa", contact: c }), waRefusal);
    assert.ok((await deliverSms(cx, "S1", { to: PHONE, message: "sms still fine", contact: c })).sid);
  });

  test("another sub-account with the same number can still send WhatsApp", async () => {
    await assert.rejects(deliverSms(cx, "S1", { to: `whatsapp:${PHONE}`, message: "from S1" }), waRefusal);
    assert.ok((await deliverSms(cx, "S2", { to: `whatsapp:${PHONE}`, message: "from S2" })).sid);
  });
});

describe("START / UNSTOP on WhatsApp clears it", () => {
  for (const [i, word] of ["START", "unstop"].entries()) {
    test(word, async () => {
      const phone = `+1555455020${i}`;
      const c = await makeContact({ first_name: `WaBack${i}`, phone });
      await waInbound(phone, "STOP");
      await dndOff(c.id);
      await assert.rejects(deliverSms(cx, "S1", { to: `whatsapp:${phone}`, message: "x", contact: c }), waRefusal);
      await waInbound(phone, word);
      const evs = await optEvents(phone, "whatsapp");
      assert.equal(evs.at(-1).keyword, "start");
      assert.equal(evs.at(-1).source, "keyword");
      assert.ok((await deliverSms(cx, "S1", { to: `whatsapp:${phone}`, message: "welcome back", contact: c })).sid);
    });
  }
});

test("SMS and WhatsApp opt-outs are independent: an SMS STOP does not block WhatsApp, an SMS START does not clear WhatsApp", async () => {
  const phone = "+15554550300";
  const c = await makeContact({ first_name: "SmsStop", phone });
  await smsInbound(phone, "STOP");
  await dndOff(c.id);
  await assert.rejects(deliverSms(cx, "S1", { to: phone, message: "sms", contact: c }), (e) => e.message === SMS_OPTED_OUT);
  assert.equal((await optEvents(phone, "whatsapp")).length, 0);
  assert.ok((await deliverSms(cx, "S1", { to: `whatsapp:${phone}`, message: "wa", contact: c })).sid);
  const r = await call("POST", "/v1/accounts/S1/messages/sms", "agencyOwner", { to: `whatsapp:${phone}`, message: "wa", contactId: c.id });
  assert.equal(r.statusCode, 200, r.body);
  // now STOP on WhatsApp too, then START by SMS: SMS is back, WhatsApp stays blocked
  await waInbound(phone, "STOP");
  await smsInbound(phone, "START");
  await dndOff(c.id);
  assert.ok((await deliverSms(cx, "S1", { to: phone, message: "sms back", contact: c })).sid);
  await assert.rejects(deliverSms(cx, "S1", { to: `whatsapp:${phone}`, message: "wa", contact: c }), waRefusal);
});

test("a bulk WhatsApp send refused at send time (STOP after the job was queued) is skipped as opted_out_whatsapp, not SMS 21610", async () => {
  const refused = await deliverSms(cx, "S1", { to: "whatsapp:+15554550100", message: "late" }).catch((e) => e);
  assert.ok(waRefusal(refused), "the number replied STOP on WhatsApp earlier in this file");
  assert.deepEqual(optedOutSkip(refused), { error: "opted_out_whatsapp", delivery_error_code: null });
  assert.deepEqual(optedOutSkip({ details: { opted_out: true, code: 21610 } }), { error: "opted_out_sms", delivery_error_code: "21610" });
});
