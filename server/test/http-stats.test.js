/**
 * 7-day API error rate (src/ops/httpStats.js -> ops_http_daily, watchdog error_rate): every API response is counted by
 * day and status class (health probes not), flushed once a minute in one statement; the watchdog reports the 7-day
 * 5xx share in every summary e-mail, fails at 1 % of 500+ requests, and mails a weekly summary on Mondays even when
 * everything passes (production only).
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity } from "./helpers/fixtures.js";
import { buildApp } from "../src/app.js";
import { createHttpStats, trafficSummary, pruneHttpDaily } from "../src/ops/httpStats.js";
import { errorRateCheck, runWatchdog, ERROR_RATE } from "../src/ops/watchdog.js";

let db;
const MON = Date.UTC(2026, 11, 7, 3, 0, 0); // a Monday
const SUN = Date.UTC(2026, 11, 6, 3, 0, 0);
before(async () => { db = await startPg(); });
after(async () => { await db?.stop(); });

async function seed(day, cls, requests, slow = 0, ms = requests * 20) {
  await db.pool.query("INSERT INTO ops_http_daily (day, status_class, requests, slow, total_ms) VALUES ($1, $2, $3, $4, $5)", [day, cls, requests, slow, ms]);
}

describe("counter", () => {
  test("counts by day and class, skips health probes, adds up across flushes", async () => {
    await db.pool.query("TRUNCATE ops_http_daily");
    let t = MON;
    const s = createHttpStats({ pool: db.pool, flushMs: 0, now: () => t });
    s.record(200, 5, "/v1/contacts");
    s.record(204, 1500, "/v1/x");
    s.record(500, 30, "/v1/y");
    s.record(200, 1, "/healthz");
    s.record(200, 1, "/v1/public/system-health");
    assert.equal(await s.flush(), 2);
    s.record(503, 10, "/v1/z");
    t = MON + 86_400_000;
    s.record(404, 3, "/v1/q");
    await s.flush();
    const rows = (await db.pool.query("SELECT day::text, status_class, requests::int, slow::int FROM ops_http_daily ORDER BY 1, 2")).rows;
    assert.deepEqual(rows.map((r) => [r.day, r.status_class, r.requests, r.slow]), [["2026-12-07", 2, 2, 1], ["2026-12-07", 5, 2, 0], ["2026-12-08", 4, 1, 0]]);
    assert.equal(await s.flush(), 0, "nothing pending");
  });

  test("a failed flush is logged, never thrown", async () => {
    const logs = [];
    const s = createHttpStats({ pool: { query: async () => { throw new Error("db down"); } }, flushMs: 0, log: (m) => logs.push(m) });
    s.record(200, 1, "/v1/a");
    assert.equal(await s.flush(), 0);
    assert.match(logs[0], /db down/);
  });

  test("the API counts real responses (and flushes on close)", async () => {
    await db.pool.query("TRUNCATE ops_http_daily");
    const stats = createHttpStats({ pool: db.pool, flushMs: 0 });
    const app = buildApp({ pool: db.pool, identity: fakeIdentity(), hub: null, config: { logger: false, streamSecret: "s", corsOrigins: [], httpStats: stats } });
    app.get("/v1/test-500", async () => { throw new Error("x"); });
    await app.ready();
    await app.inject({ method: "GET", url: "/v1/test-500" });
    await app.inject({ method: "GET", url: "/v1/contacts" });
    await app.inject({ method: "GET", url: "/healthz" });
    await app.close();
    const t = await trafficSummary(db.pool, { days: 1 });
    assert.equal(t.serverErrors, 1);
    assert.equal(t.requests, 2, "health probe not counted");
  });
});

describe("watchdog", () => {
  test("summary over 7 days and the 1 % / 500 rule", async () => {
    await db.pool.query("TRUNCATE ops_http_daily");
    await seed("2026-12-01", 2, 990, 3);
    await seed("2026-12-07", 5, 10);
    await seed("2026-11-20", 5, 999); // outside the window
    const t = await trafficSummary(db.pool, { now: MON, days: 7 });
    assert.deepEqual([t.requests, t.serverErrors, t.slow], [1000, 10, 3]);
    const r = await errorRateCheck(db.pool, { now: MON });
    assert.equal(r.ok, false, "10 of 1000 = 1 %");
    assert.equal(r.count, 10);
    assert.match(r.detail, /API, last 7 days: 1,000 requests, 10 server errors \(1\.00%\), 0 4xx, 3 slower than 1 s/);
    await db.pool.query("TRUNCATE ops_http_daily");
    await seed("2026-12-07", 5, 10);
    await seed("2026-12-07", 2, 100);
    assert.equal((await errorRateCheck(db.pool, { now: MON })).ok, true, `under ${ERROR_RATE.minRequests} requests is too few to judge`);
  });

  test("weekly summary on Monday in production even when all checks pass; not on other days, not outside production", async () => {
    await db.pool.query("TRUNCATE ops_http_daily, watchdog_runs");
    await seed("2026-12-06", 2, 5000);
    const sent = [];
    const transport = { send: async (m) => sent.push(m) };
    const prod = { NODE_ENV: "production", ALERT_EMAIL: "ops@example.com", WATCHDOG_DISK_PATH: "/nonexistent-dir" };
    const sun = await runWatchdog(db.pool, { now: SUN, env: prod, transport });
    assert.equal(sun.ok, true, JSON.stringify(sun.results.filter((x) => !x.ok)));
    assert.equal(sent.length, 0);
    const dev = await runWatchdog(db.pool, { now: MON, env: { ALERT_EMAIL: "ops@example.com" }, transport });
    assert.equal(dev.emailed, false);
    const mon = await runWatchdog(db.pool, { now: MON + 1000, env: prod, transport });
    assert.equal(mon.emailed, true);
    assert.equal(sent.length, 1);
    assert.match(sent[0].subject, /weekly summary: all checks passed/);
    assert.match(sent[0].text, /API, last 7 days: 5,000 requests, 0 server errors/);
    const again = await runWatchdog(db.pool, { now: MON + 3600_000, env: prod, transport });
    assert.equal(again.emailed, false, "once a day");
  });

  test("rows older than 400 days are pruned", async () => {
    await seed("2020-01-01", 2, 1);
    assert.equal(await pruneHttpDaily(db.pool), 1);
  });
});
