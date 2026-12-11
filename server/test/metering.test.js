/**
 * Usage metering at the call sites (src/billing/hooks.js): SMS / MMS / WhatsApp sends, inbound texts, delivery
 * failures, call minutes from the status callbacks, recordings, the dialer's call gate (Twilio timeLimit) and emails.
 * Twilio and SES are fakes: nothing leaves the machine.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { createSecretBox } from "../src/lib/secretBox.js";
import { twilioSignature } from "../src/conversations/twilio.js";
import * as repo from "../src/conversations/repo.js";
import { createBillingHooks } from "../src/billing/hooks.js";
import { getAccount, insertAccount, newAccountDoc, setConfig, agencyKey } from "../src/billing/accounts.js";
import { usageEventId } from "../src/billing/metering.js";
import { createEmailService } from "../src/email/service.js";

const KEY = "33".repeat(32);
const BASE = "https://crm.test";
const hex = (n) => n.toString(16).padStart(32, "0");
const AC = `AC${hex(7)}`;
const TOKEN = "metering-token";
const MAIN = "+15550007777";

let db;
let app;
let billing;
const twilio = { n: 0, fail: false, sent: 0 };
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
async function fakeFetch(url) {
  if (url.endsWith("/Messages.json")) {
    if (twilio.fail) return json(400, { code: 21211, message: "Invalid 'To' Phone Number" });
    twilio.sent += 1;
    return json(201, { sid: `SM${hex(++twilio.n)}`, status: "queued" });
  }
  return json(404, { message: "not faked" });
}

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  billing = createBillingHooks(db.pool, { log: () => {} });
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: "s", corsOrigins: [], credentialsKey: KEY, publicBaseUrl: BASE, twilioFetch: fakeFetch, billing } });
  await app.ready();
  await repo.upsertTwilioCredDoc(db.pool, createSecretBox(KEY), "tcm", {
    sub_account_id: "S1", agency_id: "A1", account_sid: AC, auth_token: TOKEN, api_key_sid: `SK${hex(8)}`, api_secret: "x", twiml_app_sid: `AP${hex(9)}`,
    default_number: MAIN, assigned_numbers: [MAIN], default_country_code: "1",
  });
  await wallet(0);
});
after(async () => {
  await app?.close();
  await db?.stop();
});

async function wallet(balanceMicros) {
  const key = agencyKey("A1");
  const base = newAccountDoc(key, { agencyId: "A1", now: Date.now() });
  await db.pool.query("DELETE FROM billing_accounts WHERE id = $1", [key]);
  await insertAccount(db.pool, { ...base, status: "active", plan_id: "unlimited", current_period_end: Date.now() + 20 * 86400000, wallet: { ...base.wallet, balance_micros: balanceMicros } });
}
const balance = async () => (await getAccount(db.pool, agencyKey("A1"))).wallet.balance_micros;
const platformTelephony = (on) => setConfig(db.pool, "usage_policy", { platform_telephony: on ? { sms_outbound: true, sms_inbound: true, call_outbound: true, call_inbound: true, call_recording: true } : {} });
const platformManaged = (on) => db.pool.query("UPDATE twilio_credentials SET data = data || $1 WHERE sub_account_id = 'S1'", [{ platform_managed: on }]);
const event = async (ref) => (await db.pool.query("SELECT * FROM usage_events WHERE id = $1", [usageEventId(ref)])).rows[0];
const sms = (message) => app.inject({ method: "POST", url: "/v1/accounts/S1/messages/sms", headers: auth("agencyOwner"), payload: { to: "+15551112222", message } });
const form = (p) => new URLSearchParams(p).toString();
const hook = (path, params) => app.inject({
  method: "POST", url: path, payload: form(params),
  headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": twilioSignature(TOKEN, `${BASE}${path}`, params) },
});

describe("SMS", () => {
  test("customer's own Twilio: sent, metered with charge 0 (segments counted), wallet untouched", async () => {
    const r = await sms("a".repeat(161));
    assert.equal(r.statusCode, 200, r.body);
    const e = await event(r.json().sid);
    assert.equal(e.category, "sms_outbound");
    assert.equal(Number(e.units), 2);
    assert.equal(e.doc?.billed ?? e.billed, false);
    assert.equal(await balance(), 0);
  });

  test("platform-paid: empty wallet refuses before Twilio; funded wallet is debited; Twilio refusal gives it back", async () => {
    await platformTelephony(true);
    await platformManaged(true);
    const before = twilio.sent;
    const refused = await sms("hello");
    assert.equal(refused.statusCode, 429, refused.body);
    assert.match(refused.json().error.message, /wallet balance is too low/i);
    assert.equal(twilio.sent, before, "nothing reached Twilio");
    await wallet(1_000_000);
    const okSend = await sms("hello");
    assert.equal(okSend.statusCode, 200, okSend.body);
    assert.equal(await balance(), 1_000_000 - 7900);
    twilio.fail = true;
    const bad = await sms("hello again");
    twilio.fail = false;
    assert.equal(bad.statusCode, 400);
    assert.equal(await balance(), 1_000_000 - 7900, "prepaid charge released");
  });

  test("delivery failure refunds a platform-paid message once", async () => {
    const r = await sms("will fail");
    const sid = r.json().sid;
    const after = await balance();
    for (let i = 0; i < 2; i++) assert.equal((await hook("/webhooks/sms-status", { AccountSid: AC, MessageSid: sid, MessageStatus: "undelivered", ErrorCode: "30003" })).statusCode, 200);
    assert.equal(await balance(), after + 7900);
  });

  test("inbound text metered once per MessageSid", async () => {
    const sid = `SM${hex(900)}`;
    const p = { AccountSid: AC, From: "+15553334444", To: MAIN, Body: "hi there", MessageSid: sid, NumMedia: "0" };
    const b0 = await balance();
    assert.equal((await hook("/webhooks/sms-inbound", p)).statusCode, 200);
    assert.equal((await hook("/webhooks/sms-inbound", p)).statusCode, 200);
    const e = await event(`in:${sid}`);
    assert.equal(e.category, "sms_inbound");
    assert.equal(await balance(), b0 - 7900);
  });

  test("a paused sub-account cannot send", async () => {
    await db.pool.query("UPDATE sub_accounts SET lifecycle_status = 'paused' WHERE id = 'S1'");
    try {
      const r = await sms("paused?");
      assert.equal(r.statusCode, 400, r.body);
      assert.match(r.json().error.message, /paused/);
    } finally {
      await db.pool.query("UPDATE sub_accounts SET lifecycle_status = NULL WHERE id = 'S1'");
    }
  });
});

describe("apps modules send through the metered paths", () => {
  test("documents, reputation, live chat and AI agents use conversations deliverSms / the email service (no own send path)", async () => {
    const fs = await import("node:fs");
    for (const f of ["documents/index.js", "reputation/index.js", "liveChat/index.js", "aiAgents/index.js"]) {
      const src = fs.readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
      assert.doesNotMatch(src, /\/Messages\.json|SendEmail|sesv2|createSesTransport/, `${f} sends on its own`);
    }
    // WhatsApp Cloud / Messenger (src/meta) meter through billing/metering.js themselves: usage, lock check, refunds
    const meta = fs.readFileSync(new URL("../src/meta/index.js", import.meta.url), "utf8");
    for (const fn of ["assertCanSend", "recordUsage", "refundFailedMessage"]) assert.ok(meta.includes(`${fn}(`),`src/meta does not call ${fn}`);
    const { deliverSms } = await import("../src/conversations/send.js");
    const { createConversationsContext } = await import("../src/conversations/context.js");
    const cx = createConversationsContext({ pool: db.pool, config: { credentialsKey: KEY, publicBaseUrl: BASE, twilioFetch: fakeFetch, billing } });
    await wallet(1_000_000);
    const sent = await deliverSms(cx, "S1", { to: "+15551112299", message: "Please sign" });
    const { rows } = await db.pool.query("SELECT category FROM usage_events WHERE provider_ref = $1", [sent.sid]);
    assert.equal(rows[0]?.category, "sms_outbound");
  });
});

describe("calls", () => {
  test("outbound call status: minutes rounded up, billed once; dialer gets Twilio timeLimit from the wallet", async () => {
    const callSid = `CA${hex(500)}`;
    await db.pool.query(
      "INSERT INTO activities (id, sub_account_id, agency_id, type, direction, status, provider_sid, data) VALUES ($1, 'S1', 'A1', 'call', 'outbound', 'initiated', $2, '{}')",
      [`call_${callSid}`, callSid],
    );
    const b0 = await balance();
    for (let i = 0; i < 2; i++) {
      const r = await hook("/webhooks/outbound-call-status?accountId=S1", { AccountSid: AC, CallSid: callSid, DialCallDuration: "61", DialCallStatus: "completed" });
      assert.equal(r.statusCode, 200, r.body);
    }
    const e = await event(callSid);
    assert.equal(e.category, "call_outbound");
    assert.equal(Number(e.units), 2);
    assert.equal(await balance(), b0 - 2 * 18000);

    const dial = await hook("/webhooks/voice-outbound", { AccountSid: AC, CallSid: `CA${hex(501)}`, To: "+15559990000", From: "client:agencyOwner", accountId: "S1" });
    assert.equal(dial.statusCode, 200, dial.body);
    assert.match(dial.body, /timeLimit="\d+"/);
    await wallet(0);
    const refused = await hook("/webhooks/voice-outbound", { AccountSid: AC, CallSid: `CA${hex(502)}`, To: "+15559990000", From: "client:agencyOwner", accountId: "S1" });
    assert.match(refused.body, /<Hangup/);
    assert.doesNotMatch(refused.body, /<Dial/);
    await wallet(1_000_000);
  });

  test("recording completed: recording minutes metered once", async () => {
    const recSid = `RE${hex(600)}`;
    const p = { AccountSid: AC, RecordingSid: recSid, RecordingStatus: "completed", RecordingDuration: "90", CallSid: `CA${hex(601)}` };
    const b0 = await balance();
    assert.equal((await hook("/webhooks/recording-status?accountId=S1", p)).statusCode, 200);
    assert.equal((await hook("/webhooks/recording-status?accountId=S1", p)).statusCode, 200);
    const e = await event(`rec:${recSid}`);
    assert.equal(e.category, "call_recording");
    assert.equal(Number(e.units), 2);
    assert.equal(await balance(), b0 - 2 * 2500);
  });
});

describe("email", () => {
  const transport = (fail = false) => ({
    defaultFrom: "no-reply@example.test", provider: "ses",
    async send() { if (fail) throw Object.assign(new Error("MessageRejected"), { retryable: false }); return { id: `ses-${Math.random()}`, provider: "ses" }; },
  });
  const make = (fail = false, env = {}) => createEmailService({ pool: db.pool, transport: transport(fail), env: { EMAIL_MAX_24H: "100000", EMAIL_MAX_RATE: "1000", ...env }, billing });

  test("platform SES: prepaid per email, refused with an empty wallet, given back when SES refuses", async () => {
    await wallet(1000);
    const mail = { accountId: "S1", to: "lead@example.test", subject: "Hi", text: "Hello", category: "workflow" };
    await make().send(mail);
    assert.equal(await balance(), 1000 - 675);
    await assert.rejects(make().send(mail), /wallet balance is too low/i);
    await wallet(1000);
    await assert.rejects(make(true).send(mail), /MessageRejected/);
    assert.equal(await balance(), 1000, "refused email released");
    await wallet(0);
    for (const category of ["notification", "security_code", "security_notice", "team_invite"]) await make().send({ ...mail, category });
    assert.equal(await balance(), 0, "the platform's own account emails are not metered or blocked");
  });

  test("a free trial sends a number of emails a day with an empty wallet, then is told why it stopped", async () => {
    const key = agencyKey("A1");
    const trial = async (trialEnd) => {
      const base = newAccountDoc(key, { agencyId: "A1", now: Date.now() });
      await db.pool.query("DELETE FROM billing_accounts WHERE id = $1", [key]);
      await insertAccount(db.pool, { ...base, status: "trialing", plan_id: "unlimited", trial_end: trialEnd });
    };
    const mail = { accountId: "S1", to: "lead@example.test", subject: "Hi", text: "Hello", category: "workflow" };
    process.env.TRIAL_EMAILS_PER_DAY = "2";
    try {
      await trial(Date.now() + 5 * 86400000);
      await make().send(mail);
      await assert.rejects(make(true).send(mail), /MessageRejected/); // given back: does not use up the allowance
      await make().send(mail);
      assert.equal(await balance(), 0, "nothing charged");
      await assert.rejects(make().send(mail), /free trial sends up to 2 emails a day/i);
      await trial(Date.now() - 1000);
      process.env.TRIAL_EMAILS_PER_DAY = "50";
      await assert.rejects(make().send(mail), /wallet balance is too low/i, "a trial that ended has no allowance");
      await wallet(0);
      await assert.rejects(make().send(mail), /wallet balance is too low/i, "a paying agency uses its wallet");
    } finally {
      delete process.env.TRIAL_EMAILS_PER_DAY;
      await wallet(0);
    }
  });

  test("EMAIL_BILLING_ACCOUNT=customer: metered with charge 0", async () => {
    await wallet(0);
    const r = await make(false, { EMAIL_BILLING_ACCOUNT: "customer" }).send({ accountId: "S1", to: "lead2@example.test", subject: "Hi", text: "Hello", category: "bulk" });
    const e = await event(r.id);
    assert.equal(e.category, "email");
    assert.equal(await balance(), 0);
    await wallet(1_000_000);
  });
});
