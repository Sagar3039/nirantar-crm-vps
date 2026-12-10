/**
 * Conversation AI (AI agents) and the workflow AI step on the VPS (docs/vps/APPS.md). functions/src/growth/aiAgents.js
 * is vendored unchanged (./vendor/aiAgents.cjs); its `deps` are pointed at the VPS:
 *   Claude          the official SDK (src/ai/client.js), same model / parameters as Firebase
 *   key             ANTHROPIC_API_KEY, else PlatformSecret/ai.anthropic_api_key_sealed (sealed with CREDENTIALS_KEY by the
 *                   importer; never printed), re-read every 5 minutes
 *   SMS / WhatsApp  conversations deliverSms; email replies need a connected mailbox (not on the VPS yet -> suggestion)
 *   plan / wallet   billing getAccess (module ai_agents), assertCanSend, authorizeUsage / recordUsage / voidUsage
 *                   (category ai_agent, ref ai:<activity id | test ref | workflow ref>)
 * Collections AIAgent, AISuggestion, AIUsage, AIInbound (queue) in 955_apps_ai.sql.
 *
 * Inbound flow: outbox message.created (inbound sms / whatsapp / email) -> handler "ai_inbound" queues the activity
 * (only when the sub-account has an active agent) -> the worker claims queued rows (at most once, before the model
 * call) -> vendored handleInboundActivity (auto reply or AISuggestion).
 *
 * Routes (callable payloads, like Firebase): POST /v1/callables/aiAgentStatus | aiAgentSave | aiAgentDelete |
 * aiAgentRefreshKnowledge | aiAgentTest | aiSuggestionSend | aiSuggestionDismiss; reads GET /v1/accounts/:a/ai-agents,
 * /ai-suggestions?status=&contact_id=, /ai-usage. Workflow step ai_generate (actions/ai.js).
 */
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { appStore, registerCollections } from "../apps/store.js";
import { hit } from "../lib/rateLimit.js";
import { isId } from "../lib/ids.js";
import { createSecretBox } from "../lib/secretBox.js";
import { createConversationsContext } from "../conversations/context.js";
import { deliverSms } from "../conversations/send.js";
import { activityDoc } from "../conversations/model.js";
import { getAccess, moduleGateMessage } from "../billing/service.js";
import { assertCanSend, authorizeUsage, recordUsage, voidUsage } from "../billing/metering.js";
import { registerWorkflowAction } from "../workflows/actions.js";
import { failStep } from "../workflows/model.js";
import { automatedSendsOff } from "../workflows/services.js";
import { renderFor } from "../workflows/context.js";
import { updateContact } from "../repo/contacts.js";
import { parseContactInput, contactDoc } from "../lib/contactModel.js";
import { createAnthropicClient } from "../ai/client.js";
import { campaignForInbound, campaignReply } from "../aiCampaigns/inbound.js";

const require = createRequire(import.meta.url);
const V = require("./vendor/aiAgents.cjs");

registerCollections({ AIAgent: "app_ai_agents", AISuggestion: "app_ai_suggestions", AIUsage: "app_ai_usage", AIInbound: "app_ai_inbound", PlatformSecret: "app_platform_secrets" });

export const MODEL = V.MODEL;

/**
 * The Anthropic client the vendored code calls (`client.beta.messages.create(params)`): the official SDK through the
 * shared factory in src/ai/client.js. `fetchImpl` is a fake Messages API in tests.
 */
export function anthropicClient(apiKey, fetchImpl, { maxRetries } = {}) {
  return createAnthropicClient({ apiKey, fetch: fetchImpl, maxRetries, timeout: 120000 });
}

class AiError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

let state = null;
// a campaign's replies go out from the number the contact texted (deliverSms falls back when it is not ours any more)
const replyFrom = new AsyncLocalStorage();

/** Points the vendored deps at this pool / config (one per process; tests call it again with fakes). */
export function configureAi(pool, config = {}, env = process.env) {
  const box = createSecretBox(env.CREDENTIALS_KEY || config.credentialsKey || "", { oldKeys: [env.CREDENTIALS_KEY_OLD || config.credentialsKeyOld].filter(Boolean) });
  let conversations = null;
  const st = { pool, key: String(env.ANTHROPIC_API_KEY || "").trim(), loadedAt: 0, store: appStore(pool) };
  const loadKey = async () => {
    if (String(env.ANTHROPIC_API_KEY || "").trim()) return;
    try {
      const snap = await st.store.collection("PlatformSecret").doc("ai").get();
      const sealed = snap.exists ? snap.data().anthropic_api_key_sealed : null;
      st.key = sealed && box.configured ? String(box.open(sealed) || "").trim() : "";
    } catch (err) {
      console.warn("[ai] Anthropic key not readable:", err?.message); // the message never contains the key
      st.key = "";
    } finally {
      st.loadedAt = Date.now();
    }
  };
  st.loadKey = loadKey;
  const billingRef = (ref) => `ai:${ref}`;
  Object.assign(V.deps, {
    deliverSms: (accountId, { to, message }) => {
      conversations ||= createConversationsContext({ pool, config });
      return deliverSms(conversations, accountId, { to, message, from: replyFrom.getStore() || null, fallbackFrom: true });
    },
    createClient: (apiKey) => anthropicClient(apiKey, config.aiFetch, { maxRetries: config.aiMaxRetries }),
    apiKey: () => {
      if (Date.now() - st.loadedAt > 5 * 60 * 1000) loadKey();
      return st.key;
    },
    now: config.clock || (() => Date.now()),
    async checkModule(accountId) {
      const sub = (await pool.query("SELECT agency_id FROM sub_accounts WHERE id = $1", [accountId])).rows[0];
      if (!sub?.agency_id) return null;
      const access = await getAccess(pool, { agencyId: sub.agency_id, accountId });
      if (access.state === "setup_required" || access.state === "restricted" || access.account_paused) throw new AiError("failed-precondition", "This account's subscription is inactive. Reactivate it in Settings → Billing to continue.");
      if (!access.modules?.ai_agents) throw new AiError("permission-denied", moduleGateMessage(access, "ai_agents", "AI"));
      return access;
    },
    checkCanSend: (accountId) => assertCanSend(pool, accountId, { wallet: false }),
    authorizeAi: (accountId, ref, meta = {}) => authorizeUsage(pool, { accountId, category: "ai_agent", units: 1, originKey: billingRef(ref), account: "platform", meta }),
    releaseAi: (accountId, ref, reason = "no_reply") => voidUsage(pool, billingRef(ref), { reason }).catch(() => null),
    recordAiMessage: (accountId, ref) => recordUsage(pool, { accountId, category: "ai_agent", units: 1, ref: ref ? billingRef(ref) : null, account: "platform" }).catch((err) => console.warn("[ai] usage not metered:", err?.message)),
    async rateLimit(bucket, key, perMinute) {
      const r = await hit(pool, bucket, key, perMinute);
      if (!r.ok) throw new AiError("resource-exhausted", "Too many requests. Please wait a minute and try again.");
    },
    ...(config.aiDeps || {}),
  });
  state = st;
  return st;
}

const ready = async (pool, config) => {
  if (!state || state.pool !== pool) configureAi(pool, config);
  if (!state.loadedAt) await state.loadKey();
  return state;
};

/** The Anthropic key (env or sealed platform secret), "" when AI is not set up. Shared with AI assist (src/aiAssist). */
export async function aiApiKey(pool, config = {}) {
  await ready(pool, config);
  return V.deps.apiKey();
}

/** Plan gate shared with AI assist: throws (code permission-denied / failed-precondition) unless the plan has ai_agents. */
export const checkAiPlan = (accountId) => V.deps.checkModule(accountId);

/** The sub-account's agent (null when deleted / another sub-account's), for AI campaigns. */
export async function loadAgent(pool, accountId, agentId) {
  if (!isId(String(agentId || ""))) return null;
  const snap = await appStore(pool).collection("AIAgent").doc(String(agentId)).get();
  const a = snap.exists ? { id: snap.id, ...snap.data() } : null;
  return a && a.sub_account_id === accountId && !a.deleted_at ? a : null;
}

/**
 * One text written by an agent for an AI campaign (src/aiCampaigns), through the same model call, plan gate and
 * metering as its replies. `ref` makes a repeated call free of charge. -> text; throws Error (code of the refusal).
 */
export async function writeAgentText(pool, config, { accountId, agent, prompt, ask, ref, meta = {}, kind = "campaign" }) {
  await ready(pool, config);
  const apiKey = V.deps.apiKey();
  if (!apiKey) throw new AiError("failed-precondition", "Add your Anthropic API key (ANTHROPIC_API_KEY) to use AI agents.");
  await V.deps.checkModule(accountId);
  const sub = (await pool.query("SELECT name FROM sub_accounts WHERE id = $1", [accountId])).rows[0];
  await V.deps.authorizeAi(accountId, ref, { agent_id: agent.id, kind, ...meta });
  let result;
  try {
    result = await V.generateReply({ ...agent, prompt }, sub?.name || "", [{ role: "user", content: ask }], apiKey);
  } catch (err) {
    await V.deps.releaseAi(accountId, ref, "model_error");
    throw new AiError("unavailable", `The AI model could not be reached: ${err?.message || "unknown error"}.`);
  }
  const store = appStore(pool);
  await store.collection("AIUsage").add({ sub_account_id: accountId, agent_id: agent.id, model: result.model, ...result.usage, kind, created_at: new Date().toISOString() });
  if (!result.text) {
    await V.deps.releaseAi(accountId, ref, result.refused ? "refused" : "empty_reply");
    throw new AiError("failed-precondition", "The AI wrote no text. Change the instructions and try again.");
  }
  await V.deps.recordAiMessage(accountId, ref);
  return result.text;
}

/** An inbound message of an AI campaign contact, else the sub-account's usual agent. -> outcome */
async function answerInbound(pool, id, a) {
  const doc = activityDoc(a);
  const camp = await campaignForInbound(pool, a);
  if (camp?.stop) return `campaign_${camp.stop}`;
  if (camp) {
    const agent = await loadAgent(pool, a.sub_account_id, camp.agent_id);
    const from = a.type === "sms" && a.to_number ? String(a.to_number) : null;
    const handle = (own) => replyFrom.run(from, () => V.handleInboundActivity(id, doc, { agent: own, meta: { ai_campaign_id: camp.id } }));
    const outcome = await campaignReply(pool, camp, a, { agent, handle, needsHandoff: V.needsHandoff });
    if (outcome) return outcome;
  }
  return V.handleInboundActivity(id, doc);
}

/* ---- inbound: outbox handler + worker queue --------------------------------------------------------------------- */

const MESSAGE_TYPES = new Set(["sms", "whatsapp", "email"]);

export function aiInboundHandler() {
  return {
    name: "ai_inbound",
    topics: ["message.created"],
    async handle(ev, tx) {
      const a = ev.after || {};
      if (a.direction !== "inbound" || !MESSAGE_TYPES.has(a.type) || !a.contact_id || a.data?.automated || a.data?.recovered) return;
      const { rows } = await tx.query("SELECT 1 FROM app_ai_agents WHERE parent_id = '' AND sub_account_id = $1 AND doc @> '{\"status\": \"active\"}' LIMIT 1", [ev.sub_account_id]);
      if (!rows.length) return;
      await tx.query(
        "INSERT INTO app_ai_inbound (id, sub_account_id, doc) VALUES ($1, $2, $3) ON CONFLICT (parent_id, id) DO NOTHING",
        [ev.entity_id, ev.sub_account_id, { status: "queued", activity_id: ev.entity_id, sub_account_id: ev.sub_account_id, queued_at: new Date().toISOString() }],
      );
    },
  };
}

/** Claims queued inbound messages (at most once) and lets the agent answer them. -> number handled */
export async function processAiInbound(pool, config = {}, { limit = 5, log = () => {}, env = process.env } = {}) {
  await ready(pool, config);
  if (automatedSendsOff(env)) return 0; // staging: agents never answer real customers on their own (queue kept)
  const { rows } = await pool.query(
    `UPDATE app_ai_inbound SET doc = doc || '{"status": "processing"}'::jsonb, updated_at = now()
      WHERE (parent_id, id) IN (SELECT parent_id, id FROM app_ai_inbound WHERE doc @> '{"status": "queued"}' ORDER BY created_at LIMIT $1 FOR UPDATE SKIP LOCKED)
      RETURNING id`,
    [limit],
  );
  for (const { id } of rows) {
    let outcome;
    try {
      const a = (await pool.query("SELECT * FROM activities WHERE id = $1", [id])).rows[0];
      outcome = a ? await answerInbound(pool, id, a) : "missing";
    } catch (err) {
      outcome = `error: ${String(err?.message || err).slice(0, 200)}`;
    }
    await pool.query("UPDATE app_ai_inbound SET doc = doc || jsonb_build_object('status', 'done', 'outcome', $2::text, 'done_at', now()), updated_at = now() WHERE parent_id = '' AND id = $1", [id, outcome]);
    if (outcome !== "no_agent") log(`[ai] ${id}: ${outcome}`);
  }
  return rows.length;
}

export function startAiWorker(pool, { config = {}, log = () => {}, intervalMs = 3000 } = {}) {
  let busy = false;
  const t = setInterval(async () => {
    if (busy) return;
    busy = true;
    try { await processAiInbound(pool, config, { log }); } catch (err) { log(`[ai] ${err.message}`); } finally { busy = false; }
  }, intervalMs);
  t.unref?.();
  return { stop() { clearInterval(t); } };
}

/* ---- staff routes ----------------------------------------------------------------------------------------------- */

const httpOf = (HttpError, err) => {
  const map = { "invalid-argument": 400, "not-found": 404, "failed-precondition": 409, "permission-denied": 403, "resource-exhausted": 429, unavailable: 503 };
  if (err?.code && map[err.code]) return new HttpError(map[err.code], err.code, err.message);
  if (err?.name === "BillingError") return new HttpError(map[err.code] || 409, err.code || "failed-precondition", err.message);
  return err;
};
const str = (v, max = 4000) => String(v ?? "").trim().slice(0, max);

export function aiRoutes(api, { pool, guard, HttpError, config = {} }) {
  const store = () => appStore(pool);
  const manager = (action) => ({ module: "settings", action, boxes: [["ai_agents", "manage_agents", "manage AI agents"]] });
  const call = (name, fn) => api.post(`/callables/${name}`, async (req) => {
    try {
      await ready(pool, config);
      return await fn(req.body || {}, req);
    } catch (err) {
      throw httpOf(HttpError, err);
    }
  });
  const loadOwnAgent = async (accountId, agentId) => {
    if (!isId(String(agentId || ""))) throw new AiError("invalid-argument", "agentId is required.");
    const snap = await store().collection("AIAgent").doc(String(agentId)).get();
    const a = snap.exists ? { id: snap.id, ...snap.data() } : null;
    if (!a || a.sub_account_id !== accountId || a.deleted_at) throw new AiError("not-found", "Agent not found.");
    return a;
  };
  const loadOwnSuggestion = async (accountId, id) => {
    if (!isId(String(id || ""))) throw new AiError("invalid-argument", "suggestionId is required.");
    const snap = await store().collection("AISuggestion").doc(String(id)).get();
    const s = snap.exists ? { id: snap.id, ...snap.data() } : null;
    if (!s || s.sub_account_id !== accountId) throw new AiError("not-found", "Suggestion not found.");
    if (s.status !== "pending") throw new AiError("failed-precondition", `This suggestion was already ${s.status}.`);
    return s;
  };
  const businessName = (ctx) => ctx.subAccount?.name || ctx.subAccount?.business_name || "";

  call("aiAgentStatus", async (d, req) => {
    await guard(req, d.accountId, { module: "settings", action: "view" });
    const key = V.deps.apiKey();
    return { configured: Boolean(key), keyPresent: Boolean(key), sdkInstalled: true, model: MODEL };
  });
  call("aiAgentSave", async (d, req) => {
    const ctx = await guard(req, d.accountId, manager("edit"));
    await V.deps.checkModule(ctx.accountId);
    const clean = V.sanitizeAgent(d.agent);
    const now = new Date().toISOString();
    if (d.agentId) {
      const existing = await loadOwnAgent(ctx.accountId, d.agentId);
      const snapshots = (existing.knowledge?.url_snapshots || []).filter((s) => clean.knowledge.urls.includes(s.url));
      await store().collection("AIAgent").doc(existing.id).update({ ...clean, knowledge: { ...clean.knowledge, url_snapshots: snapshots }, owner_uid: existing.owner_uid || ctx.uid, updated_at: now });
      return { success: true, agentId: existing.id };
    }
    const ref = await store().collection("AIAgent").add({ ...clean, knowledge: { ...clean.knowledge, url_snapshots: [] }, sub_account_id: ctx.accountId, agency_id: ctx.subAccount?.agency_id || null, owner_uid: ctx.uid, created_at: now, updated_at: now });
    return { success: true, agentId: ref.id };
  });
  call("aiAgentDelete", async (d, req) => {
    const ctx = await guard(req, d.accountId, manager("delete"));
    const agent = await loadOwnAgent(ctx.accountId, d.agentId);
    await store().collection("AIAgent").doc(agent.id).delete();
    return { success: true };
  });
  call("aiAgentRefreshKnowledge", async (d, req) => {
    const ctx = await guard(req, d.accountId, manager("edit"));
    const agent = await loadOwnAgent(ctx.accountId, d.agentId);
    const urlSnapshots = [];
    for (const url of (agent.knowledge?.urls || []).slice(0, 5)) {
      const fetchedAt = new Date().toISOString();
      try {
        const text = await V.fetchUrlText(url);
        urlSnapshots.push({ url, text, chars: text.length, fetched_at: fetchedAt, error: null });
      } catch (err) {
        urlSnapshots.push({ url, text: "", chars: 0, fetched_at: fetchedAt, error: String(err.message || "Fetch failed.").slice(0, 200) });
      }
    }
    await store().collection("AIAgent").doc(agent.id).update({ "knowledge.url_snapshots": urlSnapshots, knowledge_refreshed_at: new Date().toISOString() });
    return { success: true, results: urlSnapshots.map(({ url, chars, error }) => ({ url, chars, error })) };
  });
  call("aiAgentTest", async (d, req) => {
    const ctx = await guard(req, d.accountId, manager("edit"));
    await V.deps.checkModule(ctx.accountId);
    const agent = await loadOwnAgent(ctx.accountId, d.agentId);
    const message = str(d.message, 4000);
    if (!message) throw new AiError("invalid-argument", "Type a message to test with.");
    const history = (Array.isArray(d.history) ? d.history : []).slice(-10).map((m) => ({ role: m?.role === "assistant" ? "assistant" : "user", content: str(m?.content, 4000) })).filter((m) => m.content);
    const apiKey = V.deps.apiKey();
    if (!apiKey) throw new AiError("failed-precondition", "Add your Anthropic API key (ANTHROPIC_API_KEY) to use AI agents.");
    const messages = V.historyToMessages([...history, { role: "user", content: message }].map((m, i) => ({ type: "sms", direction: m.role === "user" ? "inbound" : "outbound", description: m.content, created_date: String(i).padStart(4, "0") })));
    await V.deps.rateLimit("ai_agent_test", ctx.accountId, 10);
    const ref = `test:${agent.id}:${randomUUID()}`;
    await V.deps.authorizeAi(ctx.accountId, ref, { agent_id: agent.id, kind: "test" });
    let result;
    try {
      result = await V.generateReply(agent, businessName(ctx), messages, apiKey);
    } catch (err) {
      await V.deps.releaseAi(ctx.accountId, ref, "model_error");
      throw new AiError("unavailable", `The AI model could not be reached: ${err?.message || "unknown error"}.`);
    }
    await store().collection("AIUsage").add({ sub_account_id: ctx.accountId, agent_id: agent.id, model: result.model, ...result.usage, kind: "test", created_at: new Date().toISOString() });
    if (result.text) await V.deps.recordAiMessage(ctx.accountId, ref);
    else await V.deps.releaseAi(ctx.accountId, ref, result.refused ? "refused" : "empty_reply");
    return { reply: result.text, refused: Boolean(result.refused), handoff: V.needsHandoff(agent, message), withinHours: V.withinBusinessHours(agent), usage: result.usage, model: result.model };
  });
  call("aiSuggestionSend", async (d, req) => {
    const ctx = await guard(req, d.accountId, { module: "conversations", action: "edit" });
    const s = await loadOwnSuggestion(ctx.accountId, d.suggestionId);
    const text = d.text !== undefined ? str(d.text, 4000) : s.text;
    if (!text) throw new AiError("invalid-argument", "The reply is empty.");
    const contact = (await store().collection("Contact").doc(s.contact_id).get()).data();
    if (!contact || contact.sub_account_id !== ctx.accountId) throw new AiError("not-found", "Contact not found.");
    const agentSnap = s.agent_id ? await store().collection("AIAgent").doc(s.agent_id).get() : null;
    const agent = agentSnap?.exists && agentSnap.data().sub_account_id === ctx.accountId ? { id: agentSnap.id, ...agentSnap.data() } : null;
    const inbound = s.activity_id ? (await store().collection("Activity").doc(s.activity_id).get()).data() || null : null;
    const p = ctx.profile || {};
    const sentBy = { uid: ctx.uid, email: p.email || "", name: p.display_name || p.name || p.full_name || p.email || "Team member" };
    try {
      await V.sendReply({ subAccountId: ctx.accountId, agent, contact: { id: s.contact_id, ...contact }, channel: s.channel, text, inbound, sentBy });
    } catch (err) {
      throw new AiError("failed-precondition", err.message || "Could not send the reply.");
    }
    await store().collection("AISuggestion").doc(s.id).update({ status: "sent", sent_text: text, edited: text !== s.text, sent_by: ctx.uid, sent_at: new Date().toISOString() });
    return { success: true };
  });
  call("aiSuggestionDismiss", async (d, req) => {
    const ctx = await guard(req, d.accountId, { module: "conversations", action: "edit" });
    const s = await loadOwnSuggestion(ctx.accountId, d.suggestionId);
    await store().collection("AISuggestion").doc(s.id).update({ status: "dismissed", dismissed_by: ctx.uid, dismissed_at: new Date().toISOString() });
    return { success: true };
  });

  const list = (path, table, need, extra = () => ({ where: "", params: [] })) => api.get(`/accounts/:accountId/${path}`, async (req) => {
    const ctx = await guard(req, req.params.accountId, need);
    const x = extra(req);
    const { rows } = await pool.query(`SELECT id, doc FROM ${table} WHERE parent_id = '' AND sub_account_id = $1 ${x.where} ORDER BY created_at DESC LIMIT 1000`, [ctx.accountId, ...x.params]);
    return { items: rows.map((r) => ({ id: r.id, ...r.doc })) };
  });
  list("ai-agents", "app_ai_agents", { module: "settings", action: "view" });
  // ?status= and / or ?contact_id= (the Conversations right rail's Agent logs panel: one contact's suggestions)
  list("ai-suggestions", "app_ai_suggestions", { module: "conversations", action: "view" }, (req) => {
    const match = {};
    if (req.query?.status) match.status = String(req.query.status);
    if (req.query?.contact_id && isId(String(req.query.contact_id))) match.contact_id = String(req.query.contact_id);
    return Object.keys(match).length ? { where: "AND doc @> $2::jsonb", params: [JSON.stringify(match)] } : { where: "", params: [] };
  });
  list("ai-usage", "app_ai_usage", { module: "settings", action: "view" });
}

/* ---- workflow step ai_generate (functions/src/automation/actions/ai.js) ----------------------------------------- */

const LENGTHS = {
  short: { words: "at most 60 words", max_tokens: 1500 },
  medium: { words: "at most 200 words", max_tokens: 3000 },
  long: { words: "at most 600 words", max_tokens: 6000 },
};
const MAX_OUTPUT_CHARS = 8000;
const SYSTEM = [
  "You write text for a small business's CRM automation: messages to customers, summaries and notes for the team.",
  "Reply with only the requested text - no preamble, no explanations, no quotation marks around it, no markdown headings.",
  "Write in the language of the prompt unless it asks for another one. Never invent facts (prices, dates, links) that the prompt does not give you.",
].join(" ");

async function promptOf(db, cfg, run) {
  const prompt = (await renderFor(db, run, cfg.prompt || "")).trim();
  if (!prompt) return { error: "AI: write the prompt." };
  const instructions = (await renderFor(db, run, cfg.instructions || "")).trim();
  const length = LENGTHS[cfg.length] ? cfg.length : "medium";
  const target = cfg.save_to ? String(cfg.save_to) : "";
  if (target && !/^custom_fields\.[A-Za-z0-9_-]{1,128}$/.test(target)) return { error: "AI: the output can only be saved to a contact custom field." };
  return { prompt: prompt.slice(0, 20000), instructions: instructions.slice(0, 5000), length, target };
}

export function retryableAiError(err) {
  const status = Number(err?.status);
  if (status === 429 || (status >= 500 && status <= 599)) return true;
  return /APIConnection|Timeout/i.test(String(err?.name || "")) || /timed? ?out|connection error|overloaded|socket hang up|ECONNRESET|aborted/i.test(String(err?.message || ""));
}

export function aiGenerateAction(pool, config = {}) {
  return {
    external: true,
    idempotent: true, // one prepaid charge per step execution (meter ref); a repeated model call costs nothing extra to the customer
    async prepare(x) {
      await ready(pool, config);
      const p = await promptOf(x.db, x.cfg, x.run);
      if (p.error) failStep(p.error);
      if (!V.deps.apiKey()) failStep("AI is not set up on this server: add the Anthropic API key (ANTHROPIC_API_KEY, see DEPLOY.md). Nothing was generated.");
      try {
        await V.deps.checkModule(x.run.automation.sub_account_id);
      } catch (err) {
        failStep(`AI: ${err?.message || "this plan does not include AI."}`);
      }
      return p;
    },
    async send(x, p) {
      const subId = x.run.automation.sub_account_id;
      const meterRef = `wf:${x.run.runId}:${x.node?.id || "ai"}:${Number(x.run.jumps) || 0}`;
      try {
        await V.deps.authorizeAi(subId, meterRef, { automation_id: x.run.automation.id, kind: "workflow" });
      } catch (err) {
        failStep(`AI: ${err?.message || "the wallet balance is too low."}`);
      }
      const content = `${p.prompt}${p.instructions ? `\n\nInstructions: ${p.instructions}` : ""}\n\nKeep it to ${LENGTHS[p.length].words}.`;
      let response;
      try {
        response = await V.deps.createClient(V.deps.apiKey()).beta.messages.create({
          model: MODEL, max_tokens: LENGTHS[p.length].max_tokens, output_config: { effort: "low" }, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
          system: SYSTEM, messages: [{ role: "user", content }],
        });
      } catch (err) {
        await V.deps.releaseAi(subId, meterRef, "model_error");
        throw Object.assign(new Error(`The AI could not be reached: ${err?.message || "unknown error"}.`), { isStepFailure: true, retryable: retryableAiError(err) });
      }
      if (response?.stop_reason === "refusal") { await V.deps.releaseAi(subId, meterRef, "refused"); failStep("The AI declined to write this text. Change the prompt and try again."); }
      const text = (response?.content || []).filter((b) => b.type === "text").map((b) => b.text).join("").trim().slice(0, MAX_OUTPUT_CHARS);
      if (!text) { await V.deps.releaseAi(subId, meterRef, "empty_reply"); failStep("The AI returned no text. Try a more specific prompt."); }
      await V.deps.recordAiMessage(subId, meterRef);
      return { text, model: response.model || MODEL, usage: response.usage || {} };
    },
    async record(tx, x, p, out) {
      const u = out.usage;
      await tx.query("INSERT INTO app_ai_usage (id, sub_account_id, doc) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [
        `wf_${x.key}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 120), x.run.automation.sub_account_id,
        { sub_account_id: x.run.automation.sub_account_id, agent_id: null, automation_id: x.run.automation.id, model: out.model, input_tokens: Number(u.input_tokens) || 0, output_tokens: Number(u.output_tokens) || 0, cache_read_input_tokens: Number(u.cache_read_input_tokens) || 0, kind: "workflow", created_at: new Date().toISOString() },
      ]);
      x.run.aiOutput = out.text;
      let saved = "";
      if (p.target) {
        const row = await updateContact(tx, { accountId: x.run.automation.sub_account_id, id: x.run.contact.id, actorUid: `workflow:${x.run.automation.id}`, source: "workflow", input: parseContactInput({ [p.target]: out.text }) });
        if (!row) failStep("The contact no longer exists.");
        x.run.contact = contactDoc(row);
        saved = ` and saved it to custom field ${p.target.slice("custom_fields.".length)}`;
      }
      return `AI wrote ${out.text.length} characters${saved}: "${out.text.length > 120 ? `${out.text.slice(0, 117)}...` : out.text}"`;
    },
    async preview(x) {
      const p = await promptOf(x.db, x.cfg, x.run);
      if (p.error) return { outcome: "would_fail", detail: p.error };
      x.run.aiOutput = "[text the AI would write]";
      return { outcome: "would_run", detail: `Would ask the AI (not called in a dry run): "${p.prompt.length > 160 ? `${p.prompt.slice(0, 157)}...` : p.prompt}"`, preview: { prompt: p.prompt } };
    },
  };
}

export function registerAiWorkflow(pool, config = {}) {
  registerWorkflowAction("ai_generate", aiGenerateAction(pool, config));
}

export { V as vendored };
