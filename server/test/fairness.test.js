/**
 * Per-tenant fairness (master plan 1.6, docs/vps/DB_SAFETY.md): caps on unfinished imports / exports / bulk sends per
 * sub-account and agency, the job runner's time slices + round robin + concurrency caps, and the email dispatcher's
 * round robin between sub-accounts.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { createJob, jobClass, JOB_QUOTAS, assertJobQuota, QuotaError } from "../src/repo/jobs.js";
import { createJobRunner } from "../src/jobs/runner.js";
import { createEmailDispatcher } from "../src/email/dispatcher.js";

let db;
before(async () => { db = await startPg(); });
after(async () => { await db?.stop(); });

const job = (accountId, type, ids, agencyId = "AG1") => createJob(db.pool, { accountId, agencyId, type, title: type, createdBy: { uid: "u1" }, items: { ids } });

test("job classes", () => {
  assert.equal(jobClass("contacts_import"), "import");
  assert.equal(jobClass("opportunities_import"), "import");
  assert.equal(jobClass("members_import"), "import");
  assert.equal(jobClass("contacts_export"), "export");
  assert.equal(jobClass("send_sms"), "bulk_send");
  assert.equal(jobClass("send_email"), "bulk_send");
  assert.equal(jobClass("contacts_add_tags"), null);
});

test("a sub-account gets at most its cap of unfinished imports / exports / bulk sends; other jobs are not capped", async () => {
  for (let i = 0; i < JOB_QUOTAS.import.account; i++) await job("QA1", "contacts_import", ["a"]);
  await assert.rejects(job("QA1", "companies_import", ["a"]), (e) => e instanceof QuotaError && e.statusCode === 429 && e.code === "resource-exhausted" && /imports/.test(e.message));
  // exports are counted apart, other job types are free
  await job("QA1", "contacts_export", ["a"]);
  for (let i = 0; i < 5; i++) await job("QA1", "contacts_add_tags", ["a"]);
  // another sub-account of the same agency still may
  await job("QA2", "contacts_import", ["a"]);
  // a finished one frees a place
  await db.pool.query("UPDATE jobs SET status = 'completed' WHERE id = (SELECT id FROM jobs WHERE sub_account_id = 'QA1' AND type = 'contacts_import' LIMIT 1)");
  await job("QA1", "contacts_import", ["a"]);
  // env override
  await assertJobQuota(db.pool, { accountId: "QA1", agencyId: "AG1", type: "contacts_import", env: { JOB_QUOTA_IMPORT_ACCOUNT: "10" } });
});

test("an agency gets at most its cap across its sub-accounts", async () => {
  const cap = JOB_QUOTAS.export.agency;
  for (let i = 0; i < cap; i++) await job(`QB${i}`, "contacts_export", ["a"], "AGX");
  await assert.rejects(job("QBnew", "contacts_export", ["a"], "AGX"), (e) => e instanceof QuotaError && /agency/.test(e.message));
  await job("QBnew", "contacts_export", ["a"], "AGY");
});

test("runner: a long job of one sub-account does not hold back a short job of another (time slices, round robin)", async () => {
  await db.pool.query("UPDATE jobs SET status = 'completed' WHERE status <> 'completed'");
  const order = [];
  let live = 0;
  let maxSameAccount = 0;
  const liveBy = new Map();
  const handlers = {
    xt_slow: {
      chunk: 1,
      async run(tx, j, items) {
        live++;
        liveBy.set(j.sub_account_id, (liveBy.get(j.sub_account_id) || 0) + 1);
        maxSameAccount = Math.max(maxSameAccount, liveBy.get(j.sub_account_id));
        order.push(j.sub_account_id);
        await new Promise((r) => setTimeout(r, 15));
        liveBy.set(j.sub_account_id, liveBy.get(j.sub_account_id) - 1);
        live--;
        return { counts: { processed: items.length, succeeded: items.length } };
      },
    },
  };
  const big = await job("FBIG", "xt_slow", Array.from({ length: 40 }, (_, i) => `c${i}`), "AGF");
  const big2 = await job("FBIG", "xt_slow", Array.from({ length: 10 }, (_, i) => `d${i}`), "AGF");
  const small = await job("FSMALL", "xt_slow", ["s1", "s2", "s3"], "AGG");
  const runner = createJobRunner({ pool: db.pool, handlers, sliceMs: 60, slots: 2 });
  await runner.drain();
  const { rows } = await db.pool.query("SELECT id, status, completed_at FROM jobs WHERE id = ANY ($1::text[])", [[big.id, big2.id, small.id]]);
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  for (const r of rows) assert.equal(r.status, "completed");
  assert.ok(by[small.id].completed_at < by[big.id].completed_at, "the short job finished first");
  // the small sub-account's three chunks all ran before the big one's 50 were done
  const lastSmall = order.lastIndexOf("FSMALL");
  assert.ok(lastSmall < order.length - 10, `small job ran at ${order.map((a) => a[1]).join("")}`);
  assert.equal(maxSameAccount, 1, "two jobs of one sub-account never ran at the same time");
  assert.equal(live, 0);
});

test("runner: per-agency cap", async () => {
  await db.pool.query("UPDATE jobs SET status = 'completed' WHERE status <> 'completed'");
  const liveBy = new Map();
  let maxAgency = 0;
  const handlers = {
    xt_agency: {
      chunk: 1,
      async run(tx, j, items) {
        liveBy.set(j.agency_id, (liveBy.get(j.agency_id) || 0) + 1);
        maxAgency = Math.max(maxAgency, liveBy.get(j.agency_id));
        await new Promise((r) => setTimeout(r, 20));
        liveBy.set(j.agency_id, liveBy.get(j.agency_id) - 1);
        return { counts: { processed: items.length, succeeded: items.length } };
      },
    },
  };
  for (const s of ["P1", "P2", "P3", "P4"]) await job(s, "xt_agency", ["a", "b", "c"], "AGP");
  await createJobRunner({ pool: db.pool, handlers, slots: 4, perAgency: 2 }).drain();
  assert.equal(maxAgency, 2);
  const { rows } = await db.pool.query("SELECT count(*)::int AS n FROM jobs WHERE type = 'xt_agency' AND status = 'completed'");
  assert.equal(rows[0].n, 4);
});

test("email dispatcher: each claim shares the batch between the sub-accounts with due rows", async () => {
  for (const [jobId, acc] of [["EJ1", "EBIG"], ["EJ2", "ESMALL"]]) {
    await db.pool.query("INSERT INTO jobs (id, sub_account_id, agency_id, type, title, status, lease_owner, lease_until) VALUES ($1, $2, 'AGE', 'send_email', 't', 'in_progress', 'email', 'infinity')", [jobId, acc]);
  }
  for (let i = 0; i < 30; i++) {
    await db.pool.query("INSERT INTO campaign_recipients (id, campaign_id, parent_collection, sub_account_id, email, send_after) VALUES ($1, 'EJ1', 'BulkAction', 'EBIG', 'x@example.test', now() - interval '1 hour')", [`rb${i}`]);
  }
  for (let i = 0; i < 2; i++) {
    await db.pool.query("INSERT INTO campaign_recipients (id, campaign_id, parent_collection, sub_account_id, email, send_after) VALUES ($1, 'EJ2', 'BulkAction', 'ESMALL', 'y@example.test', now())", [`rs${i}`]);
  }
  const d = createEmailDispatcher({ pool: db.pool, email: {}, apiUrl: "http://api.test" });
  const first = await d.claim(4);
  assert.equal(first.length, 4);
  assert.equal(first.filter((r) => r.sub_account_id === "ESMALL").length, 2, "the small sub-account got its rows in the first batch, ahead of 30 older ones");
  const second = await d.claim(4);
  assert.deepEqual([...new Set(second.map((r) => r.sub_account_id))], ["EBIG"]);
});
