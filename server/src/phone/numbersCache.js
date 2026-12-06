/**
 * Short-lived cache of GET /accounts/:a/phone/numbers (provisioning.liveNumbers).
 *
 * Why: the dialer, Conversations and the contact page load the sub-account's numbers on every page view. One live
 * answer is several sequential Twilio REST calls from Mumbai to the US (numbers, Messaging Services, each number's
 * webhook check, the TwiML App) plus a database write: 1.5-5.5 s per page on production (Caddy log 2026-12-05/06,
 * p50 1,414 ms, p95 3,145 ms, max 5,540 ms; every other route has p95 under 1 s). The hourly phone health check
 * (src/phone/health.js) already repairs webhooks, so re-checking Twilio on every page view adds nothing.
 *
 *   createNumbersCache({ ttlMs, now }) -> { get(accountId, version, load), clear(accountId), size() }
 *
 * - An entry is reused for ttlMs (default 60 s, PHONE_NUMBERS_CACHE_MS; 0 turns the cache off).
 * - `version` is a string of everything in the credentials row that changes the answer (updated_at, assigned and
 *   default numbers, TwiML App): a different version is a miss, so an assign / default / buy / release / new
 *   credentials is visible at once. The routes also clear() the sub-account on every write.
 * - Concurrent misses for one sub-account share one load (one set of Twilio calls); a failed load is not cached.
 */
export function createNumbersCache({ ttlMs = 60_000, now = () => Date.now(), max = 5_000 } = {}) {
  const entries = new Map(); // accountId -> { version, at, value?, promise? }

  async function get(accountId, version, load) {
    if (!(ttlMs > 0)) return load();
    const hit = entries.get(accountId);
    if (hit && hit.version === version) {
      if (hit.promise) return hit.promise;
      if (now() - hit.at < ttlMs) return hit.value;
    }
    const entry = { version, at: now(), promise: null, value: undefined };
    entry.promise = (async () => {
      try {
        const value = await load();
        entry.value = value;
        entry.at = now();
        return value;
      } catch (err) {
        if (entries.get(accountId) === entry) entries.delete(accountId);
        throw err;
      } finally {
        entry.promise = null;
      }
    })();
    entries.set(accountId, entry);
    if (entries.size > max) entries.delete(entries.keys().next().value); // oldest first (Map keeps insertion order)
    return entry.promise;
  }

  return {
    get,
    clear: (accountId) => { entries.delete(accountId); },
    size: () => entries.size,
  };
}

/** The part of a credentials object (conversations/repo.credFromRow) that changes the numbers answer. */
export function credVersion(cred) {
  if (!cred) return "none";
  return JSON.stringify([cred.sub_account_id || null, cred.updated_at || null, cred.assigned_numbers || [], cred.default_number || null, cred.twiml_app_sid || null, cred.account_sid || null]);
}
