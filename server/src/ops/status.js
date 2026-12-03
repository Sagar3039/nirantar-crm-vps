/**
 * Operations: queue / lag numbers, worker heartbeat and the runtime backend switch.
 *   queueStatus(pool)            -> numbers for GET /v1/admin/status and deploy/vps/health.sh (same SQL)
 *   beat(pool, name, info)       worker heartbeat (worker.js, every 30 s)
 *   createBackendConfig(pool)    cached read of backend_config (5 s): which sub-accounts the web app serves from
 *                                PostgreSQL and which are frozen for a cutover (docs/vps/CUTOVER.md)
 */
import os from "node:os";

const n = (v) => Number(v || 0);

export async function queueStatus(pool) {
  const q = async (sql) => (await pool.query(sql)).rows[0] || {};
  const [outbox, jobs, runs, email, scheduled, notices, heartbeats, db, offVps] = await Promise.all([
    q(`SELECT (SELECT count(*) FROM outbox WHERE processed_at IS NULL)::int AS pending,
              (SELECT count(*) FROM outbox WHERE last_error IS NOT NULL AND processed_at IS NOT NULL AND created_at > now() - interval '1 day')::int AS dead_24h,
              coalesce((SELECT extract(epoch FROM now() - min(created_at)) FROM outbox WHERE processed_at IS NULL), 0)::float AS oldest_s`),
    q(`SELECT count(*) FILTER (WHERE status IN ('queued', 'scheduled') AND run_after <= now())::int AS due,
              count(*) FILTER (WHERE status = 'in_progress')::int AS running,
              coalesce(extract(epoch FROM now() - min(run_after) FILTER (WHERE status IN ('queued', 'scheduled') AND run_after <= now())), 0)::float AS oldest_due_s
         FROM jobs WHERE status IN ('queued', 'scheduled', 'in_progress')`),
    q(`SELECT count(*) FILTER (WHERE status = 'waiting' AND resume_at <= now())::int AS due,
              count(*) FILTER (WHERE status = 'running')::int AS running,
              coalesce(extract(epoch FROM now() - min(resume_at) FILTER (WHERE status = 'waiting' AND resume_at <= now())), 0)::float AS oldest_due_s
         FROM automation_runs WHERE status IN ('waiting', 'running')`),
    q(`SELECT count(*) FILTER (WHERE status = 'pending' AND send_after <= now())::int AS due,
              count(*) FILTER (WHERE status = 'sending')::int AS sending,
              coalesce(extract(epoch FROM now() - min(send_after) FILTER (WHERE status = 'pending' AND send_after <= now())), 0)::float AS oldest_due_s
         FROM campaign_recipients WHERE status IN ('pending', 'sending')`),
    q(`SELECT count(*) FILTER (WHERE send_at <= now() - interval '2 minutes')::int AS late,
              coalesce(extract(epoch FROM now() - min(send_at)), 0)::float AS oldest_due_s
         FROM scheduled_messages WHERE status = 'scheduled' AND send_at <= now()`),
    q(`SELECT count(*)::int AS pending, coalesce(extract(epoch FROM now() - min(created_at)), 0)::float AS oldest_s FROM billing_notices WHERE status = 'pending'`),
    pool.query(`SELECT name, host, pid, started_at, beat_at, extract(epoch FROM now() - beat_at)::float AS age_s, info FROM worker_heartbeats ORDER BY name`).then((r) => r.rows),
    q(`SELECT pg_database_size(current_database())::bigint AS bytes, current_database() AS name,
              (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database())::int AS connections,
              (SELECT coalesce(max(extract(epoch FROM now() - query_start)), 0) FROM pg_stat_activity
                WHERE datname = current_database() AND state = 'active' AND query NOT ILIKE '%pg_stat_activity%')::float AS longest_query_s`),
    // sub-accounts the off-VPS sweep found outside pg_accounts (src/admin/subAccountBackend.js); legacy = older than
    // the switch to "born on the VPS", left on Firebase on purpose
    pool.query(`SELECT sub_account_id AS id, name, reason, coalesce((detail->>'legacy')::boolean, false) AS legacy
                  FROM sub_account_backend_alerts WHERE resolved_at IS NULL ORDER BY first_seen_at LIMIT 50`).then((r) => r.rows).catch(() => []),
  ]);
  return {
    outbox: { pending: n(outbox.pending), dead24h: n(outbox.dead_24h), oldestPendingS: Math.round(n(outbox.oldest_s)) },
    jobs: { due: n(jobs.due), running: n(jobs.running), oldestDueS: Math.round(n(jobs.oldest_due_s)) },
    workflowRuns: { due: n(runs.due), running: n(runs.running), oldestDueS: Math.round(n(runs.oldest_due_s)) },
    email: { due: n(email.due), sending: n(email.sending), oldestDueS: Math.round(n(email.oldest_due_s)) },
    scheduledMessages: { late: n(scheduled.late), oldestDueS: Math.round(n(scheduled.oldest_due_s)) },
    billingNotices: { pending: n(notices.pending), oldestS: Math.round(n(notices.oldest_s)) },
    workers: heartbeats.map((h) => ({ name: h.name, host: h.host, pid: h.pid, startedAt: h.started_at, beatAt: h.beat_at, ageS: Math.round(n(h.age_s)), info: h.info })),
    database: { name: db.name, bytes: n(db.bytes), connections: n(db.connections), longestQueryS: Math.round(n(db.longest_query_s)) },
    offVps: offVps.filter((a) => !a.legacy).map((a) => ({ id: a.id, name: a.name, reason: a.reason })),
    offVpsLegacy: offVps.filter((a) => a.legacy).length,
  };
}

/** Thresholds shared with deploy/vps/health.sh (documented in docs/vps/CUTOVER.md "Monitoring"). */
export const LIMITS = { outboxOldestS: 300, jobsOldestDueS: 900, workflowOldestDueS: 300, emailOldestDueS: 1800, workerHeartbeatS: 120 };

/** ["outbox lag 412 s", ...] for the numbers above the limits (empty = healthy). */
export function problems(s, limits = LIMITS) {
  const out = [];
  if (s.outbox.oldestPendingS > limits.outboxOldestS) out.push(`outbox lag ${s.outbox.oldestPendingS} s (${s.outbox.pending} pending)`);
  if (s.jobs.oldestDueS > limits.jobsOldestDueS) out.push(`jobs waiting ${s.jobs.oldestDueS} s (${s.jobs.due} due)`);
  if (s.workflowRuns.oldestDueS > limits.workflowOldestDueS) out.push(`workflow runs late ${s.workflowRuns.oldestDueS} s (${s.workflowRuns.due} due)`);
  if (s.email.oldestDueS > limits.emailOldestDueS) out.push(`email queue late ${s.email.oldestDueS} s (${s.email.due} due)`);
  if (s.scheduledMessages.late > 0) out.push(`${s.scheduledMessages.late} scheduled message(s) late`);
  if (s.offVps?.length) out.push(`${s.offVps.length} sub-account(s) not on the VPS: ${s.offVps.map((a) => a.name ? `${a.name} (${a.id})` : a.id).join(", ")}`);
  const worker = s.workers.find((w) => w.name === "worker");
  if (!worker) out.push("no worker heartbeat");
  else if (worker.ageS > limits.workerHeartbeatS) out.push(`worker heartbeat ${worker.ageS} s old`);
  return out;
}

export async function beat(pool, name, info = {}, { startedAt = null } = {}) {
  await pool.query(
    `INSERT INTO worker_heartbeats (name, host, pid, started_at, beat_at, info) VALUES ($1, $2, $3, $4, now(), $5)
     ON CONFLICT (name) DO UPDATE SET host = EXCLUDED.host, pid = EXCLUDED.pid, started_at = EXCLUDED.started_at, beat_at = now(), info = EXCLUDED.info`,
    [name, os.hostname(), process.pid, startedAt, info],
  );
}

/** Heartbeat every `everyMs` (first one at once). -> stop() */
export function startHeartbeat(pool, name, { everyMs = 30000, info = () => ({}), log = () => {} } = {}) {
  const startedAt = new Date();
  const tick = () => beat(pool, name, { rssMb: Math.round(process.memoryUsage().rss / 1e6), ...info() }, { startedAt }).catch((e) => log(`heartbeat failed: ${e.message}`));
  tick();
  const t = setInterval(tick, everyMs);
  t.unref?.();
  return () => clearInterval(t);
}

const cleanList = (a) => [...new Set((Array.isArray(a) ? a : []).map((s) => String(s).trim()).filter((s) => s === "*" || /^[A-Za-z0-9_-]{1,128}$/.test(s)))];

/** The runtime backend switch. get() -> { pgAccounts, frozenAccounts, platformBilling, bornAccounts, defaultBackend, updatedAt } (cached ttlMs). */
export function createBackendConfig(pool, { ttlMs = 5000, now = () => Date.now() } = {}) {
  let cache = null;
  let at = 0;
  const read = async () => {
    const { rows } = await pool.query("SELECT * FROM backend_config WHERE id = 'default'");
    const r = rows[0] || {};
    return {
      pgAccounts: cleanList(r.pg_accounts), frozenAccounts: cleanList(r.frozen_accounts), platformBilling: r.platform_billing === true,
      // created on the VPS (never on Firestore): an open page need not reload when one of them appears in pgAccounts
      bornAccounts: cleanList(r.born_accounts), defaultBackend: r.default_backend === "firestore" ? "firestore" : "postgres",
      defaultBackendSince: r.default_backend_since ? new Date(r.default_backend_since).toISOString() : null,
      updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : null,
    };
  };
  return {
    async get() {
      if (!cache || now() - at > ttlMs) {
        try {
          cache = await read();
          at = now();
        } catch (e) {
          if (!cache) throw e;
        }
      }
      return cache;
    },
    async isFrozen(accountId) {
      return (await this.get()).frozenAccounts.includes(String(accountId));
    },
    clear() { cache = null; },
  };
}
