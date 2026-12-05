/**
 * The support assistant (master plan 5.2 / 5.3, docs/vps/HELP_CENTER.md): retrieval over the published articles the
 * person may read, then a grounded answer from Claude that cites them. Without an Anthropic key (or when the model is
 * not sure, refuses or fails) the assistant shows the best matching articles instead. It never sees internal articles,
 * other plans' articles or drafts (the search is the reader's search), and never answers questions about the person's
 * own account, billing or data: those get the articles plus "Talk to a person".
 *
 *   createBot({ kb, llm, log })      ask({ viewer, session, question }) -> { reply, session }
 *   anthropicBotLlm({ ... })         the llm() of the API: the AI assist provider (src/ai/client.js) and its key
 */
import { createAnthropicClient, aiModel, answerText, FALLBACK_PARAMS } from "../../ai/client.js";
import * as K from "./model.js";

const short = (a) => ({ id: a.id, slug: a.slug, title: a.title, summary: a.summary || "" });

/**
 * llm({ system, user, schema }) -> the model's text (JSON), null when no model is set up, or { refused: true }.
 * It may throw (network, rate limit): the assistant then falls back to the articles.
 */
export function createBot({ kb, llm = async () => null, log = () => {} }) {
  async function ask({ viewer, session, question, uid = null }) {
    const q = String(question ?? "").replace(/\s+/g, " ").trim().slice(0, K.LIMITS.questionMax);
    if (q.length < 2) throw K.bad("Type a question.");
    if (session.status === "handed_off") throw new K.KbError("failed-precondition", "This conversation was passed to our support team. Start a new conversation to ask something else.");
    if (session.turns >= K.LIMITS.turns) throw new K.KbError("resource-exhausted", "This conversation is long. Start a new conversation to ask something else.");
    const history = Array.isArray(session.transcript) ? session.transcript : [];
    const found = await kb.search(viewer, q, { limit: 4, source: "assistant", uid });
    let reply;
    if (K.isAccountSpecific(q)) {
      reply = {
        text: "I can't see your account, invoices or data, so I can't answer this one from the help articles. A person on our support team can look into it for you.",
        articles: found.slice(0, 3).map(short), ai: false, confident: false, account_specific: true, handoff_suggested: true,
      };
    } else if (!found.length) {
      reply = { text: "I couldn't find a help article about that. Try other words, or talk to a person on our support team.", articles: [], ai: false, confident: false, handoff_suggested: true };
    } else {
      reply = await grounded(q, found, history, viewer);
    }
    const at = new Date().toISOString();
    const updated = await kb.appendTurns(session.id, [
      { role: "user", text: q, at },
      { role: "assistant", text: reply.text, articles: reply.articles.map((a) => ({ id: a.id, slug: a.slug, title: a.title })), ai: reply.ai, confident: reply.confident, at },
    ], { ai: reply.ai });
    return { reply, session: updated };
  }

  /** Claude over the top articles; any doubt -> the articles themselves. */
  async function grounded(q, found, history, viewer) {
    const listed = { text: "These help articles match your question:", articles: found.slice(0, 3).map(short), ai: false, confident: false, handoff_suggested: false };
    const top = [];
    for (const a of found.slice(0, 3)) {
      const row = await kb.findRow(a.id);
      if (row && K.canSee(row, viewer)) top.push({ ...short(a), text: row.published_text || "" });
    }
    if (!top.length) return listed;
    let raw;
    try {
      raw = await llm({ system: K.BOT_SYSTEM, user: K.botUserContent(q, top, history), schema: K.BOT_SCHEMA });
    } catch (err) {
      log(`[kb-assistant] model call failed, showing articles: ${err?.message || err}`);
      return listed;
    }
    if (raw === null || raw === undefined || raw?.refused) return listed;
    const parsed = K.parseBotAnswer(raw, top);
    if (!parsed) return listed;
    if (!parsed.confident) {
      return { text: "I'm not sure the help articles cover this. These look closest; if they don't help, talk to a person on our support team.", articles: listed.articles, ai: true, confident: false, handoff_suggested: true };
    }
    return { text: parsed.text, articles: parsed.cited.map(short), ai: true, confident: true, handoff_suggested: false };
  }

  return { ask };
}

/**
 * The assistant's model call on the API: the same provider and key as AI assist (ANTHROPIC_API_KEY, else the sealed
 * platform secret; src/aiAgents aiApiKey). keyOf() -> the key or "" (not set up: null, the article fallback).
 * Structured output (BOT_SCHEMA), low effort, server-side refusal fallback like AI assist.
 */
export function anthropicBotLlm({ keyOf, fetch: fetchImpl = undefined, env = process.env, timeout = 30000 }) {
  return async function llm({ system, user, schema }) {
    const apiKey = await keyOf();
    if (!apiKey) return null;
    const client = createAnthropicClient({ apiKey, fetch: fetchImpl, maxRetries: 1, timeout });
    const message = await client.beta.messages.create({
      model: aiModel(env),
      max_tokens: 1200,
      ...FALLBACK_PARAMS,
      output_config: { effort: "low", format: { type: "json_schema", schema } },
      system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: [{ type: "text", text: user }] }],
    });
    if (message.stop_reason === "refusal") return { refused: true };
    if (message.stop_reason === "max_tokens") return null;
    return answerText(message);
  };
}
