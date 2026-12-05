/**
 * Database safety settings of every PostgreSQL connection the API, the worker and the ops scripts open (master plan
 * task 1.6, docs/vps/DB_SAFETY.md). Sent as connection start-up parameters, so they hold whatever the role has; the
 * runtime role nirantar_api also carries role defaults (deploy/vps/postgres/roles.sh) for anything else that connects.
 *
 *   API      statement_timeout 30 s   idle_in_transaction_session_timeout 60 s    a request never waits longer
 *   worker   statement_timeout 60 s   idle_in_transaction_session_timeout 5 min   job chunks are batched (imports 250
 *            rows, exports 1,000, bulk sends 10) and each statement is short; a chunk's transaction may wait on DNS /
 *            provider calls (e-mail verification: 50 MX lookups), hence the longer idle allowance
 *   scripts  statement_timeout 2 min  idle_in_transaction_session_timeout 5 min   backfills / data fixes run in
 *            batches of a few thousand rows (lastActivityBackfill, contactDataFix)
 *
 * DB_STATEMENT_TIMEOUT_MS / DB_IDLE_TX_TIMEOUT_MS override the numbers of the process they are set for (0 = off).
 */
export const TIMEOUTS = Object.freeze({
  api: { statement_timeout: 30_000, idle_in_transaction_session_timeout: 60_000 },
  worker: { statement_timeout: 60_000, idle_in_transaction_session_timeout: 300_000 },
  script: { statement_timeout: 120_000, idle_in_transaction_session_timeout: 300_000 },
});

const num = (v) => (v === undefined || v === null || v === "" || !Number.isFinite(Number(v)) ? undefined : Math.max(0, Math.floor(Number(v))));

/** pg.Pool / pg.Client options for `kind` ("api" | "worker" | "script"). */
export function poolOptions(kind, { connectionString, max, env = process.env, applicationName } = {}) {
  const t = TIMEOUTS[kind];
  if (!t) throw new Error(`unknown connection kind ${kind}`);
  return {
    connectionString,
    ...(max ? { max } : {}),
    statement_timeout: num(env.DB_STATEMENT_TIMEOUT_MS) ?? t.statement_timeout,
    idle_in_transaction_session_timeout: num(env.DB_IDLE_TX_TIMEOUT_MS) ?? t.idle_in_transaction_session_timeout,
    application_name: applicationName || `nirantar-${kind}`,
  };
}
