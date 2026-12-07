/**
 * Benchmark: does the worker need a bigger pool or more job slots when an import and a bulk send overlap?
 * (perf agent, 2026-12-06). Never run against production: server/test/helpers/pg.js (TEST_DATABASE_URL or embedded).
 *
 *   node scripts/bench-worker-overlap.mjs [contactsPerJob=30000]
 *
 * One scenario, run with each (worker pool max, JOB_RUNNER_SLOTS) pair the worker could use:
 *   - two heavy contact jobs in two sub-accounts (real contacts_add_tags handler, 500 rows a chunk: the database work
 *     of an import chunk - UPDATE + outbox trigger + tag list);
 *   - one bulk send (300 recipients, 10 a chunk like bulk SMS; each recipient reads the contact, writes an activity and
 *     waits 150 ms for the "provider" with the chunk's transaction open, as the real chunk does);
 *   - the outbox worker draining the events of all that (real default handlers: audit, last activity);
 *   - an "API" probe on its own pool: a 50-row contacts list every 200 ms (what a user feels meanwhile).
 * Reports wall time until everything is done, time of each job, the worker pool's waiting clients and probe latency.
 */
import pg from "pg";
import { startPg } from "../test/helpers/pg.js";
import { createJob } from "../src/repo/jobs.js";
import { createJobRunner } from "../src/jobs/runner.js";
import { JOB_HANDLERS } from "../src/jobs/handlers.js";
import { createWorker } from "../src/events/worker.js";
import { defaultHandlers } from "../src/events/handlers.js";

const N = Number(process.argv[2]) || 30_000;
const SEND = 300;
const CONFIGS = [[5, 2], [10, 2], [5, 3], [10, 3]];

const db = await startPg();
const admin = db.pool;
const seed = await admin.connect();
await seed.query("SET session_replication_role = replica");
for (const acc of ["IMP_A", "IMP_B", "SEND_C"]) {
  await seed.query(`INSERT INTO contacts (id, sub_account_id, first_name, phone, created_at)
                    SELECT '${acc}_' || g, '${acc}', 'P' || g, '+9198' || lpad(g::text, 8, '0'), now() - (g || ' seconds')::interval
                      FROM generate_series(1, ${acc === "SEND_C" ? SEND : N}) g`);
}
seed.release();
await admin.query("VACUUM ANALYZE contacts");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (a, q) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : 0; };
const sendChunkMs = [];
const handlers = {
  ...JOB_HANDLERS,
  xt_bulk_send: {
    chunk: 10,
    async run(tx, job, ids) {
      const t = performance.now();
      for (const id of ids) {
        const c = (await tx.query("SELECT id, phone FROM contacts WHERE sub_account_id = $1 AND id = $2", [job.sub_account_id, id])).rows[0];
        await sleep(150); // the provider's answer, with the chunk's transaction open
        await tx.query(`INSERT INTO activities (id, sub_account_id, contact_id, type, direction, status, body, to_number, created_at, updated_at)
                        VALUES ('a_' || md5(random()::text), $1, $2, 'sms', 'outbound', 'sent', 'Hello', $3, now(), now())`, [job.sub_account_id, id, c?.phone || null]);
      }
      sendChunkMs.push(performance.now() - t);
      return { counts: { processed: ids.length, succeeded: ids.length } };
    },
  },
};

const results = [];
for (const [poolMax, slots] of CONFIGS) {
  const run = `r${poolMax}_${slots}`;
  sendChunkMs.length = 0;
  await admin.query("DELETE FROM outbox; DELETE FROM jobs");
  const ids = async (acc) => (await admin.query("SELECT id FROM contacts WHERE sub_account_id = $1 ORDER BY id", [acc])).rows.map((r) => r.id);
  const jobs = [
    await createJob(admin, { accountId: "IMP_A", agencyId: "AG_A", type: "contacts_add_tags", title: "import-like A", params: { tags: [`${run}a`] }, createdBy: { uid: "u" }, items: { ids: await ids("IMP_A") } }),
    await createJob(admin, { accountId: "IMP_B", agencyId: "AG_B", type: "contacts_add_tags", title: "import-like B", params: { tags: [`${run}b`] }, createdBy: { uid: "u" }, items: { ids: await ids("IMP_B") } }),
    await createJob(admin, { accountId: "SEND_C", agencyId: "AG_C", type: "xt_bulk_send", title: "bulk send", createdBy: { uid: "u" }, items: { ids: await ids("SEND_C") } }),
  ];
  const pool = new pg.Pool({ connectionString: db.url, max: poolMax });
  const api = new pg.Pool({ connectionString: db.url, max: 4 });
  const runner = createJobRunner({ pool, handlers, slots });
  const outbox = createWorker({ pool, handlers: defaultHandlers({}) });
  let waitingMax = 0;
  const waits = [];
  const probe = [];
  let done = false;
  const sampler = (async () => { while (!done) { waitingMax = Math.max(waitingMax, pool.waitingCount); waits.push(pool.waitingCount); await sleep(50); } })();
  const prober = (async () => {
    while (!done) {
      const t = performance.now();
      await api.query("SELECT c.* FROM contacts c WHERE c.sub_account_id = 'IMP_A' AND c.deleted_at IS NULL ORDER BY c.created_at DESC, c.id DESC LIMIT 51");
      probe.push(performance.now() - t);
      await sleep(200);
    }
  })();
  const t0 = performance.now();
  const finished = {};
  const jobLoop = (async () => {
    for (;;) {
      await runner.drain(); // `slots` lanes, like the worker's tick
      const { rows } = await admin.query("SELECT id, status, completed_at FROM jobs WHERE id = ANY ($1::text[])", [jobs.map((j) => j.id)]);
      for (const r of rows) if (["completed", "completed_with_errors", "failed"].includes(r.status) && !finished[r.id]) finished[r.id] = performance.now() - t0;
      if (rows.every((r) => finished[r.id])) return;
      await sleep(20);
    }
  })();
  const eventLoop = (async () => {
    for (;;) {
      const n = await outbox.runOnce();
      if (!n) {
        if (Object.keys(finished).length === jobs.length) {
          const left = (await admin.query("SELECT count(*)::int n FROM outbox WHERE processed_at IS NULL")).rows[0].n;
          if (!left) return;
        }
        await sleep(20);
      }
    }
  })();
  await jobLoop;
  const jobsMs = performance.now() - t0;
  await eventLoop;
  const allMs = performance.now() - t0;
  done = true;
  await Promise.all([sampler, prober]);
  const events = (await admin.query("SELECT count(*)::int n FROM outbox")).rows[0].n;
  results.push({
    config: `pool ${poolMax}, slots ${slots}`,
    jobsS: (jobsMs / 1000).toFixed(1), allS: (allMs / 1000).toFixed(1), events,
    importA: (finished[jobs[0].id] / 1000).toFixed(1), importB: (finished[jobs[1].id] / 1000).toFixed(1), send: (finished[jobs[2].id] / 1000).toFixed(1),
    sendChunkP95: pct(sendChunkMs, 0.95).toFixed(0), waitingMax, waitingAvg: (waits.reduce((a, b) => a + b, 0) / Math.max(1, waits.length)).toFixed(2),
    probeP50: pct(probe, 0.5).toFixed(0), probeP95: pct(probe, 0.95).toFixed(0),
  });
  console.log(JSON.stringify(results.at(-1)));
  await pool.end();
  await api.end();
}
console.log("| Worker pool, slots | jobs done (s) | events drained (s) | import A / B (s) | bulk send (s) | send chunk p95 (ms) | pool waiting max / avg | API probe p50 / p95 (ms) |");
console.log("| --- | --- | --- | --- | --- | --- | --- | --- |");
for (const r of results) console.log(`| ${r.config} | ${r.jobsS} | ${r.allS} (${r.events} events) | ${r.importA} / ${r.importB} | ${r.send} | ${r.sendChunkP95} | ${r.waitingMax} / ${r.waitingAvg} | ${r.probeP50} / ${r.probeP95} |`);
await db.stop();
