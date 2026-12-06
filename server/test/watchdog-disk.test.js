/**
 * Watchdog disk growth forecast (src/ops/watchdog.js disk_forecast): one disk + database sample per run, kept in
 * watchdog_runs; a straight-line fit over 30 days says when the disk reaches 85 %; fails at 80 % used or under 30 days
 * left; off when the files directory is not mounted; the summary e-mail carries the forecast line.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { forecastDisk, slopePerDay, diskForecastCheck, runWatchdog, DISK } from "../src/ops/watchdog.js";

const GB = 1024 ** 3;
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 6, 9, 0, 0);
const TOTAL = 193 * GB;
const statfsFor = (usedBytes) => async () => ({ blocks: TOTAL / 4096, bsize: 4096, bavail: (TOTAL - usedBytes) / 4096 });
const mounted = { exists: () => true };
const PROD = { NODE_ENV: "production" };

describe("forecast maths", () => {
  test("slope needs 3 samples over 2+ days", () => {
    assert.equal(slopePerDay([{ at: 0, v: 1 }, { at: DAY * 5, v: 2 }]), null);
    assert.equal(slopePerDay([{ at: 0, v: 1 }, { at: DAY / 2, v: 2 }, { at: DAY, v: 3 }]), null);
    assert.equal(slopePerDay([{ at: 0, v: 10 }, { at: DAY, v: 12 }, { at: 2 * DAY, v: 14 }]), 2);
  });

  test("22 GB used, +1 GB/day: ~142 days to 85 %, OK", () => {
    const s = [0, 1, 2, 3].map((d) => ({ at: NOW - (3 - d) * DAY, used: (19 + d) * GB, total: TOTAL, db: 3.7 * GB }));
    const f = forecastDisk(s);
    assert.equal(f.ok, true);
    assert.equal(Math.round(f.daysLeft), Math.round((0.85 * 193 - 22)));
    assert.match(f.detail, /\+1\.0 GB\/day, 85% in ~142 days/);
  });

  test("fast growth fails under 30 days; 80 % used fails at once; shrinking is 'not growing'", () => {
    const fast = [0, 1, 2].map((d) => ({ at: NOW - (2 - d) * DAY, used: (120 + d * 10) * GB, total: TOTAL }));
    assert.equal(forecastDisk(fast).ok, false);
    assert.equal(forecastDisk([{ at: NOW, used: 0.81 * TOTAL, total: TOTAL }]).ok, false);
    const shrink = [0, 1, 2].map((d) => ({ at: NOW - (2 - d) * DAY, used: (30 - d) * GB, total: TOTAL }));
    const f = forecastDisk(shrink);
    assert.equal(f.ok, true);
    assert.equal(f.daysLeft, Infinity);
    assert.match(f.detail, /not growing/);
  });

  test("one sample: no forecast yet, judged on usage only", () => {
    const f = forecastDisk([{ at: NOW, used: 22 * GB, total: TOTAL }]);
    assert.equal(f.daysLeft, null);
    assert.equal(f.ok, true);
    assert.match(f.detail, /not enough history yet/);
  });

  test("thresholds", () => {
    assert.deepEqual([DISK.warnUsedPct, DISK.fullPct, DISK.horizonDays, DISK.historyDays], [80, 85, 30, 30]);
  });
});

describe("check and run on PostgreSQL", () => {
  let db;
  before(async () => { db = await startPg(); });
  after(async () => { await db?.stop(); });

  test("off outside production, and when the files directory is not mounted", async () => {
    const dev = await diskForecastCheck(db.pool, { now: NOW, env: {}, ...mounted });
    assert.equal(dev.ok, true);
    assert.ok(dev.disabled);
    const r = await diskForecastCheck(db.pool, { now: NOW, env: PROD, exists: () => false });
    assert.equal(r.ok, true);
    assert.match(r.disabled, /\/srv\/files is not mounted/);
    const custom = await diskForecastCheck(db.pool, { now: NOW, env: { WATCHDOG_DISK_PATH: "/data" }, exists: (p) => p === "/data", statfs: statfsFor(22 * GB) });
    assert.equal(custom.ok, true);
    assert.ok(!custom.disabled);
    await db.pool.query("DELETE FROM watchdog_runs");
  });

  test("uses earlier runs' samples from watchdog_runs, ignores other checks and unfinished runs", async () => {
    for (const d of [3, 2, 1]) {
      const m = { at: NOW - d * DAY, used: (100 + (3 - d) * 15) * GB, total: TOTAL, db: 4 * GB };
      await db.pool.query(
        "INSERT INTO watchdog_runs (started_at, finished_at, window_hours, ok, failing, results) VALUES ($1, $1, 48, true, 0, $2)",
        [new Date(m.at), JSON.stringify([{ id: "blank_location", ok: true }, { id: "disk_forecast", ok: true, metrics: m }])]);
    }
    await db.pool.query("INSERT INTO watchdog_runs (started_at, window_hours, results) VALUES ($1, 48, $2)",
      [new Date(NOW - DAY / 2), JSON.stringify([{ id: "disk_forecast", metrics: { at: NOW - DAY / 2, used: 1, total: TOTAL } }])]);
    const r = await diskForecastCheck(db.pool, { now: NOW, env: PROD, statfs: statfsFor(145 * GB), ...mounted });
    assert.equal(r.ok, false, r.detail);
    assert.ok(r.forecast.perDay > 14 * GB && r.forecast.perDay < 16 * GB, String(r.forecast.perDay / GB));
    assert.ok(r.forecast.daysLeft < 30);
    assert.equal(r.metrics.used, 145 * GB);
    assert.ok(r.metrics.db > 0);
    assert.deepEqual(r.accounts.map((a) => a.id), ["vps"]);
  });

  test("runWatchdog stores the sample and mails the forecast line when it fails", async () => {
    const sent = [];
    const out = await runWatchdog(db.pool, { now: NOW + 60_000, env: { ...PROD, ALERT_EMAIL: "ops@example.com" }, transport: { send: async (m) => sent.push(m) },
      disk: { statfs: statfsFor(160 * GB), ...mounted } });
    const disk = out.results.find((x) => x.id === "disk_forecast");
    assert.equal(disk.ok, false);
    assert.equal(sent.length, 1);
    assert.match(sent[0].text, /Server disk filling up \(forecast\) \[disk_forecast\]: disk 82.9% used/);
    const { rows } = await db.pool.query("SELECT results FROM watchdog_runs WHERE id = $1", [out.id]);
    assert.equal(rows[0].results.find((x) => x.id === "disk_forecast").metrics.used, 160 * GB);
  });
});
