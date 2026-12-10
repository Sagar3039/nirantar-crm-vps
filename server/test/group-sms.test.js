/**
 * Group text messages (src/conversations/groupSms.js) on a real PostgreSQL with a fake Twilio: the setting, creating a
 * group, sending (opt-outs, DND, permission, per-recipient billing / audit), what comes in through the signed webhook,
 * and who may not see a group. Nothing here reaches Twilio.
 */
import { test, before, after, beforeEach, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth, USERS } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { createBillingHooks } from "../src/billing/hooks.js";
import { getAccount, insertAccount, newAccountDoc, setConfig, agencyKey } from "../src/billing/accounts.js";
import { createSecretBox } from "../src/lib/secretBox.js";
import { twilioSignature } from "../src/conversations/twilio.js";
import { isGroupNumber } from "../src/conversations/groupSms.js";
import * as repo from "../src/conversations/repo.js";

const KEY = "11".repeat(32);
const BASE = "https://crm.test";
const hex = (n) => n.toString(16).padStart(32, "0");
const AC = `AC${hex(1)}`;
const TOKEN = "shared-auth-token";
const OURS = "+15550001111";
Object.assign(USERS, { noSend: { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], permissions: { conversations: { send_sms: false } } } });

let db;
let app;
const twilio = { calls: [], n: 0, failOn: null };
const json = (status, body) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
async function fakeFetch(url, opts = {}) {
  const p = opts.body ? new URLSearchParams(opts.body) : null;
  twilio.calls.push({ url, method: opts.method, p });
  if (twilio.failOn?.(url, opts.method, p)) return json(400, { code: 50438, message: "Group MMS with given participant list already exists" });
  if (opts.method === "DELETE") return json(204);
  if (/\/v1\/Conversations$/.test(url)) return json(201, { sid: `CH${hex(++twilio.n)}` });
  if (/\/Webhooks$/.test(url)) return json(201, { sid: `WH${hex(++twilio.n)}` });
  if (/\/Participants$/.test(url)) return json(201, { sid: `MB${hex(++twilio.n)}` });
  if (/conversations\.twilio\.com.*\/Messages$/.test(url)) return json(201, { sid: `IM${hex(++twilio.n)}` });
  if (/\/v1\/Conversations\/CH\w+$/.test(url)) return json(200, {});
  if (/mcs\.us1\.twilio\.com/.test(url)) return json(200, { links: { content_direct_temporary: "https://media.us1.twilio.com/ME1?sig=x" } });
  if (url.startsWith("https://media.us1.twilio.com/")) return new Response(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]), { status: 200, headers: { "content-type": "image/png" } });
  return json(404, { message: "not faked" });
}
const sentTo = () => twilio.calls.filter((c) => /conversations\.twilio\.com.*\/Messages$/.test(c.url));

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const dir = mkdtempSync(path.join(tmpdir(), "gs-files-"));
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: {
    logger: false, streamSecret: "s", corsOrigins: [], credentialsKey: KEY, publicBaseUrl: BASE, twilioFetch: fakeFetch, billing: createBillingHooks(db.pool, { log: () => {} }), restrictAssignedContacts: true,
    rateLimiter: { take: () => rate.ok }, files: { dir, publicApiUrl: `${BASE}/api`, secret: "files-secret" },
  } });
  await app.ready();
  const box = createSecretBox(KEY);
  await repo.upsertTwilioCredDoc(db.pool, box, "tc1", { sub_account_id: "S1", agency_id: "A1", account_sid: AC, auth_token: TOKEN, default_number: OURS, assigned_numbers: [OURS, "+18005550100", "+447700900123"], default_country_code: "1" });
  await repo.upsertTwilioCredDoc(db.pool, box, "tc2", { sub_account_id: "S2", agency_id: "A2", account_sid: AC, auth_token: TOKEN, default_number: "+15550002222", assigned_numbers: ["+15550002222"] });
  await wallet(0);
});
after(async () => {
  await app?.close();
  await db?.stop();
});
const rate = { ok: true };
beforeEach(() => { twilio.calls = []; twilio.failOn = null; rate.ok = true; });

async function wallet(balanceMicros) {
  const key = agencyKey("A1");
  const base = newAccountDoc(key, { agencyId: "A1", now: Date.now() });
  await db.pool.query("DELETE FROM billing_accounts WHERE id = $1", [key]);
  await insertAccount(db.pool, { ...base, status: "active", plan_id: "unlimited", current_period_end: Date.now() + 20 * 86400000, wallet: { ...base.wallet, balance_micros: balanceMicros } });
}
const balance = async () => (await getAccount(db.pool, agencyKey("A1"))).wallet.balance_micros;
const call = (method, url, uid = "agencyOwner", body, acc = "S1") => app.inject({ method, url: `/v1/accounts/${acc}/group-sms${url}`, headers: auth(uid), ...(body !== undefined ? { payload: body } : {}) });
const ok = async (method, url, uid, body, code = 200) => {
  const r = await call(method, url, uid, body);
  assert.equal(r.statusCode, code, `${method} ${url} as ${uid}: ${r.body}`);
  return r.json();
};
let n = 100;
const contact = async (first_name, extra = {}) => {
  const r = await app.inject({ method: "POST", url: "/v1/accounts/S1/contacts", headers: auth("agencyOwner"), payload: { first_name, phone: `+1555222${String(++n).padStart(4, "0")}`, ...extra } });
  assert.equal(r.statusCode, 201, r.body);
  return r.json().contact;
};
const group = async (contacts, extra = {}) => (await ok("POST", "", "agencyOwner", { contact_ids: contacts.map((c) => c.id), from: OURS, name: "Buyers", ...extra }, 201)).thread;
const sids = async (thread) => ({
  conv: (await db.pool.query("SELECT conversation_sid FROM group_sms_threads WHERE id = $1", [thread.id])).rows[0].conversation_sid,
  mb: Object.fromEntries((await db.pool.query("SELECT contact_id, participant_sid FROM group_sms_participants WHERE thread_id = $1", [thread.id])).rows.map((r) => [r.contact_id, r.participant_sid])),
});
const post = (path, params, token = TOKEN) => app.inject({ method: "POST", url: path, payload: new URLSearchParams(params).toString(), headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": twilioSignature(token, `${BASE}${path}`, params) } });
const event = (params, token) => post("/webhooks/group-sms", { AccountSid: AC, ...params }, token);
const inbound = async (thread, c, Body, extra = {}) => event({ EventType: "onMessageAdded", ConversationSid: (await sids(thread)).conv, MessageSid: `IM${hex(++twilio.n)}`, Author: c.phone, Body, ...extra });
const thread = async (id, uid = "agencyOwner") => ok("GET", `/${id}/messages`, uid);
const activities = async () => (await db.pool.query("SELECT count(*)::int AS n FROM activities WHERE type IN ('sms', 'whatsapp')")).rows[0].n;

describe("the setting", () => {
  test("off by default; only an admin turns it on; off means nothing is sent", async () => {
    const s = await ok("GET", "/settings", "staff");
    assert.deepEqual([s.enabled, s.can_edit], [false, false]);
    assert.deepEqual(s.numbers, [OURS], "United States / Canada, not toll-free, not foreign");
    const a = await contact("Off"); const b = await contact("Offer");
    const r = await call("POST", "", "agencyOwner", { contact_ids: [a.id, b.id], from: OURS });
    assert.equal(r.statusCode, 412);
    assert.equal(twilio.calls.length, 0);
    assert.equal((await call("PUT", "/settings", "staff", { enabled: true })).statusCode, 403);
    assert.equal((await ok("PUT", "/settings", "subAdmin", { enabled: true })).enabled, true);
    assert.equal((await call("GET", "/settings", "outsider")).statusCode, 403);
  });
  test("which numbers can be in a group", () => {
    assert.ok(isGroupNumber("+14155550123") && isGroupNumber("+16045550123"));
    for (const x of ["+18765550123", "+18005550123", "+919876543210", "4155550123", "", null]) assert.ok(!isGroupNumber(x), String(x));
  });
});

describe("making a group", () => {
  test("a conversation with our number, each contact and its own webhook", async () => {
    const [a, b] = [await contact("Ann", { last_name: "Lee" }), await contact("Bob")];
    const t = await group([a, b]);
    assert.deepEqual(t.participants.map((p) => p.name), ["Ann Lee", "Bob"]);
    const parts = twilio.calls.filter((c) => /\/Participants$/.test(c.url)).map((c) => Object.fromEntries(c.p));
    assert.deepEqual(parts, [{ Identity: "crm", "MessagingBinding.ProjectedAddress": OURS }, { "MessagingBinding.Address": a.phone }, { "MessagingBinding.Address": b.phone }]);
    const wh = twilio.calls.find((c) => /\/Webhooks$/.test(c.url)).p;
    assert.equal(wh.get("Configuration.Url"), `${BASE}/webhooks/group-sms`);
    assert.deepEqual(wh.getAll("Configuration.Filters"), ["onMessageAdded", "onDeliveryUpdated"]);
    assert.equal((await call("POST", "", "agencyOwner", { contact_ids: [b.id, a.id], from: OURS })).statusCode, 409, "the same people again");
    assert.equal(sentTo().length, 0, "making a group texts nobody");
  });
  test("refusals: number, people, phone, opt-out, permission, other sub-account", async () => {
    const [a, b] = [await contact("Cara"), await contact("Dan")];
    const no = async (body, code, uid = "agencyOwner") => assert.equal((await call("POST", "", uid, body)).statusCode, code, JSON.stringify(body));
    await no({ contact_ids: [a.id, b.id], from: "+15550002222" }, 400); // another sub-account's number
    await no({ contact_ids: [a.id, b.id], from: "+18005550100" }, 400);
    await no({ contact_ids: [a.id], from: OURS }, 400);
    await no({ contact_ids: Array.from({ length: 10 }, (_, i) => `x${i}`), from: OURS }, 400);
    await no({ contact_ids: [a.id, "nope"], from: OURS }, 404);
    await no({ contact_ids: [a.id, b.id], from: OURS }, 403, "noSend");
    await no({ contact_ids: [a.id, b.id], from: OURS }, 403, "viewer");
    const india = await contact("Esha", { phone: "+919876543210" });
    await no({ contact_ids: [a.id, india.id], from: OURS }, 400);
    const quiet = await contact("Fay", { dnd_settings: { sms: true } });
    const r = await call("POST", "", "agencyOwner", { contact_ids: [a.id, quiet.id], from: OURS });
    assert.equal(r.statusCode, 412, r.body);
    assert.match(r.json().error.message, /Fay/);
    assert.equal(twilio.calls.length, 0, "nothing reached Twilio");
  });
  test("Twilio refuses half way: the half-made conversation is removed and nothing is kept", async () => {
    const [a, b] = [await contact("Gil"), await contact("Hal")];
    twilio.failOn = (url, m, p) => p?.get("MessagingBinding.Address") === b.phone;
    const r = await call("POST", "", "agencyOwner", { contact_ids: [a.id, b.id], from: OURS });
    assert.equal(r.statusCode, 400);
    assert.match(r.json().error.message, /already has a group/);
    assert.ok(twilio.calls.some((c) => c.method === "DELETE" && /\/Conversations\/CH/.test(c.url)));
    assert.equal((await db.pool.query("SELECT 1 FROM group_sms_participants WHERE contact_id = $1", [a.id])).rowCount, 0);
  });
});

describe("sending", () => {
  test("one Twilio message; usage and audit once per recipient; not in the 1:1 threads", async () => {
    const people = [await contact("Ivy"), await contact("Jon"), await contact("Kim")];
    const t = await group(people);
    const before = await activities();
    const { message } = await ok("POST", `/${t.id}/messages`, "staff", { body: "Hello all" }, 201);
    assert.equal(sentTo().length, 1);
    assert.equal(sentTo()[0].p.get("Body"), "Hello all");
    assert.equal(message.deliveries.length, 3);
    const { rows: usage } = await db.pool.query("SELECT category, units FROM usage_events WHERE provider_ref LIKE $1", [`${(await db.pool.query("SELECT provider_sid FROM group_sms_messages WHERE id = $1", [message.id])).rows[0].provider_sid}:%`]);
    assert.deepEqual(usage.map((u) => [u.category, Number(u.units)]), Array(3).fill(["mms_outbound", 1]));
    const { rows: log } = await db.pool.query("SELECT document_id FROM audit_entries WHERE action = 'message.sent' AND metadata->>'group_id' = $1", [t.id]);
    assert.deepEqual(log.map((l) => l.document_id).sort(), people.map((p) => p.id).sort());
    assert.equal(await activities(), before);
  });
  test("one opted-out or DND person stops the message until they are taken out", async () => {
    const people = [await contact("Lia"), await contact("Moe"), await contact("Ned")];
    const t = await group(people);
    await db.pool.query("UPDATE contacts SET dnd_settings = '{\"all\": true}' WHERE id = $1", [people[0].id]);
    let r = await call("POST", `/${t.id}/messages`, "agencyOwner", { body: "x" });
    assert.equal(r.statusCode, 412);
    assert.equal(r.json().error.details.blocked[0].reason, "dnd");
    const doc = (await ok("GET", `/${t.id}`, "agencyOwner")).thread;
    const lia = doc.participants.find((p) => p.name === "Lia");
    assert.equal(lia.blocked, "dnd");
    await ok("DELETE", `/${t.id}/participants/${lia.id}`, "agencyOwner");
    assert.ok(twilio.calls.some((c) => c.method === "DELETE" && c.url.endsWith(`/Participants/${"MB"}`) === false && /\/Participants\/MB/.test(c.url)));
    await ok("POST", `/${t.id}/messages`, "agencyOwner", { body: "now it goes" }, 201);
    await inbound(t, people[1], "STOP");
    r = await call("POST", `/${t.id}/messages`, "agencyOwner", { body: "x" });
    assert.equal(r.json().error.details.blocked[0].reason, "opted_out");
    assert.equal(sentTo().length, 1);
    const moe = doc.participants.find((p) => p.name === "Moe");
    assert.equal((await call("DELETE", `/${t.id}/participants/${moe.id}`, "agencyOwner")).statusCode, 412, "two contacts at least");
  });
  test("STOP in a group blocks 1:1 texts too, and START lifts it", async () => {
    const people = [await contact("Ola"), await contact("Pam")];
    const t = await group(people);
    const one = () => app.inject({ method: "POST", url: "/v1/accounts/S1/messages/sms", headers: auth("agencyOwner"), payload: { to: people[0].phone, message: "hi", contactId: people[0].id } });
    await inbound(t, people[0], "Stop");
    assert.equal((await one()).statusCode, 412);
    await inbound(t, people[0], "START");
    await ok("POST", `/${t.id}/messages`, "agencyOwner", { body: "welcome back" }, 201);
  });
  test("refused: rate limit, no text, merge fields, permission, turned off, closed", async () => {
    const t = await group([await contact("Quin"), await contact("Ray")]);
    const send = (body, uid = "agencyOwner") => call("POST", `/${t.id}/messages`, uid, { body }).then((r) => r.statusCode);
    rate.ok = false;
    assert.equal(await send("x"), 429);
    rate.ok = true;
    assert.equal(await send(" "), 400);
    assert.equal(await send("x".repeat(1601)), 400);
    assert.equal(await send("Hi {{contact.name}}"), 400);
    assert.equal(await send("x", "noSend"), 403);
    await ok("PUT", "/settings", "agencyOwner", { enabled: false });
    assert.equal(await send("x"), 412);
    await ok("PUT", "/settings", "agencyOwner", { enabled: true });
    await ok("POST", `/${t.id}/close`, "agencyOwner");
    assert.equal(twilio.calls.at(-1).p.get("State"), "closed");
    assert.equal(await send("x"), 412);
    assert.equal(sentTo().length, 0);
  });
  test("platform-paid: the wallet pays per recipient, gets it back when Twilio refuses or a delivery fails", async () => {
    const people = [await contact("Sam"), await contact("Tia")];
    const t = await group(people);
    await setConfig(db.pool, "usage_policy", { platform_telephony: { mms_outbound: true } });
    await db.pool.query("UPDATE twilio_credentials SET data = data || '{\"platform_managed\": true}' WHERE sub_account_id = 'S1'");
    try {
      assert.equal((await call("POST", `/${t.id}/messages`, "agencyOwner", { body: "x" })).statusCode, 429, "empty wallet");
      assert.equal(sentTo().length, 0);
      await wallet(1_000_000);
      twilio.failOn = (url) => /\/Messages$/.test(url);
      assert.equal((await call("POST", `/${t.id}/messages`, "agencyOwner", { body: "x" })).statusCode, 400);
      assert.equal(await balance(), 1_000_000, "both charges released");
      twilio.failOn = null;
      const { message } = await ok("POST", `/${t.id}/messages`, "agencyOwner", { body: "x" }, 201);
      const cost = 1_000_000 - await balance();
      assert.ok(cost > 0 && cost % 2 === 0, `two recipients: ${cost}`);
      const { conv, mb } = await sids(t);
      const MessageSid = (await db.pool.query("SELECT provider_sid FROM group_sms_messages WHERE id = $1", [message.id])).rows[0].provider_sid;
      for (let i = 0; i < 2; i += 1) assert.equal((await event({ EventType: "onDeliveryUpdated", ConversationSid: conv, MessageSid, ParticipantSid: mb[people[0].id], Status: "undelivered", ErrorCode: "30003" })).statusCode, 200);
      assert.equal(await balance(), 1_000_000 - cost / 2, "one recipient refunded, once");
      await event({ EventType: "onDeliveryUpdated", ConversationSid: conv, MessageSid, ParticipantSid: mb[people[1].id], Status: "delivered" });
      const d = (await thread(t.id)).messages.at(-1).deliveries.map((x) => x.status).sort();
      assert.deepEqual(d, ["delivered", "undelivered"]);
    } finally {
      await setConfig(db.pool, "usage_policy", { platform_telephony: {} });
      await db.pool.query("UPDATE twilio_credentials SET data = data || '{\"platform_managed\": false}' WHERE sub_account_id = 'S1'");
    }
  });
});

describe("receiving", () => {
  test("lands in the group with the sender's name, once, not in the 1:1 thread; unread and bell", async () => {
    const people = [await contact("Uma"), await contact("Vic")];
    const t = await group(people);
    const before = await activities();
    const sid = `IM${hex(++twilio.n)}`;
    for (let i = 0; i < 2; i += 1) assert.equal((await inbound(t, people[1], "Count me in", { MessageSid: sid })).statusCode, 200);
    const { messages } = await thread(t.id);
    assert.deepEqual(messages.map((m) => [m.sender_name, m.body, m.direction]), [["Vic", "Count me in", "inbound"]]);
    assert.equal(await activities(), before);
    const list = await ok("GET", "", "agencyOwner");
    assert.equal(list.threads.find((x) => x.id === t.id).unread, 1);
    const bell = async () => (await db.pool.query("SELECT title, read FROM staff_notifications WHERE user_id = 'agencyOwner' AND record_id = $1", [t.id])).rows;
    assert.deepEqual(await bell(), [{ title: "New group message from Vic", read: false }]);
    await ok("POST", `/${t.id}/read`, "agencyOwner", { seq: 1 });
    assert.equal((await ok("GET", "", "agencyOwner")).threads.find((x) => x.id === t.id).unread, 0);
    assert.equal((await bell())[0].read, true);
    // the same text through the number's own webhook
    const twin = await post("/webhooks/sms-inbound", { AccountSid: AC, From: people[1].phone, To: OURS, Body: "Count me in", MessageSid: `MM${hex(++twilio.n)}`, NumMedia: "0", OtherRecipients0: people[0].phone });
    assert.equal(twin.statusCode, 200);
    assert.equal((await thread(t.id)).messages.length, 1);
    assert.equal(await activities(), before);
  });
  test("a group text only the number's webhook reports is kept in the group; a 1:1 text is not", async () => {
    const people = [await contact("Wes"), await contact("Xia")];
    const t = await group(people);
    const before = await activities();
    await post("/webhooks/sms-inbound", { AccountSid: AC, From: people[0].phone, To: OURS, Body: "group?", MessageSid: `MM${hex(++twilio.n)}`, NumMedia: "0", OtherRecipients0: people[1].phone });
    assert.equal((await thread(t.id)).messages[0].body, "group?");
    assert.equal(await activities(), before);
    await post("/webhooks/sms-inbound", { AccountSid: AC, From: people[0].phone, To: OURS, Body: "just you", MessageSid: `SM${hex(++twilio.n)}`, NumMedia: "0" });
    assert.equal(await activities(), before + 1);
    assert.equal((await thread(t.id)).messages.length, 1);
  });
  test("a picture is stored and shown through a signed link", async () => {
    const people = [await contact("Yan"), await contact("Zoe")];
    const t = await group(people);
    await inbound(t, people[0], "", { ChatServiceSid: `IS${hex(1)}`, Media: JSON.stringify([{ Sid: "ME1", Filename: "house.png", ContentType: "image/png", Size: 9 }]) });
    const [m] = (await thread(t.id)).messages;
    assert.equal(m.attachments[0].name, "house.png");
    assert.match(m.attachments[0].url, /^https:\/\/crm\.test\/api\/v1\/files\/.*sig=/);
  });
  test("our own message reported back is not doubled; a bad signature and an unknown group do nothing", async () => {
    const people = [await contact("Abe"), await contact("Bea")];
    const t = await group(people);
    const { conv } = await sids(t);
    await event({ EventType: "onMessageAdded", ConversationSid: conv, MessageSid: "IMx1", Author: "crm", Body: "own" });
    await event({ EventType: "onMessageAdded", ConversationSid: conv, MessageSid: "IMx2", Author: OURS, Body: "own" });
    assert.equal((await event({ EventType: "onMessageAdded", ConversationSid: conv, MessageSid: "IMx3", Author: people[0].phone, Body: "forged" }, "wrong-token")).statusCode, 403);
    assert.equal((await event({ EventType: "onMessageAdded", ConversationSid: "CHnone", MessageSid: "IMx4", Author: people[0].phone, Body: "?" })).statusCode, 200);
    assert.equal((await thread(t.id)).messages.length, 0);
  });
});

describe("who can see a group", () => {
  test("another sub-account and a person without access: nothing", async () => {
    const t = await group([await contact("Cy"), await contact("Di")]);
    assert.equal((await call("GET", `/${t.id}`, "outsider")).statusCode, 403);
    for (const [m, u, b] of [["GET", `/${t.id}`], ["GET", `/${t.id}/messages`], ["POST", `/${t.id}/messages`, { body: "x" }], ["PATCH", `/${t.id}`, { name: "x" }], ["POST", `/${t.id}/close`], ["POST", `/${t.id}/read`, { seq: 1 }]]) {
      assert.equal((await call(m, u, "outsider", b, "S2")).statusCode, 404, `${m} ${u} through another sub-account`);
    }
    assert.equal((await call("GET", "", "outsider", undefined, "S2")).json().threads.length, 0);
    assert.equal((await call("POST", `/${t.id}/messages`, "viewer", { body: "x" })).statusCode, 403);
  });
  test("someone who sees only their assigned contacts needs all of them", async () => {
    const [a, b] = [await contact("Eve", { assigned_to: "restricted" }), await contact("Flo")];
    const t = await group([a, b]);
    const seen = async () => (await ok("GET", "", "restricted")).threads.some((x) => x.id === t.id);
    assert.equal(await seen(), false);
    assert.equal((await call("GET", `/${t.id}/messages`, "restricted")).statusCode, 404);
    assert.equal((await call("POST", "", "restricted", { contact_ids: [a.id, b.id], from: OURS })).statusCode, 404);
    await db.pool.query("UPDATE contacts SET assigned_to = 'restricted' WHERE id = $1", [b.id]);
    assert.equal(await seen(), true);
  });
});
