/**
 * AI assist across the CRM (docs/vps/AI_ASSIST.md): text actions on whatever a person is writing (rewrite tone, fix
 * grammar, shorten, expand, translate, continue, draft reply), reply suggestions and analysis of a conversation,
 * contact summary, deal insights, the dashboard's daily briefing, email subject lines. It only SUGGESTS: nothing here
 * sends, saves or schedules anything; the browser puts the text in the composer and a person clicks send.
 *
 * Routes (signed in, /v1):
 *   GET   /accounts/:a/ai-assist                 status: configured (key), enabled (setting), plan, settings, can_manage
 *   PATCH /accounts/:a/ai-assist/settings        on/off, brand voice, business description, language, sign-off (admins)
 *   POST  /accounts/:a/ai-assist/run             { action, surface, text?, tone?, language?, channel?, field?, hint?,
 *                                                  contactId? | contactIds?, dealId?, messages?, records?, stream? }
 *         text actions with stream: true answer text/event-stream (start, delta, reset, done | refusal | error)
 * Checks, in order: the record's own guard (same permissions as the page), the key, the sub-account switch, the plan
 * (ai_agents module, shared with Conversation AI), a per-user and per-sub-account rate limit, billing
 * (authorizeUsage before, recordUsage after, voidUsage on failure / refusal; category ai_agent). Every call writes a
 * usage row (app_ai_usage, kind "assist": token counts) and an audit entry (type, ids, tokens - never text).
 *
 * Context: Postgres sub-accounts -> the server loads the conversation / contact / deal / day itself; Firestore
 * sub-accounts -> the browser sends `messages` (the conversation it shows) or `records` (the facts on the page).
 */
import { randomUUID } from "node:crypto";
import { aiApiKey, checkAiPlan } from "../aiAgents/index.js";
import { createAnthropicClient, aiModel, describeAiError, answerText, usageOf, servedByFallback } from "../ai/client.js";
import { ACTIONS, buildRequest, cleanMessages, cleanOptions, shapeResult, costUsd, LANGUAGES } from "./prompts.js";
import { hit } from "../lib/rateLimit.js";
import { isId } from "../lib/ids.js";
import { isAdminOf, seesOnlyAssigned } from "../auth/permissions.js";
import { authorizeUsage, recordUsage, voidUsage } from "../billing/metering.js";
import { writeAudit, requestInfo } from "../admin/audit.js";

/** Where the text is written -> the permission module checked for writing actions, and the audit module. */
export const SURFACES = Object.freeze({
  conversations: { module: "conversations", audit: "conversations" },
  email: { module: "marketing", audit: "campaigns" },
  email_templates: { module: "marketing", audit: "campaigns" },
  campaigns: { module: "marketing", audit: "campaigns" },
  bulk_sms: { module: "conversations", audit: "bulk_actions" },
  bulk_email: { module: "conversations", audit: "bulk_actions" },
  notes: { module: "contacts", audit: "contacts" },
  tasks: { module: "contacts", audit: "contacts" },
  opportunities: { module: "opportunities", audit: "opportunities" },
  workflows: { module: "automation", audit: "workflows" },
  payments: { module: "payments", audit: "payments" },
  documents: { module: "payments", audit: "documents" },
  reputation: { module: "reputation", audit: "settings" },
  sites: { module: "sites", audit: "settings" },
  contacts: { module: "contacts", audit: "contacts" },
  dashboard: { module: "general", audit: "settings" },
  general: { module: "general", audit: "settings" },
});

const CONVERSATION_TYPES = ["sms", "whatsapp", "email", "note", "call", "live_chat", "facebook", "instagram", "voicemail"];
const SETTINGS_TABLE = "app_ai_assist_settings";
const DEFAULT_SETTINGS = Object.freeze({ enabled: true, brand_voice: "", business_description: "", default_language: "", signature: "" });

export class AssistError extends Error {
  constructor(status, code, message) { super(message); this.statusCode = status; this.code = code; }
}

const clip = (v, max) => String(v ?? "").trim().slice(0, max);

/* ---- settings ------------------------------------------------------------------------------------------------- */

export async function loadSettings(db, accountId) {
  const { rows } = await db.query(`SELECT doc FROM ${SETTINGS_TABLE} WHERE parent_id = '' AND id = $1`, [accountId]);
  return { ...DEFAULT_SETTINGS, ...(rows[0]?.doc || {}) };
}

export function cleanSettingsPatch(p = {}) {
  const out = {};
  if (p.enabled !== undefined) out.enabled = p.enabled === true;
  if (p.brand_voice !== undefined) out.brand_voice = clip(p.brand_voice, 2000);
  if (p.business_description !== undefined) out.business_description = clip(p.business_description, 1500);
  if (p.default_language !== undefined) {
    const l = clip(p.default_language, 40);
    out.default_language = LANGUAGES[l] ? l : l.replace(/[^\p{L}\p{M} ()-]/gu, "");
  }
  if (p.signature !== undefined) out.signature = clip(p.signature, 300);
  return out;
}

/* ---- context loaders (Postgres sub-accounts) ------------------------------------------------------------------ */

async function loadContact(db, ctx, contactId) {
  const { rows } = await db.query(
    `SELECT id, first_name, last_name, company_name, job_title, status, source, tags, assigned_to, created_at, last_activity_at, last_activity_type, dnd
       FROM contacts WHERE sub_account_id = $1 AND id = $2 AND deleted_at IS NULL`,
    [ctx.accountId, contactId],
  );
  const c = rows[0];
  if (!c || (ctx.onlyAssignedUid && c.assigned_to !== ctx.onlyAssignedUid)) return null;
  return c;
}
const nameOf = (c) => [c?.first_name, c?.last_name].filter(Boolean).join(" ") || "Customer";

async function loadMessages(db, accountId, contactIds) {
  const { rows } = await db.query(
    `SELECT type, direction, body, title, created_at FROM activities
      WHERE sub_account_id = $1 AND contact_id = ANY($2) AND type = ANY($3)
      ORDER BY created_at DESC, id DESC LIMIT 80`,
    [accountId, contactIds, CONVERSATION_TYPES],
  );
  return rows.reverse().map((r) => ({ type: r.type, direction: r.direction, text: r.body || "", title: r.title, at: r.created_at?.toISOString?.() || r.created_at }));
}

const dealVisible = (ctx, d) => !seesOnlyAssigned(ctx) || d.owner_id === ctx.uid || (d.follower_ids || []).includes(ctx.uid);
const dealFacts = (d) => ({ title: d.title, value: Number(d.value) || 0, currency: d.currency, status: d.status, stage: d.stage, probability: d.probability === null ? null : Number(d.probability), close_date: d.close_date, source: d.source, owner: d.owner_name, lost_reason: d.lost_reason, created_at: d.created_at, updated_at: d.updated_at, last_stage_change: d.last_stage_change, tags: d.tags });

async function contactRecords(db, ctx, c) {
  const [deals, appts, notes, msgs] = await Promise.all([
    db.query("SELECT * FROM deals WHERE sub_account_id = $1 AND contact_id = $2 ORDER BY updated_at DESC LIMIT 10", [ctx.accountId, c.id]),
    db.query("SELECT title, status, start_time, end_time, type FROM appointments WHERE sub_account_id = $1 AND contact_id = $2 ORDER BY start_time DESC NULLS LAST LIMIT 10", [ctx.accountId, c.id]),
    db.query("SELECT type, body, created_at FROM contact_activities WHERE sub_account_id = $1 AND contact_id = $2 ORDER BY created_at DESC LIMIT 15", [ctx.accountId, c.id]),
    loadMessages(db, ctx.accountId, [c.id]),
  ]);
  return {
    contact: { name: nameOf(c), company: c.company_name, job_title: c.job_title, status: c.status, source: c.source, tags: c.tags, created_at: c.created_at, last_activity_at: c.last_activity_at, last_activity_type: c.last_activity_type, do_not_disturb: c.dnd || null },
    deals: deals.rows.filter((d) => dealVisible(ctx, d)).map(dealFacts),
    appointments: appts.rows,
    notes_and_tasks: notes.rows.map((n) => ({ type: n.type, text: clip(n.body, 1500), at: n.created_at })),
    recent_messages: msgs.slice(-25).map((m) => ({ at: m.at, from: m.direction === "inbound" ? "customer" : m.type === "note" ? "team note" : "business", channel: m.type, text: clip(m.text, 800) })),
  };
}

async function dealRecords(db, ctx, dealId) {
  const { rows } = await db.query("SELECT * FROM deals WHERE sub_account_id = $1 AND id = $2", [ctx.accountId, dealId]);
  const d = rows[0];
  if (!d || !dealVisible(ctx, d)) return null;
  const out = { deal: dealFacts(d), today: new Date().toISOString().slice(0, 10) };
  if (d.contact_id) {
    const c = await loadContact(db, ctx, d.contact_id);
    if (c) {
      out.contact = { name: nameOf(c), company: c.company_name, last_activity_at: c.last_activity_at };
      out.recent_messages = (await loadMessages(db, ctx.accountId, [c.id])).slice(-20).map((m) => ({ at: m.at, from: m.direction === "inbound" ? "customer" : "business", channel: m.type, text: clip(m.text, 600) }));
      out.appointments = (await db.query("SELECT title, status, start_time FROM appointments WHERE sub_account_id = $1 AND contact_id = $2 ORDER BY start_time DESC NULLS LAST LIMIT 5", [ctx.accountId, c.id])).rows;
    }
  }
  return out;
}

async function briefingRecords(db, ctx) {
  const owner = seesOnlyAssigned(ctx) ? ctx.uid : null;
  const [waiting, appts, closing, counts] = await Promise.all([
    db.query(
      `SELECT v.last_inbound_at, v.last_type, left(v.last_preview, 300) AS last_message, trim(coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, '')) AS name
         FROM conversations v LEFT JOIN contacts c ON c.id = v.contact_id
        WHERE v.sub_account_id = $1 AND v.last_inbound_at IS NOT NULL AND (v.last_reply_at IS NULL OR v.last_reply_at < v.last_inbound_at)
          AND v.last_inbound_at > now() - interval '7 days'
        ORDER BY v.last_inbound_at DESC LIMIT 10`, [ctx.accountId]),
    db.query(
      `SELECT title, status, start_time, contact_name FROM appointments WHERE sub_account_id = $1 AND start_time >= date_trunc('day', now()) AND start_time < date_trunc('day', now()) + interval '2 days'
          AND status NOT IN ('cancelled', 'blocked') ORDER BY start_time LIMIT 15`, [ctx.accountId]),
    db.query(
      `SELECT * FROM deals WHERE sub_account_id = $1 AND status = 'open' AND close_date IS NOT NULL AND close_date <= to_char(now() + interval '7 days', 'YYYY-MM-DD')
          AND ($2::text IS NULL OR owner_id = $2 OR $2 = ANY(follower_ids)) ORDER BY close_date LIMIT 10`, [ctx.accountId, owner]),
    db.query(
      `SELECT (SELECT count(*)::int FROM contacts WHERE sub_account_id = $1 AND deleted_at IS NULL AND created_at > now() - interval '1 day') AS new_contacts_24h,
              (SELECT count(*)::int FROM deals WHERE sub_account_id = $1 AND status = 'open' AND ($2::text IS NULL OR owner_id = $2 OR $2 = ANY(follower_ids))) AS open_deals`, [ctx.accountId, owner]),
  ]);
  return {
    now: new Date().toISOString().slice(0, 16),
    counts: counts.rows[0],
    customers_waiting_for_reply: waiting.rows,
    appointments_today_and_tomorrow: appts.rows,
    deals_closing_within_7_days_or_overdue: closing.rows.map((d) => ({ ...dealFacts(d), contact: d.contact_name })),
  };
}

/** Browser-sent facts (Firestore sub-accounts): a bounded plain object. */
function browserRecords(v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const json = JSON.stringify(v);
  if (json.length > 120000) throw new AssistError(413, "invalid-argument", "Too much page data for the AI. Reload the page and try again.");
  return JSON.parse(json);
}

/* ---- the service ---------------------------------------------------------------------------------------------- */

function needOf(action, surface) {
  const s = SURFACES[surface] || SURFACES.general;
  switch (action) {
    case "analyze_conversation": return { module: "conversations", action: "view" }; // like reading the thread
    case "draft_reply":
    case "suggest_replies": return { module: "conversations", action: "edit", boxes: [["conversations", "view_conversations", "view conversations"]] };
    case "contact_summary": return { module: "contacts", action: "view" };
    case "deal_insights": return { module: "opportunities", action: "view" };
    case "daily_briefing": return { module: "general", action: "view" };
    default: return { module: s.module, action: "edit" };
  }
}

/**
 * The checks every AI call makes before the model is called (shared with the workflow AI draft): the server key, the
 * sub-account switch, the plan and the per-user / per-account rate limits. -> { apiKey, settings }
 */
export async function aiGate(pool, ctx, config = {}, env = process.env, { limits = null } = {}) {
  const apiKey = await aiApiKey(pool, config);
  if (!apiKey) throw new AssistError(503, "ai-not-configured", "AI is not set up on this server yet. Ask the platform admin to add the Anthropic API key.");
  const settings = await loadSettings(pool, ctx.accountId);
  if (settings.enabled === false) throw new AssistError(403, "ai-disabled", "The AI assistant is switched off for this sub-account. An admin can switch it on in AI Agents → AI Assistant.");
  try {
    await checkAiPlan(ctx.accountId);
  } catch (err) {
    throw new AssistError(err?.code === "failed-precondition" ? 409 : 403, err?.code === "failed-precondition" ? "failed-precondition" : "plan-required", err?.message || "AI is not included in this plan.");
  }
  // `limits` (the spell checker, which runs as people type): its own buckets instead of the assist ones.
  const perUser = limits?.perUser || Number(env.AI_ASSIST_PER_USER_PER_MIN) || 20;
  const perAccount = limits?.perAccount || Number(env.AI_ASSIST_PER_ACCOUNT_PER_MIN) || 120;
  const u = await hit(pool, limits?.userBucket || "ai_assist_user", `${ctx.accountId}:${ctx.uid}`, perUser);
  if (!u.ok) throw new AssistError(429, "resource-exhausted", `You are using the AI very quickly. Wait ${u.retryAfter} seconds and try again.`);
  const a = await hit(pool, limits?.accountBucket || "ai_assist_account", ctx.accountId, perAccount);
  if (!a.ok) throw new AssistError(429, "resource-exhausted", `This sub-account is using the AI very quickly. Wait ${a.retryAfter} seconds and try again.`);
  return { apiKey, settings };
}

/** Everything a /run call needs before the model is called. -> { ctx, def, options, request params, target, ... } */
async function prepare(pool, guard, req, body, config, env) {
  const action = String(body.action || "");
  const def = ACTIONS[action];
  if (!def) throw new AssistError(400, "invalid-argument", "Unknown AI action.");
  const surface = SURFACES[body.surface] ? String(body.surface) : "general";
  const ctx = await guard(req, req.params.accountId, needOf(action, surface));
  let options;
  try { options = cleanOptions(action, body); } catch (err) { throw new AssistError(400, "invalid-argument", err.message); }

  // Context first (404 before any spend), then the key / switch / plan / rate checks.
  const context = {};
  let target = { type: surface, id: null };
  const contactIds = [...new Set((Array.isArray(body.contactIds) ? body.contactIds : [body.contactId]).filter(Boolean).map(String))].slice(0, 10);
  if (contactIds.some((id) => !isId(id))) throw new AssistError(400, "invalid-argument", "contactId is invalid.");
  if (def.needsConversation || action === "contact_summary") {
    const fromBrowser = Array.isArray(body.messages);
    let contactName = clip(body.contactName, 120);
    if (contactIds[0]) target = { type: "contact", id: contactIds[0] };
    if (!fromBrowser || action === "contact_summary") {
      if (!contactIds[0] && !body.records) throw new AssistError(400, "invalid-argument", "contactId is required.");
      if (contactIds[0] && !body.records) {
        const c = await loadContact(pool, ctx, contactIds[0]);
        if (!c) throw new AssistError(404, "not-found", "Contact not found. Reload the page and try again.");
        contactName = nameOf(c);
        if (action === "contact_summary") context.records = { kind: "contact", data: await contactRecords(pool, ctx, c) };
        else context.conversation = { messages: cleanMessages(await loadMessages(pool, ctx.accountId, contactIds)), contactName };
      }
    }
    if (action === "contact_summary" && body.records) context.records = { kind: "contact", data: browserRecords(body.records) };
    if (fromBrowser && action !== "contact_summary") context.conversation = { messages: cleanMessages(body.messages), contactName };
    if (context.conversation && !context.conversation.messages.length && action === "analyze_conversation") {
      throw new AssistError(400, "invalid-argument", "This conversation has no messages to analyse yet.");
    }
  } else if (action === "deal_insights") {
    const dealId = String(body.dealId || "");
    if (!isId(dealId)) throw new AssistError(400, "invalid-argument", "dealId is required.");
    target = { type: "deal", id: dealId };
    const data = body.records ? browserRecords(body.records) : await dealRecords(pool, ctx, dealId);
    if (!data) throw new AssistError(404, "not-found", "Opportunity not found. Reload the page and try again.");
    context.records = { kind: "deal", data };
  } else if (action === "review_reply") {
    const data = browserRecords(body.records);
    if (!data) throw new AssistError(400, "invalid-argument", "Open a review first.");
    target = { type: "review", id: isId(String(body.reviewId || "")) ? String(body.reviewId) : null };
    context.records = { kind: "review", data };
  } else if (action === "daily_briefing") {
    target = { type: "sub_account", id: ctx.accountId };
    context.records = { kind: "day", data: body.records ? browserRecords(body.records) : await briefingRecords(pool, ctx) };
  } else if (contactIds[0] && Array.isArray(body.messages) && body.messages.length) {
    // A text action in a composer may use the conversation for tone (optional, browser-sent only).
    context.conversation = { messages: cleanMessages(body.messages), contactName: clip(body.contactName, 120) };
    target = { type: "contact", id: contactIds[0] };
  }

  const { apiKey, settings } = await aiGate(pool, ctx, config, env);
  const model = aiModel(env);
  const params = buildRequest(action, options, { settings, account: ctx.subAccount || {}, context, model });
  return { ctx, action, def, surface, options, params, apiKey, target, model };
}

function defaultMeter(pool) {
  return {
    authorize: (accountId, ref, units, meta) => authorizeUsage(pool, { accountId, category: "ai_agent", units, originKey: ref, account: "platform", meta }),
    record: (accountId, ref, units, meta) => recordUsage(pool, { accountId, category: "ai_agent", units, ref, account: "platform", meta }),
    void: (ref, reason) => voidUsage(pool, ref, { reason }),
  };
}

const billingHttp = (err) => {
  if (err?.name !== "BillingError") return err;
  if (err.code === "resource-exhausted") return new AssistError(402, "payment-required", err.message || "The wallet balance is too low for AI. Top up in Settings → Billing.");
  return new AssistError(409, err.code || "failed-precondition", err.message);
};

/** Usage row + audit entry. Token counts and ids only: never the text. Never throws. */
async function finish(pool, p, req, { status, usage = {}, message = null, ms = 0 }) {
  const meta = { action: p.action, surface: p.surface, status, model: message?.model || p.model, effort: p.def.effort, ...usage, cost_usd: Number(costUsd(usage).toFixed(6)), fallback: message ? servedByFallback(message) : false, ms };
  try {
    await pool.query("INSERT INTO app_ai_usage (id, sub_account_id, doc) VALUES ($1, $2, $3)", [
      `as_${randomUUID().replace(/-/g, "")}`, p.ctx.accountId,
      { sub_account_id: p.ctx.accountId, agent_id: null, kind: "assist", uid: p.ctx.uid, target_type: p.target.type, target_id: p.target.id, ...meta, created_at: new Date().toISOString() },
    ]);
  } catch (err) {
    console.warn("[ai-assist] usage row not written:", err?.message);
  }
  if (p.audit === false) return; // the spell checker runs as people type: the usage row is enough
  await writeAudit(pool, {
    subAccountId: p.ctx.accountId, agencyId: p.ctx.subAccount?.agency_id || null,
    actor: { uid: p.ctx.uid, profile: p.ctx.profile, token: p.ctx.token },
    action: `ai_assist.${p.action}`, module: SURFACES[p.surface]?.audit || "settings", actionLabel: `AI assist: ${p.def.label}`,
    targetType: p.target.type, targetId: p.target.id || p.ctx.accountId,
    summary: `AI assist ${p.def.label.toLowerCase()} (${status})`,
    // The audit sanitizer drops keys that look like secrets (/token/), so token counts get neutral names here.
    metadata: { action: meta.action, surface: meta.surface, status, model: meta.model, effort: meta.effort, fallback: meta.fallback, ms, cost_usd: meta.cost_usd,
      usage_input: usage.input_tokens || 0, usage_output: usage.output_tokens || 0, usage_cache_read: usage.cache_read_input_tokens || 0, usage_cache_write: usage.cache_creation_input_tokens || 0 },
    request: requestInfo(req),
  });
}

/**
 * Runs one action. `onEvent` (text actions streamed to the browser) gets ("delta", {text}) / ("reset", {}).
 * -> { status: "ok", text | result, usage } | { status: "refused", message }
 */
export async function runAssist(pool, p, req, { config = {}, onEvent = null, signal = null } = {}) {
  const meter = config.aiAssistMeter || defaultMeter(pool);
  const ref = `ai:assist:${p.ctx.accountId}:${randomUUID()}`;
  const units = p.def.units;
  try {
    await meter.authorize(p.ctx.accountId, ref, units, { kind: "assist", action: p.action, surface: p.surface });
  } catch (err) {
    throw billingHttp(err);
  }
  const client = createAnthropicClient({ apiKey: p.apiKey, fetch: config.aiFetch, maxRetries: config.aiMaxRetries });
  const started = Date.now();
  let message;
  try {
    const stream = client.beta.messages.stream(p.params, signal ? { signal } : undefined);
    if (onEvent) {
      for await (const ev of stream) {
        if (ev.type === "content_block_start" && ev.content_block?.type === "fallback") onEvent("reset", {});
        else if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta") onEvent("delta", { text: ev.delta.text });
      }
    }
    message = await stream.finalMessage();
  } catch (err) {
    await meter.void(ref, "model_error").catch(() => null);
    const d = describeAiError(err);
    await finish(pool, p, req, { status: `error:${d.code}`, ms: Date.now() - started });
    throw new AssistError(d.status, d.code, d.message);
  }
  const usage = usageOf(message);
  const ms = Date.now() - started;
  if (message.stop_reason === "refusal") {
    await meter.void(ref, "refused").catch(() => null);
    await finish(pool, p, req, { status: "refused", usage, message, ms });
    return { status: "refused", message: "The AI declined to help with this text. Change the text or try another action.", usage };
  }
  const text = answerText(message);
  let result = null;
  if (p.def.kind === "json") {
    result = message.stop_reason === "max_tokens" ? null : p.shape ? p.shape(text) : shapeResult(p.action, text);
    if (!result) {
      await meter.void(ref, "bad_output").catch(() => null);
      await finish(pool, p, req, { status: "error:bad_output", usage, message, ms });
      throw new AssistError(502, "unavailable", "The AI answer could not be read. Try again.");
    }
  } else if (!text) {
    await meter.void(ref, "empty").catch(() => null);
    await finish(pool, p, req, { status: "empty", usage, message, ms });
    throw new AssistError(502, "unavailable", "The AI returned no text. Try again or add more detail.");
  }
  await meter.record(p.ctx.accountId, ref, units, { kind: "assist", action: p.action, ...usage }).catch((err) => console.warn("[ai-assist] usage not metered:", err?.message));
  await finish(pool, p, req, { status: message.stop_reason === "max_tokens" ? "truncated" : "ok", usage, message, ms });
  return { status: "ok", ...(result ? { result } : { text }), truncated: message.stop_reason === "max_tokens", fallback: servedByFallback(message), usage, model: message.model || p.model };
}

/* ---- routes --------------------------------------------------------------------------------------------------- */

const sse = (raw, event, data) => raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

export function aiAssistRoutes(api, { pool, guard, HttpError, config = {}, env = process.env }) {
  const asHttp = (err) => (err instanceof AssistError ? new HttpError(err.statusCode, err.code, err.message) : err);

  api.get("/accounts/:accountId/ai-assist", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "general", action: "view" });
    const configured = Boolean(await aiApiKey(pool, config));
    const settings = await loadSettings(pool, ctx.accountId);
    let plan = { included: true, message: null };
    try { await checkAiPlan(ctx.accountId); } catch (err) { plan = { included: false, message: err?.message || "AI is not included in this plan." }; }
    const canManage = isAdminOf(ctx.profile, ctx.uid, ctx.accountId, ctx.subAccount);
    return {
      configured, enabled: settings.enabled !== false, plan, model: aiModel(env),
      available: configured && settings.enabled !== false && plan.included,
      can_manage: canManage,
      settings: canManage ? settings : { enabled: settings.enabled !== false },
      actions: Object.keys(ACTIONS),
    };
  });

  api.patch("/accounts/:accountId/ai-assist/settings", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "settings", action: "edit", admin: true });
    const patch = cleanSettingsPatch(req.body || {});
    if (!Object.keys(patch).length) throw new HttpError(400, "invalid-argument", "Nothing to change.");
    const before = await loadSettings(pool, ctx.accountId);
    const doc = { ...before, ...patch, updated_by: ctx.uid, updated_at: new Date().toISOString() };
    await pool.query(
      `INSERT INTO ${SETTINGS_TABLE} (parent_id, id, sub_account_id, doc) VALUES ('', $1, $1, $2)
       ON CONFLICT (parent_id, id) DO UPDATE SET doc = EXCLUDED.doc, updated_at = now()`, [ctx.accountId, doc],
    );
    await writeAudit(pool, {
      subAccountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id || null, actor: { uid: ctx.uid, profile: ctx.profile, token: ctx.token },
      action: "settings.ai_assist_updated", module: "settings", actionLabel: "AI assistant settings updated", targetType: "sub_account", targetId: ctx.accountId,
      summary: patch.enabled === false ? "AI assistant switched off" : patch.enabled === true ? "AI assistant switched on" : "AI assistant settings changed",
      metadata: { fields: Object.keys(patch), ...(patch.enabled !== undefined ? { enabled: patch.enabled, was_enabled: before.enabled !== false } : {}) },
      request: requestInfo(req),
    });
    return { settings: await loadSettings(pool, ctx.accountId) };
  });

  api.post("/accounts/:accountId/ai-assist/run", { bodyLimit: 1024 * 1024 }, async (req, reply) => {
    const body = req.body || {};
    let p;
    try {
      p = await prepare(pool, guard, req, body, config, env);
    } catch (err) {
      throw asHttp(err);
    }
    const streaming = body.stream === true && p.def.kind === "text";
    if (!streaming) {
      try {
        return await runAssist(pool, p, req, { config });
      } catch (err) {
        throw asHttp(err);
      }
    }
    // Server-sent events over this POST (EventSource cannot POST): the browser reads the body as a stream.
    const abort = new AbortController();
    // The response's "close" (not the request's, which fires once the body is read) = the browser went away.
    reply.raw.on("close", () => { if (!reply.raw.writableFinished) abort.abort(); });
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, { ...reply.getHeaders(), "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no", connection: "keep-alive" });
    sse(raw, "start", { action: p.action, model: p.model });
    try {
      const out = await runAssist(pool, p, req, { config, signal: abort.signal, onEvent: (event, data) => sse(raw, event, data) });
      if (out.status === "refused") sse(raw, "refusal", { message: out.message });
      else sse(raw, "done", { text: out.text, truncated: out.truncated, fallback: out.fallback, usage: out.usage, model: out.model });
    } catch (err) {
      const e = err instanceof AssistError ? err : { code: "internal", message: "Something went wrong on the server." };
      if (!(err instanceof AssistError)) req.log.error(err);
      sse(raw, "error", { code: e.code, message: e.message });
    }
    raw.end();
  });
}
