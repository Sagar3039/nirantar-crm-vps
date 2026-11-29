/**
 * Fixed one-minute windows in PostgreSQL (functions/src/lib/rateLimit.js on Firestore RateLimits): every call counts,
 * refused ones too; the call is refused when the count passes `limit`. Fails open (a limiter error lets the call
 * through), like the Firebase version. Old windows are pruned now and then by the callers themselves.
 *   hit(db, bucket, key, limit) -> { ok, count, retryAfter }
 */
import { createHash } from "node:crypto";

export async function hit(db, bucket, key, limit, { now = Date.now() } = {}) {
  const start = new Date(Math.floor(now / 60000) * 60000);
  try {
    const { rows } = await db.query(
      `INSERT INTO rate_limits (bucket, key, window_start, count) VALUES ($1, $2, $3, 1)
       ON CONFLICT (bucket, key, window_start) DO UPDATE SET count = rate_limits.count + 1 RETURNING count`,
      [bucket, String(key).slice(0, 200), start],
    );
    if (Math.random() < 0.01) db.query("DELETE FROM rate_limits WHERE window_start < now() - interval '10 minutes'").catch(() => {});
    const count = rows[0].count;
    return { ok: count <= limit, count, retryAfter: Math.max(1, Math.ceil((start.getTime() + 60000 - now) / 1000)) };
  } catch {
    return { ok: true, count: 0, retryAfter: 0 };
  }
}

/** First X-Forwarded-For entry (Caddy sets it), else the socket address. */
export function clientIp(req) {
  const xf = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return xf || req.ip || req.socket?.remoteAddress || "unknown";
}

/** sha256(salt|ip), 32 hex chars (functions/src/sites/api.js ipHash). SITES_IP_SALT keeps hashes comparable with Firebase. */
export const ipHash = (ip, salt = process.env.SITES_IP_SALT || "nirantar-sites") => createHash("sha256").update(`${salt}|${ip}`).digest("hex").slice(0, 32);
