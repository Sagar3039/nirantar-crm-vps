/**
 * AI assist (docs/vps/AI_ASSIST.md) on a real PostgreSQL with the official SDK talking to a fake Messages API (no
 * network): request shape (model, effort, fallbacks beta, cache_control placement, no sampling params), streaming,
 * refusals, metering, permissions, settings, rate limit, audit (no text), prompt caching (cache_read_input_tokens).
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { vendored as V } from "../src/aiAgents/index.js";
import { withTx } from "../src/db/tx.js";
import { ACTIONS, PERSONA, cleanOptions, channelKey, shapeResult, cleanMessages, buildRequest, costUsd } from "../src/aiAssist/prompts.js";
import { answerText, describeAiError, Anthropic } from "../src/ai/client.js";

process.env.ANTHROPIC_API_KEY = "test-key-not-real";

/* ---- a fake Messages API (SSE, as the SDK's stream() expects) ------------------------------------------------- */
const calls = [];
const seenPrefixes = new Set();
let next = null; // { text, stop_reason, fallbackFirst, status }
const sseOf = (events) => events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join("");
const prefixKey = (body) => createHash("sha256").update(JSON.stringify([body.system, body.output_config?.effort, body.messages[0].content.slice(0, -1)])).digest("hex");

const aiFetch = async (url, init) => {
  const body = JSON.parse(init.body);
  calls.push({ url: String(url), headers: Object.fromEntries(new Headers(init.headers)), body });
  const n = next || { text: "Hello there." };
  if (n.status) return new Response(JSON.stringify({ type: "error", error: { type: "api_error", message: "boom" } }), { status: n.status, headers: { "content-type": "application/json" } });
  // Simulated prompt cache: a request whose prefix (system + context block, same effort) was seen reads it.
  const key = prefixKey(body);
  const prefixTokens = Math.ceil(JSON.stringify([body.system, body.messages[0].content.slice(0, -1)]).length / 4);
  const hitCache = seenPrefixes.has(key);
  seenPrefixes.add(key);
  const usage = { input_tokens: 40, output_tokens: 0, cache_read_input_tokens: hitCache ? prefixTokens : 0, cache_creation_input_tokens: hitCache ? 0 : prefixTokens };
  const ev = [["message_start", { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage } }]];
  let i = 0;
  if (n.fallbackFirst) {
    ev.push(["content_block_start", { type: "content_block_start", index: i, content_block: { type: "text", text: "" } }]);
    ev.push(["content_block_delta", { type: "content_block_delta", index: i, delta: { type: "text_delta", text: "partial from the first model" } }]);
    ev.push(["content_block_stop", { type: "content_block_stop", index: i++ }]);
    ev.push(["content_block_start", { type: "content_block_start", index: i, content_block: { type: "fallback", from: { model: body.model }, to: { model: "claude-opus-5" } } }]);
    ev.push(["content_block_stop", { type: "content_block_stop", index: i++ }]);
  }
  if (n.text) {
    ev.push(["content_block_start", { type: "content_block_start", index: i, content_block: { type: "text", text: "" } }]);
    for (const part of n.text.match(/.{1,7}/gs)) ev.push(["content_block_delta", { type: "content_block_delta", index: i, delta: { type: "text_delta", text: part } }]);
    ev.push(["content_block_stop", { type: "content_block_stop", index: i++ }]);
  }
  ev.push(["message_delta", { type: "message_delta", delta: { stop_reason: n.stop_reason || "end_turn", stop_sequence: null }, usage: { output_tokens: 12 } }]);
  ev.push(["message_stop", { type: "message_stop" }]);
  return new Response(sseOf(ev), { status: 200, headers: { "content-type": "text/event-stream" } });
};

const meterCalls = [];
const config = {
  logger: false, streamSecret: "s", corsOrigins: [], publicBaseUrl: "https://crm.example.test", emailTransport: null, aiFetch, aiMaxRetries: 0,
  aiDeps: { checkModule: async () => null, checkCanSend: async () => ({}) },
  aiAssistMeter: {
    authorize: async (a, ref, units, meta) => { meterCalls.push(["authorize", ref, units, meta.action]); },
    record: async (a, ref, units, meta) => { meterCalls.push(["record", ref, units, meta.input_tokens]); },
    void: async (ref, why) => { meterCalls.push(["void", ref, why]); },
  },
};

let db;
let app;
before(async () => {
  db = await startPg({ utf8: true });
  await seedTenancy(db.pool);
  await db.pool.query("INSERT INTO contacts (id, sub_account_id, agency_id, first_name, last_name, phone, custom_fields) VALUES ('c1', 'S1', 'A1', 'Asha', 'Roy', '+919800000001', '{}')");
  await withTx(db.pool, { type: "system" }, async (tx) => {
    await tx.query("INSERT INTO activities (id, sub_account_id, contact_id, type, direction, status, body, created_at) VALUES ('m1', 'S1', 'c1', 'sms', 'inbound', 'received', 'Hi, do you have a slot on Saturday for a facial?', now() - interval '2 hours')");
    await tx.query("INSERT INTO activities (id, sub_account_id, contact_id, type, direction, status, body, created_at) VALUES ('m2', 'S1', 'c1', 'sms', 'outbound', 'sent', 'Hello Asha, let me check.', now() - interval '1 hour')");
    await tx.query("INSERT INTO activities (id, sub_account_id, contact_id, type, direction, status, body, created_at) VALUES ('m3', 'S1', 'c1', 'sms', 'inbound', 'received', 'Also what is the price?', now() - interval '30 minutes')");
    await tx.query("INSERT INTO deals (id, sub_account_id, agency_id, title, value, status, stage, contact_id, owner_id, close_date) VALUES ('d1', 'S1', 'A1', 'Bridal package', 25000, 'open', 'Proposal', 'c1', 'staff', '2026-11-01')");
  });
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
  await app.ready();
});
after(async () => { await app?.close(); await db?.stop(); });

const run = (body, uid = "staff") => app.inject({ method: "POST", url: "/v1/accounts/S1/ai-assist/run", headers: auth(uid), payload: body });
const events = (raw) => raw.split("\n\n").filter(Boolean).map((chunk) => {
  const ev = /^event: (.*)$/m.exec(chunk)?.[1];
  const data = /^data: (.*)$/m.exec(chunk)?.[1];
  return { event: ev, data: data ? JSON.parse(data) : null };
});

/* ---- pure ------------------------------------------------------------------------------------------------------ */

test("prompts: options, channels, shaping, no sampling params, cache breakpoints", () => {
  assert.throws(() => cleanOptions("rewrite", { text: "hi" }), /Pick a tone/);
  assert.throws(() => cleanOptions("shorten", { text: "  " }), /Write some text first/);
  assert.throws(() => cleanOptions("nope", {}), /Unknown/);
  assert.equal(cleanOptions("translate", { text: "x", language: "bn" }).language, "Bengali");
  assert.equal(cleanOptions("translate", { text: "x", language: "Tamil<script>" }).language, "Tamilscript");
  assert.equal(channelKey("WhatsApp"), "whatsapp");
  assert.equal(channelKey("Internal Comment"), "note");
  assert.equal(channelKey("live_chat"), "chat");
  assert.equal(channelKey("Facebook"), "facebook");
  assert.equal(channelKey("instagram"), "instagram");
  assert.deepEqual(shapeResult("suggest_replies", JSON.stringify({ suggestions: [1, 2, 3, 4].map((i) => ({ label: `L${i}`, text: `T${i}` })) })).suggestions.length, 3);
  assert.equal(shapeResult("analyze_conversation", "not json"), null);
  assert.equal(shapeResult("deal_insights", { summary: "s", risk_level: "extreme", risks: [], next_step: "x", next_steps: [] }).risk_level, "medium");
  const msgs = cleanMessages([{ isIncoming: true, text: "b", rawDate: "2026-11-02T10:00:00Z" }, { direction: "outbound", body: "a", created_at: "2026-11-01T10:00:00Z" }, { text: "" }]);
  assert.deepEqual(msgs.map((m) => m.text), ["a", "b"]);
  assert.equal(msgs[1].direction, "inbound");
  for (const action of Object.keys(ACTIONS)) {
    const o = cleanOptions(action, { text: "Some draft", tone: "friendly", language: "hi", channel: "SMS" });
    const p = buildRequest(action, o, { settings: { brand_voice: "Warm" }, account: { name: "Glow Salon" }, context: ACTIONS[action].needsConversation ? { conversation: { messages: msgs } } : {}, model: "claude-opus-5-5" });
    for (const k of ["temperature", "top_p", "top_k", "thinking"]) assert.equal(k in p, false, `${action}: ${k}`);
    assert.equal(p.output_config.effort, ACTIONS[action].kind === "text" || action === "suggest_replies" || action === "subject_lines" ? "low" : "medium");
    assert.equal(p.max_tokens, p.output_config.effort === "low" ? 2000 : 8000);
    assert.deepEqual(p.betas, ["server-side-fallback-2026-07-01"]);
    assert.equal(p.fallbacks, "default");
    assert.equal(p.system[0].cache_control, undefined);
    assert.deepEqual(p.system[1].cache_control, { type: "ephemeral" });
    assert.equal(p.messages.length, 1);
    assert.equal(p.messages[0].role, "user");
    assert.equal(p.messages[0].content.at(-1).cache_control, undefined); // the volatile instruction is last, uncached
    assert.equal(Boolean(p.output_config.format), ACTIONS[action].kind === "json");
  }
  assert.ok(PERSONA.length > 2400, "persona + brand block stay above the 512-token cache minimum");
  assert.ok(costUsd({ input_tokens: 1e6 }) === 4 && costUsd({ output_tokens: 1e6 }) === 20 && costUsd({ cache_read_input_tokens: 1e6 }) === 0.2);
  assert.equal(answerText({ content: [{ type: "text", text: "old" }, { type: "fallback" }, { type: "text", text: "new" }] }), "new");
  assert.equal(describeAiError(new Anthropic.RateLimitError(429, {}, "x", new Headers())).status, 429);
});

/* ---- API ------------------------------------------------------------------------------------------------------- */

test("status: configured, enabled, plan; settings for admins only", async () => {
  const st = await app.inject({ method: "GET", url: "/v1/accounts/S1/ai-assist", headers: auth("staff") });
  assert.equal(st.statusCode, 200);
  assert.equal(st.json().available, true);
  assert.equal(st.json().model, "claude-opus-5-5");
  assert.equal(st.json().can_manage, false);
  assert.equal("brand_voice" in st.json().settings, false);
  assert.equal((await app.inject({ method: "GET", url: "/v1/accounts/S1/ai-assist", headers: auth("outsider") })).statusCode, 403);
  assert.equal((await app.inject({ method: "PATCH", url: "/v1/accounts/S1/ai-assist/settings", headers: auth("staff"), payload: { enabled: false } })).statusCode, 403);
  const ok = await app.inject({ method: "PATCH", url: "/v1/accounts/S1/ai-assist/settings", headers: auth("subAdmin"), payload: { brand_voice: "Warm, short sentences, Hinglish ok.", default_language: "en" } });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal(ok.json().settings.brand_voice, "Warm, short sentences, Hinglish ok.");
  assert.equal((await app.inject({ method: "GET", url: "/v1/accounts/S1/ai-assist", headers: auth("subAdmin") })).json().settings.brand_voice, "Warm, short sentences, Hinglish ok.");
});

test("rewrite: request shape over the SDK, metered, audited without the text", async () => {
  meterCalls.length = 0;
  next = { text: "Hi Asha! We have Saturday slots at 11 and 3." };
  const r = await run({ action: "rewrite", tone: "friendly", text: "we have slots sat 11 and 3", channel: "SMS", surface: "conversations" });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().status, "ok");
  assert.equal(r.json().text, next.text);
  const c = calls.at(-1);
  assert.equal(c.url, "https://api.anthropic.com/v1/messages");
  assert.match(c.headers["anthropic-beta"], /server-side-fallback-2026-07-01/);
  assert.equal(c.body.model, "claude-opus-5-5");
  assert.equal(c.body.stream, true); // stream().finalMessage()
  assert.equal(c.body.fallbacks, "default");
  assert.deepEqual(c.body.output_config, { effort: "low" });
  assert.equal(c.body.max_tokens, 2000);
  for (const k of ["temperature", "top_p", "top_k", "thinking", "betas"]) assert.equal(k in c.body, false, k);
  assert.match(c.body.system[1].text, /Warm, short sentences/);
  assert.deepEqual(c.body.system[1].cache_control, { type: "ephemeral" });
  assert.match(c.body.messages[0].content.at(-1).text, /<draft>\nwe have slots sat 11 and 3\n<\/draft>/);
  assert.match(c.body.messages[0].content.at(-1).text, /SMS: one short message/);
  assert.deepEqual(meterCalls.map((m) => [m[0], m[2]]), [["authorize", 1], ["record", 1]]);
  assert.equal(meterCalls[0][1], meterCalls[1][1]); // same ref: the authorization is captured
  const audit = (await db.pool.query("SELECT * FROM audit_entries WHERE action = 'ai_assist.rewrite'")).rows;
  assert.equal(audit.length, 1);
  assert.equal(audit[0].sub_account_id, "S1");
  assert.equal(audit[0].metadata.usage_output, 12);
  assert.equal(audit[0].metadata.usage_input, 40);
  assert.equal(audit[0].actor_uid, "staff");
  assert.doesNotMatch(JSON.stringify(audit[0]), /slots sat|Saturday slots/);
  const usage = (await db.pool.query("SELECT doc FROM app_ai_usage WHERE doc->>'kind' = 'assist' AND doc->>'action' = 'rewrite'")).rows;
  assert.equal(usage.length, 1);
  assert.equal(usage[0].doc.uid, "staff");
  assert.doesNotMatch(JSON.stringify(usage[0].doc), /slots/);
});

test("analyse a Postgres conversation: medium effort, structured output, transcript cached across calls", async () => {
  next = { text: JSON.stringify({ summary: "Asha asks about Saturday and the price.", customer_intent: "Book a facial on Saturday", sentiment: "positive", sentiment_reason: "Friendly questions", urgency: "high", open_questions: ["What is the price?"], next_steps: ["Send the price", "Offer 11:00"] }) };
  const r = await run({ action: "analyze_conversation", contactId: "c1", surface: "conversations" }, "viewer");
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().result.sentiment, "positive");
  assert.deepEqual(r.json().result.open_questions, ["What is the price?"]);
  const c = calls.at(-1);
  assert.equal(c.body.output_config.effort, "medium");
  assert.equal(c.body.max_tokens, 8000);
  assert.equal(c.body.output_config.format.type, "json_schema");
  assert.equal(c.body.output_config.format.schema.additionalProperties, false);
  const ctxBlock = c.body.messages[0].content[0];
  assert.deepEqual(ctxBlock.cache_control, { type: "ephemeral" });
  assert.match(ctxBlock.text, /<conversation customer="Asha Roy">/);
  assert.match(ctxBlock.text, /Customer via SMS: Hi, do you have a slot on Saturday/);
  assert.match(ctxBlock.text, /Business via SMS: Hello Asha/);
  assert.ok(ctxBlock.text.indexOf("slot on Saturday") < ctxBlock.text.indexOf("what is the price"), "oldest first");
  // Same conversation again: identical prefix -> the (simulated) cache is read; the usage row keeps the count.
  const again = await run({ action: "analyze_conversation", contactId: "c1", surface: "conversations" }, "viewer");
  assert.equal(again.statusCode, 200);
  assert.ok(again.json().usage.cache_read_input_tokens > 0, "cache_read_input_tokens on the repeated call");
  assert.equal(again.json().usage.cache_creation_input_tokens, 0);
  const rows = (await db.pool.query("SELECT doc FROM app_ai_usage WHERE doc->>'action' = 'analyze_conversation' ORDER BY created_at")).rows;
  assert.equal(rows.length, 2);
  assert.ok(Number(rows[1].doc.cache_read_input_tokens) > 0);
  assert.ok(rows[1].doc.cost_usd < rows[0].doc.cost_usd);
  // Draft reply + suggestions (both low effort) share their prefix with each other.
  next = { text: "Hi Asha, a facial is ₹1,500 and Saturday 11:00 is free." };
  assert.equal((await run({ action: "draft_reply", contactId: "c1", channel: "SMS", surface: "conversations" })).statusCode, 200);
  next = { text: JSON.stringify({ suggestions: [{ label: "Price", text: "It is [price]." }, { label: "Book", text: "Shall I book 11?" }, { label: "Ask", text: "Which time suits you?" }] }) };
  const s = await run({ action: "suggest_replies", contactId: "c1", channel: "SMS", surface: "conversations" });
  assert.equal(s.statusCode, 200);
  assert.equal(s.json().result.suggestions.length, 3);
  assert.ok(s.json().usage.cache_read_input_tokens > 0, "suggestions reuse the draft's cached transcript");
  assert.equal((await run({ action: "draft_reply", contactId: "c1", surface: "conversations" }, "viewer")).statusCode, 403); // writing: no viewers
});

test("Firestore sub-account: the browser sends the conversation; WhatsApp style", async () => {
  next = { text: JSON.stringify({ suggestions: [{ label: "A", text: "a" }, { label: "B", text: "b" }, { label: "C", text: "c" }] }) };
  const r = await run({ action: "suggest_replies", contactId: "fsContact1", channel: "WhatsApp", surface: "conversations", contactName: "Ravi", messages: [{ type: "whatsapp", direction: "inbound", text: "Is the shop open today?", rawDate: "2026-11-29T09:00:00Z" }] });
  assert.equal(r.statusCode, 200, r.body);
  const c = calls.at(-1);
  assert.match(c.body.messages[0].content[0].text, /customer="Ravi"[\s\S]*Customer via WhatsApp: Is the shop open today\?/);
  assert.match(c.body.messages[0].content.at(-1).text, /WhatsApp: casual/);
  // Facebook / Instagram threads (Meta) get their own styles.
  for (const [ch, re] of [["Facebook", /Facebook Messenger: casual/], ["Instagram", /Instagram direct message/]]) {
    const x = await run({ action: "suggest_replies", contactId: "fsContact1", channel: ch, surface: "conversations", messages: [{ type: ch.toLowerCase(), direction: "inbound", text: "Price?", rawDate: "2026-11-29T09:00:00Z" }] });
    assert.equal(x.statusCode, 200, x.body);
    assert.match(calls.at(-1).body.messages[0].content.at(-1).text, re);
    assert.ok(calls.at(-1).body.messages[0].content[0].text.includes(`Customer via ${ch}: Price?`));
  }
  // No messages and no Postgres contact -> 404 before any spend.
  meterCalls.length = 0;
  assert.equal((await run({ action: "suggest_replies", contactId: "fsContact1", surface: "conversations" })).statusCode, 404);
  assert.equal(meterCalls.length, 0);
});

test("streaming: SSE deltas, a fallback resets the partial text, refusal is reported and voided", async () => {
  next = { text: "Thanks for your patience, we will call you today." };
  const r = await run({ action: "rewrite", tone: "empathetic", text: "will call u", channel: "SMS", surface: "conversations", stream: true });
  assert.equal(r.statusCode, 200);
  assert.match(r.headers["content-type"], /text\/event-stream/);
  let ev = events(r.body);
  assert.equal(ev[0].event, "start");
  assert.equal(ev.filter((e) => e.event === "delta").map((e) => e.data.text).join(""), next.text);
  assert.equal(ev.at(-1).event, "done");
  assert.equal(ev.at(-1).data.text, next.text);

  next = { text: "Final answer.", fallbackFirst: true };
  ev = events((await run({ action: "shorten", text: "A long text", surface: "notes", stream: true })).body);
  const resetAt = ev.findIndex((e) => e.event === "reset");
  assert.ok(resetAt > 0, "reset event when the fallback model takes over");
  assert.equal(ev.slice(resetAt).filter((e) => e.event === "delta").map((e) => e.data.text).join(""), "Final answer.");
  assert.equal(ev.at(-1).data.text, "Final answer.");
  assert.equal(ev.at(-1).data.fallback, true);

  meterCalls.length = 0;
  next = { text: "", stop_reason: "refusal" };
  ev = events((await run({ action: "rewrite", tone: "persuasive", text: "something", surface: "campaigns", stream: true })).body);
  assert.equal(ev.at(-1).event, "refusal");
  assert.deepEqual(meterCalls.map((m) => m[0]), ["authorize", "void"]);
  assert.equal(meterCalls[1][2], "refused");
  const j = await run({ action: "rewrite", tone: "persuasive", text: "something", surface: "campaigns" });
  assert.equal(j.json().status, "refused");
});

test("streaming over a real socket (not inject): the whole text arrives, no early abort", async () => {
  next = { text: "A complete streamed answer over HTTP." };
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  const res = await fetch(`${address}/v1/accounts/S1/ai-assist/run`, { method: "POST", headers: { ...auth("staff"), "content-type": "application/json" }, body: JSON.stringify({ action: "expand", text: "short", surface: "general", stream: true }) });
  assert.equal(res.status, 200);
  const ev = events(await res.text());
  assert.equal(ev.at(-1).event, "done", JSON.stringify(ev.at(-1)));
  assert.equal(ev.at(-1).data.text, next.text);
});

test("API errors void the authorization; typed SDK errors map to clear messages", async () => {
  meterCalls.length = 0;
  next = { status: 500 };
  const r = await run({ action: "fix_grammar", text: "teh", surface: "general" });
  assert.equal(r.statusCode, 503);
  assert.equal(r.json().error.code, "unavailable");
  assert.deepEqual(meterCalls.map((m) => [m[0], m[2]]), [["authorize", 1], ["void", "model_error"]]);
  next = { status: 429 };
  assert.equal((await run({ action: "fix_grammar", text: "teh", surface: "general" })).statusCode, 429);
  next = null;
});

test("permissions, switch, plan, key, rate limit", async () => {
  assert.equal((await run({ action: "rewrite", tone: "friendly", text: "x", surface: "campaigns" }, "viewer")).statusCode, 403);
  assert.equal((await run({ action: "rewrite", tone: "friendly", text: "x" }, "outsider")).statusCode, 403);
  assert.equal((await run({ action: "rewrite", text: "x" })).statusCode, 400);
  assert.equal((await run({ action: "contact_summary", contactId: "nope1" })).statusCode, 404);
  // Deal insights: "only assigned data" users see only their deals.
  next = { text: JSON.stringify({ summary: "s", risk_level: "high", risks: ["Close date passed"], next_step: "Call", next_steps: [] }) };
  const d = await run({ action: "deal_insights", dealId: "d1", surface: "opportunities" });
  assert.equal(d.statusCode, 200, d.body);
  assert.equal(d.json().result.risk_level, "high");
  assert.match(calls.at(-1).body.messages[0].content[0].text, /Bridal package/);
  assert.equal((await run({ action: "deal_insights", dealId: "d1" }, "restricted")).statusCode, 404);
  next = { text: JSON.stringify({ summary: "s", highlights: [], open_items: [], next_steps: [] }) };
  const cs = await run({ action: "contact_summary", contactId: "c1", surface: "contacts" }, "viewer");
  assert.equal(cs.statusCode, 200, cs.body);
  assert.match(calls.at(-1).body.messages[0].content[0].text, /Bridal package[\s\S]*slot on Saturday/);
  assert.doesNotMatch(calls.at(-1).body.messages[0].content[0].text, /\+919800000001/); // no phone numbers sent
  next = { text: JSON.stringify({ headline: "h", summary: "s", priorities: [{ title: "Reply to Asha", detail: "d" }], watch_out: [] }) };
  const b = await run({ action: "daily_briefing", surface: "dashboard" }, "viewer");
  assert.equal(b.statusCode, 200, b.body);
  assert.match(calls.at(-1).body.messages[0].content[0].text, /customers_waiting_for_reply/);

  // Sub-account switch off -> 403 for everyone, status says so.
  await app.inject({ method: "PATCH", url: "/v1/accounts/S1/ai-assist/settings", headers: auth("subAdmin"), payload: { enabled: false } });
  const off = await run({ action: "fix_grammar", text: "x" });
  assert.equal(off.statusCode, 403);
  assert.equal(off.json().error.code, "ai-disabled");
  assert.equal((await app.inject({ method: "GET", url: "/v1/accounts/S1/ai-assist", headers: auth("staff") })).json().available, false);
  await app.inject({ method: "PATCH", url: "/v1/accounts/S1/ai-assist/settings", headers: auth("subAdmin"), payload: { enabled: true } });
  assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM audit_entries WHERE action = 'settings.ai_assist_updated'")).rows[0].n >= 2, true);

  // Plan without AI.
  const checkModule = V.deps.checkModule;
  V.deps.checkModule = async () => { throw Object.assign(new Error("AI agents is not included in this account's plan."), { code: "permission-denied" }); };
  const plan = await run({ action: "fix_grammar", text: "x" });
  assert.equal(plan.statusCode, 403);
  assert.equal(plan.json().error.code, "plan-required");
  V.deps.checkModule = checkModule;

  // No key on the server.
  const apiKey = V.deps.apiKey;
  V.deps.apiKey = () => "";
  const nokey = await run({ action: "fix_grammar", text: "x" });
  assert.equal(nokey.statusCode, 503);
  assert.equal(nokey.json().error.code, "ai-not-configured");
  assert.equal((await app.inject({ method: "GET", url: "/v1/accounts/S1/ai-assist", headers: auth("staff") })).json().configured, false);
  V.deps.apiKey = apiKey;

  // Per-user rate limit.
  process.env.AI_ASSIST_PER_USER_PER_MIN = "2";
  next = { text: "ok" };
  const codes = [];
  for (let i = 0; i < 3; i++) codes.push((await run({ action: "fix_grammar", text: "x" }, "owner1")).statusCode);
  delete process.env.AI_ASSIST_PER_USER_PER_MIN;
  assert.deepEqual(codes, [200, 200, 429]);
});
