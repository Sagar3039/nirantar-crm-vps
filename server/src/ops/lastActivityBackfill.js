/**
 * Recomputes contacts.last_activity_at / last_activity_type from the contact's newest communication (a text, e-mail,
 * WhatsApp, call or other conversation message, either direction: crm_last_activity_kind, migration
 * 999x_last_activity_communication_only.sql), and NULL when there is none. Run once after the rule changed so that
 * imports, notes, tasks, payments and the rest stop showing as "Last activity".
 *
 * Safe at 170k+ contacts per sub-account: one sub-account at a time, contacts in id order, CHUNK (5,000) per
 * transaction. Each chunk saves its cursor in last_activity_backfill with its writes, so a crash or redeploy resumes
 * where it stopped. Idempotent: a second run computes the same values and writes no rows. It writes no outbox events
 * (no audit rows, no workflow "contact updated" triggers, no SSE flood) and does not touch updated_at.
 *
 *   node src/ops/lastActivityBackfill.js                 every sub-account not done under RULE_VERSION
 *   node src/ops/lastActivityBackfill.js --account S1    only these (repeat --account), done or not
 *   node src/ops/lastActivityBackfill.js --force         start again from the first contact
 *   node src/ops/lastActivityBackfill.js --chunk 2000    smaller chunks
 * The worker runs the first form once at start (startLastActivityBackfill; LAST_ACTIVITY_BACKFILL=off skips it).
 */
import pg from "pg";
import { poolOptions } from "../db/poolOptions.js";
import { pathToFileURL } from "node:url";

export const RULE_VERSION = 1;
export const CHUNK = 5000;
const LOCK_KEY = 727_311;

/** Recomputes one chunk of one sub-account's contacts after `cursor` -> { lastId, scanned, changed }. */
export async function backfillChunk(client, accountId, cursor = "", limit = CHUNK) {
  const { rows: [r] } = await client.query(
    `WITH batch AS (
       SELECT id FROM contacts WHERE sub_account_id = $1 AND id > $2 ORDER BY id LIMIT $3
     ), latest AS (
       SELECT b.id, l.created_at, l.kind
         FROM batch b
         LEFT JOIN LATERAL (
           SELECT a.created_at, crm_last_activity_kind(a.type, a.direction, a.status, a.data) AS kind
             FROM activities a
            WHERE a.sub_account_id = $1 AND a.contact_id = b.id
              AND crm_last_activity_kind(a.type, a.direction, a.status, a.data) IS NOT NULL
            ORDER BY a.created_at DESC, a.id DESC
            LIMIT 1
         ) l ON true
     ), upd AS (
       UPDATE contacts c SET last_activity_at = latest.created_at, last_activity_type = latest.kind
         FROM latest
        WHERE c.sub_account_id = $1 AND c.id = latest.id
          AND (c.last_activity_at IS DISTINCT FROM latest.created_at OR c.last_activity_type IS DISTINCT FROM latest.kind)
          -- a message that arrived while this chunk ran (the live handler already moved it forward): keep it
          AND NOT (c.last_activity_at IS NOT NULL AND c.last_activity_at >= now() - interval '1 minute'
                   AND c.last_activity_at > coalesce(latest.created_at, '-infinity'::timestamptz))
       RETURNING c.id
     )
     SELECT (SELECT max(id) FROM batch) AS last_id, (SELECT count(*)::int FROM batch) AS scanned, (SELECT count(*)::int FROM upd) AS changed`,
    [accountId, cursor, limit],
  );
  return { lastId: r.last_id, scanned: r.scanned, changed: r.changed };
}

/** Every sub-account that has contacts (a loose index scan of contacts_account_id: cheap on millions of rows). */
async function accountsWithContacts(pool) {
  const { rows } = await pool.query(
    `WITH RECURSIVE s AS (
       (SELECT sub_account_id FROM contacts ORDER BY sub_account_id LIMIT 1)
       UNION ALL
       SELECT (SELECT c.sub_account_id FROM contacts c WHERE c.sub_account_id > s.sub_account_id ORDER BY c.sub_account_id LIMIT 1)
         FROM s WHERE s.sub_account_id IS NOT NULL
     ) SELECT sub_account_id FROM s WHERE sub_account_id IS NOT NULL`,
  );
  return rows.map((r) => r.sub_account_id);
}

/** Backfills one sub-account to the end (resuming its saved cursor) -> { accountId, scanned, changed, chunks }. */
export async function backfillAccount(pool, accountId, { chunk = CHUNK, force = false, log = () => {} } = {}) {
  if (force) await pool.query("DELETE FROM last_activity_backfill WHERE sub_account_id = $1", [accountId]);
  await pool.query(
    `INSERT INTO last_activity_backfill (sub_account_id, rule_version) VALUES ($1, $2)
     ON CONFLICT (sub_account_id) DO UPDATE SET rule_version = EXCLUDED.rule_version, cursor = '', scanned = 0, changed = 0,
       started_at = now(), updated_at = now(), done_at = NULL
     WHERE last_activity_backfill.rule_version <> EXCLUDED.rule_version`,
    [accountId, RULE_VERSION],
  );
  const total = { accountId, scanned: 0, changed: 0, chunks: 0 };
  for (;;) {
    const client = await pool.connect();
    let step;
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('crm.suppress_outbox', 'on', true)");
      const { rows: [st] } = await client.query("SELECT cursor, done_at FROM last_activity_backfill WHERE sub_account_id = $1 FOR UPDATE", [accountId]);
      if (st.done_at) { await client.query("COMMIT"); break; }
      step = await backfillChunk(client, accountId, st.cursor, chunk);
      await client.query(
        `UPDATE last_activity_backfill SET cursor = coalesce($2, cursor), scanned = scanned + $3, changed = changed + $4, updated_at = now(),
                done_at = CASE WHEN $3 < $5 THEN now() END
          WHERE sub_account_id = $1`,
        [accountId, step.lastId, step.scanned, step.changed, chunk],
      );
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    total.scanned += step.scanned;
    total.changed += step.changed;
    total.chunks += 1;
    if (step.scanned) log(`[last-activity] ${accountId}: ${total.scanned} contacts checked, ${total.changed} changed`);
    if (step.scanned < chunk) break;
  }
  return total;
}

/**
 * Backfills `accounts` (default: every sub-account with contacts not yet done under RULE_VERSION), one at a time,
 * under an advisory lock (a second worker or a manual run at the same time skips: { skipped: true }).
 */
export async function runLastActivityBackfill(pool, { accounts = null, chunk = CHUNK, force = false, log = () => {} } = {}) {
  const lock = await pool.connect();
  try {
    const { rows: [l] } = await lock.query("SELECT pg_try_advisory_lock($1) AS ok", [LOCK_KEY]);
    if (!l.ok) return { skipped: true, accounts: [] };
    try {
      let list = accounts;
      if (!list && force) list = await accountsWithContacts(pool);
      if (!list) {
        const done = new Set((await pool.query("SELECT sub_account_id FROM last_activity_backfill WHERE rule_version = $1 AND done_at IS NOT NULL", [RULE_VERSION])).rows.map((r) => r.sub_account_id));
        list = (await accountsWithContacts(pool)).filter((id) => !done.has(id));
      }
      const out = [];
      for (const id of list) out.push(await backfillAccount(pool, id, { chunk, force, log }));
      return { skipped: false, accounts: out };
    } finally {
      await lock.query("SELECT pg_advisory_unlock($1)", [LOCK_KEY]).catch(() => {});
    }
  } finally {
    lock.release();
  }
}

/** Worker start: runs the backfill once in the background (never blocks start-up, never crashes the worker). */
export function startLastActivityBackfill(pool, { env = process.env, log = () => {} } = {}) {
  if (String(env.LAST_ACTIVITY_BACKFILL || "").toLowerCase() === "off") return Promise.resolve(null);
  return runLastActivityBackfill(pool, { log })
    .then((r) => {
      if (!r.skipped && r.accounts.length) log(`[last-activity] backfill done: ${r.accounts.length} sub-account(s), ${r.accounts.reduce((n, a) => n + a.changed, 0)} contact(s) changed`);
      return r;
    })
    .catch((err) => { log(`[last-activity] backfill stopped (resumes on next start): ${err.message}`); return null; });
}

/** CLI arguments -> options (exported for tests). */
export function parseArgs(argv) {
  const opts = { accounts: null, chunk: CHUNK, force: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--account") (opts.accounts ||= []).push(String(argv[++i] || ""));
    else if (a === "--chunk") opts.chunk = Math.max(1, Math.min(50000, Number(argv[++i]) || CHUNK));
    else if (a === "--force") opts.force = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (opts.accounts && opts.accounts.some((x) => !x)) throw new Error("--account needs a sub-account id.");
  return opts;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const pool = new pg.Pool(poolOptions("script", { connectionString: process.env.DATABASE_URL, max: 3 }));
  Promise.resolve()
    .then(() => runLastActivityBackfill(pool, { ...parseArgs(process.argv.slice(2)), log: console.log }))
    .then((r) => {
      if (r.skipped) { console.log("Another backfill is running (advisory lock held); try again when it finishes."); process.exitCode = 2; return; }
      for (const a of r.accounts) console.log(`${a.accountId}: ${a.scanned} contacts checked, ${a.changed} changed`);
      console.log(`done: ${r.accounts.length} sub-account(s)`);
    })
    .catch((err) => { console.error(err.message); process.exitCode = 1; })
    .finally(() => pool.end());
}
