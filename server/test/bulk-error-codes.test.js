/**
 * "Undelivered by reason" (src/conversations/bulkErrorCodes.js): a bulk SMS job's failed + undelivered recipients by
 * error code, the numbers of one code paged by id, their CSV, and the sub-account's 30-day breakdown. Rows are
 * written straight into PostgreSQL (the send path is covered by bulk-messaging.test.js); nothing is sent.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { errorMeaning, SMS_ERROR_CODES } from "../src/conversations/smsErrorCodes.js";

let db;
let app;
const JOB = "jobErr000000000001";
const OLD = "jobErr000000000002";
const OTHER = "jobErr000000000003";
const call = (url, uid = "agencyOwner") => app.inject({ method: "GET", url, headers: auth(uid) });
const pad = (n) => String(n).padStart(6, "0");

async function recipients(jobId, acc, rows, createdAt = null) {
  for (const [i, r] of rows.entries()) {
    await db.pool.query(
      `INSERT INTO campaign_recipients (id, campaign_id, parent_collection, sub_account_id, contact_id, channel, contact_name, phone, status, delivery_status, delivery_error_code, error, sent_at, created_at)
       VALUES ($1, $2, 'BulkAction', $3, $4, $5, $6, $7, $8, $9, $10, $11, now(), coalesce($12::timestamptz, now()))`,
      [`${jobId}-${pad(i)}`, jobId, acc, `c${i}`, r.channel || "sms", r.name ?? `Person ${i}`, r.phone ?? `+1555000${pad(i)}`, r.status, r.delivery ?? null, r.code ?? null, r.error ?? null, createdAt],
    );
  }
}
const many = (n, row) => Array.from({ length: n }, () => ({ ...row }));

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: {} });
  await app.ready();
  const job = (id, acc, type, total, stats, createdAt = "now()") => db.pool.query(
    `INSERT INTO jobs (id, sub_account_id, agency_id, type, title, status, total, stats, created_at) VALUES ($1, $2, 'A1', $3, 'Bulk SMS', 'completed', $4, $5, ${createdAt})`,
    [id, acc, type, total, JSON.stringify(stats)],
  );
  await job(JOB, "S1", "send_sms", 400, { sent: 300, delivered: 200, undelivered: 175, failed: 20, replied: 10 });
  await job(OLD, "S1", "send_sms", 50, { sent: 50, delivered: 40 }, "now() - interval '45 days'");
  await job(OTHER, "S2", "send_sms", 10, { sent: 10 });
  // JOB: 150 x 30007 undelivered, 25 x 30003 undelivered, 15 x 21211 failed, 5 failed with no code, plus rows that are fine.
  await recipients(JOB, "S1", [
    ...many(150, { status: "sent", delivery: "undelivered", code: "30007" }),
    ...many(25, { status: "sent", delivery: "undelivered", code: "30003" }),
    ...many(15, { status: "failed", code: "21211", error: "Invalid 'To' Phone Number" }),
    ...many(5, { status: "failed" }),
    ...many(30, { status: "sent", delivery: "delivered" }),
    ...many(4, { status: "skipped", code: "21610" }),
    { status: "sent", delivery: "undelivered", code: "30006", name: "=HYPERLINK(\"x\")", phone: "+15550009999" },
  ]);
  await recipients(OLD, "S1", many(7, { status: "sent", delivery: "undelivered", code: "30005" }), new Date(Date.now() - 45 * 86400000).toISOString());
  await recipients(OTHER, "S2", many(3, { status: "sent", delivery: "undelivered", code: "30007" }));
});
after(async () => {
  await app?.close();
  await db?.stop();
});

describe("bulk error codes", () => {
  test("meanings: the codes the owner named, unknown codes and no code", () => {
    assert.match(errorMeaning("30003"), /Unreachable/);
    assert.match(errorMeaning("30005"), /Unknown number/);
    assert.match(errorMeaning("30006"), /Landline/);
    assert.match(errorMeaning("30007"), /Carrier filtering/);
    assert.match(errorMeaning("21610"), /Opted out/);
    assert.match(errorMeaning("30008"), /Unknown error/);
    assert.equal(errorMeaning("99999"), "Error 99999");
    assert.equal(errorMeaning(null), "No error code reported");
    assert.ok(Object.keys(SMS_ERROR_CODES).length >= 25);
  });

  test("the job's undelivered + failed recipients by code, biggest first, with shares", async () => {
    const res = await call(`/v1/accounts/S1/messaging/bulk/${JOB}/error-codes`);
    assert.equal(res.statusCode, 200, res.body);
    const b = res.json();
    assert.equal(b.total, 400);
    assert.equal(b.sent, 300);
    assert.equal(b.problems, 196);
    assert.deepEqual(b.codes.map((c) => [c.code, c.count]), [["30007", 150], ["30003", 25], ["21211", 15], [null, 5], ["30006", 1]]);
    const top = b.codes[0];
    assert.equal(top.meaning, "Carrier filtering: marked as spam");
    assert.equal(top.undelivered, 150);
    assert.equal(top.failed, 0);
    assert.equal(top.pct, 76.5);
    assert.equal(b.codes.find((c) => c.code === "21211").failed, 15);
    // Skipped (21610 STOP) and delivered rows are not problems here.
    assert.ok(!b.codes.some((c) => c.code === "21610"));
  });

  test("one code's numbers, 100 a page by id, then the rest", async () => {
    const first = (await call(`/v1/accounts/S1/messaging/bulk/${JOB}/error-codes/30007/recipients`)).json();
    assert.equal(first.recipients.length, 100);
    assert.equal(first.meaning, "Carrier filtering: marked as spam");
    assert.ok(first.next);
    const r = first.recipients[0];
    assert.deepEqual(Object.keys(r).sort(), ["at", "channel", "contact_id", "contact_name", "error", "id", "outcome", "phone", "sent_at"]);
    assert.equal(r.outcome, "undelivered");
    const second = (await call(`/v1/accounts/S1/messaging/bulk/${JOB}/error-codes/30007/recipients?after=${encodeURIComponent(first.next)}`)).json();
    assert.equal(second.recipients.length, 50);
    assert.equal(second.next, null);
    const ids = new Set([...first.recipients, ...second.recipients].map((x) => x.id));
    assert.equal(ids.size, 150);
    const none = (await call(`/v1/accounts/S1/messaging/bulk/${JOB}/error-codes/none/recipients`)).json();
    assert.equal(none.code, null);
    assert.equal(none.recipients.length, 5);
    assert.ok(none.recipients.every((x) => x.outcome === "failed"));
    assert.equal((await call(`/v1/accounts/S1/messaging/bulk/${JOB}/error-codes/${encodeURIComponent("a b;")}/recipients`)).statusCode, 400);
  });

  test("CSV of one code: every row, streamed, formula cells defused", async () => {
    const res = await call(`/v1/accounts/S1/messaging/bulk/${JOB}/error-codes/30007/export.csv`);
    assert.equal(res.statusCode, 200);
    assert.match(res.headers["content-type"], /text\/csv/);
    assert.match(res.headers["content-disposition"], /undelivered-30007-/);
    const lines = res.body.split("\r\n");
    assert.equal(lines[0], "Name,Phone,Outcome,Error code,Meaning,Sent at,Reported at");
    assert.equal(lines.length, 151);
    assert.match(lines[1], /^Person \d+,\+1555000\d{6},undelivered,30007,Carrier filtering: marked as spam,/);
    const evil = (await call(`/v1/accounts/S1/messaging/bulk/${JOB}/error-codes/30006/export.csv`)).body.split("\r\n")[1];
    assert.ok(evil.startsWith("\"'=HYPERLINK(\"\"x\"\")\","), evil);
  });

  test("other sub-accounts' jobs and people without access get nothing", async () => {
    assert.equal((await call(`/v1/accounts/S1/messaging/bulk/${OTHER}/error-codes`)).statusCode, 404);
    assert.equal((await call(`/v1/accounts/S2/messaging/bulk/${JOB}/error-codes/30007/recipients`, "otherOwner")).statusCode, 404);
    assert.ok([403, 404].includes((await call(`/v1/accounts/S1/messaging/bulk/${JOB}/error-codes`, "outsider")).statusCode));
    assert.ok([403, 404].includes((await call(`/v1/accounts/S1/messaging/bulk/${JOB}/error-codes/30007/export.csv`, "outsider")).statusCode));
  });

  test("the sub-account over the last 30 days (delivery dashboard API)", async () => {
    const res = await call("/v1/accounts/S1/messaging/delivery/error-codes");
    assert.equal(res.statusCode, 200, res.body);
    const b = res.json();
    assert.equal(b.days, 30);
    assert.equal(b.channel, "sms");
    assert.equal(b.jobs, 1);
    assert.equal(b.total, 400);
    assert.equal(b.sent, 300);
    assert.equal(b.delivered, 200);
    assert.equal(b.problems, 196);
    assert.ok(!b.codes.some((c) => c.code === "30005"), "the 45-day-old job is outside 30 days");
    const ninety = (await call("/v1/accounts/S1/messaging/delivery/error-codes?days=90")).json();
    assert.equal(ninety.problems, 203);
    assert.equal(ninety.jobs, 2);
    assert.equal(ninety.codes.find((c) => c.code === "30005").count, 7);
    assert.equal((await call("/v1/accounts/S1/messaging/delivery/error-codes?channel=whatsapp")).json().problems, 0);
    assert.equal((await call("/v1/accounts/S1/messaging/delivery/error-codes?days=0")).statusCode, 400);
    assert.equal((await call("/v1/accounts/S1/messaging/delivery/error-codes?days=400")).statusCode, 400);
    assert.equal((await call("/v1/accounts/S1/messaging/delivery/error-codes?channel=fax")).statusCode, 400);
  });

  test("the per-code queries use the partial problem index", async () => {
    await db.pool.query("ANALYZE campaign_recipients");
    const client = await db.pool.connect();
    try {
      await client.query("SET enable_seqscan = off");
      const plan = (await client.query(
        `EXPLAIN SELECT id FROM campaign_recipients WHERE campaign_id = $1 AND coalesce(delivery_error_code, '') = '30007'
           AND parent_collection = 'BulkAction' AND (status = 'failed' OR delivery_status = 'undelivered') AND sub_account_id = 'S1' ORDER BY id LIMIT 101`,
        [JOB],
      )).rows.map((r) => r["QUERY PLAN"]).join("\n");
      assert.match(plan, /campaign_recipients_problem_code/);
    } finally {
      client.release();
    }
  });
});
