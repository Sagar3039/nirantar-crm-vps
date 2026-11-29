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

export function createJobRunner({ pool, handlers = JOB_HANDLERS, owner = `w_${process.pid}_${randomBytes(3).toString("hex")}`, leaseMs = 60000, chunkSize = 500, maxAttempts = 5, log = () => {} }) {
  let stopped = false;
  let timer = null;
  let running = null;
  let listener = null;

  async function claim() {
    const { rows } = await pool.query(
      `UPDATE jobs j SET status = 'in_progress', lease_owner = $1, lease_until = now() + make_interval(secs => $2),
              started_at = coalesce(started_at, now()), updated_at = now()
        WHERE j.id = (SELECT id FROM jobs WHERE status IN ('queued', 'scheduled', 'in_progress') AND run_after <= now()
                         AND (lease_until IS NULL OR lease_until < now())
                       ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED)
        RETURNING *`,
      [owner, leaseMs / 1000],
    );
    return rows[0] || null;
  }

  const actorOf = (job) => (job.created_by_uid
    ? { type: "user", id: job.created_by_uid, name: job.created_by?.name || null, source: "bulk", ref: job.id }
    : { type: "system", id: "system", name: "Bulk action", source: "bulk", ref: job.id });

  async function finish(tx, job, { cancelled = false } = {}) {
    const h = handlers[job.type];
    if (!cancelled && h?.finish) await h.finish(tx, job);
    const status = finalStatus(job.stats, { cancelled });
    await tx.query(
      `UPDATE jobs SET status = $2, completed_at = now(), updated_at = now(), lease_owner = NULL, lease_until = NULL WHERE id = $1`,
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
                lease_until = now() + make_interval(secs => $6), updated_at = now()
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

  /** Runs one claimed job until it is done, its lease is lost or a chunk fails. */
  async function runJob(job) {
    for (;;) {
      if (stopped) {
        // Hand it back: the next worker (or this one after a restart) carries on from the cursor.
        await pool.query("UPDATE jobs SET lease_owner = NULL, lease_until = NULL WHERE id = $1 AND lease_owner = $2", [job.id, owner]);
        return;
      }
      let r;
      try {
        r = await runChunk(job);
      } catch (err) {
        await failChunk(job, err);
        return;
      }
      if (r !== "more") return;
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
    running = (async () => {
      try {
        while (!stopped && (await runOnce()) > 0);
      } catch (err) {
        log(`job runner failed: ${err.message}`);
      } finally {
        running = null;
      }
    })();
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
