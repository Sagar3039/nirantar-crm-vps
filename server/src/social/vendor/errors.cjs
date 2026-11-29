/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/social/errors.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Publishing / connection failures in plain words. Every network adapter throws SocialError; the engine reads:
 *   retryable  try again later with backoff (rate limits, timeouts, the network's own 5xx)
 *   reconnect  the account's sign-in is no longer valid: mark it "needs reconnect", don't retry
 *   code       a short machine code for tests / logs (never shown alone)
 */
class SocialError extends Error {
  constructor(message, { retryable = false, reconnect = false, code = null, status = 0 } = {}) {
    super(message);
    this.name = "SocialError";
    this.retryable = Boolean(retryable);
    this.reconnect = Boolean(reconnect);
    this.code = code;
    this.status = status;
  }
}

const clip = (s, n = 240) => {
  const t = String(s || "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/**
 * Generic HTTP status mapping, used when a network gives no more specific error. `detail` is the network's own
 * message (shown after ours, shortened).
 */
function fromStatus(label, status, detail = "", code = null) {
  const tail = detail ? ` (${label} said: ${clip(detail, 200)})` : "";
  if (status === 401) return new SocialError(`${label} sign-in expired or was revoked. Reconnect the account.${tail}`, { reconnect: true, code: code || "unauthorized", status });
  if (status === 403) return new SocialError(`${label} refused: the account didn't allow this app to publish, or lacks permission on this page.${tail}`, { code: code || "forbidden", status });
  if (status === 404) return new SocialError(`${label} couldn't find the account or page any more.${tail}`, { code: code || "not_found", status });
  if (status === 408 || status === 425 || status === 429) return new SocialError(`${label} is limiting how fast posts can go out. It will be retried automatically.${tail}`, { retryable: true, code: code || "rate_limited", status });
  if (status >= 500) return new SocialError(`${label} had a temporary problem. It will be retried automatically.${tail}`, { retryable: true, code: code || "server_error", status });
  if (status === 413) return new SocialError(`The media file is too large for ${label}.${tail}`, { code: code || "too_large", status });
  return new SocialError(`${label} rejected the post${detail ? `: ${clip(detail, 200)}` : "."}`, { code: code || `http_${status}`, status });
}

/** A transport failure (timeout, DNS, connection reset) is always worth a retry. */
function fromTransport(label, err) {
  if (err instanceof SocialError) return err;
  if (err?.timeout) return new SocialError(`${label} took too long to respond. It will be retried automatically.`, { retryable: true, code: "timeout" });
  if (err?.network) return new SocialError(`${label} couldn't be reached. It will be retried automatically.`, { retryable: true, code: "network" });
  if (err?.status === 413) return new SocialError(err.message || `The media file is too large for ${label}.`, { code: "too_large", status: 413 });
  if (err?.status) return new SocialError(err.message || `${label} request failed.`, { retryable: err.status >= 500, code: `http_${err.status}`, status: err.status });
  return new SocialError(clip(err?.message || `${label} request failed.`), { code: "unknown" });
}

module.exports = { SocialError, fromStatus, fromTransport, clip };
