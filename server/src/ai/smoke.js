/**
 * Live smoke test of the AI assist request shape against the real Anthropic API (docs/vps/AI_ASSIST.md "Check it live").
 * Run inside the API container (it has ANTHROPIC_API_KEY): `docker compose exec api node src/ai/smoke.js`
 * One made-up sentence (no customer data), rewrite at effort low, sent twice: once with finalMessage(), once streamed.
 * Prints the model, stop_reason, token usage (cache_creation / cache_read) and the rewritten sentence. Never prints the key.
 * Cost: well under $0.02.
 */
import { createAnthropicClient, aiModel, answerText, usageOf, servedByFallback } from "./client.js";
import { buildRequest, cleanOptions } from "../aiAssist/prompts.js";

const key = String(process.env.ANTHROPIC_API_KEY || "").trim();
if (!key) {
  console.log("ANTHROPIC_API_KEY is not set in this container.");
  process.exit(1);
}
const client = createAnthropicClient({ apiKey: key });
const o = cleanOptions("rewrite", { text: "hey we got ur msg, will call tmrw abt the demo", tone: "professional", channel: "SMS" });
const params = buildRequest("rewrite", o, { settings: { brand_voice: "Clear and polite." }, account: { name: "Example Test Co" }, context: {}, model: aiModel() });
console.log("request: model", params.model, "| effort", params.output_config.effort, "| fallbacks", params.fallbacks, "| betas", params.betas.join(","), "| max_tokens", params.max_tokens);
const m1 = await client.beta.messages.stream(params).finalMessage();
console.log("call 1: stop_reason", m1.stop_reason, "| served by", m1.model, servedByFallback(m1) ? "(fallback)" : "", "| usage", JSON.stringify(usageOf(m1)));
console.log("call 1 text:", answerText(m1));
let pieces = 0;
const s = client.beta.messages.stream(params);
s.on("text", () => { pieces += 1; });
const m2 = await s.finalMessage();
console.log("call 2 (streamed):", pieces, "text events | stop_reason", m2.stop_reason, "| usage", JSON.stringify(usageOf(m2)));
console.log(usageOf(m2).cache_read_input_tokens > 0 ? "prompt cache: read on call 2 (OK)" : "prompt cache: no read on call 2 (prefix under the minimum, or the cache was not written yet)");
