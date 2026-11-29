/** Operations + HTTP hardening: status page, heartbeat, backend switch / freeze, headers, request ids, public limits. */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { beat, problems, queueStatus } from "../src/ops/status.js";
import { createIpLimiter, redactUrl, realIp } from "../src/lib/httpSecurity.js";

let db;
let app;
before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: "s", corsOrigins: [], publicIpLimitPerMinute: 5, backendConfig: undefined } });
  await app.ready();
});
after(async () => {
  await app?.close();
  await db?.stop();
});

test("GET /v1/admin/status: platform admins only; queues, worker heartbeat and problems", async () => {
  assert.equal((await app.inject({ method: "GET", url: "/v1/admin/status", headers: auth("agencyOwner") })).statusCode, 403);
  let r = await app.inject({ method: "GET", url: "/v1/admin/status", headers: auth("platform") });
  assert.equal(r.statusCode, 200, r.body);
  let s = r.json();
  assert.ok(s.problems.includes("no worker heartbeat"));
  for (const k of ["outbox", "jobs", "workflowRuns", "email", "scheduledMessages", "billingNotices", "database", "api", "backend"]) assert.ok(s[k], k);
  await beat(db.pool, "worker", { test: true });
  // available_at in the future: the row counts as pending but no outbox worker runs in this test anyway
  await db.pool.query("INSERT INTO outbox (sub_account_id, topic, entity_type, entity_id, created_at, available_at) VALUES ('S1', 'contact.created', 'contact', 'c1', now() - interval '20 minutes', now() + interval '1 hour')");
  s = (await app.inject({ method: "GET", url: "/v1/admin/status", headers: auth("platform") })).json();
  assert.equal(s.workers[0].name, "worker");
  assert.ok(s.outbox.pending >= 1);
  assert.ok(s.problems.some((p) => p.startsWith("outbox lag")), JSON.stringify(s.problems));
  assert.ok(!s.problems.includes("no worker heartbeat"));
});

test("problems(): thresholds", async () => {
  const s = await queueStatus(db.pool);
  const late = { ...s, workers: [{ name: "worker", ageS: 500 }], outbox: { pending: 0, oldestPendingS: 0 } };
  assert.deepEqual(problems(late), ["worker heartbeat 500 s old"]);
});

test("backend config: public read, write freeze refuses changes (423) but not reads", async () => {
  await db.pool.query("UPDATE backend_config SET pg_accounts = '{S1}', frozen_accounts = '{S1}' WHERE id = 'default'");
  const app2 = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: "s", corsOrigins: [] } });
  await app2.ready();
  try {
    const c = await app2.inject({ method: "GET", url: "/v1/public/backend-config" });
    assert.equal(c.statusCode, 200);
    assert.deepEqual(c.json().pgAccounts, ["S1"]);
    assert.deepEqual(c.json().frozenAccounts, ["S1"]);
    const w = await app2.inject({ method: "POST", url: "/v1/accounts/S1/contacts", headers: auth("agencyOwner"), payload: { first_name: "A" } });
    assert.equal(w.statusCode, 423, w.body);
    const rd = await app2.inject({ method: "GET", url: "/v1/accounts/S1/contacts", headers: auth("agencyOwner") });
    assert.equal(rd.statusCode, 200, rd.body);
  } finally {
    await app2.close();
    await db.pool.query("UPDATE backend_config SET pg_accounts = '{}', frozen_accounts = '{}' WHERE id = 'default'");
  }
});

test("headers: request id echoed (Caddy's or new), nosniff, CSP on JSON, no-store on signed-in answers", async () => {
  const r = await app.inject({ method: "GET", url: "/v1/me", headers: { ...auth("agencyOwner"), "x-request-id": "caddy-req-12345678" } });
  assert.equal(r.headers["x-request-id"], "caddy-req-12345678");
  assert.equal(r.headers["x-content-type-options"], "nosniff");
  assert.match(String(r.headers["content-security-policy"]), /frame-ancestors 'none'/);
  assert.equal(r.headers["cache-control"], "no-store");
  const h = await app.inject({ method: "GET", url: "/healthz", headers: { "x-request-id": "bad id with spaces" } });
  assert.match(String(h.headers["x-request-id"]), /^[0-9a-f-]{36}$/);
});

test("public routes: per-IP limit (429 + retry-after); signed-in routes and other IPs not affected", async () => {
  const hitIt = (ip) => app.inject({ method: "GET", url: "/v1/public/appointments/nope", headers: { "x-real-ip": ip } });
  for (let i = 0; i < 5; i++) assert.notEqual((await hitIt("203.0.113.9")).statusCode, 429);
  const r = await hitIt("203.0.113.9");
  assert.equal(r.statusCode, 429);
  assert.ok(Number(r.headers["retry-after"]) >= 1);
  assert.notEqual((await hitIt("203.0.113.10")).statusCode, 429);
  assert.equal((await app.inject({ method: "GET", url: "/v1/me", headers: { ...auth("agencyOwner"), "x-real-ip": "203.0.113.9" } })).statusCode, 200);
});

test("helpers: limiter window, real ip, URL redaction for logs", () => {
  let t = 0;
  const l = createIpLimiter({ limit: 2, windowMs: 1000, now: () => t });
  assert.equal(l.take("a").ok, true);
  assert.equal(l.take("a").ok, true);
  assert.equal(l.take("a").ok, false);
  t = 1500;
  assert.equal(l.take("a").ok, true);
  assert.equal(realIp({ headers: { "x-real-ip": "1.2.3.4", "x-forwarded-for": "9.9.9.9" } }), "1.2.3.4");
  assert.equal(realIp({ headers: { "x-forwarded-for": "9.9.9.9, 10.0.0.1" } }), "9.9.9.9");
  assert.equal(redactUrl("/v1/hooks/workflows/abc/s3cret?x=1"), "/v1/hooks/workflows/abc/***?x=1");
  assert.equal(redactUrl("/v1/accounts/S1/stream?ticket=abc.def&last_event_id=5"), "/v1/accounts/S1/stream?ticket=***&last_event_id=5");
  assert.equal(redactUrl("/v1/files/a/b.png?exp=1&sig=zzz"), "/v1/files/a/b.png?exp=1&sig=***");
  assert.equal(redactUrl("/unsubscribe/tok123"), "/unsubscribe/***");
});

test("CSP report-only reports: both browser formats folded into counts without query strings; platform admins read them", async () => {
  const { parseCspReports, blockedOrigin, pagePath } = await import("../src/ops/csp.js");
  assert.equal(blockedOrigin("https://evil.example/x.js?token=abc"), "https://evil.example");
  assert.equal(blockedOrigin("inline"), "inline");
  assert.equal(blockedOrigin("data:image/png;base64,AAAA"), "data:");
  assert.equal(pagePath("https://app.test/account/QbJGv6Nt5zXrHbSt4phT/contacts?q=ravi@example.com#x"), "/account/:id/contacts");
  assert.deepEqual(parseCspReports("not json"), []);
  const legacy = JSON.stringify({ "csp-report": { "document-uri": "https://app.test/account/QbJGv6Nt5zXrHbSt4phT/dashboard?x=1", "effective-directive": "script-src-elem", "blocked-uri": "https://cdn.other.test/lib.js?k=1", disposition: "report" } });
  const modern = JSON.stringify([{ type: "csp-violation", body: { documentURL: "https://app.test/account/QbJGv6Nt5zXrHbSt4phT/dashboard", effectiveDirective: "script-src-elem", blockedURL: "https://cdn.other.test/other.js", disposition: "report" } },
    { type: "deprecation", body: { id: "x" } }]);
  const post = (payload, type, ip) => app.inject({ method: "POST", url: "/v1/public/csp-report", headers: { "content-type": type, "x-real-ip": ip }, payload });
  assert.equal((await post(legacy, "application/csp-report", "10.8.0.1")).statusCode, 204);
  assert.equal((await post(modern, "application/reports+json", "10.8.0.2")).statusCode, 204);
  assert.equal((await post("{bad", "application/json", "10.8.0.3")).statusCode, 204, "a broken report is ignored, never an error");
  const { rows } = await db.pool.query("SELECT directive, blocked, document_path, count FROM csp_reports");
  assert.deepEqual(rows, [{ directive: "script-src-elem", blocked: "https://cdn.other.test", document_path: "/account/:id/dashboard", count: 2 }]);
  assert.equal((await app.inject({ method: "GET", url: "/v1/admin/csp-reports", headers: auth("agencyOwner") })).statusCode, 403);
  const r = await app.inject({ method: "GET", url: "/v1/admin/csp-reports", headers: auth("platform") });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().reports[0].count, 2);
});
