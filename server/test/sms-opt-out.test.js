/**
 * SMS opt-out (STOP) as Twilio / the carrier enforce it (src/conversations/optOut.js, docs/vps/CONVERSATIONS.md):
 * carrier keywords get no reply from us, the contact is opted out (DND SMS + opt event + internal note), every send
 * path refuses the number before Twilio is called, Twilio error 21610 (REST answer or status callback) opts the
 * number out, START / UNSTOP / YES clear it, the sub-account's own opt-out words still get our confirmation.
 * Twilio is a fake fetch: nothing leaves the machine.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { createSecretBox } from "../src/lib/secretBox.js";
import { createConversationsContext } from "../src/conversations/context.js";
import { createJobRunner } from "../src/jobs/runner.js";
import { messagingJobHandlers } from "../src/conversations/messagingRegister.js";
import { createScheduledRunner } from "../src/conversations/scheduler.js";
import { createWorkflowSmsService } from "../src/conversations/workflowSms.js";
import { deliverSms } from "../src/conversations/send.js";
import { twilioSignature } from "../src/conversations/twilio.js";
import * as repo from "../src/conversations/repo.js";
import * as M from "../src/conversations/model.js";

const KEY = "44".repeat(32);
const BASE = "https://crm.test";
const hex = (n, len = 32) => n.toString(16).padStart(len, "0");
const AC = `AC${hex(11)}`;
const TOKEN = "optout-auth-token";
const S1_MAIN = "+15550001111";
const S2_MAIN = "+15550002222";
const box = createSecretBox(KEY);
const OPTED_OUT = "This contact replied STOP and can't receive SMS from this number until they reply START.";

const twilio = { calls: [], n: 0, fail: null };
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
async function twilioFetch(url, opts = {}) {
  const body = opts.body ? Object.fromEntries(new URLSearchParams(opts.body)) : null;
  twilio.calls.push({ url, method: opts.method, body });
  if (url.endsWith("/Messages.json") && opts.method === "POST") {
    if (twilio.fail) return json(400, twilio.fail);
    return json(201, { sid: `SM${hex(++twilio.n)}`, status: "queued" });
  }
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
  await repo.upsertTwilioCredDoc(db.pool, box, "tco1", { sub_account_id: "S1", agency_id: "A1", account_sid: AC, auth_token: TOKEN, default_number: S1_MAIN, assigned_numbers: [S1_MAIN], default_country_code: "1" });
  await repo.upsertTwilioCredDoc(db.pool, box, "tco2", { sub_account_id: "S2", agency_id: "A2", account_sid: AC, auth_token: TOKEN, default_number: S2_MAIN, assigned_numbers: [S2_MAIN], default_country_code: "1" });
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
const contactRow = (id) => db.pool.query("SELECT * FROM contacts WHERE id = $1", [id]).then((r) => r.rows[0]);
const form = (p) => new URLSearchParams(p).toString();
const hook = (path, params) => app.inject({ method: "POST", url: path, payload: form(params), headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": twilioSignature(TOKEN, `${BASE}${path}`, params) } });
let sidN = 5000;
const nextSid = () => `SM${hex(++sidN)}`;
const inbound = (from, body, extra = {}) => hook("/webhooks/sms-inbound", { AccountSid: AC, From: from, To: extra.To || S1_MAIN, Body: body, MessageSid: nextSid(), NumMedia: "0", ...extra });
const EMPTY = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';
const twilioSends = () => twilio.calls.filter((c) => c.url.endsWith("/Messages.json") && c.method === "POST");
const optEvents = (phone) => db.pool.query("SELECT * FROM messaging_opt_events WHERE right(phone_digits, 10) = right($1, 10) ORDER BY id", [phone.replace(/\D/g, "")]).then((r) => r.rows);
const notes = (contactId) => db.pool.query("SELECT * FROM activities WHERE contact_id = $1 AND type = 'note' ORDER BY created_at, id", [contactId]).then((r) => r.rows);

describe("keyword rules", () => {
  test("Twilio's carrier keywords, case / whitespace / punctuation, phrases, custom words, YES and HELP", () => {
    for (const w of ["STOP", "stop", " Stop. ", "STOP!", "StopAll", "stop all", "UNSUBSCRIBE", "cancel", "End", "quit", "OPTOUT", "opt out", "Opt-Out", "revoke"]) {
      assert.deepEqual(M.classifyOptKeyword(w), { keyword: "stop", carrier: true, word: M.optKeywordToken(w) }, w);
    }
    for (const w of ["START", "unstop", "Start."]) assert.equal(M.classifyOptKeyword(w).keyword, "start", w);
    assert.equal(M.classifyOptKeyword("yes").keyword, null, "YES is just a reply for someone not opted out");
    assert.deepEqual(M.classifyOptKeyword("Yes", { optedOut: true }), { keyword: "start", carrier: true, word: "YES" });
    assert.equal(M.classifyOptKeyword("help").keyword, "help");
    assert.equal(M.classifyOptKeyword("INFO").carrier, true);
    assert.equal(M.classifyOptKeyword("please stop texting me").keyword, null);
    assert.deepEqual(M.classifyOptKeyword("halt", { stopWords: M.customOptOutWords("halt, STOP") }), { keyword: "stop", carrier: false, word: "HALT" });
    assert.equal(M.classifyOptKeyword("stop", { stopWords: ["STOP"] }).carrier, true, "a carrier word stays a carrier word");
    assert.equal(M.classifyOptKeyword("anything", { optOutType: "STOP" }).keyword, "stop", "Advanced Opt-Out's OptOutType wins");
    assert.deepEqual(M.customOptOutWords("yes, start, pause"), ["PAUSE"]);
    assert.ok(M.isUnsubscribedError(21610) && M.isUnsubscribedError("21610") && !M.isUnsubscribedError(30003));
    assert.equal(M.SMS_OPTED_OUT_MESSAGE, OPTED_OUT);
  });
});

describe("inbound STOP / START", () => {
  test("STOP variants: no reply from us, DND SMS on with source and time, an opt event, an internal note", async () => {
    for (const [i, word] of ["STOP", " stop ", "Stop.", "UNSUBSCRIBE", "opt out", "Revoke"].entries()) {
      const phone = `+1555444${String(100 + i).padStart(4, "0")}`;
      const c = await makeContact({ first_name: `Stopper${i}`, phone });
      const before = twilioSends().length;
      const r = await inbound(phone, word);
      assert.equal(r.statusCode, 200, r.body);
      assert.equal(r.body, EMPTY, `no confirmation TwiML for "${word}"`);
      assert.equal(twilioSends().length, before, "no outbound REST send either");
      const row = await contactRow(c.id);
      assert.equal(row.dnd_settings.sms, true);
      assert.ok(row.extra.sms_opted_out_at);
      assert.equal(row.extra.sms_opt_source, "carrier_keyword");
      const ev = await optEvents(phone);
      assert.equal(ev.length, 1);
      assert.equal(ev[0].keyword, "stop");
      assert.equal(ev[0].channel, "sms");
      assert.equal(ev[0].source, "carrier_keyword");
      assert.equal(ev[0].sender, S1_MAIN);
      const [note] = await notes(c.id);
      assert.equal(note.title, "SMS opt-out");
      assert.equal(note.direction, "internal");
      assert.match(note.body, /opted out of SMS/);
      assert.match(note.body, /no reply was sent from the CRM/);
      if (word === "STOP") assert.match(note.body, /^Stopper0 replied STOP — opted out of SMS/);
      const outbound = (await db.pool.query("SELECT count(*)::int AS n FROM activities WHERE contact_id = $1 AND direction = 'outbound'", [c.id])).rows[0].n;
      assert.equal(outbound, 0, "no outbound message row");
    }
  });

  test("Advanced Opt-Out's OptOutType=STOP is honoured without a reply; HELP / INFO get nothing from us", async () => {
    const c = await makeContact({ first_name: "Typed", phone: "+15554440200" });
    assert.equal((await inbound("+15554440200", "Arrêtez", { OptOutType: "STOP" })).body, EMPTY);
    assert.equal((await contactRow(c.id)).dnd_settings.sms, true);
    assert.equal((await optEvents("+15554440200"))[0].source, "twilio_opt_out_type");
    const h = await makeContact({ first_name: "Helper", phone: "+15554440201" });
    assert.equal((await inbound("+15554440201", "HELP")).body, EMPTY);
    assert.equal((await inbound("+15554440201", "info")).body, EMPTY);
    assert.equal((await optEvents("+15554440201")).length, 0);
    assert.notEqual((await contactRow(h.id)).dnd_settings?.sms, true);
  });

  test("a custom (non-carrier) opt-out word still gets our confirmation", async () => {
    await db.pool.query(`UPDATE sub_accounts SET data = data || '{"compliance":{"a2p":{"opt_out_keywords":"HALT, PAUSE"}}}'::jsonb WHERE id = 'S1'`);
    try {
      const c = await makeContact({ first_name: "Custom", phone: "+15554440300" });
      const r = await inbound("+15554440300", "halt");
      assert.match(r.body, /<Message>You have been unsubscribed and will not receive more messages from .+\. Reply START to subscribe again\.<\/Message>/);
      assert.equal((await contactRow(c.id)).dnd_settings.sms, true);
      assert.equal((await optEvents("+15554440300"))[0].source, "custom_keyword");
      assert.match((await notes(c.id))[0].body, /Confirmation sent/);
      // a carrier word on the same account still gets no reply
      assert.equal((await inbound("+15554440301", "STOP")).body, EMPTY);
    } finally {
      await db.pool.query("UPDATE sub_accounts SET data = data - 'compliance' WHERE id = 'S1'");
    }
  });

  test("START, UNSTOP and YES clear the opt-out without a reply from us; YES from anyone else is a normal message", async () => {
    for (const [i, word] of ["START", "unstop", "Yes"].entries()) {
      const phone = `+1555444040${i}`;
      const c = await makeContact({ first_name: `Back${i}`, phone });
      await inbound(phone, "STOP");
      await assert.rejects(deliverSms(cx, "S1", { to: phone, message: "x", contact: c }), (e) => e.message === OPTED_OUT);
      const r = await inbound(phone, word);
      assert.equal(r.body, EMPTY);
      assert.equal((await contactRow(c.id)).dnd_settings.sms, false);
      assert.ok((await contactRow(c.id)).extra.sms_opted_in_at);
      assert.equal((await optEvents(phone)).at(-1).keyword, "start");
      assert.equal((await notes(c.id)).at(-1).title, "SMS opt-in");
      const sent = await deliverSms(cx, "S1", { to: phone, message: "welcome back", contact: c });
      assert.ok(sent.sid);
    }
    const y = await makeContact({ first_name: "Yesser", phone: "+15554440410" });
    await inbound("+15554440410", "yes");
    assert.equal((await optEvents("+15554440410")).length, 0);
    assert.equal((await notes(y.id)).length, 0);
  });
});

describe("an opted-out number gets no SMS from any send path", () => {
  const PHONE = "+15554440500";
  let c;
  let scheduled;
  before(async () => {
    c = await makeContact({ first_name: "Blocked", phone: PHONE });
    scheduled = await ok("POST", "/v1/accounts/S1/scheduled-messages", { channel: "sms", contactId: c.id, body: "later", send_at: new Date(Date.now() + 3600000).toISOString() }, "agencyOwner", 201);
    await inbound(PHONE, "STOP");
    // someone turns the contact's DND off by hand: Twilio still blocks the number until START, so do we
    await db.pool.query("UPDATE contacts SET dnd_settings = dnd_settings || '{\"sms\": false}'::jsonb WHERE id = $1", [c.id]);
  });

  test("manual composer (with and without the contact, any formatting of the number)", async () => {
    const n = twilioSends().length;
    for (const body of [{ to: PHONE, message: "hi", contactId: c.id }, { to: "(555) 444-0500", message: "hi" }, { to: PHONE, message: "hi", from: S1_MAIN, fromChosen: true }]) {
      const r = await call("POST", "/v1/accounts/S1/messages/sms", "agencyOwner", body);
      assert.equal(r.statusCode, 412, r.body);
      assert.equal(r.json().error.message, OPTED_OUT);
    }
    assert.equal(twilioSends().length, n, "Twilio was never called");
  });

  test("bulk SMS: the recipient is skipped as opted out, never sent", async () => {
    const other = await makeContact({ first_name: "Fine", phone: "+15554440501" });
    const r = await ok("POST", "/v1/accounts/S1/messaging/bulk", { channel: "sms", action_name: "Promo", contactIds: [c.id, other.id], message: "Hi", consent: true }, "agencyOwner", 201);
    const n = twilioSends().length;
    await createJobRunner({ pool: db.pool, handlers: messagingJobHandlers(cx, { now: () => Date.now() }) }).drain();
    const rows = (await db.pool.query("SELECT contact_id, status, error FROM campaign_recipients WHERE campaign_id = $1", [r.actionId])).rows;
    const mine = rows.find((x) => x.contact_id === c.id);
    assert.equal(mine.status, "skipped");
    assert.equal(mine.error, "opted_out_sms");
    assert.equal(rows.find((x) => x.contact_id === other.id).status, "sent");
    assert.equal(twilioSends().length, n + 1);
    assert.ok(twilioSends().every((s) => s.body.To !== PHONE));
  });

  test("workflow SMS step: a step failure (not retried)", async () => {
    const sms = createWorkflowSmsService(cx);
    await assert.rejects(sms.send({ accountId: "S1", contactId: c.id, to: PHONE, message: "drip", idempotencyKey: `wf-optout-${Date.now()}` }),
      (e) => e.message === OPTED_OUT && e.isStepFailure === true && !e.retryable);
  });

  test("AI agents, documents, reputation (deliverSms without a contact)", async () => {
    await assert.rejects(deliverSms(cx, "S1", { to: PHONE, message: "ai reply" }), (e) => e.statusCode === 412 && e.message === OPTED_OUT && e.details.opted_out === true);
  });

  test("scheduled messages fail with the opt-out reason", async () => {
    const n = twilioSends().length;
    await createScheduledRunner({ cx }).runOnce({ now: new Date(Date.now() + 2 * 3600000) });
    const row = (await db.pool.query("SELECT * FROM scheduled_messages WHERE id = $1", [scheduled.id])).rows[0];
    assert.equal(row.status, "failed");
    assert.equal(row.error, OPTED_OUT);
    assert.equal(twilioSends().length, n);
  });

  test("scope: another sub-account (another business) can still text the same number", async () => {
    const sent = await deliverSms(cx, "S2", { to: PHONE, message: "from S2" });
    assert.ok(sent.sid);
  });
});

describe("Twilio error 21610", () => {
  test("on the send itself: the contact is opted out, the send is refused as opted out, later sends never reach Twilio", async () => {
    const c = await makeContact({ first_name: "Refused", phone: "+15554440600" });
    twilio.fail = { code: 21610, message: "Attempt to send to unsubscribed recipient", status: 400 };
    try {
      const r = await call("POST", "/v1/accounts/S1/messages/sms", "agencyOwner", { to: "+15554440600", message: "hi", contactId: c.id });
      assert.equal(r.statusCode, 412, r.body);
      assert.equal(r.json().error.message, OPTED_OUT);
    } finally {
      twilio.fail = null;
    }
    const row = await contactRow(c.id);
    assert.equal(row.dnd_settings.sms, true);
    assert.equal(row.extra.sms_opt_source, "twilio_21610");
    const ev = await optEvents("+15554440600");
    assert.equal(ev.length, 1);
    assert.equal(ev[0].source, "twilio_21610");
    assert.match((await notes(c.id))[0].body, /error 21610/);
    const n = twilioSends().length;
    await assert.rejects(deliverSms(cx, "S1", { to: "+15554440600", message: "again" }), (e) => e.message === OPTED_OUT);
    assert.equal(twilioSends().length, n, "not retried");
  });

  test("in a status callback (the usual case): the number is opted out once, however often Twilio reports it", async () => {
    const c = await makeContact({ first_name: "Late", phone: "+15554440700" });
    const sent = await deliverSms(cx, "S1", { to: "+15554440700", message: "hello", contact: c });
    await repo.insertActivity(db.pool, {
      id: `act_${sent.sid}`, sub_account_id: "S1", agency_id: "A1", contact_id: c.id, type: "sms", direction: "outbound", status: "sent", title: "SMS Sent",
      body: "hello", from_number: S1_MAIN, to_number: "+15554440700", provider_sid: sent.sid, data: {}, created_at: new Date().toISOString(),
    });
    for (let i = 0; i < 2; i += 1) {
      const r = await hook("/webhooks/sms-status", { AccountSid: AC, MessageSid: sent.sid, MessageStatus: "failed", ErrorCode: "21610", To: "+15554440700", From: S1_MAIN });
      assert.equal(r.statusCode, 200);
    }
    assert.equal((await contactRow(c.id)).dnd_settings.sms, true);
    assert.equal((await optEvents("+15554440700")).length, 1);
    await assert.rejects(deliverSms(cx, "S1", { to: "+15554440700", message: "again" }), (e) => e.message === OPTED_OUT);
    // START from the person clears it
    await inbound("+15554440700", "START");
    assert.ok((await deliverSms(cx, "S1", { to: "+15554440700", message: "back" })).sid);
  });
});
