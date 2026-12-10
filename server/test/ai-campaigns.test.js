/** AI campaigns (src/aiCampaigns) on a real PostgreSQL: API -> bulk SMS job -> worker tick -> replies. Twilio and Anthropic are fakes. */
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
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
import { insertAccount, newAccountDoc, agencyKey } from "../src/billing/accounts.js";
import { aiInboundHandler, processAiInbound } from "../src/aiAgents/index.js";
import { aiCampaignEventHandler } from "../src/aiCampaigns/inbound.js";
import { runAiCampaigns } from "../src/aiCampaigns/engine.js";
import { withTx } from "../src/db/tx.js";
import { audienceCounts } from "../src/conversations/bulkAudience.js";

process.env.ANTHROPIC_API_KEY = "test-key-not-real";
const KEY = "44".repeat(32);
const BASE = "https://crm.test";
const AC = `AC${"0".repeat(30)}11`;
const TOKEN = "campaign-auth-token";
const MAIN = "+15557770001";
const SECOND = "+15557770002";
process.env.PUBLIC_API_URL = `${BASE}/api`;
const box = createSecretBox(KEY);
SUBS.SC = { id: "SC", agency_id: "A1", timezone: "Asia/Kolkata", name: "Campaign Shop" };

const sent = [];
let twilioFails = false;
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
async function twilioFetch(url, opts = {}) {
  if (url.endsWith("/Messages.json") && opts.method === "POST") {
    const body = Object.fromEntries(new URLSearchParams(opts.body));
    if (twilioFails) return json(400, { code: 21211, message: "Invalid 'To' Phone Number" });
    sent.push({ to: body.To, from: body.From, body: body.Body });
    return json(201, { sid: `SM${String(sent.length).padStart(32, "0")}`, status: "queued" });
  }
  return json(200, { incoming_phone_numbers: [] });
}
const aiCalls = [];
let aiText = () => "Hi from the assistant";
const aiFetch = async (url, init) => {
  const body = JSON.parse(init.body);
  aiCalls.push(body);
  const text = aiText(body);
  if (text === null) return json(529, { error: { message: "overloaded" } });
  return json(200, { model: "claude-opus-5-5", stop_reason: "end_turn", content: [{ type: "text", text }], usage: { input_tokens: 10, output_tokens: 5 } });
};
const config = {
  logger: false, streamSecret: "s", corsOrigins: [BASE], credentialsKey: KEY, publicBaseUrl: BASE, publicApiUrl: `${BASE}/api`, twilioFetch, aiFetch, aiMaxRetries: 0,
  aiDeps: { checkModule: async () => null, checkCanSend: async () => ({}), authorizeAi: async () => {}, releaseAi: async () => {}, recordAiMessage: async () => {} },
};
let db, app, cx, agentId;
let clock = Date.now();

before(async () => {
  db = await startPg({ utf8: true });
  await seedTenancy(db.pool);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
  await app.ready();
  cx = createConversationsContext({ pool: db.pool, config });
  await repo.upsertTwilioCredDoc(db.pool, box, "tcSC", { sub_account_id: "SC", agency_id: "A1", account_sid: AC, auth_token: TOKEN, default_number: MAIN, assigned_numbers: [MAIN, SECOND], default_country_code: "1" });
  const acc = newAccountDoc(agencyKey("A1"), { agencyId: "A1" });
  await insertAccount(db.pool, { ...acc, status: "active", plan_id: "unlimited", current_period_end: Date.now() + 20 * 86400000 });
  const r = await app.inject({ method: "POST", url: "/v1/callables/aiAgentSave", headers: auth("agencyOwner"), payload: { accountId: "SC", agent: { name: "Sales", status: "active", channels: ["sms"], mode: "suggest", prompt: "Be kind.", handoff_keywords: ["human"], max_auto_replies_per_contact_per_day: 50 } } });
  assert.equal(r.statusCode, 200, r.body);
  agentId = (await db.pool.query("SELECT id FROM app_ai_agents WHERE sub_account_id = 'SC'")).rows[0].id;
});
after(async () => { await app?.close(); await db?.stop(); });
beforeEach(async () => {
  // each test starts with no live campaign
  await db.pool.query("UPDATE ai_campaigns SET status = 'cancelled' WHERE status IN ('scheduled', 'running', 'paused')");
  await db.pool.query("UPDATE ai_campaign_contacts SET state = 'cancelled' WHERE state IN ('pending', 'active', 'engaged')");
  await db.pool.query("UPDATE jobs SET status = 'cancelled' WHERE status IN ('queued', 'scheduled', 'in_progress', 'paused')");
  await db.pool.query("UPDATE app_ai_agents SET doc = doc || '{\"status\": \"active\"}'");
  twilioFails = false;
  aiText = () => "Hi from the assistant";
  clock += 3600000;
});

const call = (method, path, body, uid = "agencyOwner", account = "SC") => app.inject({ method, url: `/v1/accounts/${account}${path}`, headers: auth(uid), ...(body !== undefined ? { payload: body } : {}) });
const ok = async (method, path, body, code = 200) => {
  const r = await call(method, path, body);
  assert.equal(r.statusCode, code, r.body);
  return r.json();
};
let n = 0;
const person = async (extra = {}) => {
  const i = ++n;
  return (await ok("POST", "/contacts", { first_name: `P${i}`, phone: `+1555200${String(1000 + i)}`, ...extra }, 201)).contact;
};
const people = async (count, extra) => { const out = []; for (let i = 0; i < count; i++) out.push(await person(extra)); return out; };
const settings = (contacts, more = {}) => ({ name: "Win back", agent_id: agentId, audience: { contact_ids: contacts.map((c) => c.id) }, opening: { mode: "fixed", message: "Hello {{contact.first_name}}" }, ai_cap: 100, ...more });
async function startCampaign(body) {
  const { campaign } = await ok("POST", "/ai-campaigns", body, 201);
  return (await ok("POST", `/ai-campaigns/${campaign.id}/start`, { consent: true })).campaign;
}
const tick = () => runAiCampaigns(db.pool, config, { log: (m) => assert.fail(m) });
async function work({ advance = 180000 } = {}) {
  clock += advance;
  await db.pool.query("UPDATE jobs SET run_after = now() WHERE status IN ('queued', 'in_progress') AND run_after > now()");
  await createJobRunner({ pool: db.pool, handlers: messagingJobHandlers(cx, { config, now: () => clock }) }).drain();
}
const go = async () => { await tick(); await work(); await tick(); };
let outboxAt = 0;
/** Hands the new outbox rows to the two handlers, as the worker does. */
async function events() {
  const { rows } = await db.pool.query("SELECT * FROM outbox WHERE id > $1 ORDER BY id", [outboxAt]);
  for (const ev of rows) {
    outboxAt = ev.id;
    for (const h of [aiInboundHandler(), aiCampaignEventHandler()]) if (h.topics.includes(ev.topic)) await withTx(db.pool, null, (tx) => h.handle(ev, tx));
  }
}
let sid = 0;
async function reply(c, text, { to = MAIN } = {}) {
  const params = { AccountSid: AC, From: c.phone, To: to, Body: text, MessageSid: `SM${String(90000 + ++sid).padStart(32, "a")}`, NumMedia: "0" };
  const r = await app.inject({ method: "POST", url: "/webhooks/sms-inbound", payload: new URLSearchParams(params).toString(), headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": twilioSignature(TOKEN, `${BASE}/webhooks/sms-inbound`, params) } });
  assert.equal(r.statusCode, 200, r.body);
  await events();
  await processAiInbound(db.pool, config);
}
const to = (c) => sent.filter((m) => m.to === c.phone);
const campaign = async (id) => (await db.pool.query("SELECT * FROM ai_campaigns WHERE id = $1", [id])).rows[0];
const member = async (id, c) => (await db.pool.query("SELECT * FROM ai_campaign_contacts WHERE campaign_id = $1 AND contact_id = $2", [id, c.id])).rows[0];
const due = (id) => db.pool.query("UPDATE ai_campaign_contacts SET next_at = now() - interval '1 minute' WHERE campaign_id = $1 AND next_at IS NOT NULL", [id]);

test("audience: ids, tags, the list's filter and a smart list; only this sub-account's contacts; DND is skipped", async () => {
  const a = await person({ tags: ["hot"] });
  const b = await person({ tags: ["Hot", "x"] });
  await person({ tags: ["cold"] });
  const dnd = await person({ tags: ["hot"], dnd_settings: { sms: true } });
  await db.pool.query("INSERT INTO contacts (id, sub_account_id, agency_id, first_name, phone, tags, custom_fields) VALUES ('other1', 'S1', 'A1', 'Other', '+15552990001', '{hot}', '{}') ON CONFLICT DO NOTHING");
  const estimate = async (audience) => ok("POST", "/ai-campaigns/estimate", { ...settings([]), audience });
  const tags = await estimate({ tags: ["hot"] });
  assert.deepEqual([tags.total, tags.eligible, tags.skippedBy], [3, 2, { dnd_sms: 1 }]);
  assert.equal(tags.problem, null);
  assert.equal(tags.cost.ai_message_micros, 20000);
  assert.equal(tags.cost.ai_cap_micros, 20000 * 100);
  assert.equal((await estimate({ spec: { tag: "hot" } })).total, 3);
  assert.equal((await estimate({ contact_ids: [a.id, "other1"] })).eligible, 1, "another sub-account's contact is not in it");
  assert.equal((await call("POST", "/ai-campaigns/estimate", { ...settings([]), audience: {} })).statusCode, 400);
  assert.equal((await call("POST", "/ai-campaigns/estimate", { ...settings([]), audience: { list_id: "nope" } })).statusCode >= 400, true);

  const c = await startCampaign(settings([], { audience: { tags: ["hot"] } }));
  assert.equal(c.audience_size, 3);
  await go();
  assert.equal(to(a)[0].body, `Hello ${a.first_name}`);
  assert.equal(to(b).length, 1);
  assert.equal(to(dnd).length, 0);
  assert.equal((await member(c.id, dnd)).state, "skipped");
  const got = (await ok("GET", `/ai-campaigns/${c.id}`)).campaign;
  assert.deepEqual([got.stats.sent, got.stats.skipped, got.stats.total], [2, 1, 3]);
  const list = await ok("GET", `/ai-campaigns/${c.id}/contacts?state=skipped`);
  assert.deepEqual(list.contacts.map((x) => [x.contact_id, x.reason]), [[dnd.id, "dnd_sms"]]);
});

test("tenant isolation and permissions", async () => {
  const c = await startCampaign(settings(await people(1)));
  assert.equal((await call("GET", `/ai-campaigns/${c.id}`, undefined, "agencyOwner", "S1")).statusCode, 404);
  assert.equal((await call("GET", `/ai-campaigns/${c.id}/contacts`, undefined, "agencyOwner", "S1")).statusCode, 404);
  assert.equal((await call("POST", `/ai-campaigns/${c.id}/control`, { op: "cancel" }, "agencyOwner", "S1")).statusCode, 404);
  assert.equal((await call("GET", "/ai-campaigns", undefined, "outsider")).statusCode, 403);
  // S1 people: one who may not run bulk actions, and an agent of another sub-account
  assert.equal((await call("POST", "/ai-campaigns", settings([{ id: "x" }]), "staffNoBulk", "S1")).statusCode, 403);
  assert.equal((await call("POST", "/ai-campaigns", settings([{ id: "x" }]), "viewer", "S1")).statusCode, 403);
  const made = await call("POST", "/ai-campaigns", settings([{ id: "x" }]), "agencyOwner", "S1");
  assert.equal((await call("POST", `/ai-campaigns/${made.json().campaign.id}/start`, { consent: true }, "agencyOwner", "S1")).statusCode, 404, "the agent belongs to SC");
});

test("nothing is sent before Start; Start needs the consent and works once", async () => {
  const [a] = await people(1);
  const { campaign: d } = await ok("POST", "/ai-campaigns", settings([a]), 201);
  await go();
  assert.equal(to(a).length, 0);
  assert.equal((await call("POST", `/ai-campaigns/${d.id}/start`, {})).statusCode, 412);
  await ok("POST", `/ai-campaigns/${d.id}/start`, { consent: true });
  assert.equal((await call("POST", `/ai-campaigns/${d.id}/start`, { consent: true })).statusCode, 409);
  assert.equal((await call("PATCH", `/ai-campaigns/${d.id}`, settings([a]))).statusCode, 409);
  assert.equal((await call("DELETE", `/ai-campaigns/${d.id}`)).statusCode, 409);
  await go();
  assert.equal(to(a).length, 1);
  // a contact in a live campaign is not put in a second one
  const again = await ok("POST", "/ai-campaigns", settings([a]), 201);
  assert.equal((await call("POST", `/ai-campaigns/${again.campaign.id}/start`, { consent: true })).statusCode, 412);
});

test("a worker that dies while sending never texts the same person twice", async () => {
  const [a, b, d] = await people(3);
  const c = await startCampaign(settings([a, b, d]));
  // died after claiming a's row (and maybe sending it); the chunk's progress was rolled back
  await db.pool.query("UPDATE campaign_recipients SET status = 'sending', claimed_at = now() WHERE campaign_id = $1 AND contact_id = $2", [`job_${c.id}_s0`, a.id]);
  await work();
  // and the whole chunk runs again
  await db.pool.query("UPDATE jobs SET cursor = -1, status = 'queued' WHERE id = $1", [`job_${c.id}_s0`]);
  await work();
  await tick();
  assert.deepEqual([to(a).length, to(b).length, to(d).length], [0, 1, 1]);
  assert.equal((await member(c.id, a)).state, "active", "it may have been sent, so it is not sent again");
  // two ticks at once queue a follow-up once
  const f = await startCampaign(settings(await people(2), { followups: [{ mode: "fixed", message: "Still there?", after_hours: 1 }] }));
  await go();
  await due(f.id);
  await Promise.all([tick(), tick()]);
  await work();
  await tick();
  const rows = (await db.pool.query("SELECT contact_id FROM campaign_recipients WHERE campaign_id = $1 AND status = 'sent'", [`job_${f.id}_s1`])).rows;
  assert.equal(rows.length, 2);
  assert.equal(sent.filter((m) => m.body === "Still there?").length, 2);
});

test("sending hours: outside them nothing goes out, inside they do", async () => {
  const [a] = await people(1);
  await startCampaign(settings([a], { send_window: { start: "09:00", end: "20:00" } }));
  const saved = clock;
  clock = Date.parse("2027-01-10T21:30:00Z"); // 03:00 in India
  await work({ advance: 0 });
  assert.equal(to(a).length, 0);
  clock = Date.parse("2027-01-11T06:30:00Z"); // noon
  await work({ advance: 0 });
  assert.equal(to(a).length, 1);
  clock = saved;
});

test("follow-ups go out when due and stop when the contact replies; the agent answers from the number they texted", async () => {
  const [a, b] = await people(2);
  const c = await startCampaign(settings([a, b], { instructions: "Book a demo.", followups: [{ mode: "fixed", message: "Ping one", after_hours: 24 }, { mode: "fixed", message: "Ping two", after_hours: 24 }] }));
  await go();
  await go();
  assert.equal(to(a).length, 1, "not due yet");
  await due(c.id);
  await go();
  assert.deepEqual(to(a).map((m) => m.body), [`Hello ${a.first_name}`, "Ping one"]);
  aiText = () => "Great, when suits you?";
  await reply(a, "Yes tell me more", { to: SECOND });
  const answer = to(a).at(-1);
  assert.deepEqual([answer.body, answer.from], ["Great, when suits you?", SECOND], "answers although the agent itself only suggests");
  const system = JSON.stringify(aiCalls.at(-1).system);
  assert.match(system, /Book a demo/);
  assert.match(system, new RegExp(`Hello ${a.first_name}`));
  const m = await member(c.id, a);
  assert.deepEqual([m.state, m.messages], ["engaged", 3]);
  assert.equal((await campaign(c.id)).ai_messages, 1);
  await due(c.id);
  await go();
  assert.equal(to(a).length, 3, "no more follow-ups to the one who replied");
  assert.equal(to(b).at(-1).body, "Ping two");
  // silence ends it; the campaign completes when nobody is left
  await db.pool.query("UPDATE ai_campaign_contacts SET last_at = now() - interval '5 days' WHERE campaign_id = $1", [c.id]);
  await tick();
  await tick();
  assert.deepEqual([(await member(c.id, a)).state, (await member(c.id, b)).state], ["finished", "no_reply"]);
  assert.equal((await campaign(c.id)).status, "completed");
});

test("a reply that arrives after the follow-up was queued still stops it", async () => {
  const [a] = await people(1);
  const c = await startCampaign(settings([a], { followups: [{ mode: "fixed", message: "Late ping", after_hours: 1 }] }));
  await go();
  await due(c.id);
  await tick(); // queued, not sent yet
  await reply(a, "hi");
  await work();
  assert.ok(!to(a).some((m) => m.body === "Late ping"));
  const r = (await db.pool.query("SELECT status, error FROM campaign_recipients WHERE campaign_id = $1", [`job_${c.id}_s1`])).rows[0];
  assert.deepEqual(r, { status: "skipped", error: "replied" });
});

test("a person's own message takes over: the agent stays silent; so does STOP, the goal and a handoff word", async () => {
  const [a, b, d, e] = await people(4);
  const c = await startCampaign(settings([a, b, d, e], { goal: { type: "tag", tag: "Won" }, followups: [{ mode: "fixed", message: "Ping", after_hours: 1 }] }));
  await go();
  await events();
  await ok("POST", "/messages/sms", { to: a.phone, message: "It's Priya, I'll help you", contactId: a.id, contact_id: a.id });
  await events();
  assert.deepEqual([(await member(c.id, a)).state, (await member(c.id, a)).reason], ["handed_off", "manual_reply"]);
  const before = sent.length;
  await reply(a, "Thanks!");
  assert.equal(sent.length, before);
  await reply(b, "STOP");
  assert.deepEqual([(await member(c.id, b)).state, (await member(c.id, b)).reason], ["stopped", "opted_out"]);
  await ok("PATCH", `/contacts/${d.id}`, { tags: ["won"] });
  await events();
  assert.equal((await member(c.id, d)).state, "goal");
  await reply(e, "let me talk to a human please");
  assert.equal((await member(c.id, e)).state, "handed_off");
  assert.equal(sent.length, before);
  await due(c.id);
  await go();
  assert.equal(sent.length, before);
  assert.equal((await campaign(c.id)).status, "completed");
});

test("goal: an appointment booked by the contact", async () => {
  const [a] = await people(1);
  const c = await startCampaign(settings([a], { goal: { type: "appointment" } }));
  await go();
  await withTx(db.pool, null, (tx) => aiCampaignEventHandler().handle({ topic: "appointment.created", sub_account_id: "SC", entity_id: "ap1", after: { contact_id: a.id } }, tx));
  assert.equal((await member(c.id, a)).state, "goal");
});

test("pause holds everything, resume carries on, cancel ends it", async () => {
  const [a, b, d] = await people(3);
  const c = await startCampaign(settings([a, b], { followups: [{ mode: "fixed", message: "Again", after_hours: 1 }] }));
  await ok("POST", `/ai-campaigns/${c.id}/control`, { op: "pause" });
  await go();
  assert.equal(to(a).length, 0);
  await ok("POST", `/ai-campaigns/${c.id}/control`, { op: "resume" });
  await go();
  assert.equal(to(a).length, 1);
  await ok("POST", `/ai-campaigns/${c.id}/control`, { op: "pause" });
  await reply(a, "hello?");
  assert.equal(to(a).length, 1, "paused: the agent does not answer");
  const r = await ok("POST", `/ai-campaigns/${c.id}/control`, { op: "cancel" });
  assert.equal(r.campaign.status, "cancelled");
  assert.equal((await member(c.id, b)).state, "cancelled");
  await due(c.id);
  await go();
  assert.equal(to(b).length, 1);
  assert.equal((await call("POST", `/ai-campaigns/${c.id}/control`, { op: "resume" })).statusCode, 409);
  // cancelled before the opening left
  const c2 = await startCampaign(settings([d]));
  await ok("POST", `/ai-campaigns/${c2.id}/control`, { op: "cancel" });
  await go();
  assert.equal(to(d).length, 0);
});

test("AI-written opening: one text per contact, waits until it is written; the spend cap pauses the campaign", async () => {
  const list = await people(3);
  let i = 0;
  aiText = () => `Written ${++i}`;
  const c = await startCampaign(settings(list, { opening: { mode: "ai", message: "Say hello" }, ai_cap: 2 }));
  await work(); // before any text exists: nothing goes out
  assert.equal(list.flatMap(to).length, 0);
  await go();
  assert.equal(list.flatMap(to).length, 0, "two are written and wait; a paused campaign sends nothing");
  let now = await campaign(c.id);
  assert.deepEqual([now.status, now.pause_reason, now.ai_messages], ["paused", "ai_cap", 2]);
  assert.equal((await call("POST", `/ai-campaigns/${c.id}/control`, { op: "resume" })).statusCode, 409);
  await ok("POST", `/ai-campaigns/${c.id}/control`, { op: "resume", ai_cap: 3 });
  await go();
  assert.deepEqual(list.map((x) => to(x).length), [1, 1, 1]);
  // the cap also covers replies
  await reply(list[0], "hi");
  assert.equal(to(list[0]).length, 1);
  now = await campaign(c.id);
  assert.deepEqual([now.status, now.pause_reason, now.ai_messages], ["paused", "ai_cap", 3]);
});

test("a preview writes the text for a few contacts and sends nothing", async () => {
  const list = await people(5);
  const before = sent.length;
  const fixed = await ok("POST", "/ai-campaigns/preview", settings(list));
  assert.equal(fixed.messages.length, 3);
  assert.match(fixed.messages[0].text, /^Hello P\d+$/);
  const ai = await ok("POST", "/ai-campaigns/preview", settings(list, { opening: { mode: "ai", message: "Say hello" } }));
  assert.equal(ai.messages[0].text, "Hi from the assistant");
  assert.equal(sent.length, before);
});

test("it pauses itself: sends that keep failing, an AI that keeps failing, an agent that was turned off", async () => {
  twilioFails = true;
  const list = await people(8);
  const c = await startCampaign(settings(list));
  await go();
  let now = await campaign(c.id);
  assert.deepEqual([now.status, now.pause_reason], ["paused", "send_failures"]);
  const { rows } = await db.pool.query("SELECT status, count(*)::int AS n FROM campaign_recipients WHERE campaign_id = $1 GROUP BY 1 ORDER BY 1", [`job_${c.id}_s0`]);
  assert.deepEqual(rows, [{ status: "failed", n: 5 }, { status: "pending", n: 3 }]);
  twilioFails = false;

  aiText = () => null;
  const c2 = await startCampaign(settings(await people(3), { opening: { mode: "ai", message: "x" } }));
  await tick();
  await tick();
  now = await campaign(c2.id);
  assert.deepEqual([now.status, now.pause_reason, now.ai_messages], ["paused", "ai_failures", 0]);

  const c3 = await startCampaign(settings(await people(1)));
  await db.pool.query("UPDATE app_ai_agents SET doc = doc || '{\"status\": \"paused\"}' WHERE id = $1", [agentId]);
  await tick();
  assert.equal((await campaign(c3.id)).pause_reason, "agent_off");
});

test("most messages per contact", async () => {
  const [a] = await people(1);
  const c = await startCampaign(settings([a], { max_messages: 2 }));
  await go();
  await reply(a, "one");
  assert.equal(to(a).length, 2);
  await reply(a, "two");
  assert.equal(to(a).length, 2);
  assert.equal((await member(c.id, a)).reason, "max_messages");
});

test("a big audience is worked out in SQL", async () => {
  assert.equal(typeof (await audienceCounts(db.pool, "SC", { kind: "ids", ids: [] }, "sms", {})).total, "number");
  const bad = await call("POST", "/ai-campaigns", settings([], { audience: { contact_ids: Array.from({ length: 50001 }, (_, i) => `c${i}`) } }));
  assert.equal(bad.statusCode, 400);
});
