/**
 * Minimal Razorpay REST client on Node's built-in fetch (no SDK dependency).
 *
 *   const client = createRazorpayClient({ keyId, keySecret });
 *   await client.post("/orders", { amount: 100, currency: "INR" });
 *   await client.get(`/payments/${id}`, { account: "acc_..." });      // Partner Auth: X-Razorpay-Account
 *
 * - Basic auth with key_id:key_secret on every call; the secret never appears in errors or logs.
 * - Every call has a timeout (AbortController).
 * - Only GET (idempotent) calls are retried, on network errors, timeouts, 429 and 5xx, with jittered backoff.
 *   POST / DELETE are never retried here: the engine re-drives a money call with the same idempotency key instead.
 * - Errors become ProviderError with the Razorpay error code / reason / description and `retryable`.
 */
const { ProviderError } = require("./providerTypes.cjs");

const DEFAULT_BASE_URL = "https://api.razorpay.com/v1";

/** Maps an HTTP status + Razorpay error body to a ProviderError. */
function toProviderError(status, body) {
  const e = (body && body.error) || {};
  const description = String(e.description || "").slice(0, 300) || `Razorpay request failed (HTTP ${status}).`;
  const base = { providerCode: e.code || null, reason: e.reason || null, status };
  if (status === 401 || status === 403) {
    // The platform's configuration, never the customer's payment: providerCode "provider_auth" so the engine keeps
    // the attempt pending and alerts instead of putting anyone into dunning.
    return new ProviderError("Razorpay rejected the server's API keys. Check RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.", { ...base, code: "failed-precondition", providerCode: "provider_auth", reason: e.code || "AUTHENTICATION_ERROR" });
  }
  if (status === 404) return new ProviderError(description, { ...base, code: "not-found" });
  if (status === 409) return new ProviderError(description, { ...base, code: "aborted", retryable: false });
  if (status === 429) return new ProviderError("Razorpay is rate limiting requests. Try again in a moment.", { ...base, code: "unavailable", retryable: true });
  if (status >= 500) return new ProviderError("Razorpay is temporarily unavailable. Try again in a moment.", { ...base, code: "unavailable", retryable: true });
  return new ProviderError(description, { ...base, code: "failed-precondition" });
}

function createRazorpayClient({
  keyId,
  keySecret,
  fetchImpl = globalThis.fetch,
  baseUrl = DEFAULT_BASE_URL,
  timeoutMs = 15000,
  getRetries = 2,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  if (!keyId || !keySecret) throw new ProviderError("Razorpay is not configured (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET missing).", { providerCode: "provider_unavailable" });
  if (typeof fetchImpl !== "function") throw new Error("No fetch implementation available (Node 18+ required).");
  const auth = `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`;

  async function once(method, path, { body, query, account, headers = {} }) {
    const url = new URL(baseUrl.replace(/\/$/, "") + path);
    for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    const h = { Authorization: auth, Accept: "application/json", ...headers };
    if (body !== undefined) h["Content-Type"] = "application/json";
    if (account) h["X-Razorpay-Account"] = String(account);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res;
    try {
      res = await fetchImpl(url.toString(), { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), signal: ctrl.signal });
    } catch (err) {
      const timedOut = err && (err.name === "AbortError" || ctrl.signal.aborted);
      throw new ProviderError(timedOut ? "Razorpay did not answer in time." : "Could not reach Razorpay.", { code: "unavailable", providerCode: timedOut ? "timeout" : "network_error", retryable: true });
    } finally {
      clearTimeout(timer);
    }
    let parsed = null;
    const text = typeof res.text === "function" ? await res.text() : "";
    if (text) {
      try { parsed = JSON.parse(text); } catch { parsed = null; }
    }
    if (!res.ok) throw toProviderError(res.status, parsed);
    return parsed;
  }

  async function request(method, path, opts = {}) {
    const retries = method === "GET" ? getRetries : 0;
    for (let attempt = 0; ; attempt++) {
      try {
        return await once(method, path, opts);
      } catch (err) {
        if (!(err instanceof ProviderError) || !err.retryable || attempt >= retries) throw err;
        await sleep(Math.round(200 * 2 ** attempt * (0.5 + Math.random())));
      }
    }
  }

  return {
    request,
    get: (path, opts = {}) => request("GET", path, opts),
    post: (path, body, opts = {}) => request("POST", path, { ...opts, body: body || {} }),
    delete: (path, opts = {}) => request("DELETE", path, opts),
  };
}

module.exports = { createRazorpayClient, toProviderError, DEFAULT_BASE_URL };
