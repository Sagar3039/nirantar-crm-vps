/**
 * Conversations, SMS, voice on a real PostgreSQL: every /v1 conversations endpoint and every Twilio webhook
 * (signatures valid / invalid, dedupe, status callbacks incl. Twilio accounts shared by sub-accounts), the scheduled
 * sender, the delete job and the importer functions. Twilio itself is a fake fetch: nothing leaves the machine.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth, USERS, SUBS } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { createJobRunner } from "../src/jobs/runner.js";
import { JOB_HANDLERS } from "../src/jobs/handlers.js";
import { createWorker } from "../src/events/worker.js";
import { createSecretBox } from "../src/lib/secretBox.js";
import { createConversationsContext } from "../src/conversations/context.js";
import { createConversationEmailSender } from "../src/records/conversationEmail.js";
import { createEmailService } from "../src/email/service.js";
import { createFakeTransport } from "../src/email/transport.js";
import { CONVERSATION_JOB_HANDLERS } from "../src/conversations/routes.js";
import { createScheduledRunner, messageLastActivityHandler, conversationsHousekeeping } from "../src/conversations/scheduler.js";
import { twilioSignature, validTwilioSignature, voiceAccessToken } from "../src/conversations/twilio.js";
import * as repo from "../src/conversations/repo.js";
import * as M from "../src/conversations/model.js";

const KEY = "11".repeat(32);
const BASE = "https://crm.test";
const hex = (n, len = 32) => n.toString(16).padStart(len, "0");
const AC_SHARED = `AC${hex(1)}`;
const AC_OTHER = `AC${hex(2)}`;
const TOKEN = "shared-auth-token";
const TOKEN2 = "other-auth-token";
const S1_MAIN = "+15550001111";
const S1_SECOND = "+15550003333";
const S2_MAIN = "+15550002222";
const S3_MAIN = "+15550009999";

// Extra people and sub-accounts for these tests (this file runs in its own process).
Object.assign(USERS, {
  convStaff: { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], email: "conv@example.test", data: {} },
  noSend: { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], permissions: { conversations: { send_sms: false } } },
  legacyNoSend: { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], permissions: { conversations: { send: false } } },
  noCalls: { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], permissions: { calling: { make_calls: false } } },
  deleter: { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], permissions: { general: { delete: true }, conversations: { delete_messages: true } } },
  recStaff: { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], permissions: { calling: { recordings: true } } },
  phoneStaff: { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], phone_number: "+15557770000", call_settings: { forward_calls_to: ["my_phone"] } },
});
Object.assign(SUBS, { S3: { id: "S3", agency_id: "A1" }, BIG: { id: "BIG", agency_id: "A1" } });

let db;
let app;
let state;
const twilio = { calls: [], n: 0, fail: null, recordings: {}, parents: {} };
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
async function fakeFetch(url, opts = {}) {
  const body = opts.body ? Object.fromEntries(new URLSearchParams(opts.body)) : null;
  const rawBody = opts.body ? new URLSearchParams(opts.body) : null;
  twilio.calls.push({ url, method: opts.method, body, rawBody, auth: opts.headers?.authorization });
  if (twilio.fail) return json(400, twilio.fail);
  const call = /\/Calls\/(CA\w+)\.json$/.exec(url);
  if (url.endsWith("/Messages.json")) return json(201, { sid: `SM${hex(++twilio.n)}`, status: "queued" });
  if (call && opts.method === "GET") return json(200, { sid: call[1], status: "in-progress", parent_call_sid: twilio.parents[call[1]] || null, from: "+15551230000", to: S1_MAIN, duration: "7" });
  if (call) return json(200, { sid: call[1], status: "completed" });
  if (/\/Calls\.json/.test(url)) return json(200, { calls: [] });
  const recs = /\/Calls\/(CA\w+)\/Recordings\.json/.exec(url);
  if (recs && opts.method === "GET") return json(200, { recordings: twilio.recordings[recs[1]] || [] });
  if (recs) return json(201, { sid: `RE${hex(++twilio.n)}`, status: "in-progress" });
  if (/\/Recordings\/RE\w+\.json$/.test(url)) return json(200, { status: "paused" });
  if (/\/Recordings\/RE\w+\.mp3$/.test(url)) return new Response(Buffer.from("ID3-fake-audio"), { status: 200, headers: { "content-type": "audio/mpeg" } });
  return json(404, { message: "not faked" });
}
// files: links of the VPS file store (attachments uploaded there are accepted and signed for Twilio).
const config = { logger: false, streamSecret: "test-secret", corsOrigins: [], credentialsKey: KEY, publicBaseUrl: BASE, twilioFetch: fakeFetch, files: { publicApiUrl: `${BASE}/api`, secret: "files-secret" } };
const box = createSecretBox(KEY);

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  state = { locks: {}, maintenance: false };
  app = buildApp({ pool: db.pool, identity: fakeIdentity(state), hub: null, config });
  await app.ready();
  const phoneList = [S1_MAIN, S1_SECOND, S2_MAIN, "+15550004444"].map((n) => ({ phone_number: n }));
  await repo.upsertTwilioCredDoc(db.pool, box, "tc1", {
    sub_account_id: "S1", agency_id: "A1", account_sid: AC_SHARED, auth_token: TOKEN, api_key_sid: `SK${hex(3)}`, api_secret: "api-secret",
    twiml_app_sid: `AP${hex(4)}`, default_number: S1_MAIN, assigned_numbers: [S1_MAIN, S1_SECOND], whatsapp_number: S1_MAIN, phone_numbers: phoneList, default_country_code: "1",
  });
  await repo.upsertTwilioCredDoc(db.pool, box, "tc2", { sub_account_id: "S2", agency_id: "A2", account_sid: AC_SHARED, auth_token: TOKEN, default_number: S2_MAIN, assigned_numbers: [S2_MAIN], phone_numbers: phoneList });
  await repo.upsertTwilioCredDoc(db.pool, box, "tc3", { sub_account_id: "S3", agency_id: "A1", account_sid: AC_OTHER, auth_token: TOKEN2, default_number: S3_MAIN, assigned_numbers: [S3_MAIN] });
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
const act = (id) => db.pool.query("SELECT * FROM activities WHERE id = $1", [id]).then((r) => r.rows[0]);
const form = (params) => new URLSearchParams(params).toString();
/** A webhook as Twilio sends it: signed over BASE + path with the account's token (or an explicit signature). */
const hook = (path, params, { token = TOKEN, sig, url } = {}) => app.inject({
  method: "POST", url: path, payload: form(params),
  headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": sig ?? twilioSignature(token, url || `${BASE}${path}`, params) },
});
let sidN = 1000;
const nextSid = (prefix) => `${prefix}${hex(++sidN)}`;
const inbound = (from, to, body, extra = {}) => hook("/webhooks/sms-inbound", { AccountSid: extra.AccountSid || AC_SHARED, From: from, To: to, Body: body, MessageSid: extra.MessageSid || nextSid("SM"), NumMedia: "0", ...extra }, { token: extra.token || TOKEN });

describe("pure parts", () => {
  test("Twilio signature matches Twilio's documented example and the twilio library", () => {
    const params = { CallSid: "CA1234567890ABCDE", Caller: "+12349013030", Digits: "1234", From: "+12349013030", To: "+18005551212" };
    assert.equal(twilioSignature("12345", "https://mycompany.com/myapp.php?foo=1&bar=2", params), "0/KCTR6DLpKmkAf8muzZqo1nDgQ=");
    assert.ok(validTwilioSignature("12345", "0/KCTR6DLpKmkAf8muzZqo1nDgQ=", "https://mycompany.com/myapp.php?foo=1&bar=2", params));
    assert.ok(!validTwilioSignature("12345", "0/KCTR6DLpKmkAf8muzZqo1nDgQ=", "https://evil.test/myapp.php?foo=1&bar=2", params));
    assert.ok(!validTwilioSignature("wrong", "0/KCTR6DLpKmkAf8muzZqo1nDgQ=", "https://mycompany.com/myapp.php?foo=1&bar=2", params));
  });
  test("secret box: sealed, opened, rotated; wrong key refuses", () => {
    const sealed = box.seal("tok");
    assert.match(sealed, /^v1\./);
    assert.notEqual(sealed, box.seal("tok"), "random IV");
    assert.equal(box.open(sealed), "tok");
    const other = createSecretBox("22".repeat(32));
    assert.throws(() => other.open(sealed));
    const rotated = createSecretBox("22".repeat(32), { oldKeys: [KEY] });
    assert.equal(rotated.open(sealed), "tok");
    assert.equal(rotated.isCurrent(sealed), false);
  });
  test("voice access token is a Twilio HS256 JWT with the Voice grant", () => {
    const jwt = voiceAccessToken({ accountSid: AC_SHARED, apiKeySid: "SKx", apiSecret: "s3cret", identity: "u1", outgoingApplicationSid: "APy", now: 1_800_000_000_000 });
    const [h, p, s] = jwt.split(".");
    assert.deepEqual(JSON.parse(Buffer.from(h, "base64url")), { alg: "HS256", typ: "JWT", cty: "twilio-fpa;v=1" });
    const payload = JSON.parse(Buffer.from(p, "base64url"));
    assert.deepEqual(payload.grants, { identity: "u1", voice: { incoming: { allow: true }, outgoing: { application_sid: "APy" } } });
    assert.equal(payload.iss, "SKx");
    assert.equal(payload.sub, AC_SHARED);
    assert.equal(payload.exp - payload.iat, 3600);
    assert.equal(s, createHmac("sha256", "s3cret").update(`${h}.${p}`).digest("base64url"));
  });
  test("status patch only moves forward and records each time once", () => {
    const sent = M.twilioStatusPatch({ status: "sent" }, { status: "delivered" }, "2026-11-29T10:00:00.000Z");
    assert.equal(sent.status, "delivered");
    assert.equal(sent.data.delivered_at, "2026-11-29T10:00:00.000Z");
    assert.equal(M.twilioStatusPatch({ status: "delivered", sent_at: "x" }, { status: "sent" }), null);
    assert.equal(M.twilioStatusPatch({ status: "delivered" }, { status: "failed", errorCode: "30003" }), null);
    assert.deepEqual(M.twilioStatusPatch({ status: "sent" }, { status: "sent" }, "t").data.sent_at, "t");
  });
  test("opt keywords, ring targets, sender rules", () => {
    assert.equal(M.parseOptKeyword(" Stop. "), "stop");
    assert.equal(M.parseOptKeyword("please stop"), null);
    assert.equal(M.parseOptKeyword("halt", { stopWords: M.customOptOutWords("halt, pause") }), "stop");
    assert.equal(M.parseOptKeyword("unstop"), "start");
    const users = [{ uid: "a", data: {} }, { uid: "b", data: { call_settings: { inbound_number: "+1 555 000 3333" } } }];
    assert.deepEqual(M.ringTargets(users, S1_SECOND, S1_MAIN).clients, ["b"], "a dedicated number rings only its people");
    assert.deepEqual(M.ringTargets(users, S1_MAIN, S1_MAIN).clients, ["a", "b"], "the main number rings everyone");
    const cred = { default_number: S1_MAIN, assigned_numbers: [S1_SECOND] };
    assert.equal(M.isOwnNumber(cred, "1 (555) 000-3333"), true);
    assert.equal(M.isOwnNumber(cred, S2_MAIN), false);
    assert.equal(M.conversationSenderFor(cred, { conversation_number: { number: S1_SECOND } }), S1_SECOND);
    assert.equal(M.conversationSenderFor(cred, { conversation_number: { number: S2_MAIN } }), null);
  });
});

describe("Twilio credentials and the Phone System", () => {
  test("secrets are stored encrypted, opened only on the server, kept when a later save leaves them out", async () => {
    const { rows } = await db.pool.query("SELECT * FROM twilio_credentials WHERE cred_key = 'S1'");
    assert.ok(rows[0].auth_token_enc.startsWith("v1."));
    assert.ok(!JSON.stringify(rows[0]).includes(TOKEN));
    assert.ok(!JSON.stringify(rows[0]).includes("api-secret"));
    await repo.upsertTwilioCredDoc(db.pool, box, "tc1", { sub_account_id: "S1", default_country_code: "1", updated_at: new Date().toISOString() });
    const c = await repo.getCredExact(db.pool, box, "S1");
    assert.equal(c.auth_token, TOKEN);
    assert.equal(c.api_secret, "api-secret");
    assert.deepEqual(c.assigned_numbers, [S1_MAIN, S1_SECOND]);
  });
  test("GET phone-system lists the sub-account's numbers and never a secret", async () => {
    const r = await ok("GET", "/v1/accounts/S1/phone-system");
    assert.equal(r.configured, true);
    assert.equal(r.browser_calling, true);
    assert.deepEqual(r.numbers.map((n) => n.phone_number).sort(), [S1_MAIN, S1_SECOND].sort());
    assert.ok(!JSON.stringify(r).includes(TOKEN) && !JSON.stringify(r).includes("api-secret"));
    assert.equal((await call("GET", "/v1/accounts/S1/phone-system", "outsider")).statusCode, 403);
  });
  test("PATCH phone-system: admins only, only numbers of that Twilio account, routes follow", async () => {
    assert.equal((await call("PATCH", "/v1/accounts/S1/phone-system", "convStaff", { assigned_numbers: [S1_MAIN] })).statusCode, 403);
    assert.equal((await call("PATCH", "/v1/accounts/S1/phone-system", "agencyOwner", { assigned_numbers: ["+19998887777"] })).statusCode, 400);
    const r = await ok("PATCH", "/v1/accounts/S1/phone-system", { assigned_numbers: [S1_MAIN, S1_SECOND, "+15550004444"] });
    assert.ok(r.numbers.some((n) => n.phone_number === "+15550004444"));
    const routed = await repo.routeInbound(db.pool, box, AC_SHARED, "+15550004444");
    assert.equal(routed.sub_account_id, "S1");
    await ok("PATCH", "/v1/accounts/S1/phone-system", { assigned_numbers: [S1_MAIN, S1_SECOND] });
    assert.equal((await repo.routeInbound(db.pool, box, AC_SHARED, "+15550004444")).sub_account_id, "S1", "a cached number still falls back to a sub-account of that Twilio account");
  });
});

describe("POST /webhooks/sms-inbound", () => {
  test("a valid text creates the contact, the message, the conversation, the outbox events and the conversation number", async () => {
    const sid = nextSid("SM");
    const r = await inbound("+15551230001", S1_SECOND, "Hello there", { MessageSid: sid });
    assert.equal(r.statusCode, 200, r.body);
    assert.match(r.headers["content-type"], /text\/xml/);
    assert.equal(r.body, '<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
    const a = await act(`msg_${sid}`);
    assert.equal(a.sub_account_id, "S1");
    assert.equal(a.direction, "inbound");
    assert.equal(a.type, "sms");
    assert.equal(a.body, "Hello there");
    const c = await contactRow(a.contact_id);
    assert.equal(c.phone, "+15551230001");
    assert.equal(c.source, "SMS");
    assert.deepEqual(c.extra.conversation_number.number, S1_SECOND);
    assert.equal(c.extra.conversation_number.source, "inbound_sms");
    const conv = (await db.pool.query("SELECT * FROM conversations WHERE sub_account_id = 'S1' AND conv_key = $1", [c.id])).rows[0];
    assert.equal(conv.last_message_id, a.id);
    assert.ok(conv.last_inbound_at);
    const events = (await db.pool.query("SELECT topic FROM outbox WHERE entity_id = ANY ($1::text[]) ORDER BY id", [[a.id, c.id]])).rows.map((x) => x.topic);
    assert.ok(events.includes("contact.created") && events.includes("message.created"), events.join());
  });
  test("an existing contact is matched whatever the formatting; MMS attachments are kept", async () => {
    const c = await makeContact({ first_name: "Asha", phone: "(555) 123-0002" });
    const sid = nextSid("SM");
    const r = await inbound("+15551230002", S1_MAIN, "", { MessageSid: sid, NumMedia: "1", MediaUrl0: "https://api.twilio.com/media/ME1", MediaContentType0: "image/jpeg" });
    assert.equal(r.statusCode, 200);
    const a = await act(`msg_${sid}`);
    assert.equal(a.contact_id, c.id);
    assert.equal(a.title, "MMS Received from +15551230002");
    assert.deepEqual(a.data.attachments.map((x) => x.content_type), ["image/jpeg"]);
  });
  test("bad, missing or replayed-elsewhere signatures are refused and nothing is saved", async () => {
    const sid = nextSid("SM");
    const params = { AccountSid: AC_SHARED, From: "+15551230003", To: S1_MAIN, Body: "x", MessageSid: sid };
    assert.equal((await hook("/webhooks/sms-inbound", params, { token: "not-the-token" })).statusCode, 403);
    assert.equal((await hook("/webhooks/sms-inbound", params, { sig: "" })).statusCode, 403);
    // Signed for another host (a spoofed Host header cannot help: the public URL is configured, never taken from the request).
    assert.equal((await hook("/webhooks/sms-inbound", params, { url: "https://evil.test/webhooks/sms-inbound" })).statusCode, 403);
    // Signed for the status endpoint, replayed against this one.
    assert.equal((await hook("/webhooks/sms-inbound", params, { url: `${BASE}/webhooks/sms-status` })).statusCode, 403);
    // A body changed after signing.
    const sig = twilioSignature(TOKEN, `${BASE}/webhooks/sms-inbound`, params);
    assert.equal((await hook("/webhooks/sms-inbound", { ...params, Body: "changed" }, { sig })).statusCode, 403);
    assert.equal((await hook("/webhooks/sms-inbound", { ...params, AccountSid: `AC${hex(99)}` })).statusCode, 403, "unknown Twilio account");
    assert.equal(await act(`msg_${sid}`), undefined);
  });
  test("the same MessageSid twice (Twilio retry, two deliveries at once) is saved once, and never again after a delete", async () => {
    const sid = nextSid("SM");
    const [a, b] = await Promise.all([inbound("+15551230004", S1_MAIN, "dup", { MessageSid: sid }), inbound("+15551230004", S1_MAIN, "dup", { MessageSid: sid })]);
    assert.equal(a.statusCode, 200);
    assert.equal(b.statusCode, 200);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM activities WHERE provider_sid = $1", [sid])).rows[0].n, 1);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM contacts WHERE phone_tail = '5551230004'")).rows[0].n, 1, "one contact, not two");
    await db.pool.query("DELETE FROM activities WHERE id = $1", [`msg_${sid}`]);
    await inbound("+15551230004", S1_MAIN, "dup", { MessageSid: sid });
    assert.equal(await act(`msg_${sid}`), undefined, "the seen marker keeps a deleted text deleted");
  });
  test("STOP turns DND on for the channel with an internal note and an opt event, no reply (Twilio confirms); START turns it off", async () => {
    const c = await makeContact({ first_name: "Opt", phone: "+15551230005" });
    const stopSid = nextSid("SM");
    const r = await inbound("+15551230005", S1_MAIN, "STOP", { MessageSid: stopSid });
    assert.equal(r.body, '<?xml version="1.0" encoding="UTF-8"?><Response></Response>', "carrier STOP: Twilio sends the confirmation, we send nothing");
    assert.equal((await contactRow(c.id)).dnd_settings.sms, true);
    assert.equal((await act(`msg_${stopSid}`)).data.opt_keyword, "stop");
    const note = (await db.pool.query("SELECT * FROM activities WHERE contact_id = $1 AND type = 'note'", [c.id])).rows[0];
    assert.equal(note.title, "SMS opt-out");
    assert.equal((await db.pool.query("SELECT keyword FROM messaging_opt_events WHERE contact_id = $1", [c.id])).rows[0].keyword, "stop");
    // A manual send is now refused.
    const send = await call("POST", "/v1/accounts/S1/messages/sms", "agencyOwner", { to: "+15551230005", message: "hi", contactId: c.id });
    assert.equal(send.statusCode, 412);
    assert.equal(send.json().error.message, M.SMS_OPTED_OUT_MESSAGE);
    await inbound("+15551230005", S1_MAIN, "start");
    assert.equal((await contactRow(c.id)).dnd_settings.sms, false);
  });
  test("a Twilio account shared by two sub-accounts: each number's texts go to its own sub-account", async () => {
    const sid = nextSid("SM");
    await inbound("+15551230006", S2_MAIN, "for S2", { MessageSid: sid });
    assert.equal((await act(`msg_${sid}`)).sub_account_id, "S2");
    const sid3 = nextSid("SM");
    assert.equal((await inbound("+15551230006", S3_MAIN, "for S3", { MessageSid: sid3, AccountSid: AC_OTHER, token: TOKEN2 })).statusCode, 200);
    assert.equal((await act(`msg_${sid3}`)).sub_account_id, "S3");
  });
});

describe("send SMS / MMS / WhatsApp and the status webhook", () => {
  let contact;
  before(async () => {
    contact = await makeContact({ first_name: "Ravi", last_name: "K", phone: "+15551239000" });
  });
  test("merge fields with a fallback: the fallback when the value is empty, the contact's last message", async () => {
    twilio.calls.length = 0;
    await ok("POST", "/v1/accounts/S1/messages/sms", { to: "+15551239000", message: "Hi {{contact.first_name|there}} from {{company.name|our team}}, re: {{message.body|your note}}", contactId: contact.id });
    const req = twilio.calls.find((x) => x.url.endsWith("/Messages.json"));
    assert.equal(req.body.Body, "Hi Ravi from our team, re: your note");
  });
  test("sends from the default number with our status callback, writes the outbound message", async () => {
    twilio.calls.length = 0;
    const r = await ok("POST", "/v1/accounts/S1/messages/sms", { to: "+15551239000", message: "Hi {{contact.first_name}}", contactId: contact.id });
    assert.equal(r.success, true);
    assert.equal(r.channel, "sms");
    const req = twilio.calls.find((x) => x.url.endsWith("/Messages.json"));
    assert.equal(req.body.From, S1_MAIN);
    assert.equal(req.body.To, "+15551239000");
    assert.equal(req.body.Body, "Hi Ravi");
    assert.equal(req.body.StatusCallback, `${BASE}/webhooks/sms-status`);
    assert.equal(req.auth, `Basic ${Buffer.from(`SK${hex(3)}:api-secret`).toString("base64")}`, "the API key is preferred, like the Firebase version");
    const a = await act(r.activityId);
    assert.equal(a.provider_sid, r.sid);
    assert.equal(a.direction, "outbound");
    assert.equal(a.from_number, S1_MAIN);
    assert.equal(a.sender_id, "agencyOwner");
  });
  test("a picked number must be assigned; picked by hand it becomes the conversation number, then the default sender", async () => {
    assert.equal((await call("POST", "/v1/accounts/S1/messages/sms", "agencyOwner", { to: "+15551239000", from: S2_MAIN, message: "x", contactId: contact.id })).statusCode, 403);
    await ok("POST", "/v1/accounts/S1/messages/sms", { to: "+15551239000", from: S1_SECOND, fromChosen: true, message: "from second", contactId: contact.id });
    assert.equal((await contactRow(contact.id)).extra.conversation_number.source, "manual_sms");
    twilio.calls.length = 0;
    await ok("POST", "/v1/accounts/S1/messages/sms", { to: "+15551239000", message: "no from", contactId: contact.id });
    assert.equal(twilio.calls.find((x) => x.url.endsWith("/Messages.json")).body.From, S1_SECOND);
  });
  test("permissions: viewers, staff without Send SMS, the legacy send switch, other agencies; locks", async () => {
    for (const uid of ["viewer", "noSend", "legacyNoSend"]) {
      const r = await call("POST", "/v1/accounts/S1/messages/sms", uid, { to: "+15551239000", message: "x" });
      assert.equal(r.statusCode, 403, uid);
    }
    assert.equal((await call("POST", "/v1/accounts/S1/messages/sms", "outsider", { to: "+15551239000", message: "x" })).statusCode, 403);
    await ok("POST", "/v1/accounts/S1/messages/sms", { to: "+15551239000", message: "staff can" }, "convStaff");
    state.locks.S1 = { users: true };
    assert.equal((await call("POST", "/v1/accounts/S1/messages/sms", "convStaff", { to: "+15551239000", message: "x" })).statusCode, 423);
    state.locks = {};
  });
  test("input checks, WhatsApp sender, attachments only from the sub-account's storage, Twilio errors explained", async () => {
    assert.equal((await call("POST", "/v1/accounts/S1/messages/sms", "agencyOwner", { to: "not a phone", message: "x" })).statusCode, 400);
    assert.equal((await call("POST", "/v1/accounts/S1/messages/sms", "agencyOwner", { to: "+15551239000", message: "x".repeat(1601) })).statusCode, 400);
    twilio.calls.length = 0;
    const wa = await ok("POST", "/v1/accounts/S1/messages/sms", { to: "whatsapp:+15551239000", message: "wa" });
    assert.equal(wa.channel, "whatsapp");
    assert.equal(twilio.calls[0].body.From, `whatsapp:${S1_MAIN}`);
    assert.equal((await call("POST", "/v1/accounts/S2/messages/sms", "otherOwner", { to: "whatsapp:+15551239000", message: "wa" })).statusCode, 412, "no WhatsApp sender");
    const bad = await call("POST", "/v1/accounts/S1/messages/sms", "agencyOwner", { to: "+15551239000", message: "", attachments: [{ path: "accounts/S2/conversations/x.png", url: "https://firebasestorage.googleapis.com/v0/b/x/o/accounts%2FS2%2Fconversations%2Fx.png" }] });
    assert.equal(bad.statusCode, 400);
    const path = "accounts/S1/conversations/c1/pic.png";
    twilio.calls.length = 0;
    await ok("POST", "/v1/accounts/S1/messages/sms", { to: "+15551239000", message: "", contactId: contact.id, attachments: [{ path, url: `https://firebasestorage.googleapis.com/v0/b/x/o/${encodeURIComponent(path)}?alt=media`, size: 10, content_type: "image/png" }] });
    assert.equal(twilio.calls[0].rawBody.getAll("MediaUrl").length, 1);
    // a file in the VPS file store: the message keeps the stable link, Twilio gets a signed one it can fetch
    const vpsPath = "accounts/S1/conversations/c1/1700000000000_ab12_menu.png";
    const vpsUrl = `${BASE}/api/v1/files/${vpsPath}`;
    twilio.calls.length = 0;
    const mms = await ok("POST", "/v1/accounts/S1/messages/sms", { to: "+15551239000", message: "menu", contactId: contact.id, attachments: [{ path: vpsPath, url: vpsUrl, size: 10, content_type: "image/png" }] });
    const sentUrl = twilio.calls[0].rawBody.getAll("MediaUrl")[0];
    assert.ok(sentUrl.startsWith(`${vpsUrl}?exp=`), sentUrl);
    assert.match(sentUrl, /&sig=[\w-]+$/);
    assert.equal((await db.pool.query("SELECT data FROM activities WHERE id = $1", [mms.activityId])).rows[0].data.attachments[0].url, vpsUrl);
    const foreign = await call("POST", "/v1/accounts/S1/messages/sms", "agencyOwner", { to: "+15551239000", message: "", attachments: [{ path: vpsPath, url: `https://evil.test/api/v1/files/${vpsPath}` }] });
    assert.equal(foreign.statusCode, 400, "only this server's file links");
    twilio.fail = { code: 21211, message: "Invalid To" };
    const e = await call("POST", "/v1/accounts/S1/messages/sms", "agencyOwner", { to: "+15551239000", message: "x" });
    twilio.fail = null;
    assert.equal(e.statusCode, 400);
    assert.match(e.json().error.message, /Invalid phone number format/);
  });
  test("status callbacks: forward only, times recorded once, sender filled, /message-status alias, bad signature refused", async () => {
    const s = await ok("POST", "/v1/accounts/S1/messages/sms", { to: "+15551239000", message: "track me", contactId: contact.id });
    const status = (MessageStatus, extra = {}, path = "/webhooks/sms-status") => hook(path, { AccountSid: AC_SHARED, MessageSid: s.sid, MessageStatus, From: S1_MAIN, To: "+15551239000", ...extra });
    assert.equal((await status("sent")).statusCode, 200);
    assert.equal((await status("delivered")).statusCode, 200);
    let a = await act(s.activityId);
    assert.equal(a.status, "delivered");
    const deliveredAt = a.data.delivered_at;
    assert.ok(a.data.sent_at && deliveredAt);
    await status("sent");
    await status("failed", { ErrorCode: "30003" }, "/webhooks/message-status");
    await status("delivered");
    a = await act(s.activityId);
    assert.equal(a.status, "delivered");
    assert.equal(a.data.delivered_at, deliveredAt);
    assert.equal(a.data.error_code, undefined);
    await status("read");
    assert.ok((await act(s.activityId)).data.read_at);
    assert.equal((await hook("/webhooks/sms-status", { AccountSid: AC_SHARED, MessageSid: s.sid, MessageStatus: "failed" }, { token: "bad" })).statusCode, 403);
    assert.equal((await status("delivered", { MessageSid: `SM${hex(777777)}` })).statusCode, 200, "unknown sids are acknowledged and ignored");
  });
  test("shared Twilio account: a report for the second sub-account's message updates that message; another account cannot", async () => {
    const s2c = await ok("POST", "/v1/accounts/S2/contacts", { first_name: "Two", phone: "+15551239001" }, "otherOwner", 201).then((r) => r.contact);
    const s = await ok("POST", "/v1/accounts/S2/messages/sms", { to: "+15551239001", message: "from S2", contactId: s2c.id }, "otherOwner");
    // `To` is the customer's number and `From` S2's number; S1 (first on that Twilio account) must not swallow it.
    await hook("/webhooks/sms-status", { AccountSid: AC_SHARED, MessageSid: s.sid, MessageStatus: "delivered", From: S2_MAIN, To: "+15551239001" });
    const a = await act(s.activityId);
    assert.equal(a.sub_account_id, "S2");
    assert.equal(a.status, "delivered");
    const s1 = await ok("POST", "/v1/accounts/S1/messages/sms", { to: "+15551239000", message: "S1 again", contactId: contact.id });
    await hook("/webhooks/sms-status", { AccountSid: AC_OTHER, MessageSid: s1.sid, MessageStatus: "failed" }, { token: TOKEN2 });
    assert.equal((await act(s1.activityId)).status, "sent", "a valid report from ANOTHER Twilio account cannot touch S1's message");
  });
});

describe("conversations list, threads, read state, stars, notes, Message info", () => {
  let c;
  before(async () => {
    c = await makeContact({ first_name: "Lata", phone: "+15551238000" });
    await inbound("+15551238000", S1_MAIN, "Question?");
  });
  test("list: newest first with contact and last message; unread until read; replying answers it", async () => {
    const r = await ok("GET", "/v1/accounts/S1/conversations?limit=200", undefined, "convStaff");
    const row = r.conversations.find((x) => x.id === c.id);
    assert.equal(row.contact.first_name, "Lata");
    assert.equal(row.last_message.preview, "Question?");
    assert.equal(row.unread, true);
    const unread = (await ok("GET", "/v1/accounts/S1/conversations/unread-count", undefined, "convStaff")).unread;
    assert.ok(unread >= 1);
    const inboundMs = Date.parse(row.last_inbound_at);
    await ok("POST", `/v1/accounts/S1/conversations/${c.id}/read`, { seenUpTo: inboundMs }, "convStaff");
    const after = (await ok("GET", `/v1/accounts/S1/conversations?filter=unread&limit=200`, undefined, "agencyOwner")).conversations;
    assert.ok(!after.some((x) => x.id === c.id), "read for the whole team");
    assert.equal((await ok("GET", "/v1/accounts/S1/conversations/unread-count", undefined, "convStaff")).unread, unread - 1);
    await ok("POST", `/v1/accounts/S1/conversations/${c.id}/unread`, {}, "convStaff");
    assert.ok((await ok("GET", "/v1/accounts/S1/conversations?filter=unread&limit=200")).conversations.some((x) => x.id === c.id), "marked unread");
    const last = (await db.pool.query("SELECT data FROM activities WHERE contact_id = $1 ORDER BY created_at DESC LIMIT 1", [c.id])).rows[0];
    assert.ok(last.data.manual_unread_at > 0, "the flag the browser reads is on the last message");
    await ok("POST", `/v1/accounts/S1/conversations/${c.id}/read`, { seenUpTo: inboundMs }, "convStaff");
    await inbound("+15551238000", S1_MAIN, "Another one");
    assert.ok((await ok("GET", "/v1/accounts/S1/conversations?filter=unread&limit=200")).conversations.some((x) => x.id === c.id), "a new customer message is unread again");
    await ok("POST", "/v1/accounts/S1/messages/sms", { to: "+15551238000", message: "answer", contactId: c.id });
    assert.ok(!(await ok("GET", "/v1/accounts/S1/conversations?filter=unread&limit=200")).conversations.some((x) => x.id === c.id), "a person's reply answers it");
    assert.equal((await call("POST", `/v1/accounts/S1/conversations/${c.id}/read`, "viewer", { seenUpTo: 1 })).statusCode, 403);
  });
  test("stars are personal; conversation-states returns the docs the inbox reads", async () => {
    await ok("POST", `/v1/accounts/S1/conversations/${c.id}/star`, { starred: true }, "convStaff");
    assert.ok((await ok("GET", "/v1/accounts/S1/conversations?filter=starred", undefined, "convStaff")).conversations.some((x) => x.id === c.id));
    assert.ok(!(await ok("GET", "/v1/accounts/S1/conversations?filter=starred", undefined, "agencyOwner")).conversations.some((x) => x.id === c.id));
    const st = (await ok("GET", `/v1/accounts/S1/conversation-states?keys=${c.id}`, undefined, "convStaff")).states[0];
    assert.equal(st.id, `S1_${c.id}`);
    assert.deepEqual(st.starred_by, ["convStaff"]);
    assert.ok(st.last_read_at > 0);
    await ok("POST", `/v1/accounts/S1/conversations/${c.id}/star`, { starred: false }, "convStaff");
    assert.deepEqual((await ok("GET", `/v1/accounts/S1/conversation-states?keys=${c.id}`, undefined, "convStaff")).states[0].starred_by, []);
    const all = (await ok("GET", "/v1/accounts/S1/conversation-states", undefined, "convStaff")).states;
    assert.ok(all.some((s) => s.contact_id === c.id));
  });
  test("thread pages by cursor and includes the contact page's notes; messages without a contact have an n:<digits> thread", async () => {
    await ok("POST", `/v1/accounts/S1/contacts/${c.id}/notes`, { body: "note from the contact page" }, "agencyOwner", 201);
    const t = await ok("GET", `/v1/accounts/S1/conversations/${c.id}/messages?limit=2`);
    assert.equal(t.messages.length, 2);
    assert.ok(t.nextCursor);
    const rest = await ok("GET", `/v1/accounts/S1/conversations/${c.id}/messages?limit=50&cursor=${t.nextCursor}`);
    const all = [...t.messages, ...rest.messages];
    assert.ok(all.some((m) => m.type === "note" && m.description === "note from the contact page" && m.direction === "internal"));
    assert.equal(new Set(all.map((m) => m.id)).size, all.length);
    const times = all.map((m) => m.created_date);
    assert.deepEqual([...times].sort().reverse(), times, "newest first");
    // A contact-less message (imported history) is its own conversation keyed by the number.
    await repo.upsertActivityDoc(db.pool, "imp_nocontact", { sub_account_id: "S1", type: "sms", direction: "inbound", from_number: "+44 7700 900123", to_number: S1_MAIN, description: "who is this", contact_id: null, created_date: "2026-11-01T10:00:00.000Z" });
    const n = await ok("GET", "/v1/accounts/S1/conversations/n:7700900123/messages");
    assert.deepEqual(n.messages.map((m) => m.id), ["imp_nocontact"]);
    assert.ok((await ok("GET", "/v1/accounts/S1/conversations?filter=unassigned")).conversations.some((x) => x.id === "n:7700900123"));
    assert.equal((await call("GET", "/v1/accounts/S1/conversations/bad%20key/messages")).statusCode, 400);
  });
  test("message feed: inbox window, customer messages, one contact, numbers, unassigned, cursor", async () => {
    const all = await ok("GET", "/v1/accounts/S1/messages?limit=5");
    assert.equal(all.messages.length, 5);
    const next = await ok("GET", `/v1/accounts/S1/messages?limit=5&cursor=${all.nextCursor}`);
    assert.ok(!next.messages.some((m) => all.messages.some((x) => x.id === m.id)));
    assert.ok((await ok("GET", "/v1/accounts/S1/messages?direction=inbound&limit=50")).messages.every((m) => m.direction === "inbound"));
    assert.ok((await ok("GET", `/v1/accounts/S1/messages?contact_id=${c.id}`)).messages.every((m) => m.contact_id === c.id));
    const byNumber = await ok("GET", "/v1/accounts/S1/messages?numbers=%2B447700900123&unassigned=1");
    assert.deepEqual(byNumber.messages.map((m) => m.id), ["imp_nocontact"]);
    const since = await ok("GET", `/v1/accounts/S1/messages?since=${encodeURIComponent(new Date(Date.now() + 60000).toISOString())}`);
    assert.equal(since.messages.length, 0);
    assert.equal((await call("GET", "/v1/accounts/S2/messages", "convStaff")).statusCode, 403);
  });
  test("Message info: status times, error, sender, provider", async () => {
    const s = await ok("POST", "/v1/accounts/S1/messages/sms", { to: "+15551238000", message: "info", contactId: c.id });
    await hook("/webhooks/sms-status", { AccountSid: AC_SHARED, MessageSid: s.sid, MessageStatus: "delivered" });
    const r = await ok("GET", `/v1/accounts/S1/messages/${s.activityId}`);
    assert.equal(r.info.status, "delivered");
    assert.ok(r.info.delivered_at);
    assert.equal(r.info.provider, "twilio");
    assert.equal(r.info.provider_sid, s.sid);
    assert.equal(r.info.from, S1_MAIN);
    assert.equal(r.info.sender.uid, "agencyOwner");
    assert.equal((await call("GET", "/v1/accounts/S1/messages/nope")).statusCode, 404);
  });
  test("browser read flags on messages: only those fields", async () => {
    const id = (await ok("GET", `/v1/accounts/S1/messages?contact_id=${c.id}&direction=inbound`)).messages[0].id;
    const r = await ok("POST", "/v1/accounts/S1/messages/patch", { writes: [{ id, patch: { read: true, manual_unread_at: null } }, { id: "missing1", patch: { read: true } }] }, "convStaff");
    assert.deepEqual(r.updated, [id]);
    assert.deepEqual(r.failed, ["missing1"]);
    assert.equal((await act(id)).data.read, true);
    assert.equal((await call("POST", "/v1/accounts/S1/messages/patch", "convStaff", { writes: [{ id, patch: { status: "delivered" } }] })).statusCode, 400);
    assert.equal((await call("POST", "/v1/accounts/S1/messages/patch", "viewer", { writes: [{ id, patch: { read: true } }] })).statusCode, 403);
  });
  test("notes: create, edit by the author or an admin, delete needs Delete messages", async () => {
    const n = (await ok("POST", `/v1/accounts/S1/conversations/${c.id}/notes`, { body: "internal" }, "convStaff", 201)).message;
    assert.equal(n.type, "note");
    assert.equal(n.direction, "internal");
    assert.equal((await call("PATCH", `/v1/accounts/S1/notes/${n.id}`, "staff", { body: "hijack" })).statusCode, 403);
    assert.equal((await ok("PATCH", `/v1/accounts/S1/notes/${n.id}`, { body: "edited" }, "convStaff")).message.description, "edited");
    const other = (await ok("POST", `/v1/accounts/S1/conversations/${c.id}/notes`, { body: "by owner" }, "agencyOwner", 201)).message;
    assert.equal((await call("DELETE", `/v1/accounts/S1/notes/${other.id}`, "convStaff")).statusCode, 403);
    await ok("DELETE", `/v1/accounts/S1/notes/${other.id}`, undefined, "deleter");
    await ok("DELETE", `/v1/accounts/S1/notes/${n.id}`, undefined, "convStaff");
    assert.equal((await call("DELETE", `/v1/accounts/S1/notes/${n.id}`, "convStaff")).statusCode, 404);
    const sms = (await ok("GET", `/v1/accounts/S1/messages?contact_id=${c.id}`)).messages.find((m) => m.type === "sms");
    assert.equal((await call("DELETE", `/v1/accounts/S1/notes/${sms.id}`, "agencyOwner")).statusCode, 404, "only notes");
  });
  test("the inbox stays fast with many messages: keyset pages over thousands of conversations", async () => {
    await db.pool.query(
      `INSERT INTO activities (id, sub_account_id, contact_id, type, direction, status, body, from_number, to_number, created_at)
       SELECT 'big_' || g, 'BIG', 'bc_' || (g % 2000), CASE WHEN g % 7 = 0 THEN 'note' ELSE 'sms' END, CASE WHEN g % 2 = 0 THEN 'inbound' ELSE 'outbound' END,
              'completed', 'm' || g, '+1555' || lpad((g % 2000)::text, 7, '0'), '+15550001111', now() - make_interval(secs => g)
         FROM generate_series(1, 20000) g`,
    );
    await db.pool.query("ANALYZE activities; ANALYZE conversations");
    const seen = new Set();
    let cursor = null;
    let slowest = 0;
    do {
      const t0 = Date.now();
      const r = await ok("GET", `/v1/accounts/BIG/conversations?limit=200${cursor ? `&cursor=${cursor}` : ""}`);
      slowest = Math.max(slowest, Date.now() - t0);
      r.conversations.forEach((x) => seen.add(x.id));
      cursor = r.nextCursor;
    } while (cursor);
    assert.equal(seen.size, 2000);
    assert.ok(slowest < 1500, `slowest page ${slowest} ms`);
    const t0 = Date.now();
    const unread = (await ok("GET", "/v1/accounts/BIG/conversations/unread-count")).unread;
    assert.ok(Date.now() - t0 < 1500);
    assert.ok(unread > 0);
    const plan = (await db.pool.query("EXPLAIN SELECT * FROM activities a WHERE a.sub_account_id = 'BIG' AND a.type = ANY (crm_inbox_types()) ORDER BY a.created_at DESC, a.id DESC LIMIT 1501")).rows.map((r) => r["QUERY PLAN"]).join("\n");
    assert.match(plan, /Index Scan/, plan);
  });
});

describe("scheduled messages", () => {
  let c;
  let runner;
  before(async () => {
    c = await makeContact({ first_name: "Sched", phone: "+15551237000" });
    runner = createScheduledRunner({ cx: createConversationsContext({ pool: db.pool, config }) });
  });
  const inAnHour = () => new Date(Date.now() + 3600000).toISOString();
  test("create, list, update, cancel; checks like a live send", async () => {
    assert.equal((await call("POST", "/v1/accounts/S1/scheduled-messages", "agencyOwner", { channel: "sms", contactId: c.id, body: "x", send_at: new Date().toISOString() })).statusCode, 400);
    assert.equal((await call("POST", "/v1/accounts/S1/scheduled-messages", "noSend", { channel: "sms", contactId: c.id, body: "x", send_at: inAnHour() })).statusCode, 403);
    const s = await ok("POST", "/v1/accounts/S1/scheduled-messages", { channel: "sms", contactId: c.id, body: "later", send_at: inAnHour() }, "convStaff", 201);
    const list = (await ok("GET", `/v1/accounts/S1/scheduled-messages?contact_id=${c.id}`)).scheduled;
    assert.equal(list[0].to, "+15551237000");
    assert.equal(list[0].status, "scheduled");
    assert.equal((await call("PATCH", `/v1/accounts/S1/scheduled-messages/${s.id}`, "staff", { body: "theirs" })).statusCode, 403);
    await ok("PATCH", `/v1/accounts/S1/scheduled-messages/${s.id}`, { body: "later, edited" }, "convStaff");
    await ok("POST", `/v1/accounts/S1/scheduled-messages/${s.id}/cancel`, {}, "agencyOwner");
    assert.equal((await call("PATCH", `/v1/accounts/S1/scheduled-messages/${s.id}`, "convStaff", { body: "x" })).statusCode, 412);
  });
  test("the worker sends due messages once, through the live send path, and fails those whose author lost access", async () => {
    const s = await ok("POST", "/v1/accounts/S1/scheduled-messages", { channel: "sms", contactId: c.id, body: "due {{contact.first_name}}", send_at: inAnHour() }, "convStaff", 201);
    const lost = await ok("POST", "/v1/accounts/S1/scheduled-messages", { channel: "sms", contactId: c.id, body: "never", send_at: inAnHour() }, "convStaff", 201);
    await db.pool.query("UPDATE scheduled_messages SET created_by = 'outsider' WHERE id = $1", [lost.id]);
    const later = new Date(Date.now() + 2 * 3600000);
    const [r1, r2] = await Promise.all([runner.runOnce({ now: later }), runner.runOnce({ now: later })]);
    assert.equal(r1.sent + r2.sent, 1, "claimed once");
    assert.equal(r1.failed + r2.failed, 1);
    const row = (await db.pool.query("SELECT * FROM scheduled_messages WHERE id = $1", [s.id])).rows[0];
    assert.equal(row.status, "sent");
    const a = await act(row.activity_id);
    assert.equal(a.data.scheduled_message_id, s.id);
    assert.equal(a.body, "due Sched");
    assert.equal(a.sender_id, "convStaff");
    assert.equal((await db.pool.query("SELECT status FROM scheduled_messages WHERE id = $1", [lost.id])).rows[0].status, "failed");
  });
  test("a scheduled email goes out like a live one: subject, rich text, CC, merge fields; a busy provider is tried again", async () => {
    const noMail = await call("POST", "/v1/accounts/S1/scheduled-messages", "agencyOwner", { channel: "email", contactId: c.id, subject: "Hi", body: "x", send_at: inAnHour() });
    assert.equal(noMail.statusCode, 412, "this contact has no email address");
    const e = await makeContact({ first_name: "Mail", phone: "+15551237001", email: "mail@example.test" });
    assert.equal((await call("POST", "/v1/accounts/S1/scheduled-messages", "agencyOwner", { channel: "email", contactId: e.id, body: "no subject", send_at: inAnHour() })).statusCode, 400);
    assert.equal((await call("POST", "/v1/accounts/S1/scheduled-messages", "agencyOwner", { channel: "email", contactId: e.id, subject: "Hi", body: "x", cc: "nope", send_at: inAnHour() })).statusCode, 400);
    const s = await ok("POST", "/v1/accounts/S1/scheduled-messages", { channel: "email", contactId: e.id, subject: "Hello {{contact.first_name}}", body: "Hi Mail", html: "<p>Hi <b>{{contact.first_name}}</b></p>", cc: ["lee@example.test"], send_at: inAnHour() }, "agencyOwner", 201);
    const edited = await ok("POST", "/v1/accounts/S1/scheduled-messages", { channel: "email", contactId: e.id, subject: "Two", body: "first words", html: "<p>first words</p>", send_at: inAnHour() }, "agencyOwner", 201);
    await ok("PATCH", `/v1/accounts/S1/scheduled-messages/${edited.id}`, { body: "new words", subject: "Two, edited" }, "agencyOwner");
    const listed = (await ok("GET", `/v1/accounts/S1/scheduled-messages?contact_id=${e.id}`)).scheduled.find((m) => m.id === s.id);
    assert.deepEqual([listed.channel, listed.to, listed.subject, listed.cc], ["email", "mail@example.test", "Hello {{contact.first_name}}", ["lee@example.test"]]);
    assert.equal(listed.email_options, undefined);

    let busy = true;
    const fake = createFakeTransport({ script: () => { if (busy) throw Object.assign(new Error("Maximum sending rate exceeded"), { retryable: true }); return null; } });
    const mailer = createConversationEmailSender({ pool: db.pool, email: createEmailService({ pool: db.pool, transport: fake, env: { EMAIL_MAX_RATE: "1000" } }) });
    const emailRunner = createScheduledRunner({ cx: createConversationsContext({ pool: db.pool, config }), sendEmail: mailer });
    const later = new Date(Date.now() + 2 * 3600000);
    assert.equal((await emailRunner.runOnce({ now: later })).retried, 2);
    busy = false;
    assert.equal((await emailRunner.runOnce({ now: later })).sent, 2);
    const first = fake.sent.find((m) => m.subject === "Hello Mail");
    assert.deepEqual([first.to, first.cc], ["mail@example.test", ["lee@example.test"]]);
    assert.match(first.html, /Hi <b>Mail<\/b>/);
    const second = fake.sent.find((m) => m.subject === "Two, edited");
    assert.equal(second.text, "new words");
    assert.equal(second.html, null, "the old rich text is not sent");
    const row = (await db.pool.query("SELECT * FROM scheduled_messages WHERE id = $1", [s.id])).rows[0];
    assert.equal(row.status, "sent");
    const a = await act(row.activity_id);
    assert.deepEqual([a.type, a.title, a.data.scheduled_message_id], ["email", "Hello Mail", s.id]);
  });
});

describe("delete conversations job", () => {
  test("needs the explicit delete grant; deletes every inbox message of the conversations, keeps the contact", async () => {
    const c = await makeContact({ first_name: "Gone", phone: "+15551236000" });
    await inbound("+15551236000", S1_MAIN, "one");
    await inbound("+15551236000", S1_MAIN, "two");
    await repo.upsertActivityDoc(db.pool, "imp_loose", { sub_account_id: "S1", type: "sms", direction: "inbound", from_number: "+15551236999", to_number: S1_MAIN, description: "loose", created_date: "2026-11-02T10:00:00.000Z" });
    assert.equal((await call("POST", "/v1/accounts/S1/jobs/conversations-delete", "convStaff", { conversations: [{ contactIds: [c.id] }] })).statusCode, 403);
    const job = await ok("POST", "/v1/accounts/S1/jobs/conversations-delete", { conversations: [{ contactIds: [c.id] }, { numbers: ["+15551236999"] }, { contactIds: [c.id] }] }, "deleter", 201);
    assert.equal(job.total, 2, "duplicates folded");
    const runner = createJobRunner({ pool: db.pool, handlers: { ...JOB_HANDLERS, ...CONVERSATION_JOB_HANDLERS } });
    while ((await runner.runOnce()) > 0);
    const done = (await ok("GET", `/v1/accounts/S1/jobs/${job.actionId}`)).job;
    assert.equal(done.status, "completed");
    assert.equal(done.stats.deleted, 3);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM activities WHERE contact_id = $1 AND type = ANY (crm_inbox_types())", [c.id])).rows[0].n, 0);
    assert.equal(await act("imp_loose"), undefined);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM conversations WHERE sub_account_id = 'S1' AND conv_key = ANY ($1::text[])", [[c.id, "n:5551236999"]])).rows[0].n, 0);
    assert.ok(await contactRow(c.id), "contacts stay");
  });
});

describe("browser dialer: token and call control", () => {
  test("voice token: identity is the signed-in uid; refused without Make calls or browser-calling credentials", async () => {
    const r = await ok("POST", "/v1/accounts/S1/voice/token", {}, "convStaff");
    assert.equal(r.identity, "convStaff");
    const payload = JSON.parse(Buffer.from(r.token.split(".")[1], "base64url"));
    assert.equal(payload.grants.identity, "convStaff");
    assert.equal(payload.grants.voice.outgoing.application_sid, `AP${hex(4)}`);
    assert.equal((await call("POST", "/v1/accounts/S1/voice/token", "noCalls", {})).statusCode, 403);
    assert.equal((await call("POST", "/v1/accounts/S1/voice/token", "viewer", {})).statusCode, 403);
    assert.equal((await call("POST", "/v1/accounts/S2/voice/token", "otherOwner", {})).statusCode, 412, "S2 has no API key / TwiML App");
  });
  test("invoke: only this sub-account's calls; hang-up, hold, transfer caller ID rules, recording with the announcement rule", async () => {
    const callSid = nextSid("CA");
    await hook("/webhooks/voice-outbound", { AccountSid: AC_SHARED, CallSid: callSid, From: "client:convStaff", Caller: "client:convStaff", To: "+15551235000", accountId: "S1" });
    const inv = (body, uid = "convStaff") => call("POST", "/v1/accounts/S1/voice/invoke", uid, { callSid, ...body });
    twilio.calls.length = 0;
    assert.equal((await inv({ action: "endCall" })).json().data.success, true);
    assert.equal(twilio.calls[0].body.Status, "completed");
    assert.equal((await inv({ action: "setCallHold", hold: true })).json().data.hold, true);
    assert.equal((await act(`call_${callSid}`)).data.is_on_hold, true);
    assert.equal((await inv({ action: "blindTransfer", target: "+15550005555", callerId: S2_MAIN })).statusCode, 403);
    assert.equal((await inv({ action: "blindTransfer", target: "+15550005555", callerId: S1_SECOND })).json().data.target, "+15550005555");
    assert.match(twilio.calls.at(-1).body.Twiml, /<Dial callerId="\+15550003333">\+15550005555<\/Dial>/);
    const rec = await inv({ action: "startRecording" });
    assert.equal(rec.json().data.state, "recording");
    const recSid = rec.json().data.recordingSid;
    assert.equal((await db.pool.query("SELECT trigger, sub_account_id FROM call_recordings WHERE recording_sid = $1", [recSid])).rows[0].trigger, "manual");
    twilio.recordings[callSid] = [{ sid: recSid, status: "in-progress", source: "StartCallRecordingAPI" }];
    assert.equal((await inv({ action: "pauseRecording" })).json().data.state, "paused");
    assert.equal((await inv({ action: "getRecordingState" })).json().data.state, "recording");
    const other = await call("POST", "/v1/accounts/S3/voice/invoke", "agencyOwner", { callSid, action: "startRecording" });
    assert.equal(other.statusCode, 403, "recording actions need the call's own sub-account");
    assert.equal((await call("POST", "/v1/accounts/S1/voice/invoke", "agencyOwner", { callSid: nextSid("CA"), action: "endCall" })).statusCode, 403, "unknown call");
    // The sub-account records with the announcement on: a call that did not hear it cannot be recorded.
    await db.pool.query("UPDATE sub_accounts SET settings = coalesce(settings, '{}') || '{\"call_recording_mode\":\"inbound\",\"call_recording_notice\":true}' WHERE id = 'S1'");
    const quiet = nextSid("CA");
    await db.pool.query("INSERT INTO activities (id, sub_account_id, type, direction, status, provider_sid, data) VALUES ($1, 'S1', 'call', 'outbound', 'initiated', $2, '{\"recording_notice\":false}')", [`call_${quiet}`, quiet]);
    state.locks = {};
    const refusedCtxApp = await call("POST", "/v1/accounts/S1/voice/invoke", "agencyOwner", { callSid: quiet, action: "startRecording" });
    assert.equal(refusedCtxApp.statusCode, 412);
    await db.pool.query("UPDATE sub_accounts SET settings = settings - 'call_recording_mode' - 'call_recording_notice' WHERE id = 'S1'");
  });
  test("calls/log: after-call notes patch the server's call record, or create one when there is none", async () => {
    const callSid = nextSid("CA");
    await hook("/webhooks/voice-outbound", { AccountSid: AC_SHARED, CallSid: callSid, From: S1_MAIN, Caller: "client:convStaff", To: "+15551235001", accountId: "S1" });
    const r = await ok("POST", "/v1/accounts/S1/calls/log", { callSid, patch: { disposition: "Interested", notes: "call back Monday", has_recording: true } }, "convStaff");
    assert.equal(r.message.disposition, "Interested");
    assert.equal(r.message.status, "initiated", "the server's own fields stay");
    const created = await ok("POST", "/v1/accounts/S1/calls/log", { activity: { to_number: "+15551235002", from_number: S1_MAIN, title: "Outbound Call to +15551235002", duration_seconds: 12, notes: "n" } }, "convStaff", 201);
    assert.equal(created.message.type, "call");
    assert.equal(created.message.sub_account_id, "S1");
  });
});

describe("voice webhooks", () => {
  test("voice-outbound: caller ID rules, the dialer's sub-account only with access, call record, manual conversation number", async () => {
    const c = await makeContact({ first_name: "Callee", phone: "+15551234000" });
    const sid = nextSid("CA");
    const r = await hook("/webhooks/voice-outbound", { AccountSid: AC_SHARED, CallSid: sid, From: S1_SECOND, FromChosen: "1", Caller: "client:convStaff", To: "+15551234000", accountId: "S1" });
    assert.equal(r.statusCode, 200);
    assert.match(r.body, /<Dial callerId="\+15550003333" answerOnBridge="true" action="https:\/\/crm\.test\/webhooks\/outbound-call-status\?accountId=S1"><Number>\+15551234000<\/Number><\/Dial>/);
    const a = await act(`call_${sid}`);
    assert.equal(a.contact_id, c.id);
    assert.equal(a.status, "initiated");
    assert.equal(a.data.agent_uid, "convStaff");
    assert.equal((await contactRow(c.id)).extra.conversation_number.source, "manual_call");
    // A number of another sub-account on the shared Twilio account is refused.
    const bad = await hook("/webhooks/voice-outbound", { AccountSid: AC_SHARED, CallSid: nextSid("CA"), From: S2_MAIN, Caller: "client:convStaff", To: "+15551234000", accountId: "S1" });
    assert.match(bad.body, /not assigned to this account/);
    // No number picked: the default. A dialer asking for a sub-account it has no access to stays on the fallback.
    const def = await hook("/webhooks/voice-outbound", { AccountSid: AC_SHARED, CallSid: nextSid("CA"), From: "client:convStaff", Caller: "client:convStaff", To: "+15551234000", accountId: "S2" });
    assert.match(def.body, /callerId="\+15550001111"/);
    // Suspended / inactive people cannot place calls with an old token.
    const sus = await hook("/webhooks/voice-outbound", { AccountSid: AC_SHARED, CallSid: nextSid("CA"), From: "client:suspended", Caller: "client:suspended", To: "+15551234000", accountId: "S1" });
    assert.match(sus.body, /can&apos;t place calls right now/);
    assert.equal((await hook("/webhooks/voice-outbound", { AccountSid: AC_SHARED, CallSid: sid, To: "+1" }, { token: "bad" })).statusCode, 403);
  });
  test("voice-outbound: a contact with Do Not Disturb for calls (or all channels) is not called", async () => {
    const c = await makeContact({ first_name: "Quiet", phone: "+15551239876", dnd_settings: { calls: true } });
    const sid = nextSid("CA");
    const r = await hook("/webhooks/voice-outbound", { AccountSid: AC_SHARED, CallSid: sid, From: "client:convStaff", Caller: "client:convStaff", To: "+15551239876", accountId: "S1" });
    assert.equal(r.statusCode, 200);
    assert.match(r.body, /Do Not Disturb turned on for calls/);
    assert.doesNotMatch(r.body, /<Dial/);
    assert.equal(await act(`call_${sid}`), undefined, "no call record for a call that was not placed");
    await db.pool.query("UPDATE contacts SET dnd_settings = '{\"all\": true}' WHERE id = $1", [c.id]);
    assert.match((await hook("/webhooks/voice-outbound", { AccountSid: AC_SHARED, CallSid: nextSid("CA"), From: "client:convStaff", Caller: "client:convStaff", To: "+15551239876", accountId: "S1" })).body, /Do Not Disturb/);
    // SMS DND alone does not block calls.
    await db.pool.query("UPDATE contacts SET dnd_settings = '{\"sms\": true}' WHERE id = $1", [c.id]);
    assert.match((await hook("/webhooks/voice-outbound", { AccountSid: AC_SHARED, CallSid: nextSid("CA"), From: "client:convStaff", Caller: "client:convStaff", To: "+15551239876", accountId: "S1" })).body, /<Dial/);
  });
  test("voice-outbound with auto-record and the announcement: record attributes and the whisper URL", async () => {
    await db.pool.query("UPDATE sub_accounts SET settings = coalesce(settings, '{}') || '{\"call_recording_mode\":\"all\",\"call_recording_notice\":true}' WHERE id = 'S1'");
    const r = await hook("/webhooks/voice-outbound", { AccountSid: AC_SHARED, CallSid: nextSid("CA"), From: "client:convStaff", Caller: "client:convStaff", To: "+15551234000", accountId: "S1" });
    assert.match(r.body, /record="record-from-answer-dual" recordingStatusCallback="https:\/\/crm\.test\/webhooks\/recording-status\?accountId=S1&amp;trigger=auto"/);
    assert.match(r.body, /<Number url="https:\/\/crm\.test\/webhooks\/recording-notice\?accountId=S1">/);
    const notice = await app.inject({ method: "GET", url: "/webhooks/recording-notice?accountId=S1" });
    assert.match(notice.body, /<Say>This call may be recorded for quality and training purposes\.<\/Say>/);
    await db.pool.query("UPDATE sub_accounts SET settings = settings - 'call_recording_mode' - 'call_recording_notice' WHERE id = 'S1'");
  });
  test("outbound-call-status finalises the call; a sub-account on another Twilio account is refused", async () => {
    const sid = nextSid("CA");
    await hook("/webhooks/voice-outbound", { AccountSid: AC_SHARED, CallSid: sid, From: "client:convStaff", Caller: "client:convStaff", To: "+15551234000", accountId: "S1" });
    const path = "/webhooks/outbound-call-status?accountId=S1";
    assert.equal((await hook(path, { AccountSid: AC_SHARED, CallSid: sid, DialCallStatus: "completed", DialCallDuration: "65" })).statusCode, 200);
    const a = await act(`call_${sid}`);
    assert.equal(a.status, "completed");
    assert.equal(a.data.duration_seconds, 65);
    assert.equal(a.body, "Duration: 00 hr, 01 min, 05 sec. Status: completed.");
    assert.equal((await hook("/webhooks/outbound-call-status?accountId=S3", { AccountSid: AC_SHARED, CallSid: sid, DialCallStatus: "completed" })).statusCode, 403);
  });
  test("voice-inbound rings the people who may take calls (browser and own phone), creates the caller, logs the call", async () => {
    const sid = nextSid("CA");
    const r = await hook("/webhooks/voice-inbound", { AccountSid: AC_SHARED, CallSid: sid, From: "+15551233000", To: S1_MAIN });
    assert.equal(r.statusCode, 200);
    assert.match(r.body, /<Dial timeout="20" action="https:\/\/crm\.test\/webhooks\/voicemail-greeting\?accountId=S1&amp;from=%2B15551233000&amp;callSid=CA\w+">/);
    assert.match(r.body, /<Client statusCallbackEvent="answered" statusCallback="[^"]+"><Identity>convStaff<\/Identity><Parameter name="accountId" value="S1"\/>/);
    assert.match(r.body, /<Number statusCallbackEvent="answered" statusCallback="[^"]+">\+15557770000<\/Number>/, "forwarded to their own phone");
    assert.ok(!/<Identity>noCalls</.test(r.body), "not people without Make calls");
    assert.ok(!/<Identity>viewer</.test(r.body) && !/<Identity>suspended</.test(r.body));
    assert.ok(!/<Identity>phoneStaff</.test(r.body), "my_phone only: not the browser");
    const a = await act(`call_${sid}`);
    assert.equal(a.status, "ringing");
    const c = await contactRow(a.contact_id);
    assert.equal(c.source, "Phone call");
    assert.equal(c.extra.conversation_number.source, "inbound_call");
    const again = await hook("/webhooks/voice-inbound", { AccountSid: AC_SHARED, CallSid: sid, From: "+15551233000", To: S1_MAIN });
    assert.equal(again.statusCode, 200);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM contacts WHERE phone_tail = '5551233000'")).rows[0].n, 1);
  });
  test("voice-inbound for a sub-account nobody can answer goes straight to voicemail", async () => {
    await db.pool.query("UPDATE sub_accounts SET agency_id = 'A9' WHERE id = 'S3'"); // no agency owner, nobody assigned
    const r = await hook("/webhooks/voice-inbound", { AccountSid: AC_OTHER, CallSid: nextSid("CA"), From: "+15551233001", To: S3_MAIN }, { token: TOKEN2 });
    assert.match(r.body, /<Redirect>https:\/\/crm\.test\/webhooks\/voicemail-greeting\?accountId=S3/);
    await db.pool.query("UPDATE sub_accounts SET agency_id = 'A1' WHERE id = 'S3'");
  });
  test("voicemail-greeting: missed -> Record; answered -> done; voicemail-recorded saves the voicemail", async () => {
    const sid = nextSid("CA");
    await hook("/webhooks/voice-inbound", { AccountSid: AC_SHARED, CallSid: sid, From: "+15551233002", To: S1_MAIN });
    const p = `/webhooks/voicemail-greeting?accountId=S1&from=%2B15551233002&callSid=${sid}`;
    const g = await hook(p, { AccountSid: AC_SHARED, CallSid: sid, DialCallStatus: "no-answer" });
    assert.match(g.body, /<Record action="https:\/\/crm\.test\/webhooks\/voicemail-recorded\?accountId=S1&amp;callSid=CA\w+" maxLength="120" playBeep="true"\/>/);
    assert.equal((await act(`call_${sid}`)).status, "missed");
    const recSid = `RE${hex(4242)}`;
    const vr = await hook(`/webhooks/voicemail-recorded?accountId=S1&callSid=${sid}`, { AccountSid: AC_SHARED, CallSid: sid, From: "+15551233002", RecordingSid: recSid, RecordingDuration: "14" });
    assert.equal(vr.statusCode, 200);
    const a = await act(`call_${sid}`);
    assert.equal(a.status, "voicemail");
    assert.equal(a.data.last_recording_sid, recSid);
    const rec = (await db.pool.query("SELECT * FROM call_recordings WHERE recording_sid = $1", [recSid])).rows[0];
    assert.equal(rec.kind, "voicemail");
    assert.equal(rec.sub_account_id, "S1");
    assert.equal(rec.duration_seconds, 14);
    const answered = await hook(p, { AccountSid: AC_SHARED, CallSid: sid, DialCallStatus: "completed", DialCallDuration: "30" });
    assert.equal(answered.body, '<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
    assert.equal((await hook(`/webhooks/voicemail-recorded?accountId=S3&callSid=${sid}`, { AccountSid: AC_SHARED, CallSid: sid, RecordingSid: recSid })).statusCode, 403);
  });
  test("recording-status: creates / advances the recording once per delivery, refuses another sub-account's call", async () => {
    const sid = nextSid("CA");
    await hook("/webhooks/voice-outbound", { AccountSid: AC_SHARED, CallSid: sid, From: "client:convStaff", Caller: "client:convStaff", To: "+15551234000", accountId: "S1" });
    const recSid = `RE${hex(5151)}`;
    const path = "/webhooks/recording-status?accountId=S1&trigger=auto";
    const send = (params, token) => app.inject({
      method: "POST", url: path, payload: form(params),
      headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": twilioSignature(TOKEN, `${BASE}${path}`, params), ...(token ? { "i-twilio-idempotency-token": token } : {}) },
    });
    assert.equal((await send({ AccountSid: AC_SHARED, CallSid: sid, RecordingSid: recSid, RecordingStatus: "in-progress" }, "tok-1")).body, "ok");
    assert.equal((await send({ AccountSid: AC_SHARED, CallSid: sid, RecordingSid: recSid, RecordingStatus: "completed", RecordingDuration: "40" }, "tok-2")).body, "ok");
    assert.equal((await send({ AccountSid: AC_SHARED, CallSid: sid, RecordingSid: recSid, RecordingStatus: "in-progress" }, "tok-2")).body, "duplicate");
    await send({ AccountSid: AC_SHARED, CallSid: sid, RecordingSid: recSid, RecordingStatus: "in-progress" }, "tok-3");
    const rec = (await db.pool.query("SELECT * FROM call_recordings WHERE recording_sid = $1", [recSid])).rows[0];
    assert.equal(rec.status, "completed", "never moves back");
    assert.equal(rec.duration_seconds, 40);
    assert.equal(rec.trigger, "auto");
    assert.equal((await act(`call_${sid}`)).data.has_recording, true);
    assert.equal((await send({ AccountSid: AC_SHARED, CallSid: sid, RecordingSid: `RE${hex(5152)}`, RecordingStatus: "absent" })).body, "ok");
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM call_recordings WHERE recording_sid = $1", [`RE${hex(5152)}`])).rows[0].n, 0);
    const otherPath = "/webhooks/recording-status?accountId=S2";
    const params = { AccountSid: AC_SHARED, CallSid: sid, RecordingSid: `RE${hex(5153)}`, RecordingStatus: "completed" };
    const r = await app.inject({ method: "POST", url: otherPath, payload: form(params), headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": twilioSignature(TOKEN, `${BASE}${otherPath}`, params) } });
    assert.equal(r.statusCode, 403, "S1's call cannot get a recording filed under S2");
  });
  test("recording audio is proxied for people allowed to listen", async () => {
    const recSid = `RE${hex(4242)}`;
    const r = await call("GET", `/v1/accounts/S1/recordings/${recSid}/audio?dl=1`, "recStaff");
    assert.equal(r.statusCode, 200);
    assert.equal(r.headers["content-type"], "audio/mpeg");
    assert.match(r.headers["content-disposition"], /voicemail-RE/);
    assert.equal(r.body, "ID3-fake-audio");
    assert.equal((await call("GET", `/v1/accounts/S1/recordings/${recSid}/audio`, "convStaff")).statusCode, 403);
    assert.equal((await call("GET", `/v1/accounts/S2/recordings/${recSid}/audio`, "otherOwner")).statusCode, 404);
  });
});

describe("importer functions, outbox handlers, housekeeping", () => {
  test("a Firestore Activity round-trips; ConversationState and ScheduledMessage load", async () => {
    const doc = { sub_account_id: "S1", contact_id: "cX", type: "sms", direction: "outbound", status: "delivered", title: "SMS Sent", description: "hello", from_number: S1_MAIN,
      to_number: "+15551232000", provider_sid: "SMimported", sender_id: "u9", sender_name: "Nina", delivered_at: "2026-10-01T10:00:05.000Z", attachments: [{ url: "https://x" }],
      created_date: "2026-10-01T10:00:00.000Z" };
    await repo.upsertActivityDoc(db.pool, "imp_1", doc);
    await repo.upsertActivityDoc(db.pool, "imp_1", { ...doc, status: "read" });
    const back = repo.activityDoc(await act("imp_1"));
    assert.deepEqual({ ...back, updated_date: undefined }, { ...doc, status: "read", id: "imp_1", updated_date: undefined });
    await repo.upsertConversationStateDoc(db.pool, "S1_cX", { sub_account_id: "S1", contact_id: "cX", read_by: { u1: 5 }, last_read_at: 5, starred_by: ["u1"], updated_at: "2026-10-01T10:00:00.000Z" });
    const st = (await ok("GET", "/v1/accounts/S1/conversation-states?keys=cX")).states[0];
    assert.deepEqual(st.read_by, { u1: 5 });
    await repo.upsertScheduledMessageDoc(db.pool, "sm_imp", { sub_account_id: "S1", contact_id: "cX", channel: "sms", to: "+15551232000", body: "b", send_at: "2027-01-01T00:00:00.000Z", status: "scheduled", created_by: "u1" });
    assert.equal((await ok("GET", "/v1/accounts/S1/scheduled-messages?contact_id=cX")).scheduled[0].id, "sm_imp");
  });
  test("worker: a message moves the contact's last activity; housekeeping drops expired markers", async () => {
    const c = await makeContact({ first_name: "Last", phone: "+15551231000" });
    await inbound("+15551231000", S1_MAIN, "ping");
    await db.pool.query("UPDATE outbox SET processed_at = now() WHERE sub_account_id = 'BIG'"); // the 20,000 generated rows
    const worker = createWorker({ pool: db.pool, handlers: [messageLastActivityHandler], batchSize: 500 });
    while ((await worker.runOnce()) > 0);
    const row = await contactRow(c.id);
    assert.equal(row.last_activity_type, "sms_inbound");
    assert.ok(row.last_activity_at);
    await db.pool.query("INSERT INTO sms_inbound_seen (message_sid, sub_account_id, expires_at) VALUES ('SMold', 'S1', now() - interval '1 day')");
    const h = await conversationsHousekeeping(db.pool);
    assert.ok(h.seenMarkers >= 1);
  });
  test("SSE topics: message, conversation_state and scheduled_message events carry ids only through the outbox", async () => {
    const { rows } = await db.pool.query("SELECT DISTINCT entity_type FROM outbox WHERE sub_account_id = 'S1'");
    const types = rows.map((r) => r.entity_type);
    for (const t of ["message", "conversation_state", "scheduled_message", "contact"]) assert.ok(types.includes(t), `${t} in ${types}`);
  });
});

describe("inbox Filters drawer (?filters=): contact fields and last message, on the server", () => {
  const ids = {};
  const msg = (id, contactId, type, direction, at, extra = {}) => repo.upsertActivityDoc(db.pool, id, { sub_account_id: "S3", contact_id: contactId, type, direction, description: `${type} ${direction}`, from_number: "+15550001234", to_number: S3_MAIN, created_date: at, ...extra });
  const list = async (filters, uid = "agencyOwner") => (await ok("GET", `/v1/accounts/S3/conversations?limit=200&filters=${encodeURIComponent(JSON.stringify(filters))}`, undefined, uid)).conversations.map((c) => c.id);
  // S3 has other conversations from earlier tests: compare only this block's four.
  const only = (list_, ...names) => assert.deepEqual(list_.filter((k) => Object.values(ids).includes(k)).sort(), names.map((n) => ids[n]).sort());
  before(async () => {
    const mk = async (name, body) => { ids[name] = (await makeContact({ first_name: name, ...body }, "S3")).id; };
    await mk("Vip", { phone: "+15553330001", tags: ["VIP", "Franchise"], assigned_to: "convStaff", status: "customer", source: "website" });
    await mk("Cold", { phone: "+15553330002", tags: ["cold"], status: "lead", source: "referral" });
    await mk("Dnd", { phone: "+15553330003", tags: ["dndtag"], assigned_to: "agencyOwner", status: "lead" });
    await db.pool.query(`UPDATE contacts SET dnd_settings = '{"sms": true}'::jsonb WHERE id = $1`, [ids.Dnd]);
    await msg("f_vip_1", ids.Vip, "sms", "inbound", "2026-11-20T10:00:00.000Z");
    await msg("f_cold_1", ids.Cold, "email", "outbound", "2026-11-10T10:00:00.000Z");
    await msg("f_dnd_1", ids.Dnd, "whatsapp", "inbound", "2026-11-25T10:00:00.000Z");
    await msg("f_none_1", null, "sms", "inbound", "2026-11-26T10:00:00.000Z", { from_number: "+15553339999" });
    ids.None = "n:5553339999";
  });
  test("tag is / is not (case-insensitive), AND / OR", async () => {
    only(await list({ conditions: [{ type: "tag", op: "is", value: "vip" }] }), "Vip");
    only(await list({ conditions: [{ type: "tag", op: "is_not", value: "VIP" }] }), "Cold", "Dnd", "None");
    only(await list({ match: "all", conditions: [{ type: "tag", op: "is", value: "VIP" }, { type: "tag", op: "is", value: "cold" }] }));
    only(await list({ match: "any", conditions: [{ type: "tag", op: "is", value: "VIP" }, { type: "tag", op: "is", value: "cold" }] }), "Vip", "Cold");
  });
  test("assigned (a uid, unassigned), contact type, source, DND", async () => {
    only(await list({ conditions: [{ type: "assigned", op: "is", value: "convStaff" }] }), "Vip");
    only(await list({ conditions: [{ type: "assigned", op: "is", value: "none" }] }), "Cold", "None");
    only(await list({ conditions: [{ type: "status", op: "is", value: "lead" }] }), "Cold", "Dnd");
    only(await list({ conditions: [{ type: "source", op: "is_not", value: "website" }] }), "Cold", "Dnd", "None");
    only(await list({ conditions: [{ type: "dnd", op: "is", value: "on" }] }), "Dnd");
    only(await list({ conditions: [{ type: "dnd", op: "is", value: "off" }] }), "Vip", "Cold", "None");
  });
  test("last message channel / direction / date and contact created date", async () => {
    only(await list({ conditions: [{ type: "channel", op: "is", value: "email" }] }), "Cold");
    only(await list({ conditions: [{ type: "direction", op: "is", value: "inbound" }] }), "Vip", "Dnd", "None");
    only(await list({ conditions: [{ type: "last_message", op: "after", value: "2026-11-21T00:00:00.000Z" }] }), "Dnd", "None");
    only(await list({ conditions: [{ type: "last_message", op: "before", value: "2026-11-21T00:00:00.000Z" }] }), "Vip", "Cold");
    only(await list({ conditions: [{ type: "created", op: "after", value: "2000-01-01T00:00:00.000Z" }, { type: "channel", op: "is", value: "whatsapp" }] }), "Dnd");
  });
  test("rows carry the contact fields the browser filters on; paging keeps the filter; bad filters are a 400", async () => {
    const three = encodeURIComponent(JSON.stringify({ match: "any", conditions: ["VIP", "cold", "dndtag"].map((value) => ({ type: "tag", op: "is", value })) }));
    const r = await ok("GET", `/v1/accounts/S3/conversations?limit=1&filters=${three}`);
    assert.equal(r.conversations.length, 1);
    assert.ok(r.nextCursor);
    const rest = await ok("GET", `/v1/accounts/S3/conversations?limit=10&cursor=${r.nextCursor}&filters=${three}`);
    assert.equal(rest.conversations.length, 2);
    assert.equal(rest.nextCursor, null);
    const vip = (await ok("GET", "/v1/accounts/S3/conversations?limit=200")).conversations.find((c) => c.id === ids.Vip);
    assert.equal(vip.contact.status, "customer");
    assert.equal(vip.contact.source, "website");
    assert.ok(vip.contact.created_date);
    for (const bad of ["not json", JSON.stringify({ conditions: [{ type: "nope", op: "is", value: "x" }] }), JSON.stringify({ conditions: [{ type: "tag", op: "after", value: "x" }] }), JSON.stringify({ conditions: [{ type: "channel", op: "is", value: "fax" }] })]) {
      assert.equal((await call("GET", `/v1/accounts/S3/conversations?filters=${encodeURIComponent(bad)}`)).statusCode, 400, bad);
    }
    assert.equal(M.parseConversationFilters(""), null);
    assert.deepEqual(M.parseConversationFilters({ conditions: [] }), null);
  });
});

describe("internal comment @mentions (GHL Mention)", () => {
  test("the note keeps only teammates who can use the sub-account, rings their bell once, and the Mention filter finds it", async () => {
    const c = await makeContact({ first_name: "Mina", phone: "+15551237700" });
    await inbound("+15551237700", S1_MAIN, "hello");
    const r = await ok("POST", `/v1/accounts/S1/conversations/${c.id}/notes`, { body: "@staff can you call her? cc @outsider", mentions: ["staff", "outsider", "staff", "agencyOwner", "bad id!"] }, "agencyOwner", 201);
    assert.deepEqual(r.message.mentions, ["staff"], "outsider (other agency) is dropped, the author is not notified about their own note");
    const bell = (await db.pool.query("SELECT * FROM staff_notifications WHERE type = 'conversation_mention' AND record_id = $1", [r.message.id])).rows;
    assert.deepEqual(bell.map((b) => b.user_id), ["staff"]);
    assert.equal(bell[0].link, `/account/S1/conversations?contactId=${c.id}`);
    assert.equal(bell[0].contact_id, c.id);
    assert.match(bell[0].title, /mentioned you/);
    const mine = await ok("GET", `/v1/accounts/S1/conversations?limit=200&filters=${encodeURIComponent(JSON.stringify({ conditions: [{ type: "mention", op: "is", value: "staff" }] }))}`);
    assert.ok(mine.conversations.some((x) => x.id === c.id));
    const other = await ok("GET", `/v1/accounts/S1/conversations?limit=200&filters=${encodeURIComponent(JSON.stringify({ conditions: [{ type: "mention", op: "is", value: "viewer" }] }))}`);
    assert.ok(!other.conversations.some((x) => x.id === c.id));
    const plain = await ok("POST", `/v1/accounts/S1/conversations/${c.id}/notes`, { body: "no mentions" }, "agencyOwner", 201);
    assert.equal(plain.message.mentions, undefined);
    assert.deepEqual(M.cleanMentions(["a", "a", "b c", 5, null]), ["a", "5"]);
  });
});
