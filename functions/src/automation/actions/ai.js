/**
 * AI step: Claude writes a text from the step's prompt (merge tags filled in for the contact). The text is kept on the
 * run as {{ai.output}} for the next steps (it survives waits: AutomationRun.ai_output) and can be saved to a contact
 * custom field.
 *
 *   { prompt, instructions?, save_to: "" | "custom_fields.<id>", length: "short" | "medium" | "long" }
 *
 * Uses the same Anthropic setup as AI agents (growth/aiAgents.js: ANTHROPIC_API_KEY, model, SDK client, plan gate).
 * Without a key the step fails with a message saying what to set up. Rate limits / overloads (429, 5xx) are retried
 * by the runner; anything else fails the step.
 */
const contactActions = require("./contact");

const LENGTHS = {
  short: { words: "at most 60 words", max_tokens: 1500 },
  medium: { words: "at most 200 words", max_tokens: 3000 },
  long: { words: "at most 600 words", max_tokens: 6000 },
};
const MAX_OUTPUT_CHARS = 8000;

const deps = {
  ai: () => require("../../growth/aiAgents"),
};

const SYSTEM = [
  "You write text for a small business's CRM automation: messages to customers, summaries and notes for the team.",
  "Reply with only the requested text - no preamble, no explanations, no quotation marks around it, no markdown headings.",
  "Write in the language of the prompt unless it asks for another one. Never invent facts (prices, dates, links) that the prompt does not give you.",
].join(" ");

async function promptOf(cfg, run, H) {
  const prompt = (await H.renderFor(run, cfg.prompt || "")).trim();
  if (!prompt) return { error: "AI: write the prompt." };
  const instructions = (await H.renderFor(run, cfg.instructions || "")).trim();
  const length = LENGTHS[cfg.length] ? cfg.length : "medium";
  const target = cfg.save_to ? String(cfg.save_to) : "";
  if (target && !/^custom_fields\.[A-Za-z0-9_-]{1,128}$/.test(target)) return { error: "AI: the output can only be saved to a contact custom field." };
  return { prompt: prompt.slice(0, 20000), instructions: instructions.slice(0, 5000), length, target };
}

/** Is this Anthropic SDK error worth retrying (rate limit, overload, 5xx, network)? */
function retryableAiError(err) {
  const status = Number(err?.status);
  if (status === 429 || (status >= 500 && status <= 599)) return true;
  return /APIConnection|Timeout/i.test(String(err?.name || err?.constructor?.name || "")) || /timed? ?out|connection error|overloaded|socket hang up|ECONNRESET/i.test(String(err?.message || ""));
}

async function runAi(cfg, run, H, ctx, action) {
  const p = await promptOf(cfg, run, H);
  if (p.error) H.failStep(p.error);
  const ai = deps.ai();
  const apiKey = ai.deps.apiKey();
  if (!apiKey) H.failStep("AI is not set up on this server: add the Anthropic API key (ANTHROPIC_API_KEY, see DEPLOY.md). Nothing was generated.");
  try {
    await ai.deps.checkModule(run.automation.sub_account_id);
  } catch (err) {
    H.failStep(`AI: ${err?.message || "this plan does not include AI."}`);
  }
  const content = `${p.prompt}${p.instructions ? `\n\nInstructions: ${p.instructions}` : ""}\n\nKeep it to ${LENGTHS[p.length].words}.`;
  // The platform pays for the model call: prepaid from the wallet before it is made (one charge per step execution;
  // a retry of the same step is not charged again, a failed call is given back).
  const meterRef = `wf:${run.runId}:${action?.id || "ai"}:${Number(run.jumps) || 0}`;
  const subId = run.automation.sub_account_id;
  if (ai.deps.authorizeAi) {
    try {
      await ai.deps.authorizeAi(subId, meterRef, { automation_id: run.automation.id, kind: "workflow" });
    } catch (err) {
      H.failStep(`AI: ${err?.message || "the wallet balance is too low."}`);
    }
  }
  const release = (why) => Promise.resolve(ai.deps.releaseAi?.(subId, meterRef, why)).catch(() => {});
  let response;
  try {
    const client = ai.deps.createClient(apiKey);
    response = await client.beta.messages.create({
      model: ai.MODEL,
      max_tokens: LENGTHS[p.length].max_tokens,
      output_config: { effort: "low" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: SYSTEM,
      messages: [{ role: "user", content }],
    });
  } catch (err) {
    await release("model_error");
    const e = new Error(`The AI could not be reached: ${err?.message || "unknown error"}.`);
    e.isStepFailure = true;
    e.retryable = retryableAiError(err);
    throw e;
  }
  if (response?.stop_reason === "refusal") { await release("refused"); H.failStep("The AI declined to write this text. Change the prompt and try again."); }
  const text = (response?.content || []).filter((b) => b.type === "text").map((b) => b.text).join("").trim().slice(0, MAX_OUTPUT_CHARS);
  if (!text) { await release("empty_reply"); H.failStep("The AI returned no text. Try a more specific prompt."); }
  const usage = response.usage || {};
  await H.db.collection("AIUsage").add({
    sub_account_id: run.automation.sub_account_id, agent_id: null, automation_id: run.automation.id, model: response.model || ai.MODEL,
    input_tokens: Number(usage.input_tokens) || 0, output_tokens: Number(usage.output_tokens) || 0,
    cache_read_input_tokens: Number(usage.cache_read_input_tokens) || 0, kind: "workflow", created_at: new Date().toISOString(),
  }).catch((err) => console.warn("[automation] AI usage not logged:", err?.message));
  await Promise.resolve(ai.deps.recordAiMessage?.(subId, meterRef)).catch((err) => console.warn("[automation] AI usage not metered:", err?.message));
  run.aiOutput = text;
  let saved = "";
  if (p.target) {
    await contactActions.writeContactField(run, H, p.target, text);
    saved = ` and saved it to ${contactActions.fieldLabel(p.target)}`;
  }
  return `AI wrote ${text.length} characters${saved}: "${text.length > 120 ? `${text.slice(0, 117)}...` : text}"`;
}

async function previewAi(cfg, run, H) {
  const p = await promptOf(cfg, run, H);
  if (p.error) return { outcome: "would_fail", detail: p.error };
  run.aiOutput = "[text the AI would write]";
  if (p.target) contactActions.setLocal(run.contact, p.target, run.aiOutput);
  return { outcome: "would_run", detail: `Would ask the AI (not called in a dry run): "${p.prompt.length > 160 ? `${p.prompt.slice(0, 157)}...` : p.prompt}"`, preview: { prompt: p.prompt } };
}

module.exports = { deps, runAi, previewAi, retryableAiError, LENGTHS };
