/**
 * Fixed windows in PostgreSQL (functions/src/lib/rateLimit.js on Firestore RateLimits): every call counts,
 * refused ones too; the call is refused when the count passes `limit`. Fails open (a limiter error lets the call
 * through), like the Firebase version. Old windows are pruned now and then by the callers themselves.
 *   hit(db, bucket, key, limit, { windowMs }) -> { ok, count, retryAfter }   one-minute windows unless windowMs is given
 *   failures(db, bucket, key, { windowMs })   -> count so far in this window, without adding one (lockouts: refuse
 *                                                once a key has failed too often, count only the failures with hit)
 * Windows longer than a minute (up to a day) are stored under "<bucket>@<seconds>s" and kept two days.
 */
import { createHash } from "node:crypto";

export const MINUTE = 60000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

const windowStart = (now, windowMs) => new Date(Math.floor(now / windowMs) * windowMs);
const bucketName = (bucket, windowMs) => (windowMs === MINUTE ? bucket : `${bucket}@${Math.round(windowMs / 1000)}s`);
const clampWindow = (windowMs) => Math.min(Math.max(MINUTE, Number(windowMs) || MINUTE), DAY);

export async function hit(db, bucket, key, limit, { now = Date.now(), windowMs = MINUTE } = {}) {
  const ms = clampWindow(windowMs);
  const start = windowStart(now, ms);
  try {
    const { rows } = await db.query(
      `INSERT INTO rate_limits (bucket, key, window_start, count) VALUES ($1, $2, $3, 1)
       ON CONFLICT (bucket, key, window_start) DO UPDATE SET count = rate_limits.count + 1 RETURNING count`,
      [bucketName(bucket, ms), String(key).slice(0, 200), start],
    );
    if (Math.random() < 0.01) {
      db.query(`DELETE FROM rate_limits WHERE window_start < now() - interval '2 days'
                 OR (window_start < now() - interval '10 minutes' AND position('@' in bucket) = 0)`).catch(() => {});
    }
    const count = rows[0].count;
    return { ok: count <= limit, count, retryAfter: Math.max(1, Math.ceil((start.getTime() + ms - now) / 1000)) };
  } catch {
    return { ok: true, count: 0, retryAfter: 0 };
  }
}

export async function failures(db, bucket, key, { now = Date.now(), windowMs = MINUTE } = {}) {
  const ms = clampWindow(windowMs);
  try {
    const { rows } = await db.query("SELECT count FROM rate_limits WHERE bucket = $1 AND key = $2 AND window_start = $3",
      [bucketName(bucket, ms), String(key).slice(0, 200), windowStart(now, ms)]);
    return rows[0]?.count || 0;
  } catch {
    return 0;
  }
}

/** Caddy's X-Real-IP ({remote_host}, not spoofable through Caddy), else the first X-Forwarded-For entry, else the socket. */
export { realIp as clientIp } from "./httpSecurity.js";

/** sha256(salt|ip), 32 hex chars (functions/src/sites/api.js ipHash). SITES_IP_SALT keeps hashes comparable with Firebase. */
export const ipHash = (ip, salt = process.env.SITES_IP_SALT || "nirantar-sites") => createHash("sha256").update(`${salt}|${ip}`).digest("hex").slice(0, 32);
