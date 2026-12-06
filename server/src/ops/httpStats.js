/**
 * API traffic counters (ops_http_daily, migration 999zzr): responses per UTC day and status class, slow ones (>= 1 s)
 * and total time. Counted in memory by an onResponse hook and added to the table once a minute (one statement), so the
 * request path never waits on it. Health probes (/healthz, /metrics, system-health) are not counted.
 *
 *   createHttpStats({ pool, flushMs, log, now }) -> { record(status, ms, url), flush(), stop(), pending() }
 *   registerHttpStats(app, stats)        onResponse hook + flush on close
 *   trafficSummary(pool, { now, days })  -> { days, requests, serverErrors, clientErrors, slow, errorRate, avgMs }
 *   pruneHttpDaily(pool, { days })       rows older than 400 days
 */
export const SLOW_MS = 1000;
const SKIP = /^\/(?:healthz|metrics)(?:[/?]|$)|^\/v1\/public\/system-health/;

export function createHttpStats({ pool, flushMs = 60_000, log = () => {}, now = () => Date.now() } = {}) {
  let buf = new Map(); // "day|class" -> { requests, slow, ms }
  const record = (status, ms, url = "") => {
    if (SKIP.test(String(url))) return;
    const cls = Math.min(5, Math.max(1, Math.floor(Number(status) / 100) || 5));
    const key = `${new Date(now()).toISOString().slice(0, 10)}|${cls}`;
    const e = buf.get(key) || { requests: 0, slow: 0, ms: 0 };
    e.requests += 1;
    if (ms >= SLOW_MS) e.slow += 1;
    e.ms += Number(ms) || 0;
    buf.set(key, e);
  };
  const flush = async () => {
    if (!buf.size) return 0;
    const rows = [...buf.entries()];
    buf = new Map();
    try {
      await pool.query(
        `INSERT INTO ops_http_daily (day, status_class, requests, slow, total_ms)
         SELECT * FROM unnest($1::date[], $2::smallint[], $3::bigint[], $4::bigint[], $5::float8[])
         ON CONFLICT (day, status_class) DO UPDATE SET requests = ops_http_daily.requests + EXCLUDED.requests,
           slow = ops_http_daily.slow + EXCLUDED.slow, total_ms = ops_http_daily.total_ms + EXCLUDED.total_ms`,
        [rows.map(([k]) => k.split("|")[0]), rows.map(([k]) => Number(k.split("|")[1])), rows.map(([, v]) => v.requests),
          rows.map(([, v]) => v.slow), rows.map(([, v]) => v.ms)]);
      return rows.length;
    } catch (err) {
      log(`[httpStats] flush failed: ${err.message}`);
      return 0;
    }
  };
  const timer = flushMs ? setInterval(flush, flushMs) : null;
  timer?.unref?.();
  return { record, flush, stop: () => timer && clearInterval(timer), pending: () => buf.size };
}

export function registerHttpStats(app, stats) {
  app.addHook("onResponse", (req, reply, done) => {
    stats.record(reply.statusCode, reply.elapsedTime, req.url);
    done();
  });
  app.addHook("onClose", async () => { stats.stop(); await stats.flush(); });
}

/** The last `days` days, today included. */
export async function trafficSummary(pool, { now = Date.now(), days = 7 } = {}) {
  const since = new Date(now - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  const { rows } = await pool.query(
    "SELECT status_class, sum(requests)::bigint AS n, sum(slow)::bigint AS slow, sum(total_ms) AS ms FROM ops_http_daily WHERE day >= $1 GROUP BY 1", [since]);
  const by = Object.fromEntries(rows.map((r) => [r.status_class, r]));
  const requests = rows.reduce((a, r) => a + Number(r.n), 0);
  const serverErrors = Number(by[5]?.n || 0);
  return {
    days, since, requests, serverErrors,
    clientErrors: Number(by[4]?.n || 0),
    slow: rows.reduce((a, r) => a + Number(r.slow), 0),
    errorRate: requests ? serverErrors / requests : 0,
    avgMs: requests ? rows.reduce((a, r) => a + Number(r.ms), 0) / requests : 0,
  };
}

export async function pruneHttpDaily(pool, { days = 400 } = {}) {
  const { rowCount } = await pool.query("DELETE FROM ops_http_daily WHERE day < current_date - $1::int", [days]);
  return rowCount;
}
