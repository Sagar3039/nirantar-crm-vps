/**
 * Sub-account sending health (src/email/senderHealth.js): spam complaint / hard bounce limits over the last days, and
 * the email dispatcher pausing a sub-account's bulk email while it is over them.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { accountSendingHealth, healthLimits, judge } from "../src/email/senderHealth.js";
import { createEmailDispatcher } from "../src/email/dispatcher.js";

let db;
before(async () => { db = await startPg(); });
after(async () => { await db?.stop(); });

const limits = healthLimits({});

test("judge: too few emails are never paused", () => {
  assert.equal(judge({ sent: 150, hardBounced: 100, complained: 50 }, limits).ok, true);
});

test("judge: complaint rate over 0.1 % (and at least 2 complaints) pauses", () => {
  const v = judge({ sent: 1000, hardBounced: 0, complained: 2 }, limits);
  assert.equal(v.ok, false);
  assert.equal(v.reason, "complaint_rate");
  assert.match(v.message, /reported as spam/);
  assert.equal(judge({ sent: 1000, hardBounced: 0, complained: 1 }, limits).ok, true, "exactly 0.1 % is allowed");
  assert.equal(judge({ sent: 200, hardBounced: 0, complained: 1 }, limits).ok, true, "a single complaint never pauses");
});

test("judge: hard bounce rate of 4 % or more pauses", () => {
  const v = judge({ sent: 500, hardBounced: 20, complained: 0 }, limits);
  assert.equal(v.ok, false);
  assert.equal(v.reason, "bounce_rate");
  assert.equal(judge({ sent: 500, hardBounced: 19, complained: 0 }, limits).ok, true);
});

test("limits come from env", () => {
  const l = healthLimits({ EMAIL_HEALTH_MIN_SENT: "10", EMAIL_HEALTH_MAX_COMPLAINT_RATE: "0.05", EMAIL_HEALTH_EXEMPT_ACCOUNTS: "A, B" });
  assert.equal(l.minSent, 10);
  assert.equal(l.maxComplaintRate, 0.05);
  assert.deepEqual([...l.exempt], ["A", "B"]);
  assert.equal(healthLimits({ EMAIL_HEALTH_MIN_SENT: "nonsense" }).minSent, 200);
});

async function history(acc, { sent, complained = 0, bounced = 0, daysAgo = 1 }) {
  await db.pool.query(
    `INSERT INTO campaign_recipients (id, campaign_id, parent_collection, sub_account_id, email, status, sent_at, spam_reported, hard_bounced, bounced)
     SELECT $1 || g, 'OLD', 'BulkAction', $2, 'h' || g || '@example.test', 'sent', now() - make_interval(days => $3),
            g <= $4, g > $4 AND g <= $4 + $5, g > $4 AND g <= $4 + $5
       FROM generate_series(1, $6) g`,
    [`${acc}_h_`, acc, daysAgo, complained, bounced, sent],
  );
}

test("accountSendingHealth reads only the window and only this sub-account", async () => {
  await history("HBAD", { sent: 300, complained: 3 });
  await history("HOLD", { sent: 300, complained: 30, daysAgo: 10 });
  await history("HOK", { sent: 300, complained: 0, bounced: 2 });
  const bad = await accountSendingHealth(db.pool, "HBAD", { env: {} });
  assert.equal(bad.ok, false);
  assert.equal(bad.sent, 300);
  assert.equal(bad.complained, 3);
  assert.equal((await accountSendingHealth(db.pool, "HOLD", { env: {} })).ok, true, "complaints older than 7 days do not count");
  const ok = await accountSendingHealth(db.pool, "HOK", { env: {} });
  assert.equal(ok.ok, true);
  assert.equal(ok.hardBounced, 2);
  assert.equal((await accountSendingHealth(db.pool, "HBAD", { env: { EMAIL_HEALTH_EXEMPT_ACCOUNTS: "HBAD" } })).ok, true);
});

test("dispatcher: an unhealthy sub-account's bulk email is paused and nothing is sent; others still send", async () => {
  for (const [jobId, acc] of [["HJ1", "HBAD"], ["HJ2", "HOK"]]) {
    await db.pool.query("INSERT INTO jobs (id, sub_account_id, agency_id, type, title, status, lease_owner, lease_until) VALUES ($1, $2, 'AGH', 'send_email', 't', 'in_progress', 'email', 'infinity')", [jobId, acc]);
    await db.pool.query("INSERT INTO campaign_recipients (id, campaign_id, parent_collection, sub_account_id, contact_id, email) VALUES ($1, $2, 'BulkAction', $3, NULL, 'x@example.test')", [`${jobId}_r1`, jobId, acc]);
  }
  const sent = [];
  const email = { quotaLeft: async () => 1000, send: async (m) => { sent.push(m); return { id: "m1", provider: "ses" }; } };
  const d = createEmailDispatcher({ pool: db.pool, email, apiUrl: "http://api.test", env: {}, healthTtlMs: 0 });
  await d.runOnce();
  const jobs = Object.fromEntries((await db.pool.query("SELECT id, status, params, last_error FROM jobs WHERE id IN ('HJ1', 'HJ2')")).rows.map((r) => [r.id, r]));
  assert.equal(jobs.HJ1.status, "paused");
  assert.equal(jobs.HJ1.params.paused_reason, "deliverability");
  assert.match(jobs.HJ1.last_error, /reported as spam/);
  assert.notEqual(jobs.HJ2.status, "paused");
  const rows = Object.fromEntries((await db.pool.query("SELECT id, status, attempts FROM campaign_recipients WHERE id IN ('HJ1_r1', 'HJ2_r1')")).rows.map((r) => [r.id, r]));
  assert.equal(rows.HJ1_r1.status, "pending", "the row waits, untouched, for a resume");
  assert.equal(rows.HJ1_r1.attempts, 0);
  assert.equal(rows.HJ2_r1.status, "skipped", "the healthy sub-account's row was processed (no contact: skipped)");
  assert.equal(sent.length, 0);
});
