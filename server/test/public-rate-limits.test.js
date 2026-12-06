/**
 * Public endpoints: rate limits and lockouts (security agent, 2026-12-06).
 *   - Web forms (/submitForm): 6 a minute per address was the only cap, so one address could send ~8,600 contacts a
 *     day into a sub-account; now also 200 a day per address.
 *   - Support satisfaction survey (/v1/public/support/feedback): 30 calls a minute per address, and 10 invalid links in
 *     an hour lock the address out for the hour; the link check compares in constant time.
 *   - Appointment links (/v1/public/appointments/:token): 20 invalid links in an hour lock the address out.
 *   - lib/rateLimit.js day / hour windows survive the shared pruning (the access-request daily cap was stored as a
 *     plain bucket and deleted 10 minutes after midnight UTC, so it never held).
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity } from "./helpers/fixtures.js";
import { buildApp } from "../src/app.js";
import { hit, failures, ipHash, DAY, HOUR } from "../src/lib/rateLimit.js";
import { csatToken, readCsatToken } from "../src/support/desk/inbox.js";
import { BAD_APPOINTMENT_LINKS_PER_HOUR } from "../src/calendars/routes.js";

let db;
let app;

before(async () => {
  db = await startPg();
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null,
    config: { logger: false, streamSecret: "s", corsOrigins: [], supportDeskSecret: "desk-secret-for-tests" } });
  await app.ready();
});
after(async () => { await app?.close(); await db?.stop(); });

const from = (ip) => ({ "x-real-ip": ip });

test("web form: an address over 200 submissions today is refused until tomorrow", async () => {
  const ip = "203.0.113.10";
  const day = new Date(Math.floor(Date.now() / DAY) * DAY);
  await db.pool.query("INSERT INTO rate_limits (bucket, key, window_start, count) VALUES ('form_ip@86400s', $1, $2, 200)", [ipHash(ip), day]);
  const res = await app.inject({ method: "POST", url: "/submitForm", headers: from(ip), payload: { accountId: "acc1", formId: "form1", answers: {} } });
  assert.equal(res.statusCode, 429, res.body);
  assert.match(res.json().error, /today/);
  const other = await app.inject({ method: "POST", url: "/submitForm", headers: from("203.0.113.11"), payload: { accountId: "acc1", formId: "form1", answers: {} } });
  assert.notEqual(other.statusCode, 429, "another address is not affected");
});

test("survey links: 10 invalid links in an hour lock the address out; others are unaffected", async () => {
  const ip = "203.0.113.20";
  for (let i = 0; i < 10; i++) {
    const r = await app.inject({ method: "GET", url: `/v1/public/support/feedback?t=case${i}.000000000000000000000000`, headers: from(ip) });
    assert.equal(r.statusCode, 404, `attempt ${i + 1}`);
  }
  const locked = await app.inject({ method: "POST", url: "/v1/public/support/feedback", headers: from(ip), payload: { t: "x.000000000000000000000000", score: 5 } });
  assert.equal(locked.statusCode, 429);
  const other = await app.inject({ method: "GET", url: "/v1/public/support/feedback?t=y.000000000000000000000000", headers: from("203.0.113.21") });
  assert.equal(other.statusCode, 404);
});

test("survey links: 30 calls a minute per address", async () => {
  const ip = "203.0.113.30";
  let last;
  for (let i = 0; i < 31; i++) last = await app.inject({ method: "GET", url: "/v1/public/support/feedback?t=", headers: from(ip) });
  assert.equal(last.statusCode, 429);
});

test("survey link check: right link accepted, wrong or altered links refused", () => {
  const t = csatToken("k", "case_1");
  assert.equal(readCsatToken("k", t), "case_1");
  assert.equal(readCsatToken("other", t), null);
  assert.equal(readCsatToken("k", `${t.slice(0, -1)}${t.endsWith("0") ? "1" : "0"}`), null);
  assert.equal(readCsatToken("k", "case_1.short"), null);
  assert.equal(readCsatToken(null, t), null);
});

test("appointment links: repeated invalid links lock the address out for the hour", async () => {
  const ip = "203.0.113.40";
  for (let i = 0; i < BAD_APPOINTMENT_LINKS_PER_HOUR; i++) {
    const r = await app.inject({ method: "GET", url: `/v1/public/appointments/bad-token-${i}`, headers: from(ip) });
    assert.equal(r.statusCode, 404, `attempt ${i + 1}: ${r.body}`);
  }
  const locked = await app.inject({ method: "POST", url: "/v1/public/appointments/bad-token-x/cancel", headers: from(ip), payload: {} });
  assert.equal(locked.statusCode, 429, locked.body);
  const other = await app.inject({ method: "GET", url: "/v1/public/appointments/bad-token-y", headers: from("203.0.113.41") });
  assert.equal(other.statusCode, 404);
});

test("day and hour windows survive the shared pruning; minute windows do not", async () => {
  const now = Date.now();
  await hit(db.pool, "t_day", "k", 5, { windowMs: DAY, now });
  await hit(db.pool, "t_hour", "k", 5, { windowMs: HOUR, now });
  await db.pool.query("INSERT INTO rate_limits (bucket, key, window_start, count) VALUES ('t_min', 'k', now() - interval '20 minutes', 1)");
  await db.pool.query(`UPDATE rate_limits SET window_start = window_start - interval '30 minutes' WHERE bucket IN ('t_day@86400s', 't_hour@3600s')`);
  // The pruning statement lib/rateLimit.js runs now and then.
  await db.pool.query(`DELETE FROM rate_limits WHERE window_start < now() - interval '2 days'
                        OR (window_start < now() - interval '10 minutes' AND position('@' in bucket) = 0)`);
  const { rows } = await db.pool.query("SELECT bucket FROM rate_limits WHERE bucket LIKE 't\\_%' ORDER BY bucket");
  assert.deepEqual(rows.map((r) => r.bucket), ["t_day@86400s", "t_hour@3600s"]);
  assert.equal(await failures(db.pool, "t_min", "k"), 0);
  const second = await hit(db.pool, "t_day2", "k", 1, { windowMs: DAY, now });
  assert.equal(second.ok, true);
  assert.equal((await hit(db.pool, "t_day2", "k", 1, { windowMs: DAY, now })).ok, false, "a day window counts across minutes");
  assert.equal(await failures(db.pool, "t_day2", "k", { windowMs: DAY, now }), 2);
});
