/** Website chat on a real PostgreSQL: widget config, VPS visitor tokens, messages -> contact + inbox, identify / merge, agent reply. */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { chatAuth } from "../src/liveChat/index.js";

const FRAME = "https://app.example.test";
const mails = [];
let now = Date.parse("2026-11-20T10:00:00.000Z");
const config = {
  logger: false, streamSecret: "stream-secret", corsOrigins: [], publicBaseUrl: FRAME, publicApiUrl: `${FRAME}/api`, emailTransport: null, clock: () => now,
  liveChatDeps: { sendEmail: async (m) => { mails.push(m); return { id: "e1" }; } },
};
let db;
let app;
let widgetId;
before(async () => {
  db = await startPg({ utf8: true });
  await seedTenancy(db.pool);
  await db.pool.query("INSERT INTO contacts (id, sub_account_id, agency_id, first_name, last_name, email) VALUES ('known', 'S1', 'A1', 'Kiran', 'Shah', 'kiran@example.test')");
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
  await app.ready();
});
after(async () => { await app?.close(); await db?.stop(); });

const pub = (method, op, { body, token, origin = FRAME, query = "" } = {}) => app.inject({
  method, url: `/v1/public/chat/${op}${query}`, payload: body, headers: { origin, "user-agent": "jest", ...(token ? { authorization: `Bearer ${token}` } : {}) },
});

test("tokens: signed, expiring, tamper-proof", async () => {
  const a = chatAuth("k", { now: () => 1000 });
  const t = await a.createCustomToken("chat_s1", { chat_session: "s1", chat_account: "S1" });
  assert.equal((await a.verifyIdToken(t)).chat_session, "s1");
  await assert.rejects(a.verifyIdToken(t.replace(/.$/, (c) => (c === "A" ? "B" : "A"))));
  await assert.rejects(chatAuth("other").verifyIdToken(t));
  await assert.rejects(chatAuth("k", { now: () => 1000 + 31 * 86400000 }).verifyIdToken(t));
});

test("widget CRUD (integrations permission) and public config", async () => {
  const r = await app.inject({ method: "POST", url: "/v1/accounts/S1/chat-widgets", headers: auth("staff"), payload: { name: "Site chat", enabled: true, allowed_domains: ["shop.example.test"], collect: { name: "optional", email: "optional", phone: "off" }, ask_mode: "after" } });
  assert.equal(r.statusCode, 201, r.body);
  widgetId = r.json().id;
  assert.equal((await app.inject({ method: "POST", url: "/v1/accounts/S1/chat-widgets", headers: auth("viewer"), payload: {} })).statusCode, 403);
  const cfg = await pub("GET", "config", { query: `?w=${widgetId}`, origin: "https://shop.example.test" });
  assert.equal(cfg.statusCode, 200, cfg.body);
  assert.equal(cfg.json().widget.id, widgetId);
  assert.equal((await pub("GET", "config", { query: `?w=${widgetId}`, origin: "https://evil.example.test" })).statusCode, 403);
});

test("visitor chat: start, message -> contact + inbox entry, resume, poll, identify merges, agent reply", async () => {
  const refused = await pub("POST", "start", { body: { widgetId, page: { url: "https://shop.example.test/p", origin: "https://shop.example.test" } }, origin: "https://shop.example.test" });
  assert.equal(refused.statusCode, 403); // POST only from the chat window's own origin
  const s = await pub("POST", "start", { body: { widgetId, page: { url: "https://shop.example.test/p", title: "Shop", origin: "https://shop.example.test" } } });
  assert.equal(s.statusCode, 200, s.body);
  const { session_id: sid, token, resume_key: key } = s.json();
  assert.match(token, /^vc1\./);
  assert.equal((await pub("POST", "message", { body: { text: "hi" } })).statusCode, 401);
  const m = await pub("POST", "message", { body: { text: "Do you ship to Pune?", clientId: "abcdefgh1" }, token });
  assert.equal(m.statusCode, 200, m.body);
  const dup = await pub("POST", "message", { body: { text: "Do you ship to Pune?", clientId: "abcdefgh1" }, token });
  assert.equal(dup.json().duplicate, true);
  const session = (await db.pool.query("SELECT doc FROM app_chat_sessions WHERE id = $1", [sid])).rows[0].doc;
  assert.ok(session.contact_id);
  assert.equal(session.message_count, 1);
  const contact = (await db.pool.query("SELECT * FROM contacts WHERE id = $1", [session.contact_id])).rows[0];
  assert.equal(contact.first_name, "Website visitor");
  assert.equal(contact.source, "Website chat");
  assert.equal(contact.extra.chat_session_id, sid);
  assert.equal(contact.last_activity_type, "chat_inbound");
  const act = (await db.pool.query("SELECT * FROM activities WHERE contact_id = $1", [session.contact_id])).rows;
  assert.equal(act.length, 1);
  assert.equal(act[0].type, "live_chat");
  assert.equal(act[0].direction, "inbound");
  assert.equal(act[0].body, "Do you ship to Pune?");
  const ev = (await db.pool.query("SELECT topic FROM outbox WHERE entity_id = $1", [act[0].id])).rows;
  assert.deepEqual(ev.map((e) => e.topic), ["message.created"]); // the inbox + workflow "customer replied" source
  const poll = await pub("GET", "messages", { token, query: "" });
  assert.equal(poll.json().messages.length, 1);
  const resumed = await pub("POST", "start", { body: { widgetId, page: { url: "https://shop.example.test/p", origin: "https://shop.example.test" }, resume: { sessionId: sid, key } } });
  assert.equal(resumed.json().resumed, true);
  assert.equal((await pub("POST", "start", { body: { widgetId, page: { origin: "https://shop.example.test" }, resume: { sessionId: sid, key: "wrong" } } })).statusCode, 404);
  // The visitor gives the email of a contact the team already has: the anonymous chat contact is merged into it.
  const id = await pub("POST", "identify", { body: { name: "Kiran Shah", email: "kiran@example.test" }, token });
  assert.equal(id.statusCode, 200, id.body);
  const after2 = (await db.pool.query("SELECT doc FROM app_chat_sessions WHERE id = $1", [sid])).rows[0].doc;
  assert.equal(after2.contact_id, "known");
  assert.equal((await db.pool.query("SELECT deleted_at IS NOT NULL AS gone FROM contacts WHERE id = $1", [session.contact_id])).rows[0].gone, true);
  // Agent reply: visitor away (> threshold) -> also emailed.
  now += 60 * 60 * 1000;
  const reply = await app.inject({ method: "POST", url: "/v1/accounts/S1/chat/reply", headers: auth("staff"), payload: { contactId: "known", text: "Yes, we do!" } });
  assert.equal(reply.statusCode, 200, reply.body);
  const msgs = (await pub("GET", "messages", { token })).json().messages;
  assert.equal(msgs.at(-1).text, "Yes, we do!");
  assert.equal(msgs.at(-1).direction, "outbound");
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, "kiran@example.test");
  const out = (await db.pool.query("SELECT * FROM activities WHERE contact_id = 'known' AND direction = 'outbound'")).rows;
  assert.equal(out[0].type, "live_chat");
  const staffView = await app.inject({ method: "GET", url: `/v1/accounts/S1/chat-sessions/${sid}/messages`, headers: auth("viewer") });
  assert.equal(staffView.json().messages.length, 2);
  assert.equal((await app.inject({ method: "GET", url: `/v1/accounts/S2/chat-sessions/${sid}`, headers: auth("otherOwner") })).statusCode, 404);
  const noChat = await app.inject({ method: "POST", url: "/v1/accounts/S1/chat/reply", headers: auth("staff"), payload: { contactId: "nope", text: "x" } });
  assert.equal(noChat.statusCode, 404);
});
