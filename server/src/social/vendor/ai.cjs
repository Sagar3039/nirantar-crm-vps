/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/social/ai.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * AI caption assist for the composer. Only offered when the platform has an Anthropic key (ANTHROPIC_API_KEY, the
 * same setup as AI agents: growth/aiAgents.js). Like every AI feature here the platform pays for the model call, so it
 * is prepaid as one AI message from the wallet before the call and given back when nothing comes out.
 */
const crypto = require("node:crypto");
const model = require("./model.cjs") /* VPS: was ./model */;

const deps = {
  ai: () => require("../../aiAgents/vendor/aiAgents.cjs") /* VPS: was ../growth/aiAgents */,
  rateLimit: (bucket, key, perMinute) => require("../../apps/fb/rateLimit.cjs") /* VPS: was ../lib/rateLimit */.enforceRateLimit(bucket, key, perMinute),
};

const TONES = { friendly: "friendly and warm", professional: "professional and clear", playful: "playful, with a light touch of humour", bold: "bold and punchy", informative: "informative and helpful" };
const ACTIONS = new Set(["write", "rewrite", "shorten", "hashtags"]);

class AiError extends Error {}

function available() {
  try {
    require.resolve("../../aiAgents/vendor/aiAgents.cjs") /* VPS: was require.resolve("@anthropic-ai/sdk"): Claude over HTTP */;
  } catch {
    return false;
  }
  try {
    return Boolean(deps.ai().deps.apiKey());
  } catch {
    return false;
  }
}

function systemPrompt(network, tone) {
  const r = model.RULES[network];
  const limit = r ? `${r.label} allows ${r.text_max} characters` : "Keep it under 280 characters";
  return [
    "You write social media captions for a small business.",
    `Write for ${r ? r.label : "social media"}. ${limit}; stay well under it.`,
    `Tone: ${TONES[tone] || TONES.friendly}.`,
    "Reply with only the caption text: no preamble, no quotation marks, no markdown headings, no explanations.",
    "Never invent facts (prices, dates, offers, links, phone numbers) that the request does not give you.",
    "Write in the language of the request.",
  ].join(" ");
}

function userPrompt(action, { prompt, text }) {
  if (action === "rewrite") return `Rewrite this caption to be more engaging, keeping its meaning:\n\n${text}`;
  if (action === "shorten") return `Make this caption shorter and tighter, keeping its meaning:\n\n${text}`;
  if (action === "hashtags") return `Suggest 3 to 6 relevant hashtags for this caption. Reply with the hashtags only, separated by spaces:\n\n${text}`;
  return `Write a caption about: ${prompt}${text ? `\n\nUse this draft as a starting point:\n${text}` : ""}`;
}

/** Returns { text }. who = { subAccountId, uid }. */
async function caption(who, input) {
  const action = ACTIONS.has(input?.action) ? input.action : "write";
  const prompt = String(input?.prompt || "").trim().slice(0, 2000);
  const text = String(input?.text || "").trim().slice(0, 5000);
  const network = model.RULES[input?.network] ? input.network : null;
  const tone = TONES[input?.tone] ? input.tone : "friendly";
  if (action === "write" && !prompt) throw new AiError("Describe what the post is about.");
  if (action !== "write" && !text) throw new AiError("Write a caption first, then ask the AI to improve it.");
  if (!available()) throw new AiError("AI isn't set up on this platform (no Anthropic API key).");
  await deps.rateLimit("social_ai", who.subAccountId, 20);
  const ai = deps.ai();
  const ref = `social:${who.subAccountId}:${crypto.randomBytes(6).toString("hex")}`;
  if (ai.deps.authorizeAi) await ai.deps.authorizeAi(who.subAccountId, ref, { kind: "social_caption" });
  const release = (why) => Promise.resolve(ai.deps.releaseAi?.(who.subAccountId, ref, why)).catch(() => {});
  let response;
  try {
    const client = ai.deps.createClient(ai.deps.apiKey());
    // Same request shape as the workflow AI step (automation/actions/ai.js): low effort for a short text, the
    // server-side refusal fallback. Thinking is always on for this model, so max_tokens leaves room for it.
    response = await client.beta.messages.create({
      model: ai.MODEL,
      max_tokens: 4000,
      output_config: { effort: "low" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: systemPrompt(network, tone),
      messages: [{ role: "user", content: userPrompt(action, { prompt, text }) }],
    });
  } catch (err) {
    await release("model_error");
    throw new AiError(`The AI could not be reached: ${String(err?.message || "unknown error").slice(0, 160)}`);
  }
  if (response?.stop_reason === "refusal") {
    await release("refused");
    throw new AiError("The AI declined to write this. Change the request and try again.");
  }
  const out = (response?.content || []).filter((b) => b.type === "text").map((b) => b.text).join("").trim().replace(/^"|"$/g, "");
  if (!out) {
    await release("empty_reply");
    throw new AiError("The AI returned nothing. Try a more specific request.");
  }
  await Promise.resolve(ai.deps.recordAiMessage?.(who.subAccountId, ref)).catch(() => {});
  return { text: out.slice(0, 5000) };
}

module.exports = { available, caption, systemPrompt, AiError, deps, TONES };
