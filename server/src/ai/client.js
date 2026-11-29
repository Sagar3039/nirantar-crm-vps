/**
 * The one Anthropic client of the API and the worker (docs/vps/AI_ASSIST.md). Every Claude call on the VPS goes through
 * the official SDK (@anthropic-ai/sdk) built here:
 *   - AI assist (src/aiAssist): rewrites, reply suggestions, analysis, insights
 *   - Conversation AI agents + the workflow step ai_generate (src/aiAgents, vendored Firebase code): the vendored code
 *     calls `client.beta.messages.create(params)`, which is the SDK surface itself.
 * The key is read on the server only (ANTHROPIC_API_KEY, else the sealed PlatformSecret, see src/aiAgents) and never
 * logged. Tests pass `fetch` (a fake Messages API) so no request leaves the machine.
 */
import Anthropic from "@anthropic-ai/sdk";

export { Anthropic };

/** Default model; AI_MODEL overrides it (AI assist; the vendored agents code keeps its own constant, same value). */
export const DEFAULT_MODEL = "claude-opus-5-5";
export const aiModel = (env = process.env) => String(env.AI_MODEL || "").trim() || DEFAULT_MODEL;

/** Server-side refusal fallbacks: on a policy decline the API re-runs the request on a fallback model it picks. */
export const FALLBACK_BETA = "server-side-fallback-2026-07-01";
export const FALLBACK_PARAMS = Object.freeze({ betas: [FALLBACK_BETA], fallbacks: "default" });

/**
 * -> an SDK client. `fetch` (tests), `maxRetries` (SDK default 2: 408 / 409 / 429 / 5xx / connection errors, with
 * backoff), `timeout` in ms (SDK default 10 minutes).
 */
export function createAnthropicClient({ apiKey, fetch: fetchImpl, maxRetries, timeout } = {}) {
  if (!apiKey) throw new Error("Anthropic API key missing");
  return new Anthropic({
    apiKey,
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
    ...(maxRetries !== undefined ? { maxRetries } : {}),
    ...(timeout !== undefined ? { timeout } : {}),
  });
}

/**
 * A typed SDK error -> { status, code, message, retryable } for an HTTP answer (never the raw provider message: it can
 * echo request details). Most specific first.
 */
export function describeAiError(err) {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return { status: 503, code: "unavailable", message: "AI is not set up correctly on this server (the API key was refused). Ask the platform admin.", retryable: false };
  }
  if (err instanceof Anthropic.RateLimitError) return { status: 429, code: "resource-exhausted", message: "The AI service is busy. Wait a minute and try again.", retryable: true };
  if (err instanceof Anthropic.BadRequestError) return { status: 400, code: "invalid-argument", message: "The AI could not process this text. Shorten it or try another action.", retryable: false };
  if (err instanceof Anthropic.APIConnectionTimeoutError || err instanceof Anthropic.APIConnectionError) {
    return { status: 503, code: "unavailable", message: "The AI service could not be reached. Try again.", retryable: true };
  }
  if (err instanceof Anthropic.InternalServerError || (err instanceof Anthropic.APIError && Number(err.status) >= 500)) {
    return { status: 503, code: "unavailable", message: "The AI service is having trouble. Try again in a moment.", retryable: true };
  }
  if (err instanceof Anthropic.APIUserAbortError) return { status: 499, code: "cancelled", message: "Stopped.", retryable: false };
  return { status: 503, code: "unavailable", message: "The AI request failed. Try again.", retryable: false };
}

/** Text of the answer: the text blocks after the last `fallback` block (the model that finished the turn). */
export function answerText(message) {
  const blocks = Array.isArray(message?.content) ? message.content : [];
  let start = 0;
  blocks.forEach((b, i) => { if (b?.type === "fallback") start = i + 1; });
  return blocks.slice(start).filter((b) => b?.type === "text").map((b) => b.text).join("").trim();
}

/** Token counts we keep (usage rows, audit, metering meta). */
export function usageOf(message) {
  const u = message?.usage || {};
  return {
    input_tokens: Number(u.input_tokens) || 0,
    output_tokens: Number(u.output_tokens) || 0,
    cache_read_input_tokens: Number(u.cache_read_input_tokens) || 0,
    cache_creation_input_tokens: Number(u.cache_creation_input_tokens) || 0,
  };
}

/** Did a fallback model serve (part of) this turn? */
export const servedByFallback = (message) => (message?.usage?.iterations || []).some((e) => e?.type === "fallback_message") || (message?.content || []).some((b) => b?.type === "fallback");
