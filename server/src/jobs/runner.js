/**
 * Job runner: works through `jobs` (migrations/004_jobs.sql) on the worker process, the VPS replacement for the
 * Firebase `bulkJobs` scheduler.
 *
 *   createJobRunner({ pool, handlers, owner, leaseMs, chunkSize, maxAttempts, log }) -> { runOnce(), drain(), start(), stop() }
 *
 * One job at a time per runner. A job is claimed with a lease (lease_owner / lease_until, FOR UPDATE SKIP LOCKED):
 * a second worker never takes it while the lease holds, and a worker that died loses it when the lease runs out, so
 * another one carries on. Each chunk runs in ONE transaction that also moves the job's cursor and adds the chunk's
 * counters, and checks first that this runner still holds the lease and nobody pressed Cancel: a chunk is applied
 * exactly once, even across crashes. A chunk that throws is retried with backoff (2^attempts s, at most 5 min); after
 * maxAttempts failures in a row the job ends as "failed" with the reason.
 *
 * Fair scheduling between tenants (master plan 1.6, docs/vps/DB_SAFETY.md "Per-tenant fairness"):
 *   - time slices: a job hands its lease back after sliceMs of chunks (default 5 s) and goes back in line, so a
 *     166k-row import no longer holds the runner until it is done;
 *   - round robin: the next job is taken from the sub-account served least recently (jobs.last_slice_at, stamped on
 *     every chunk), then the job served least recently, then the oldest;
 *   - concurrency caps: at most perAccount jobs of one sub-account (default 1) and perAgency of one agency (default 2)
 *     hold a lease at the same time, across all runners (the claim runs under an advisory lock);
 *   - slots: a runner works up to `slots` jobs at once (worker: JOB_RUNNER_SLOTS, default 2), each from a different
 *     sub-account because of the caps.
 * Bulk email jobs (lease_owner "email") belong to the email dispatcher and are neither claimed nor counted here.
 */
import { randomBytes } from "node:crypto";
import { withTx } from "../db/tx.js";
import { JOB_HANDLERS } from "./handlers.js";
import { capErrors, cleanProblem, closeStaleUploads } from "../repo/jobs.js";

const add = (stats, counts) => {
  const out = { ...(stats || {}) };
  for (const [k, v] of Object.entries(counts || {})) if (Number(v)) out[k] = (Number(out[k]) || 0) + Number(v);
  return out;
};

/** The final status from the counters (bulkActionRecord.finalStatus). */
export function finalStatus(stats = {}, { cancelled = false } = {}) {
  if (cancelled) return "cancelled";
  const failed = Number(stats.failed) || 0;
  const ok = Number(stats.succeeded) || 0;
  if (failed > 0 && ok === 0) return "failed";
  return failed > 0 ? "completed_with_errors" : "completed";
}

export const FAIRNESS = Object.freeze({ sliceMs: 5000, perAccount: 1, perAgency: 2 });
const CLAIM_LOCK = 727_002;

export function createJobRunner({ pool, handlers = JOB_HANDLERS, owner = `w_${process.pid}_${randomBytes(3).toString("hex")}`, leaseMs = 60000, chunkSize = 500, maxAttempts = 5,
  sliceMs = FAIRNESS.sliceMs, perAccount = FAIRNESS.perAccount, perAgency = FAIRNESS.perAgency, slots = 1, log = () => {} }) {
  let stopped = false;
  let timer = null;
  let running = null;
  let listener = null;

  /** The next job, fairly (see the header). One claim at a time across runners: the caps count leases. */
  async function claim() {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock($1)", [CLAIM_LOCK]);
      const { rows } = await client.query(
        `WITH busy AS (
           SELECT sub_account_id, agency_id FROM jobs
            WHERE status = 'in_progress' AND lease_owner IS NOT NULL AND lease_owner <> 'email' AND lease_until > now()
         ), pick AS (
           SELECT c.id FROM jobs c
            WHERE c.status IN ('queued', 'scheduled', 'in_progress') AND c.run_after <= now()
              AND (c.lease_until IS NULL OR c.lease_until < now())
              AND (SELECT count(*) FROM busy b WHERE b.sub_account_id = c.sub_account_id) < $3
              AND (c.agency_id IS NULL OR (SELECT count(*) FROM busy b WHERE b.agency_id = c.agency_id) < $4)
            ORDER BY (SELECT max(x.last_slice_at) FROM jobs x WHERE x.sub_account_id = c.sub_account_id) ASC NULLS FIRST,
                     c.last_slice_at ASC NULLS FIRST, c.created_at, c.id
            LIMIT 1 FOR UPDATE OF c SKIP LOCKED
         )
         UPDATE jobs j SET status = 'in_progress', lease_owner = $1, lease_until = now() + make_interval(secs => $2),
                started_at = coalesce(started_at, now()), updated_at = now()
           FROM pick WHERE j.id = pick.id
         RETURNING j.*`,
        [owner, leaseMs / 1000, perAccount, perAgency],
      );
      await client.query("COMMIT");
      return rows[0] || null;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  const actorOf = (job) => (job.created_by_uid
    ? { type: "user", id: job.created_by_uid, name: job.created_by?.name || null, source: "bulk", ref: job.id }
    : { type: "system", id: "system", name: "Bulk action", source: "bulk", ref: job.id });

  async function finish(tx, job, { cancelled = false } = {}) {
    const h = handlers[job.type];
    if (!cancelled && h?.finish) await h.finish(tx, job);
    const status = finalStatus(job.stats, { cancelled });
    await tx.query(
      `UPDATE jobs SET status = $2, completed_at = now(), updated_at = now(), last_slice_at = now(), lease_owner = NULL, lease_until = NULL WHERE id = $1`,
      [job.id, status],
    );
    await tx.query("DELETE FROM job_items WHERE job_id = $1", [job.id]);
    return status;
  }

  /** One chunk. -> "more" | "done" | "lost" (lease gone) | "deferred" (the handler asked to come back later) */
  async function runChunk(claimed) {
    return withTx(pool, actorOf(claimed), async (tx) => {
      const { rows: jr } = await tx.query("SELECT * FROM jobs WHERE id = $1 FOR UPDATE", [claimed.id]);
      const job = jr[0];
      if (!job || job.lease_owner !== owner || job.status !== "in_progress") return "lost";
      if (job.cancel_requested_at) {
        await finish(tx, job, { cancelled: true });
        return "done";
      }
      const h = handlers[job.type];
      if (!h) {
        await tx.query("UPDATE jobs SET status = 'failed', last_error = $2, completed_at = now(), lease_owner = NULL, lease_until = NULL WHERE id = $1", [job.id, `Unknown job type ${job.type}`]);
        return "done";
      }
      const { rows: items } = await tx.query(
        "SELECT seq, data FROM job_items WHERE job_id = $1 AND seq > $2 ORDER BY seq LIMIT $3",
        [job.id, job.cursor, h.chunk || chunkSize],
      );
      if (!items.length) {
        await finish(tx, job);
        return "done";
      }
      // A handler may stop early: `consumed` items done (the cursor moves past those only) and `deferMs` = come back
      // later (pacing, a send window, the next drip batch): the lease is handed back and run_after moves.
      const { counts, problems = [], consumed = null, deferMs = null } = await h.run(tx, job, items.map((i) => i.data), { seqs: items.map((i) => i.seq) });
      const n = consumed === null || consumed === undefined ? items.length : Math.max(0, Math.min(Number(consumed) || 0, items.length));
      const stats = add(job.stats, counts);
      const errors = problems.length ? capErrors([...(job.errors || []), ...problems.map(cleanProblem)]) : job.errors;
      await tx.query(
        `UPDATE jobs SET cursor = $2, stats = $3, errors = $4, error_count = error_count + $5, attempts = 0, last_error = NULL,
                lease_until = now() + make_interval(secs => $6), updated_at = now(), last_slice_at = now()
          WHERE id = $1`,
        [job.id, n > 0 ? items[n - 1].seq : job.cursor, stats, JSON.stringify(errors || []), problems.length, leaseMs / 1000],
      );
      if (deferMs !== null && deferMs !== undefined) {
        await tx.query(
          "UPDATE jobs SET run_after = now() + make_interval(secs => $2), lease_owner = NULL, lease_until = NULL, updated_at = now() WHERE id = $1",
          [job.id, Math.max(Number(deferMs) || 0, 0) / 1000],
        );
        return "deferred";
      }
      return "more";
    });
  }

  /**
   * A handler with `feed` (an import that reads its rows from another service, src/hubspot/job.js) adds its next items
   * here, before a chunk and outside its transaction: an HTTP call never holds the job's row lock.
   *   feed({ pool, job, save }) -> null | { deferMs, reason } (come back later) | { fail } (the job ends as failed)
   *   save(fn): fn(tx) in a transaction that first checks this runner still holds the job. -> false when it does not
   * -> true: run the chunk
   */
  async function feedJob(claimed) {
    const h = handlers[claimed.type];
    if (!h?.feed) return true;
    const { rows: [job] } = await pool.query(
      "UPDATE jobs SET lease_until = now() + make_interval(secs => $3) WHERE id = $1 AND lease_owner = $2 AND status = 'in_progress' RETURNING *",
      [claimed.id, owner, leaseMs / 1000],
    );
    if (!job) return false;
    if (job.cancel_requested_at) return true; // the chunk step ends it
    const save = (fn) => withTx(pool, actorOf(job), async (tx) => {
      const { rows: [cur] } = await tx.query("SELECT lease_owner, status, cancel_requested_at FROM jobs WHERE id = $1 FOR UPDATE", [job.id]);
      if (!cur || cur.lease_owner !== owner || cur.status !== "in_progress" || cur.cancel_requested_at) return false;
      await fn(tx);
      return true;
    });
    const r = await h.feed({ pool, job, save });
    if (r?.fail) {
      await pool.query(
        "UPDATE jobs SET status = 'failed', last_error = $3, completed_at = now(), updated_at = now(), lease_owner = NULL, lease_until = NULL WHERE id = $1 AND lease_owner = $2",
        [job.id, owner, String(r.fail).slice(0, 500)],
      );
      await pool.query("DELETE FROM job_items WHERE job_id = $1 AND EXISTS (SELECT 1 FROM jobs WHERE id = $1 AND status = 'failed')", [job.id]);
      return false;
    }
    if (r?.deferMs !== undefined && r?.deferMs !== null) {
      await pool.query(
        `UPDATE jobs SET run_after = now() + make_interval(secs => $3), last_error = $4, lease_owner = NULL, lease_until = NULL, updated_at = now(), last_slice_at = now()
          WHERE id = $1 AND lease_owner = $2`,
        [job.id, owner, Math.max(Number(r.deferMs) || 0, 0) / 1000, r.reason ? String(r.reason).slice(0, 500) : null],
      );
      return false;
    }
    return true;
  }

  async function failChunk(job, err) {
    const message = String(err?.message || err).slice(0, 500);
    log(`job ${job.id} (${job.type}) chunk failed: ${message}`);
    await pool.query(
      `UPDATE jobs SET attempts = attempts + 1, last_error = $3, updated_at = now(), lease_owner = NULL, lease_until = NULL,
              run_after = now() + make_interval(secs => least(power(2, attempts + 1), 300)::int),
              status = CASE WHEN attempts + 1 >= $4 THEN 'failed' ELSE status END,
              completed_at = CASE WHEN attempts + 1 >= $4 THEN now() END
        WHERE id = $1 AND lease_owner = $2`,
      [job.id, owner, message, maxAttempts],
    );
  }

  /** Runs one claimed job until it is done, its lease is lost, a chunk fails or its time slice is used up. */
  async function runJob(job) {
    const started = Date.now();
    for (;;) {
      if (stopped) {
        // Hand it back: the next worker (or this one after a restart) carries on from the cursor.
        await pool.query("UPDATE jobs SET lease_owner = NULL, lease_until = NULL WHERE id = $1 AND lease_owner = $2", [job.id, owner]);
        return;
      }
      let r;
      try {
        if (!(await feedJob(job))) return;
        r = await runChunk(job);
      } catch (err) {
        await failChunk(job, err);
        return;
      }
      if (r !== "more") return;
      if (Date.now() - started >= sliceMs) {
        // Slice used up: back in line (the cursor holds the progress); the next claim prefers other sub-accounts.
        await pool.query("UPDATE jobs SET lease_owner = NULL, lease_until = NULL, last_slice_at = now() WHERE id = $1 AND lease_owner = $2", [job.id, owner]);
        return;
      }
    }
  }

  async function runOnce() {
    const job = await claim();
    if (!job) return 0;
    await runJob(job);
    return 1;
  }

  async function drain() {
    if (running) return running;
    const lane = async () => {
      try {
        while (!stopped && (await runOnce()) > 0);
      } catch (err) {
        log(`job runner failed: ${err.message}`);
      }
    };
    running = Promise.all(Array.from({ length: Math.max(1, Math.floor(slots) || 1) }, lane)).finally(() => { running = null; });
    return running;
  }

  return {
    owner,
    runOnce,
    drain,
    /** Polls every pollMs; LISTEN crm_jobs wakes it at once when the API queues a job. */
    async start({ connect, pollMs = 2000, staleEveryMs = 5 * 60 * 1000 } = {}) {
      if (connect) {
        try {
          listener = await connect();
          listener.on("notification", () => drain());
          listener.on("error", (err) => log(`job runner LISTEN lost: ${err.message}`));
          await listener.query("LISTEN crm_jobs");
        } catch (err) {
          log(`job runner LISTEN failed, polling only: ${err.message}`);
        }
      }
      let lastStale = 0;
      const tick = async () => {
        if (Date.now() - lastStale > staleEveryMs) {
          lastStale = Date.now();
          await closeStaleUploads(pool).catch((e) => log(`stale uploads: ${e.message}`));
        }
        await drain();
        if (!stopped) timer = setTimeout(tick, pollMs);
      };
      tick();
    },
    async stop() {
      stopped = true;
      clearTimeout(timer);
      if (running) await running;
      if (listener) await listener.end().catch(() => {});
    },
  };
}
