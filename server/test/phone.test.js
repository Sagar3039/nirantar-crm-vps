/**
 * Phone System on a real PostgreSQL with a FAKE Twilio (nothing leaves the machine): connecting credentials (verified,
 * sealed, dialer key + own TwiML App), number search / buy / assign / default / release, automatic webhook setup and
 * the write gate (TWILIO_WRITES, pg_accounts, numbers shared with Firebase sub-accounts), Messaging Services, the
 * hourly health check, call handling TwiML (ring modes, business hours, phone menu, forwarding, whisper, voicemail,
 * missed-call text-back) and the pure models.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth, USERS, SUBS } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { createSecretBox } from "../src/lib/secretBox.js";
import { createConversationsContext } from "../src/conversations/context.js";
import { twilioSignature } from "../src/conversations/twilio.js";
import * as repo from "../src/conversations/repo.js";
import { classifyUrl, firebaseNumberWebhooks, firebaseVoiceAppUrl, messagingServiceIssue, numberPlan, vpsNumberWebhooks } from "../src/phone/webhookConfig.js";
import { buildLegs, callSettings, isOpenAt, parseCallSettingsPatch, rotate } from "../src/phone/routingModel.js";
import { runPhoneHealth } from "../src/phone/health.js";
import { repointAccount } from "../src/phone/repoint.js";

const KEY = "33".repeat(32);
const BASE = "https://crm.test";
const hex = (n, len = 32) => n.toString(16).padStart(len, "0");
const AC = `AC${hex(0xa1)}`;
const TOKEN = "phone-auth-token";
const AC_FB = `AC${hex(0xb2)}`; // a Twilio account shared with a sub-account that stays on Firebase
const TOKEN_FB = "fb-token";
const FB_SMS = "https://us-central1-nirantarcrm.cloudfunctions.net/smsInbound";
const N_MAIN = "+15551110001";
const N_DEMO = "+15551110002";
const N_FB = "+15551110003";
const N_FOREIGN = "+15551110004";
const N_SVC = "+15551110005";
const N_SVC_OK = "+15551110006";
const N_SPARE = "+15551110007";

Object.assign(USERS, {
  ringA: { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], full_name: "Ring A" },
  ringB: { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], full_name: "Ring B", phone_number: "+15552220002", call_settings: { forward_calls_to: ["web_app", "my_phone"] } },
});
Object.assign(SUBS, { FB1: { id: "FB1", agency_id: "A1" } });

/* ---- fake Twilio ------------------------------------------------------------------------------------------------- */

let sidN = 0x1000;
const nextSid = (p) => `${p}${hex(++sidN)}`;
const tw = { calls: [], accounts: {}, failAuth: false };
function account(sid, token) {
  tw.accounts[sid] = { sid, token, numbers: [], apps: [], keys: [], services: [], available: [], messages: [] };
  return tw.accounts[sid];
}
const num = (phone, extra = {}) => ({ sid: nextSid("PN"), phone_number: phone, friendly_name: phone, sms_url: "", sms_method: "POST", status_callback: "", status_callback_method: "POST", voice_url: "", voice_method: "POST", capabilities: { sms: true, voice: true, mms: true }, ...extra });
const json = (status, body) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const SNAKE = { SmsUrl: "sms_url", SmsMethod: "sms_method", StatusCallback: "status_callback", StatusCallbackMethod: "status_callback_method", VoiceUrl: "voice_url", VoiceMethod: "voice_method", FriendlyName: "friendly_name" };
function applyParams(obj, body) {
  for (const [k, v] of Object.entries(body || {})) if (SNAKE[k]) obj[SNAKE[k]] = v;
  return obj;
}

async function fakeFetch(url, opts = {}) {
  const u = new URL(url);
  const method = opts.method || "GET";
  const body = opts.body ? Object.fromEntries(new URLSearchParams(opts.body)) : null;
  const [user, pass] = Buffer.from(String(opts.headers?.authorization || "").replace(/^Basic /, ""), "base64").toString().split(":");
  tw.calls.push({ method, url, body, user });
  // which account the caller authenticates as
  const authAcct = Object.values(tw.accounts).find((a) => (a.sid === user && a.token === pass) || a.keys.some((k) => k.sid === user && k.secret === pass));
  if (!authAcct || tw.failAuth) return json(401, { code: 20003, message: "Authenticate" });
  const p = u.pathname;
  let m;
  if (u.hostname === "pricing.twilio.com") return json(200, { price_unit: "USD", phone_number_prices: [{ number_type: "local", base_price: "1.15", current_price: "1.15" }, { number_type: "toll free", current_price: "2.15" }] });
  if (u.hostname === "messaging.twilio.com") {
    if (p === "/v1/Services") return json(200, { services: authAcct.services.map(({ numbers, ...s }) => s) });
    if ((m = /^\/v1\/Services\/(MG\w+)\/PhoneNumbers$/.exec(p))) return json(200, { phone_numbers: (authAcct.services.find((s) => s.sid === m[1])?.numbers || []).map((sid) => ({ sid })) });
  }
  if (p === "/2010-04-01/Accounts.json" && method === "POST") {
    const sub = account(nextSid("AC"), `subtoken-${sidN}`);
    sub.parent = authAcct.sid;
    return json(201, { sid: sub.sid, auth_token: sub.token, friendly_name: body.FriendlyName, status: "active" });
  }
  if (!(m = /^\/2010-04-01\/Accounts\/(AC\w+)(.*)$/.exec(p))) return json(404, { message: "not faked" });
  const a = tw.accounts[m[1]];
  if (!a || a !== authAcct) return json(404, { code: 20404, message: "not found" });
  const rest = m[2];
  if (rest === ".json") return json(200, { sid: a.sid, status: "active" });
  if (rest === "/IncomingPhoneNumbers.json" && method === "GET") {
    const want = u.searchParams.get("PhoneNumber");
    return json(200, { incoming_phone_numbers: a.numbers.filter((n) => !want || n.phone_number === want).map((n) => ({ ...n })) });
  }
  if (rest === "/IncomingPhoneNumbers.json" && method === "POST") {
    const av = a.available.find((x) => x.phone_number === body.PhoneNumber);
    if (!av) return json(400, { code: 21422, message: "not available" });
    if (av.needs_bundle && !body.BundleSid) return json(400, { code: 21649, message: "Bundle required" });
    const n = applyParams(num(body.PhoneNumber), body);
    a.numbers.push(n);
    a.available = a.available.filter((x) => x !== av);
    return json(201, { ...n });
  }
  if ((m = /^\/IncomingPhoneNumbers\/(PN\w+)\.json$/.exec(rest))) {
    const n = a.numbers.find((x) => x.sid === m[1]);
    if (!n) return json(404, { code: 20404, message: "no number" });
    if (method === "DELETE") { a.numbers = a.numbers.filter((x) => x !== n); return json(204); }
    applyParams(n, body);
    return json(200, { ...n });
  }
  if ((m = /^\/AvailablePhoneNumbers\/([A-Z]{2})\/(Local|TollFree|Mobile)\.json$/.exec(rest))) {
    const area = u.searchParams.get("AreaCode");
    return json(200, { available_phone_numbers: a.available.filter((x) => x.type === m[2] && (!area || x.phone_number.startsWith(`+1${area}`))).map(({ type, needs_bundle, ...x }) => x) });
  }
  if (rest === "/Keys.json") {
    if (user !== a.sid) return json(401, { code: 20003, message: "Keys need the auth token" });
    const k = { sid: nextSid("SK"), secret: `secret-${sidN}` };
    a.keys.push(k);
    return json(201, k);
  }
  if (rest.startsWith("/Applications.json") && method === "GET") {
    const fn = u.searchParams.get("FriendlyName");
    return json(200, { applications: a.apps.filter((x) => !fn || x.friendly_name === fn) });
  }
  if (rest === "/Applications.json" && method === "POST") {
    const app = applyParams({ sid: nextSid("AP") }, body);
    a.apps.push(app);
    return json(201, app);
  }
  if ((m = /^\/Applications\/(AP\w+)\.json$/.exec(rest))) {
    const app = a.apps.find((x) => x.sid === m[1]);
    if (!app) return json(404, { code: 20404, message: "no app" });
    if (method === "POST") applyParams(app, body);
    return json(200, { ...app });
  }
  if (rest === "/Messages.json") {
    const msg = { sid: nextSid("SM"), status: "queued", to: body.To, from: body.From, body: body.Body };
    a.messages.push(msg);
    return json(201, msg);
  }
  return json(404, { message: `not faked ${method} ${rest}` });
}

/* ---- app ---------------------------------------------------------------------------------------------------------- */

let db;
let app;
let offApp;
const box = createSecretBox(KEY);
const config = { logger: false, streamSecret: "s", corsOrigins: [], credentialsKey: KEY, publicBaseUrl: BASE, twilioFetch: fakeFetch, twilioWrites: true };
let A;
let FB;

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
  await app.ready();
  offApp = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { ...config, twilioWrites: false } });
  await offApp.ready();
  await db.pool.query("UPDATE backend_config SET pg_accounts = '{S1}' WHERE id = 'default'");
  A = account(AC, TOKEN);
  A.numbers.push(
    num(N_MAIN),
    num(N_DEMO, { sms_url: "https://demo.twilio.com/welcome/sms/reply", voice_url: "https://demo.twilio.com/welcome/voice/" }),
    num(N_FB, { sms_url: FB_SMS, voice_url: "https://us-central1-nirantarcrm.cloudfunctions.net/voiceInbound" }),
    num(N_FOREIGN, { sms_url: "https://other-crm.example/sms" }),
    num(N_SVC), num(N_SVC_OK), num(N_SPARE),
  );
  A.services.push(
    { sid: `MG${hex(1)}`, friendly_name: "Franchise Scopes 1", use_inbound_webhook_on_number: false, inbound_request_url: "https://old.example/inbound", numbers: [A.numbers[4].sid] },
    { sid: `MG${hex(2)}`, friendly_name: "Deferring", use_inbound_webhook_on_number: true, inbound_request_url: null, numbers: [A.numbers[5].sid] },
  );
  A.available.push({ phone_number: "+14155550100", friendly_name: "(415) 555-0100", locality: "San Francisco", region: "CA", iso_country: "US", capabilities: { SMS: true, MMS: true, voice: true }, address_requirements: "none", type: "Local" },
    { phone_number: "+12125550100", friendly_name: "(212) 555-0100", iso_country: "US", capabilities: { SMS: true, voice: true }, address_requirements: "none", type: "Local", needs_bundle: true });
  FB = account(AC_FB, TOKEN_FB);
  FB.numbers.push(num("+15553330001", { sms_url: FB_SMS }), num("+15553330002", { sms_url: "https://demo.twilio.com/x" }));
  // FB1 stays on Firebase and owns both numbers of AC_FB; S1 never touches them.
  await repo.upsertTwilioCredDoc(db.pool, box, "fb1", { sub_account_id: "FB1", agency_id: "A1", account_sid: AC_FB, auth_token: TOKEN_FB, default_number: "+15553330001", assigned_numbers: ["+15553330001", "+15553330002"] });
});
after(async () => {
  await app?.close();
  await offApp?.close();
  await db?.stop();
});

const req = (a, method, url, uid = "agencyOwner", body) => a.inject({ method, url, headers: auth(uid), ...(body !== undefined ? { payload: body } : {}) });
const ok = async (method, url, body, uid = "agencyOwner", code = 200, a = app) => {
  const r = await req(a, method, url, uid, body);
  assert.equal(r.statusCode, code, r.body);
  return r.json();
};
const fail = async (method, url, body, uid, code, a = app) => {
  const r = await req(a, method, url, uid, body);
  assert.equal(r.statusCode, code, r.body);
  return r.json().error || r.json();
};
const numberOf = (phone, acc = A) => acc.numbers.find((n) => n.phone_number === phone);
const callsTo = (re, method = null) => tw.calls.filter((c) => re.test(c.url) && (!method || c.method === method));
const form = (params) => new URLSearchParams(params).toString();
const hook = (path, params, { token = TOKEN, sig } = {}) => app.inject({
  method: "POST", url: path, payload: form(params),
  headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": sig ?? twilioSignature(token, `${BASE}${path}`, params) },
});
let callN = 0x5000;
const callSid = () => `CA${hex(++callN)}`;
const S1 = "/v1/accounts/S1/phone";

/* ---- pure ------------------------------------------------------------------------------------------------------------ */

describe("webhook addresses (pure)", () => {
  test("VPS and Firebase addresses; Firebase ones equal functions/src/lib/twilioWebhooks.js numberWebhooks()", () => {
    assert.deepEqual(vpsNumberWebhooks(BASE), {
      SmsUrl: `${BASE}/webhooks/sms-inbound`, SmsMethod: "POST", StatusCallback: `${BASE}/webhooks/sms-status`, StatusCallbackMethod: "POST", VoiceUrl: `${BASE}/webhooks/voice-inbound`, VoiceMethod: "POST",
    });
    assert.deepEqual(firebaseNumberWebhooks(), {
      SmsUrl: "https://us-central1-nirantarcrm.cloudfunctions.net/smsInbound", SmsMethod: "POST",
      StatusCallback: "https://us-central1-nirantarcrm.cloudfunctions.net/smsStatusCallback", StatusCallbackMethod: "POST",
      VoiceUrl: "https://us-central1-nirantarcrm.cloudfunctions.net/voiceInbound", VoiceMethod: "POST",
    });
    assert.equal(firebaseVoiceAppUrl(), "https://us-central1-nirantarcrm.cloudfunctions.net/voiceOutbound");
    assert.throws(() => vpsNumberWebhooks("http://crm.test"));
  });
  test("classifyUrl", () => {
    assert.equal(classifyUrl("", BASE), "empty");
    assert.equal(classifyUrl("https://demo.twilio.com/welcome/sms/reply", BASE), "demo");
    assert.equal(classifyUrl(`${BASE}/webhooks/sms-inbound`, BASE), "vps");
    assert.equal(classifyUrl(`${BASE}/staging/webhooks/sms-inbound`, BASE), "vps_other");
    assert.equal(classifyUrl(FB_SMS, BASE), "firebase");
    assert.equal(classifyUrl("https://smsinbound-abc-uc.a.run.app", BASE), "firebase");
    assert.equal(classifyUrl("https://other.example/x", BASE), "foreign");
  });
  test("numberPlan modes: repair keeps Firebase and other systems, repoint moves Firebase, rollback restores Firebase", () => {
    const demo = { sms_url: "https://demo.twilio.com/x", voice_url: "", status_callback: "" };
    assert.equal(numberPlan(demo, BASE, "repair").state, "needs_repair");
    assert.equal(numberPlan(demo, BASE, "repair").patch.SmsUrl, `${BASE}/webhooks/sms-inbound`);
    const fb = { sms_url: FB_SMS, voice_url: "https://us-central1-nirantarcrm.cloudfunctions.net/voiceInbound", status_callback: "" };
    const r = numberPlan(fb, BASE, "repair");
    assert.equal(r.state, "firebase");
    assert.equal(r.patch.SmsUrl, undefined, "repair never moves a Firebase address");
    assert.equal(r.patch.StatusCallback, `${BASE}/webhooks/sms-status`, "the empty status callback is still filled");
    const rp = numberPlan(fb, BASE, "repoint");
    assert.equal(rp.patch.SmsUrl, `${BASE}/webhooks/sms-inbound`);
    assert.equal(rp.patch.VoiceUrl, `${BASE}/webhooks/voice-inbound`);
    assert.equal(numberPlan({ sms_url: "https://x.example/a" }, BASE, "repoint").state, "elsewhere");
    assert.equal(numberPlan({ sms_url: "https://x.example/a" }, BASE, "assign").state, "elsewhere");
    assert.ok(numberPlan({ sms_url: "https://x.example/a" }, BASE, "assign", { force: true }).patch.SmsUrl);
    const onVps = { ...vpsNumberWebhooks(BASE) };
    const vpsNum = { sms_url: onVps.SmsUrl, sms_method: "POST", voice_url: onVps.VoiceUrl, voice_method: "POST", status_callback: onVps.StatusCallback };
    assert.deepEqual([numberPlan(vpsNum, BASE, "repair").state, numberPlan(vpsNum, BASE, "repair").patch], ["ok", null]);
    const back = numberPlan(vpsNum, BASE, "rollback");
    assert.equal(back.patch.SmsUrl, FB_SMS);
    assert.equal(back.patch.StatusCallback, "https://us-central1-nirantarcrm.cloudfunctions.net/smsStatusCallback");
    assert.equal(numberPlan({ sms_url: "https://x.example/a" }, BASE, "rollback").state, "elsewhere", "rollback leaves other systems alone");
  });
  test("Messaging Service: defer to sender is fine, anything else is explained, never changed", () => {
    assert.equal(messagingServiceIssue({ sid: "MG1", use_inbound_webhook_on_number: true }, BASE), null);
    assert.equal(messagingServiceIssue({ sid: "MG1", use_inbound_webhook_on_number: false, inbound_request_url: `${BASE}/webhooks/sms-inbound` }, BASE), null);
    const i = messagingServiceIssue({ sid: "MG1", friendly_name: "Shared", use_inbound_webhook_on_number: false, inbound_request_url: "https://old.example/in" }, BASE);
    assert.match(i.message, /Defer to sender's webhook/);
    assert.match(i.message, /old\.example/);
  });
});

describe("call handling settings (pure)", () => {
  test("defaults, imported Firebase keys, explicit missed-call switch", () => {
    const s = callSettings({});
    assert.equal(s.timeout, 20);
    assert.equal(s.routing.mode, "simultaneous");
    assert.equal(s.missed_text, false);
    const f = callSettings({ incoming_call_timeout: 35, voicemail_message: "Leave a note", auto_missed_call_text_back: true });
    assert.equal(f.timeout, 35);
    assert.equal(f.voicemail_text, "Leave a note");
    assert.equal(f.missed_text, true);
    assert.equal(callSettings({ incoming_call_timeout: 999 }).timeout, 20);
  });
  test("patch validation uses the page's words", () => {
    assert.throws(() => parseCallSettingsPatch({ incoming_call_timeout: 2 }), /between 5 and 120/);
    assert.throws(() => parseCallSettingsPatch({ call_routing: { mode: "lottery" } }), /Ring mode/);
    assert.throws(() => parseCallSettingsPatch({ call_routing: { forward_numbers: ["555"] } }), /international format/);
    assert.throws(() => parseCallSettingsPatch({ call_routing: { business_hours: { timezone: "Mars/Base" } } }), /time zone/);
    assert.throws(() => parseCallSettingsPatch({ call_routing: { business_hours: { hours: { mon: [["18:00", "09:00"]] } } } }), /end after the start/);
    assert.throws(() => parseCallSettingsPatch({ call_routing: { ivr: { enabled: true, options: [{ digit: "1", action: "ring" }, { digit: "1", action: "voicemail" }] } } }), /used twice/);
    assert.throws(() => parseCallSettingsPatch({ call_routing: { ivr: { enabled: true, options: [{ digit: "2", action: "forward" }] } } }), /forward to/);
    assert.throws(() => parseCallSettingsPatch({ voicemail_greeting_url: "http://x.test/a.mp3" }), /https/);
    const p = parseCallSettingsPatch({ call_routing: { mode: "round_robin", users: ["a", "b"], forward_numbers: ["+1 (415) 555-0100"] } });
    assert.deepEqual(p.call_routing.forward_numbers, ["+14155550100"]);
  });
  test("business hours in the sub-account's time zone", () => {
    const bh = { enabled: true, timezone: "Asia/Kolkata", hours: { mon: [["09:00", "17:00"]], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] } };
    assert.equal(isOpenAt(bh, new Date("2026-11-30T05:00:00Z")), true, "Monday 10:30 IST");
    assert.equal(isOpenAt(bh, new Date("2026-11-30T12:00:00Z")), false, "Monday 17:30 IST");
    assert.equal(isOpenAt(bh, new Date("2026-12-01T05:00:00Z")), false, "Tuesday");
    assert.equal(isOpenAt({ enabled: false }, new Date()), true);
  });
  test("ring legs: simultaneous, sequential, round robin, dedicated line, forwarding numbers", () => {
    const takers = [
      { uid: "a", data: {} },
      { uid: "b", data: { phone_number: "+15550000002", call_settings: { forward_calls_to: ["my_phone"] } } },
      { uid: "c", data: { call_settings: { inbound_number: "+15559990000" } } },
    ];
    assert.deepEqual(buildLegs({ takers, to: "+15551110001", mode: "simultaneous", numbers: ["+15557770000"] }), [{ clients: ["a", "c"], numbers: ["+15550000002", "+15557770000"] }]);
    assert.deepEqual(buildLegs({ takers, to: "+15551110001", mode: "sequential", users: ["b", "a"] }), [{ clients: [], numbers: ["+15550000002"] }, { clients: ["a"], numbers: [] }]);
    assert.deepEqual(buildLegs({ takers, to: "+15551110001", mode: "round_robin", start: 1 }).map((l) => l.clients.concat(l.numbers)), [["+15550000002"], ["c"], ["a"]]);
    assert.deepEqual(buildLegs({ takers, to: "+15559990000", mainNumber: "+15551110001", mode: "sequential" }), [{ clients: ["c"], numbers: [] }], "the person whose own line was called");
    assert.deepEqual(rotate([1, 2, 3], 4), [2, 3, 1]);
  });
});

/* ---- API ---------------------------------------------------------------------------------------------------------------- */

describe("connecting Twilio", () => {
  test("wrong token refused; right one verified, sealed, dialer key + own TwiML App created; no secrets returned", async () => {
    const bad = await fail("POST", `${S1}/credentials`, { account_sid: AC, auth_token: "nope" }, "agencyOwner", 412);
    assert.match(bad.message, /did not accept/);
    await fail("POST", `${S1}/credentials`, { account_sid: AC, auth_token: TOKEN }, "staff", 403);
    const r = await ok("POST", `${S1}/credentials`, { account_sid: AC, auth_token: TOKEN, default_country_code: "1" });
    assert.equal(r.warning, null);
    assert.equal(r.status.connected, true);
    assert.equal(r.status.voice_configured, true);
    assert.equal(r.status.twilio_changes.allowed, true);
    assert.doesNotMatch(JSON.stringify(r), new RegExp(`${TOKEN}|secret-`));
    const row = (await db.pool.query("SELECT * FROM twilio_credentials WHERE cred_key = 'S1'")).rows[0];
    assert.match(row.auth_token_enc, /^v1\./);
    assert.match(row.api_secret_enc, /^v1\./);
    assert.equal(A.keys.length, 1);
    const appRow = A.apps.find((x) => x.sid === row.twiml_app_sid);
    assert.equal(appRow.friendly_name, "Nirantar CRM - S1");
    assert.equal(appRow.voice_url, `${BASE}/webhooks/voice-outbound`);
    const st = await ok("GET", `${S1}/status`, undefined, "staff");
    assert.equal(st.account_sid_masked.slice(0, 6), AC.slice(0, 6));
    assert.doesNotMatch(JSON.stringify(st), new RegExp(AC));
  });

  test("a TwiML App shared with another sub-account is never repointed: the sub-account gets its own", async () => {
    const shared = { sid: `AP${hex(0xeee)}`, friendly_name: "old shared", voice_url: "https://us-central1-nirantarcrm.cloudfunctions.net/voiceOutbound" };
    A.apps.push(shared);
    await repo.upsertTwilioCredDoc(db.pool, box, "fb1b", { sub_account_id: "FB2", agency_id: "A1", account_sid: AC, auth_token: TOKEN, twiml_app_sid: shared.sid });
    await db.pool.query("UPDATE twilio_credentials SET twiml_app_sid = $1 WHERE cred_key = 'S1'", [shared.sid]);
    const r = await ok("POST", `${S1}/voice-app`, {});
    assert.notEqual(r.twiml_app_sid, shared.sid);
    assert.equal(shared.voice_url, "https://us-central1-nirantarcrm.cloudfunctions.net/voiceOutbound", "the shared app is untouched");
    assert.equal(A.apps.filter((x) => x.friendly_name === "Nirantar CRM - S1").length, 1, "the existing own app is reused");
    await db.pool.query("DELETE FROM twilio_credentials WHERE cred_key = 'FB2'");
  });

  test("validate lists numbers without saving", async () => {
    const r = await ok("POST", `${S1}/validate`, { account_sid: AC, auth_token: TOKEN });
    assert.equal(r.numbers.length, A.numbers.length);
  });
});

describe("numbers", () => {
  test("assign points the number at the VPS (all three addresses) and marks it vps", async () => {
    const before = tw.calls.length;
    const r = await ok("POST", `${S1}/numbers/assign`, { phoneNumber: N_MAIN });
    assert.equal(r.state, "ok");
    const n = numberOf(N_MAIN);
    assert.equal(n.sms_url, `${BASE}/webhooks/sms-inbound`);
    assert.equal(n.status_callback, `${BASE}/webhooks/sms-status`);
    assert.equal(n.voice_url, `${BASE}/webhooks/voice-inbound`);
    assert.ok(tw.calls.slice(before).some((c) => c.method === "POST" && c.url.endsWith(`/IncomingPhoneNumbers/${n.sid}.json`)));
    const a = (await db.pool.query("SELECT * FROM phone_number_assignments WHERE sub_account_id = 'S1' AND digits = '15551110001'")).rows[0];
    assert.equal(a.webhook_target, "vps");
    assert.equal(a.is_default, true, "first number becomes the default");
    const log = (await db.pool.query("SELECT * FROM twilio_change_log WHERE action = 'configure_number' AND target = $1", [N_MAIN])).rows;
    assert.equal(log.length, 1);
    assert.equal(log[0].actor, "agencyOwner");
  });

  test("a number in a Messaging Service that does not defer: assigned, warned, the service untouched", async () => {
    const r = await ok("POST", `${S1}/numbers/assign`, { phoneNumber: N_SVC });
    assert.equal(r.state, "messaging_service");
    assert.match(r.warning, /Franchise Scopes 1/);
    assert.ok(!tw.calls.some((c) => c.url.includes("messaging.twilio.com") && c.method === "POST"), "no Messaging Service write");
    const d = await ok("POST", `${S1}/numbers/assign`, { phoneNumber: N_SVC_OK });
    assert.equal(d.state, "ok", "a deferring service is fine");
  });

  test("numbers of another system / Firebase / Twilio's demo: page load repairs only the safe ones", async () => {
    for (const n of [N_DEMO, N_FB, N_FOREIGN]) await db.pool.query("UPDATE twilio_credentials SET assigned_numbers = array_append(assigned_numbers, $1) WHERE cred_key = 'S1'", [n]);
    const cred = await repo.getCredExact(db.pool, box, "S1");
    await repo.syncAssignments(db.pool, (await db.pool.query("SELECT * FROM twilio_credentials WHERE cred_key = 'S1'")).rows[0]);
    assert.ok(cred);
    const r = await ok("GET", `${S1}/numbers`, undefined, "staff");
    assert.equal(r.receiving[N_MAIN], "ok");
    assert.equal(r.receiving[N_DEMO], "repaired");
    assert.equal(r.receiving[N_FB], "firebase");
    assert.equal(r.receiving[N_FOREIGN], "elsewhere");
    assert.equal(r.receiving[N_SVC], "messaging_service");
    assert.equal(numberOf(N_DEMO).sms_url, `${BASE}/webhooks/sms-inbound`);
    assert.equal(numberOf(N_FB).sms_url, FB_SMS, "Firebase address kept (the cutover's repoint moves it)");
    assert.equal(numberOf(N_FOREIGN).sms_url, "https://other-crm.example/sms");
    assert.ok(r.available.some((x) => x.phone_number === N_SPARE));
    const st = await ok("GET", `${S1}/status`);
    assert.equal(st.receiving[N_DEMO], "repaired");
    assert.equal(st.health.find((h) => h.phone_number === N_SVC).messaging_service.name, "Franchise Scopes 1");
  });

  test("repair (admin) re-points the sub-account's own numbers, still not another system's", async () => {
    const r = await ok("POST", `${S1}/webhooks/repair`, {});
    assert.equal(r.receiving[N_FB], "ok");
    assert.equal(numberOf(N_FB).sms_url, `${BASE}/webhooks/sms-inbound`);
    assert.equal(r.receiving[N_FOREIGN], "elsewhere");
    await fail("POST", `${S1}/webhooks/repair`, {}, "staff", 403);
  });

  test("default number and country", async () => {
    await ok("POST", `${S1}/numbers/default`, { phoneNumber: N_DEMO });
    let st = await ok("GET", `${S1}/status`);
    assert.equal(st.default_number, N_DEMO);
    assert.equal(st.assigned_numbers[0], N_DEMO);
    await ok("POST", `${S1}/numbers/default`, { phoneNumber: N_MAIN });
    await ok("POST", `${S1}/country`, { countryCode: "1" });
    st = await ok("GET", `${S1}/status`);
    assert.equal(st.saved_country_code, "1");
    // Numbers without "+" follow the sub-account's location (owner, 2026-12), here India: not the saved code.
    assert.equal(st.default_country_code, "91");
    await fail("POST", `${S1}/numbers/default`, { phoneNumber: N_MAIN }, "staff", 403);
  });

  test("page loads reuse the numbers answer for a minute; a change or ?fresh=1 asks Twilio again", async () => {
    // The dialer loads GET .../numbers on every page; each live answer is several Twilio round trips (1.5-5.5 s on production).
    const twilioReads = () => tw.calls.filter((c) => c.url.includes("/IncomingPhoneNumbers.json") && c.method === "GET").length;
    const first = await ok("GET", `${S1}/numbers`, undefined, "staff");
    const n1 = twilioReads();
    const again = await ok("GET", `${S1}/numbers`, undefined, "staff");
    assert.equal(twilioReads(), n1, "second page load within the minute: no Twilio call");
    assert.deepEqual(again.assigned, first.assigned);
    await ok("GET", `${S1}/numbers?fresh=1`, undefined, "staff");
    assert.equal(twilioReads(), n1 + 1, "?fresh=1 asks Twilio");
    await ok("POST", `${S1}/numbers/default`, { phoneNumber: N_DEMO });
    const changed = await ok("GET", `${S1}/numbers`, undefined, "staff");
    assert.equal(twilioReads(), n1 + 2, "a saved change is visible at once");
    assert.equal(changed.defaultNumber, N_DEMO);
    await ok("POST", `${S1}/numbers/default`, { phoneNumber: N_MAIN });
  });

  test("a number not in the Twilio account is refused; staff cannot assign", async () => {
    await fail("POST", `${S1}/numbers/assign`, { phoneNumber: "+15559998888" }, "agencyOwner", 400);
    await fail("POST", `${S1}/numbers/assign`, { phoneNumber: N_SPARE }, "staff", 403);
  });

  test("a number also owned by a sub-account still on Firebase is never repointed", async () => {
    await repo.upsertTwilioCredDoc(db.pool, box, "fb3", { sub_account_id: "FB3", agency_id: "A1", account_sid: AC, auth_token: TOKEN, assigned_numbers: [N_SPARE] });
    const before = numberOf(N_SPARE).sms_url;
    const r = await fail("POST", `${S1}/numbers/assign`, { phoneNumber: N_SPARE }, "agencyOwner", 409);
    assert.match(r.message, /old system/);
    assert.equal(numberOf(N_SPARE).sms_url, before);
    await db.pool.query("DELETE FROM phone_number_assignments WHERE sub_account_id = 'FB3'");
    await db.pool.query("DELETE FROM twilio_credentials WHERE cred_key = 'FB3'");
  });

  test("write gate: TWILIO_WRITES off or a Firebase sub-account -> saved here, Twilio untouched, reason given", async () => {
    const before = tw.calls.filter((c) => c.method !== "GET").length;
    const r = await ok("POST", `${S1}/numbers/assign`, { phoneNumber: N_SPARE }, "agencyOwner", 200, offApp);
    assert.equal(r.state, "not_configured");
    assert.match(r.warning, /TWILIO_WRITES/);
    assert.equal(tw.calls.filter((c) => c.method !== "GET").length, before);
    await fail("POST", `${S1}/numbers/buy`, { phoneNumber: "+14155550100", confirm: true }, "agencyOwner", 412, offApp);
    await db.pool.query("UPDATE backend_config SET pg_accounts = '{}' WHERE id = 'default'");
    const r2 = await ok("POST", `${S1}/numbers/unassign`, { phoneNumber: N_SPARE });
    assert.ok(r2.success);
    const r3 = await ok("POST", `${S1}/numbers/assign`, { phoneNumber: N_SPARE });
    assert.match(r3.warning, /old system/);
    assert.equal(tw.calls.filter((c) => c.method !== "GET").length, before);
    await db.pool.query("UPDATE backend_config SET pg_accounts = '{S1}' WHERE id = 'default'");
    await ok("POST", `${S1}/numbers/unassign`, { phoneNumber: N_SPARE });
  });

  test("search by area code with the monthly price; buy needs confirm; bought number is set up and assigned", async () => {
    const s = await ok("GET", `${S1}/available?country=US&type=local&area_code=415&sms=1`);
    assert.equal(s.numbers.length, 1);
    assert.equal(s.numbers[0].phone_number, "+14155550100");
    assert.deepEqual(s.numbers[0].capabilities, { sms: true, mms: true, voice: true });
    assert.deepEqual(s.price, { monthly: 1.15, unit: "USD" });
    const q = callsTo(/AvailablePhoneNumbers\/US\/Local\.json/)[0];
    assert.match(q.url, /AreaCode=415/);
    assert.match(q.url, /SmsEnabled=true/);
    await fail("POST", `${S1}/numbers/buy`, { phoneNumber: "+14155550100" }, "agencyOwner", 400);
    await fail("POST", `${S1}/numbers/buy`, { phoneNumber: "+14155550100", confirm: true }, "staff", 403);
    const r = await ok("POST", `${S1}/numbers/buy`, { phoneNumber: "+14155550100", country: "US", type: "local", confirm: true });
    assert.equal(r.state, "ok");
    const buy = callsTo(/IncomingPhoneNumbers\.json$/, "POST")[0];
    assert.equal(buy.body.SmsUrl, `${BASE}/webhooks/sms-inbound`);
    assert.equal(buy.body.VoiceUrl, `${BASE}/webhooks/voice-inbound`);
    assert.equal(buy.body.StatusCallback, `${BASE}/webhooks/sms-status`);
    const st = await ok("GET", `${S1}/status`);
    assert.ok(st.assigned_numbers.includes("+14155550100"));
    const b2 = await fail("POST", `${S1}/numbers/buy`, { phoneNumber: "+12125550100", confirm: true }, "agencyOwner", 502);
    assert.match(b2.message, /regulatory bundle/);
  });

  test("release: typed confirmation, only own numbers, then gone at Twilio and here", async () => {
    await fail("POST", `${S1}/numbers/release`, { phoneNumber: "+14155550100", confirm: "+1415" }, "agencyOwner", 400);
    await fail("POST", `${S1}/numbers/release`, { phoneNumber: N_SPARE, confirm: N_SPARE }, "agencyOwner", 400);
    await ok("POST", `${S1}/numbers/release`, { phoneNumber: "+14155550100", confirm: "+14155550100" });
    assert.equal(numberOf("+14155550100"), undefined);
    const st = await ok("GET", `${S1}/status`);
    assert.ok(!st.assigned_numbers.includes("+14155550100"));
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM twilio_change_log WHERE action = 'release_number'")).rows[0].n, 1);
  });

  test("Twilio subaccount: agency owner only, created under the agency's Twilio, voice set up", async () => {
    await db.pool.query("INSERT INTO sub_accounts (id, agency_id, name) VALUES ('S9', 'A1', 'Nine') ON CONFLICT DO NOTHING");
    SUBS.S9 = { id: "S9", agency_id: "A1" };
    await db.pool.query("UPDATE backend_config SET pg_accounts = '{S1,S9}' WHERE id = 'default'");
    const r0 = await fail("POST", "/v1/accounts/S9/phone/twilio-subaccount", {}, "agencyOwner", 412);
    assert.match(r0.message, /agency's Twilio/);
    await repo.upsertTwilioCredDoc(db.pool, box, "agdef", { sub_account_id: "agency_default:A1", agency_id: "A1", account_sid: AC, auth_token: TOKEN });
    await fail("POST", "/v1/accounts/S9/phone/twilio-subaccount", {}, "subAdmin", 403);
    const r = await ok("POST", "/v1/accounts/S9/phone/twilio-subaccount", {});
    assert.equal(r.warning, null);
    const cred = await repo.getCredExact(db.pool, box, "S9");
    assert.notEqual(cred.account_sid, AC);
    assert.equal(cred.parent_account_sid, AC);
    assert.ok(cred.api_key_sid && cred.twiml_app_sid);
    await fail("POST", "/v1/accounts/S9/phone/twilio-subaccount", {}, "agencyOwner", 409);
    await db.pool.query("DELETE FROM twilio_credentials WHERE cred_key = 'agency_default:A1'");
  });
});

/* ---- call handling -------------------------------------------------------------------------------------------------- */

const setCall = (body) => ok("PATCH", `${S1}/call-settings`, body);
const inboundCall = (extra = {}) => {
  const sid = callSid();
  return hook("/webhooks/voice-inbound", { AccountSid: AC, CallSid: sid, From: extra.From || "+15558880001", To: N_MAIN }).then((r) => ({ r, sid, xml: r.body }));
};
const qs = (path, q) => `${path}?${new URLSearchParams(q)}`;

describe("call handling (TwiML)", () => {
  test("settings: admin saves, everyone reads, people list for the page", async () => {
    await fail("PATCH", `${S1}/call-settings`, { incoming_call_timeout: 30 }, "staff", 403);
    await fail("PATCH", `${S1}/call-settings`, { incoming_call_timeout: 1 }, "agencyOwner", 400);
    const r = await setCall({ incoming_call_timeout: 30, call_routing: { mode: "simultaneous", users: ["ringA", "ringB"], forward_numbers: ["+15557770001"] } });
    assert.equal(r.settings.timeout, 30);
    const g = await ok("GET", `${S1}/call-settings`, undefined, "staff");
    assert.ok(g.people.some((p) => p.uid === "ringB" && p.forwards_to_phone));
  });

  test("simultaneous: the chosen people (browser + mobile) and the forwarding number ring together", async () => {
    const { r, xml } = await inboundCall();
    assert.equal(r.statusCode, 200);
    assert.match(xml, /<Dial timeout="30" action="https:\/\/crm\.test\/webhooks\/voicemail-greeting\?/);
    assert.match(xml, /<Number [^>]*>\+15552220002<\/Number><Number [^>]*>\+15557770001<\/Number>/);
    assert.match(xml, /<Identity>ringA<\/Identity>/);
    assert.match(xml, /<Identity>ringB<\/Identity>/);
    assert.doesNotMatch(xml, /<Identity>agencyOwner<\/Identity>/);
  });

  test("sequential: one at a time, the next step continues the plan, answered stops, last goes to voicemail", async () => {
    await setCall({ call_routing: { mode: "sequential", ring_seconds_each: 10, users: ["ringA", "ringB"], forward_numbers: [] } });
    const { sid, xml } = await inboundCall();
    assert.match(xml, /<Dial timeout="10" action="https:\/\/crm\.test\/webhooks\/voice-route-next\?accountId=S1&amp;callSid=CA\w+&amp;step=1"/);
    assert.match(xml, /<Identity>ringA<\/Identity>/);
    assert.doesNotMatch(xml, /ringB/);
    const next = await hook(qs("/webhooks/voice-route-next", { accountId: "S1", callSid: sid, step: 1 }), { AccountSid: AC, CallSid: sid, DialCallStatus: "no-answer" });
    assert.equal(next.statusCode, 200);
    assert.match(next.body, /<Identity>ringB<\/Identity>/);
    assert.match(next.body, /<Number [^>]*>\+15552220002<\/Number>/);
    assert.match(next.body, /action="https:\/\/crm\.test\/webhooks\/voicemail-greeting/, "last step -> voicemail");
    const done = await hook(qs("/webhooks/voice-route-next", { accountId: "S1", callSid: sid, step: 1 }), { AccountSid: AC, CallSid: sid, DialCallStatus: "completed", DialCallDuration: "42" });
    assert.equal(done.body, '<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
    const act = (await db.pool.query("SELECT status FROM activities WHERE id = $1", [`call_${sid}`])).rows[0];
    assert.equal(act.status, "completed");
    const forged = await hook(qs("/webhooks/voice-route-next", { accountId: "S1", callSid: sid, step: 1 }), { AccountSid: AC, CallSid: sid }, { sig: "bad" });
    assert.equal(forged.statusCode, 403);
    const otherScope = await hook(qs("/webhooks/voice-route-next", { accountId: "FB1", callSid: sid, step: 1 }), { AccountSid: AC, CallSid: sid });
    assert.equal(otherScope.statusCode, 403);
  });

  test("round robin: each new call starts with the next person", async () => {
    await setCall({ call_routing: { mode: "round_robin", users: ["ringA", "ringB"] } });
    const first = (await inboundCall()).xml.match(/<Identity>(\w+)<\/Identity>/)[1];
    const second = (await inboundCall()).xml.match(/<Identity>(\w+)<\/Identity>/)[1];
    const third = (await inboundCall()).xml.match(/<Identity>(\w+)<\/Identity>/)[1];
    assert.notEqual(first, second);
    assert.equal(first, third);
  });

  test("after hours: voicemail, or forward to the after-hours number", async () => {
    const closed = Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((d) => [d, []]));
    await setCall({ call_routing: { mode: "simultaneous", users: ["ringA"], business_hours: { enabled: true, timezone: "Asia/Kolkata", hours: closed }, after_hours: { action: "voicemail", message: "We are closed." } } });
    let { xml } = await inboundCall();
    assert.match(xml, /<Say>We are closed\.<\/Say><Redirect>https:\/\/crm\.test\/webhooks\/voicemail-greeting\?[^<]*reason=after_hours/);
    await setCall({ call_routing: { mode: "simultaneous", users: ["ringA"], business_hours: { enabled: true, timezone: "Asia/Kolkata", hours: closed }, after_hours: { action: "forward", number: "+15556660000" } } });
    ({ xml } = await inboundCall());
    assert.match(xml, /<Dial timeout="30" action="https:\/\/crm\.test\/webhooks\/voicemail-greeting[^"]*"><Number>\+15556660000<\/Number><\/Dial>/);
    const open = Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((d) => [d, [["00:00", "23:59"]]]));
    await setCall({ call_routing: { mode: "simultaneous", users: ["ringA"], business_hours: { enabled: true, timezone: "UTC", hours: open } } });
    ({ xml } = await inboundCall());
    assert.match(xml, /<Identity>ringA<\/Identity>/);
  });

  test("phone menu: press 1 rings sales, 2 forwards, 3 voicemail, a wrong key asks again", async () => {
    await setCall({ call_routing: { mode: "simultaneous", users: [], business_hours: { enabled: false }, ivr: { enabled: true, greeting: "Press 1 for sales, 2 for the shop, 3 for voicemail.", options: [
      { digit: "1", label: "Sales", action: "ring", users: ["ringB"] }, { digit: "2", label: "Shop", action: "forward", number: "+15554440000" }, { digit: "3", action: "voicemail" },
    ] } } });
    const { sid, xml } = await inboundCall();
    assert.match(xml, /<Gather input="dtmf" numDigits="1" timeout="6" action="https:\/\/crm\.test\/webhooks\/voice-ivr\?[^"]*" method="POST"><Say>Press 1 for sales/);
    const url = (q) => qs("/webhooks/voice-ivr", { accountId: "S1", callSid: sid, from: "+15558880001", ...q });
    const one = await hook(url({}), { AccountSid: AC, CallSid: sid, Digits: "1" });
    assert.match(one.body, /<Identity>ringB<\/Identity>/);
    assert.doesNotMatch(one.body, /ringA/);
    const two = await hook(url({}), { AccountSid: AC, CallSid: sid, Digits: "2" });
    assert.match(two.body, /<Dial timeout="30"[^>]*><Number>\+15554440000<\/Number>/);
    const three = await hook(url({}), { AccountSid: AC, CallSid: sid, Digits: "3" });
    assert.match(three.body, /<Redirect>https:\/\/crm\.test\/webhooks\/voicemail-greeting/);
    const wrong = await hook(url({}), { AccountSid: AC, CallSid: sid, Digits: "9" });
    assert.match(wrong.body, /Sorry, that is not an option/);
    const act = (await db.pool.query("SELECT data FROM activities WHERE id = $1", [`call_${sid}`])).rows[0];
    assert.equal(act.data.ivr_digit, "3", "the last choice is kept on the call (a wrong key is not)");
    await setCall({ call_routing: { ivr: { enabled: false } } });
  });

  test("whisper: the person who answers hears who is calling (signed requests only)", async () => {
    await db.pool.query("INSERT INTO contacts (id, sub_account_id, first_name, last_name, phone) VALUES ('cw1', 'S1', 'Wendy', 'Whisper', '+15558880077')");
    await setCall({ call_routing: { mode: "simultaneous", users: ["ringA"], whisper: { enabled: true, text: "Call from {{contact.name}}." } } });
    const { sid, xml } = await inboundCall({ From: "+15558880077" });
    assert.match(xml, /<Client url="https:\/\/crm\.test\/webhooks\/call-whisper\?accountId=S1&amp;callSid=/);
    const path = qs("/webhooks/call-whisper", { accountId: "S1", callSid: sid });
    const w = await hook(path, { AccountSid: AC, CallSid: callSid() });
    assert.match(w.body, /<Say>Call from Wendy Whisper\.<\/Say>/);
    const unsigned = await hook(path, { AccountSid: AC }, { sig: "x" });
    assert.equal(unsigned.statusCode, 200);
    assert.doesNotMatch(unsigned.body, /Wendy/);
    await setCall({ call_routing: { whisper: { enabled: false } } });
  });

  test("who picked up is kept on the call, once, from signed requests", async () => {
    await setCall({ call_routing: { mode: "simultaneous", users: ["ringA", "ringB"] } });
    await db.pool.query("INSERT INTO phone_number_labels (sub_account_id, digits, phone_number, source, campaign) VALUES ('S1', $1, $2, 'Google Ads', 'Spring')", [N_MAIN.slice(-10), N_MAIN]);
    const { sid, xml } = await inboundCall({ From: "+15558880055" });
    assert.match(xml, /<Client statusCallbackEvent="answered" statusCallback="https:\/\/crm\.test\/webhooks\/call-answered\?accountId=S1&amp;callSid=/);
    const row = async () => (await db.pool.query("SELECT a.data, c.source FROM activities a LEFT JOIN contacts c ON c.id = a.contact_id WHERE a.id = $1", [`call_${sid}`])).rows[0];
    assert.equal((await row()).data.tracking.campaign, "Spring");
    assert.equal((await row()).source, "Google Ads", "a new contact gets the number's source");
    const path = qs("/webhooks/call-answered", { accountId: "S1", callSid: sid });
    const post = (to, o) => hook(path, { AccountSid: AC, CallSid: callSid(), CallStatus: "in-progress", To: to }, o);
    assert.equal((await post("client:ringA", { sig: "bad" })).statusCode, 403);
    assert.equal((await row()).data.answered_by, undefined);
    assert.equal((await post("client:outsider")).statusCode, 204);
    assert.equal((await row()).data.answered_by, undefined, "only people who take calls here");
    await post("client:ringB");
    await post("client:ringA");
    assert.equal((await row()).data.answered_by, "ringB");
    await db.pool.query("DELETE FROM phone_number_labels");
  });

  test("voicemail greeting (spoken / recorded / off) and missed-call text-back once per call", async () => {
    await setCall({ call_routing: { mode: "simultaneous", users: ["ringA"] }, voicemail_message: "You reached Sub One.", auto_missed_call_text_back: true, missed_call_text_back_message: "Hi {{contact.first_name}}, sorry we missed you at {{location.name}}." });
    await db.pool.query("INSERT INTO contacts (id, sub_account_id, first_name, phone) VALUES ('cm1', 'S1', 'Mia', '+15558880099')");
    const { sid } = await inboundCall({ From: "+15558880099" });
    const vmPath = qs("/webhooks/voicemail-greeting", { accountId: "S1", from: "+15558880099", callSid: sid });
    const params = { AccountSid: AC, CallSid: sid, DialCallStatus: "no-answer", From: "+15558880099", To: N_MAIN };
    const before = A.messages.length;
    const vm = await hook(vmPath, params);
    assert.match(vm.body, /<Say>You reached Sub One\.<\/Say><Record action="https:\/\/crm\.test\/webhooks\/voicemail-recorded/);
    assert.equal(A.messages.length, before + 1);
    const text = A.messages.at(-1);
    assert.equal(text.to, "+15558880099");
    assert.equal(text.from, N_MAIN, "from the number they called");
    assert.equal(text.body, "Hi Mia, sorry we missed you at Sub One.");
    await hook(vmPath, params);
    assert.equal(A.messages.length, before + 1, "a repeated callback does not text twice");
    const act = (await db.pool.query("SELECT status, data FROM activities WHERE id = $1", [`call_${sid}`])).rows[0];
    assert.equal(act.status, "missed");
    assert.equal(act.data.missed_text_sent, true);
    const out = (await db.pool.query("SELECT count(*)::int AS n FROM activities WHERE sub_account_id = 'S1' AND direction = 'outbound' AND to_number = '+15558880099'")).rows[0];
    assert.equal(out.n, 1, "the text shows in Conversations");

    await db.pool.query("UPDATE contacts SET dnd_settings = '{\"sms\": true}'::jsonb WHERE id = 'cm1'");
    const c2 = await inboundCall({ From: "+15558880099" });
    await hook(qs("/webhooks/voicemail-greeting", { accountId: "S1", callSid: c2.sid }), { ...params, CallSid: c2.sid });
    assert.equal(A.messages.length, before + 1, "Do Not Disturb: no text");

    const answered = await inboundCall();
    await hook(qs("/webhooks/voicemail-greeting", { accountId: "S1", callSid: answered.sid }), { ...params, CallSid: answered.sid, From: "+15558880001", DialCallStatus: "completed", DialCallDuration: "20" });
    assert.equal(A.messages.length, before + 1, "answered calls get no text");

    await setCall({ voicemail_greeting_url: "https://files.example/greeting.mp3" });
    const c3 = await inboundCall();
    const vm3 = await hook(qs("/webhooks/voicemail-greeting", { accountId: "S1", callSid: c3.sid }), { ...params, CallSid: c3.sid, From: "+15558880001" });
    assert.match(vm3.body, /<Play>https:\/\/files\.example\/greeting\.mp3<\/Play><Record/);
    await setCall({ voicemail_enabled: false, voicemail_greeting_url: "", auto_missed_call_text_back: false });
    const c4 = await inboundCall();
    const vm4 = await hook(qs("/webhooks/voicemail-greeting", { accountId: "S1", callSid: c4.sid }), { ...params, CallSid: c4.sid, From: "+15558880001" });
    assert.match(vm4.body, /<Hangup\/>/);
    assert.doesNotMatch(vm4.body, /<Record/);
    await setCall({ voicemail_enabled: true });
  });
});

/* ---- hourly health check ------------------------------------------------------------------------------------------ */

describe("hourly health check", () => {
  test("repairs safe fields of VPS sub-accounts only; Firebase sub-accounts' numbers are never touched", async () => {
    numberOf(N_MAIN).sms_url = "https://demo.twilio.com/broken";
    const fbBefore = FB.numbers.map((n) => ({ ...n }));
    const fbCallsBefore = tw.calls.filter((c) => c.url.includes(AC_FB)).length;
    const cx = createConversationsContext({ pool: db.pool, config });
    const r = await runPhoneHealth(cx);
    assert.ok(r.repaired >= 1);
    assert.equal(numberOf(N_MAIN).sms_url, `${BASE}/webhooks/sms-inbound`);
    assert.deepEqual(FB.numbers, fbBefore, "the Firebase sub-account's numbers are unchanged");
    assert.equal(tw.calls.filter((c) => c.url.includes(AC_FB)).length, fbCallsBefore, "its Twilio account is not even read");
    assert.ok(r.problems.some((p) => p.number === N_FOREIGN && p.state === "elsewhere"));
    const h = (await db.pool.query("SELECT state FROM phone_webhook_health WHERE sub_account_id = 'S1' AND digits = '15551110001'")).rows[0];
    assert.equal(h.state, "repaired");
  });

  test("write gate closed: only checks; refused keys are recorded", async () => {
    numberOf(N_MAIN).sms_url = "https://demo.twilio.com/broken";
    const cx = createConversationsContext({ pool: db.pool, config: { ...config, twilioWrites: false } });
    const r = await runPhoneHealth(cx);
    assert.equal(r.repaired, 0);
    assert.equal(numberOf(N_MAIN).sms_url, "https://demo.twilio.com/broken");
    tw.failAuth = true;
    const r2 = await runPhoneHealth(cx);
    tw.failAuth = false;
    assert.ok(r2.problems.some((p) => p.error === "keys_refused"));
    const st = await ok("GET", `${S1}/status`);
    assert.equal(st.account_error, "keys_refused");
  });
});

/* ---- cutover repoint / rollback-twilio ------------------------------------------------------------------------------ */

describe("cutover: repoint and rollback-twilio", () => {
  test("dry run changes nothing; repoint moves Firebase addresses + own TwiML App; rollback restores numberWebhooks()", async () => {
    const fbVoice = "https://us-central1-nirantarcrm.cloudfunctions.net/voiceInbound";
    const nA = num("+15556660001", { sms_url: FB_SMS, voice_url: fbVoice, status_callback: "https://us-central1-nirantarcrm.cloudfunctions.net/smsStatusCallback" });
    const nShared = num("+15556660002", { sms_url: FB_SMS, voice_url: fbVoice });
    const nOther = num("+15556660003", { sms_url: "https://elsewhere.example/sms" });
    A.numbers.push(nA, nShared, nOther);
    const appC = { sid: `AP${hex(0xc7)}`, friendly_name: "cut", voice_url: "https://us-central1-nirantarcrm.cloudfunctions.net/voiceOutbound" };
    A.apps.push(appC);
    await repo.upsertTwilioCredDoc(db.pool, box, "c7", { sub_account_id: "S7", agency_id: "A1", account_sid: AC, auth_token: TOKEN, twiml_app_sid: appC.sid, default_number: nA.phone_number, assigned_numbers: [nA.phone_number, nShared.phone_number, nOther.phone_number] });
    await repo.upsertTwilioCredDoc(db.pool, box, "c8", { sub_account_id: "S8", agency_id: "A1", account_sid: AC, auth_token: TOKEN, assigned_numbers: [nShared.phone_number] });
    const cx = createConversationsContext({ pool: db.pool, config });
    const writes = () => tw.calls.filter((c) => c.method === "POST").length;
    const w0 = writes();
    const dry = await repointAccount(cx, "S7", { dryRun: true });
    assert.equal(writes(), w0, "dry run: no Twilio write");
    assert.deepEqual(dry.numbers.map((n) => n.action), ["would_change", "skipped", "left_alone"]);
    assert.equal(dry.app.action, "would_change");
    const r = await repointAccount(cx, "S7", { dryRun: false });
    assert.equal(r.changed, 2);
    assert.equal(nA.sms_url, `${BASE}/webhooks/sms-inbound`);
    assert.equal(nA.voice_url, `${BASE}/webhooks/voice-inbound`);
    assert.equal(nA.status_callback, `${BASE}/webhooks/sms-status`);
    assert.equal(nShared.sms_url, FB_SMS, "a number another sub-account also owns stays on Firebase");
    assert.equal(nOther.sms_url, "https://elsewhere.example/sms");
    assert.equal(appC.voice_url, `${BASE}/webhooks/voice-outbound`);
    assert.equal((await db.pool.query("SELECT webhook_target FROM phone_number_assignments WHERE sub_account_id = 'S7' AND digits = '15556660001'")).rows[0].webhook_target, "vps");
    const again = await repointAccount(cx, "S7", { dryRun: false });
    assert.equal(again.changed, 0, "idempotent");
    const back = await repointAccount(cx, "S7", { dryRun: false, rollback: true });
    assert.equal(back.changed, 2);
    assert.equal(nA.sms_url, FB_SMS);
    assert.equal(nA.voice_url, fbVoice);
    assert.equal(nA.status_callback, "https://us-central1-nirantarcrm.cloudfunctions.net/smsStatusCallback");
    assert.equal(appC.voice_url, "https://us-central1-nirantarcrm.cloudfunctions.net/voiceOutbound");
    assert.equal(nOther.sms_url, "https://elsewhere.example/sms");
    await assert.rejects(repointAccount(createConversationsContext({ pool: db.pool, config: { ...config, publicBaseUrl: `${BASE}/staging` } }), "S7"), /production https/);
  });

  test("a TwiML App shared with another sub-account: repoint creates the sub-account's own App", async () => {
    const shared = { sid: `AP${hex(0xd8)}`, friendly_name: "shared", voice_url: "https://us-central1-nirantarcrm.cloudfunctions.net/voiceOutbound" };
    A.apps.push(shared);
    await db.pool.query("UPDATE twilio_credentials SET twiml_app_sid = $1 WHERE cred_key IN ('S7', 'S8')", [shared.sid]);
    const cx = createConversationsContext({ pool: db.pool, config });
    const dry = await repointAccount(cx, "S7", { dryRun: true });
    assert.equal(dry.app.action, "would_create_own_app");
    const r = await repointAccount(cx, "S7", { dryRun: false });
    assert.equal(r.app.action, "own_app");
    assert.notEqual(r.app.after_sid, shared.sid);
    assert.equal(shared.voice_url, "https://us-central1-nirantarcrm.cloudfunctions.net/voiceOutbound");
    assert.equal((await repo.getCredExact(db.pool, box, "S7")).twiml_app_sid, r.app.after_sid);
  });
});
