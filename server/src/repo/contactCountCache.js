/**
 * 30 s cache of exact contact totals for the list views (perf agent, 2026-12-06).
 *
 * Why: the Contacts page asks for the exact total on the first page and on every filter change. On a FranNest-size
 * sub-account (166k contacts) that is a parallel count of 30-75 ms of database CPU per request (cold: up to 3.7 s);
 * the staging load test topped out at about 67 totals/s (docs/vps/LOAD_TEST.md). Many users of one big account
 * opening Contacts at once all paid for the same number.
 *
 *   createContactCountCache({ ttlMs, max, now }) -> { count(db, accountId, filters, { onlyAssignedUid }), size() }
 *
 * - Key: sub-account + the filters (without the per-request filterCtx.now; with its time zone and custom field types)
 *   + the "only assigned data" user.
 * - Version: the sub-account's newest outbox event id (index outbox_account, one row). Every contact insert / update /
 *   delete writes an outbox event in the same transaction (trigger contacts_outbox), so a write in the sub-account is a
 *   miss at once, from any process (API, worker, imports). Writes that suppress events on purpose (lead score, last
 *   activity backfill, data fixes) show within ttlMs.
 * - Entries live ttlMs (default 30 s, CONTACT_COUNT_CACHE_MS; 0 turns the cache off). Concurrent misses share one
 *   count; a failed count is not cached.
 */
import { createHash } from "node:crypto";
import { countContacts } from "./contacts.js";

export function createVersionedCache({ ttlMs, now = () => Date.now(), max = 5_000 }) {
  const entries = new Map(); // key -> { version, at, value, promise }
  async function get(key, version, load) {
    if (!(ttlMs > 0)) return load();
    const hit = entries.get(key);
    if (hit && hit.version === version) {
      if (hit.promise) return hit.promise;
      if (now() - hit.at < ttlMs) return hit.value;
    }
    const entry = { version, at: now(), value: undefined, promise: null };
    entry.promise = (async () => {
      try {
        entry.value = await load();
        entry.at = now();
        return entry.value;
      } catch (err) {
        if (entries.get(key) === entry) entries.delete(key);
        throw err;
      } finally {
        entry.promise = null;
      }
    })();
    entries.delete(key); // re-insert: Map order = age, the oldest is evicted first
    entries.set(key, entry);
    if (entries.size > max) entries.delete(entries.keys().next().value);
    return entry.promise;
  }
  return { get, size: () => entries.size };
}

/** The cache key of a count: everything that changes the answer except the clock (ttlMs bounds "today" filters). */
export function countKey(accountId, filters = {}, onlyAssignedUid = null) {
  const { filterCtx, ...rest } = filters || {};
  const ctx = filterCtx ? { tz: filterCtx.tz || null, customFields: filterCtx.customFields || null } : null;
  const json = JSON.stringify([rest, ctx, onlyAssignedUid || null]);
  return `${accountId}\n${createHash("sha1").update(json).digest("base64")}`;
}

export async function accountVersion(db, accountId) {
  const { rows } = await db.query("SELECT coalesce(max(id), 0)::text AS v FROM outbox WHERE sub_account_id = $1", [accountId]);
  return rows[0].v;
}

export function createContactCountCache({ ttlMs = Number(process.env.CONTACT_COUNT_CACHE_MS ?? 30_000), max = 5_000, now } = {}) {
  const cache = createVersionedCache({ ttlMs, max, now });
  return {
    async count(db, accountId, filters = {}, { onlyAssignedUid = null } = {}) {
      const load = () => countContacts(db, accountId, filters, { onlyAssignedUid });
      if (!(ttlMs > 0)) return load();
      return cache.get(countKey(accountId, filters, onlyAssignedUid), await accountVersion(db, accountId), load);
    },
    size: () => cache.size(),
  };
}
