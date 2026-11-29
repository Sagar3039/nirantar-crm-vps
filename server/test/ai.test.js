/** Conversation AI + workflow AI step on a real PostgreSQL with a fake Anthropic API (no network). */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { aiInboundHandler, processAiInbound, aiGenerateAction, anthropicClient, vendored as V } from "../src/aiAgents/index.js";
import { withTx } from "../src/db/tx.js";
import { actionFor } from "../src/workflows/actions.js";

process.env.ANTHROPIC_API_KEY = "test-key-not-real";
const calls = [];
const sms = [];
const billing = [];
let reply = "We are open 9 to 5.";
const aiFetch = async (url, init) => {
  calls.push({ url: String(url), headers: Object.fromEntries(new Headers(init.headers)), body: JSON.parse(init.body) });
  if (reply === null) return new Response(JSON.stringify({ error: { message: "overloaded" } }), { status: 529, headers: { "content-type": "application/json" } });
  return new Response(JSON.stringify({ model: "claude-opus-5-5", stop_reason: "end_turn", content: [{ type: "text", text: reply }], usage: { input_tokens: 10, output_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } });
};
const config = {
  logger: false, streamSecret: "s", corsOrigins: [], publicBaseUrl: "https://crm.example.test", emailTransport: null, aiFetch, aiMaxRetries: 0,
  aiDeps: {
    checkModule: async () => null, checkCanSend: async () => ({}),
    authorizeAi: async (a, ref) => { billing.push(["authorize", ref]); }, releaseAi: async (a, ref, why) => { billing.push(["release", ref, why]); }, recordAiMessage: async (a, ref) => { billing.push(["record", ref]); },
    deliverSms: async (accountId, m) => { sms.push(m); return { sid: `SM${sms.length}`, formattedTo: m.to, isWhatsApp: false }; },
  },
};
let db;
let app;
before(async () => {
  db = await startPg({ utf8: true });
  await seedTenancy(db.pool);
  await db.pool.query("INSERT INTO contacts (id, sub_account_id, agency_id, first_name, phone, custom_fields) VALUES ('c1', 'S1', 'A1', 'Asha', '+919800000001', '{}')");
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
  await app.ready();
});
after(async () => { await app?.close(); await db?.stop(); });

const call = (name, body, uid = "agencyOwner") => app.inject({ method: "POST", url: `/v1/callables/${name}`, headers: auth(uid), payload: { accountId: "S1", ...body } });
const agent = { name: "Front desk", status: "active", channels: ["sms"], mode: "auto", prompt: "Be brief.", knowledge: { text: "Open 9-5 weekdays." }, max_auto_replies_per_contact_per_day: 1 };

test("the SDK client speaks the Messages API", async () => {
  const c = anthropicClient("k", aiFetch, { maxRetries: 0 });
  const r = await c.beta.messages.create({ model: "claude-opus-5-5", max_tokens: 10, betas: ["server-side-fallback-2026-07-01"], messages: [{ role: "user", content: "hi" }] });
  assert.equal(r.content[0].text, reply);
  const last = calls.at(-1);
  assert.equal(last.url, "https://api.anthropic.com/v1/messages");
  assert.equal(last.headers.authorization, "Bearer k"); // the official SDK (src/ai/client.js)
  assert.equal(last.headers["anthropic-beta"], "server-side-fallback-2026-07-01");
  assert.equal("betas" in last.body, false);
});

test("agents: save (manager permission), status, test reply metered", async () => {
  assert.equal((await call("aiAgentSave", { agent }, "staff")).statusCode, 200); // staff: settings edit + manage_agents not set (allowed)
  assert.equal((await call("aiAgentSave", { agent }, "viewer")).statusCode, 403);
  assert.equal((await call("aiAgentSave", { agent: { ...agent, channels: [] } })).statusCode, 400);
  const st = await call("aiAgentStatus", {});
  assert.equal(st.json().configured, true);
  const list = (await app.inject({ method: "GET", url: "/v1/accounts/S1/ai-agents", headers: auth("viewer") })).json().items;
  assert.equal(list.length, 1);
  const t = await call("aiAgentTest", { agentId: list[0].id, message: "When are you open?" });
  assert.equal(t.statusCode, 200, t.body);
  assert.equal(t.json().reply, reply);
  const body = calls.at(-1).body;
  assert.equal(body.model, "claude-opus-5-5");
  assert.match(body.system[0].text, /Open 9-5 weekdays/);
  assert.deepEqual(billing.map((b) => b[0]), ["authorize", "record"]);
});

test("inbound SMS -> queued by the outbox handler -> auto reply once, then suggestion (daily cap)", async () => {
  const inbound = async (id, text) => {
    await withTx(db.pool, { type: "system" }, (tx) => tx.query(
      "INSERT INTO activities (id, sub_account_id, contact_id, type, direction, status, body, from_number, data) VALUES ($1, 'S1', 'c1', 'sms', 'inbound', 'received', $2, '+919800000001', '{}')", [id, text],
    ));
    const ev = (await db.pool.query("SELECT * FROM outbox WHERE entity_id = $1 AND topic = 'message.created'", [id])).rows[0];
    await withTx(db.pool, null, (tx) => aiInboundHandler().handle(ev, tx));
  };
  await inbound("in1", "Are you open Saturday?");
  assert.equal(await processAiInbound(db.pool, config), 1);
  assert.equal(sms.length, 1);
  assert.equal(sms[0].message, reply);
  const out = (await db.pool.query("SELECT * FROM activities WHERE contact_id = 'c1' AND direction = 'outbound'")).rows;
  assert.equal(out.length, 1);
  assert.equal(out[0].data.ai_generated, true);
  assert.equal(out[0].data.automated, true);
  // The handler ignores the agent's own outbound reply; a second inbound hits the daily cap -> suggestion.
  await inbound("in2", "And Sunday?");
  assert.equal(await processAiInbound(db.pool, config), 1);
  assert.equal(sms.length, 1);
  const sug = (await app.inject({ method: "GET", url: "/v1/accounts/S1/ai-suggestions?status=pending", headers: auth("staff") })).json().items;
  assert.equal(sug.length, 1);
  assert.match(sug[0].reason, /daily_cap/);
  assert.equal((await processAiInbound(db.pool, config)), 0); // at most once
  const sent = await call("aiSuggestionSend", { suggestionId: sug[0].id, text: "Closed Sundays." }, "staff");
  assert.equal(sent.statusCode, 200, sent.body);
  assert.equal(sms.at(-1).message, "Closed Sundays.");
  assert.equal((await call("aiSuggestionSend", { suggestionId: sug[0].id })).statusCode, 409);
  const usage = (await db.pool.query("SELECT count(*)::int AS n FROM app_ai_usage")).rows[0].n;
  assert.ok(usage >= 3);
});

test("workflow step ai_generate: prompt with merge tags, saves to a custom field, ai.output, retryable errors", async () => {
  assert.equal(actionFor("ai_generate").idempotent, true);
  const a = aiGenerateAction(db.pool, config);
  const contact = (await db.pool.query("SELECT * FROM contacts WHERE id = 'c1'")).rows[0];
  const run = { runId: "run9", automation: { id: "wf1", sub_account_id: "S1", name: "WF" }, contact: { id: "c1", first_name: contact.first_name, sub_account_id: "S1" }, subAccount: { id: "S1", name: "Sub One" } };
  const x = { cfg: { prompt: "Write a hello for {{contact.first_name}}", save_to: "custom_fields.greet", length: "short" }, run, node: { id: "n1" }, db: db.pool, key: "run9:n1:1" };
  reply = "Hello Asha!";
  const p = await a.prepare(x);
  assert.equal(p.prompt, "Write a hello for Asha");
  const out = await a.send(x, p);
  const msg = await withTx(db.pool, null, (tx) => a.record(tx, x, p, out));
  assert.match(msg, /AI wrote 11 characters and saved it to custom field greet/);
  assert.equal(x.run.aiOutput, "Hello Asha!");
  assert.equal((await db.pool.query("SELECT custom_fields->>'greet' AS g FROM contacts WHERE id = 'c1'")).rows[0].g, "Hello Asha!");
  assert.equal(calls.at(-1).body.max_tokens, 1500);
  reply = null;
  await assert.rejects(a.send(x, p), (e) => e.retryable === true && /could not be reached/.test(e.message));
  assert.deepEqual(billing.at(-1), ["release", "wf:run9:n1:0", "model_error"]);
  await assert.rejects(a.prepare({ ...x, cfg: { prompt: "" } }), /write the prompt/);
  const keep = V.deps.apiKey;
  V.deps.apiKey = () => "";
  await assert.rejects(a.prepare(x), /ANTHROPIC_API_KEY/);
  V.deps.apiKey = keep;
});
