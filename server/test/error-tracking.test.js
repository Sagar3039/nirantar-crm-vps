/**
 * Error tracking (src/ops/errorTracking.js): GlitchTip / Sentry envelopes for API 500s, worker crashes and the browser
 * errors relayed by POST /v1/public/client-errors. No-op without a DSN, never throws, rate limited, deduplicated,
 * personal details and tokens scrubbed, the browser's sign-in token never forwarded.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity } from "./helpers/fixtures.js";
import { buildApp } from "../src/app.js";
import {
  createErrorTracker, parseDsn, scrub, cleanUrl, stackFrames, problemKey, installCrashHandler, MAX_PER_MINUTE, DEDUPE_MS,
} from "../src/ops/errorTracking.js";

const DSN = "http://abc123@glitchtip-web:8000/7";

function fakeFetch({ status = 200, fail = false } = {}) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, items: init.body.trim().split("\n").map((l) => JSON.parse(l)) });
    if (fail) throw new Error("connect ECONNREFUSED");
    return { ok: status < 300, status };
  };
  fn.calls = calls;
  return fn;
}

describe("DSN and scrubbing", () => {
  test("parseDsn gives the envelope URL and key; junk is null", () => {
    assert.deepEqual(parseDsn(DSN), { key: "abc123", project: "7", envelopeUrl: "http://glitchtip-web:8000/api/7/envelope/" });
    assert.equal(parseDsn("https://k@errors.example.com/sub/3").envelopeUrl, "https://errors.example.com/sub/api/3/envelope/");
    for (const bad of ["", null, "not a dsn", "http://host/1", "ftp://k@h/1"]) assert.equal(parseDsn(bad), null);
  });

  test("scrub blanks e-mails, phones, tokens, secrets and long ids", () => {
    const out = scrub("user a.b@x.com phone +91 98765 43210 jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcd Bearer abc.def password=hunter2 id QbJGv6Nt5zXrHbSt4phTxxxxxxxxxxxxxxxx");
    for (const leak of ["a.b@x.com", "98765", "eyJhbGci", "abc.def", "hunter2", "QbJGv6Nt5zXrHbSt4phT"]) assert.ok(!out.includes(leak), `${leak} leaked: ${out}`);
    assert.equal(cleanUrl("https://h/a/b?token=1#x"), "https://h/a/b");
  });

  test("stack frames: V8 and Firefox formats, oldest first", () => {
    const frames = stackFrames("Error: x\n    at inner (/app/src/a.js:10:5)\n    at /app/node_modules/f/b.js:2:1\nouter@https://h/assets/c.js?v=1:3:4");
    assert.deepEqual(frames.map((f) => [f.function, f.filename, f.lineno, f.in_app]), [
      ["outer", "https://h/assets/c.js", 3, true], ["?", "/app/node_modules/f/b.js", 2, false], ["inner", "/app/src/a.js", 10, true]]);
  });

  test("problemKey treats numbers and ids alike", () => {
    assert.equal(problemKey("E", "job 123 failed"), problemKey("E", "job 456 failed"));
  });
});

describe("tracker", () => {
  test("no DSN = no-op that never calls fetch", () => {
    const f = fakeFetch();
    const t = createErrorTracker({ dsn: "", fetchImpl: f });
    assert.equal(t.enabled, false);
    assert.equal(t.captureException(new Error("x")), false);
    assert.equal(f.calls.length, 0);
  });

  test("an exception becomes one envelope with auth header, stack and scrubbed text", async () => {
    const f = fakeFetch();
    const t = createErrorTracker({ dsn: DSN, fetchImpl: f, environment: "production", release: "abc", serverName: "vps" });
    assert.equal(t.captureException(new Error("boom for x@y.com"), { request: { method: "GET", url: "/v1/contacts?q=secret" }, tags: { route: "/v1/contacts" } }), true);
    await t.flush();
    assert.equal(f.calls.length, 1);
    const [{ url, init, items: [head, type, ev] }] = f.calls;
    assert.equal(url, "http://glitchtip-web:8000/api/7/envelope/");
    assert.match(init.headers["x-sentry-auth"], /sentry_key=abc123/);
    assert.equal(head.event_id, ev.event_id);
    assert.equal(type.type, "event");
    assert.equal(ev.environment, "production");
    assert.equal(ev.release, "abc");
    assert.equal(ev.exception.values[0].value, "boom for [email]");
    assert.ok(ev.exception.values[0].stacktrace.frames.length > 0);
    assert.equal(ev.request.url, "/v1/contacts");
    assert.equal(ev.tags.route, "/v1/contacts");
  });

  test("the same problem is sent once a minute; at most MAX_PER_MINUTE events a minute", async () => {
    let clock = 1_000_000;
    const f = fakeFetch();
    const t = createErrorTracker({ dsn: DSN, fetchImpl: f, now: () => clock });
    assert.equal(t.captureException(new Error("job 1 failed")), true);
    assert.equal(t.captureException(new Error("job 2 failed")), false, "same problem within a minute");
    clock += DEDUPE_MS;
    assert.equal(t.captureException(new Error("job 3 failed")), true, "again after a minute");
    for (let i = 0; i < MAX_PER_MINUTE + 5; i++) t.captureMessage(`distinct problem ${"x".repeat(i + 1)}`);
    await t.flush();
    assert.equal(f.calls.length, 1 + MAX_PER_MINUTE, "job 1 in the first minute, then MAX_PER_MINUTE in the second");
  });

  test("GlitchTip down or answering an error never throws", async () => {
    const logs = [];
    const t = createErrorTracker({ dsn: DSN, fetchImpl: fakeFetch({ fail: true }), log: (m) => logs.push(m) });
    assert.equal(t.captureException(new Error("a")), true);
    await t.flush();
    assert.match(logs.join("\n"), /not sent/);
    const t2 = createErrorTracker({ dsn: DSN, fetchImpl: fakeFetch({ status: 429 }), log: (m) => logs.push(m) });
    t2.captureMessage("b");
    await t2.flush();
    assert.match(logs.join("\n"), /answered 429/);
  });

  test("browser report: javascript platform, build tag, no sign-in token", async () => {
    const f = fakeFetch();
    const t = createErrorTracker({ dsn: DSN, fetchImpl: f });
    t.captureClientError({ name: "TypeError", message: "x is undefined", stack: "f@https://crm/assets/a.js:1:2", url: "https://crm/contacts?id=1", build: "b1", idToken: "eyJsecret.secret.secret" });
    await t.flush();
    const ev = f.calls[0].items[2];
    assert.equal(ev.platform, "javascript");
    assert.equal(ev.tags.build, "b1");
    assert.equal(ev.tags.signed_in, "yes");
    assert.equal(ev.request.url, "https://crm/contacts");
    assert.ok(!JSON.stringify(ev).includes("eyJsecret"));
  });

  test("crash handler reports, waits, then exits 1; not installed when disabled", async () => {
    const proc = new EventEmitter();
    const f = fakeFetch();
    const exits = [];
    const t = createErrorTracker({ dsn: DSN, fetchImpl: f });
    assert.equal(installCrashHandler(createErrorTracker({ dsn: "" }), { proc }), false);
    assert.equal(proc.listenerCount("uncaughtException"), 0);
    const origError = console.error;
    console.error = () => {};
    try {
      assert.equal(installCrashHandler(t, { proc, exit: (c) => exits.push(c), label: "worker" }), true);
      proc.emit("uncaughtException", new Error("crash"));
      await new Promise((r) => setTimeout(r, 20));
    } finally { console.error = origError; }
    assert.deepEqual(exits, [1]);
    assert.equal(f.calls[0].items[2].level, "fatal");
    assert.equal(f.calls[0].items[2].tags.process, "worker");
  });
});

describe("API wiring", () => {
  let db, app;
  const captured = { exceptions: [], client: [] };
  const tracker = {
    enabled: true,
    captureException: (err, ctx) => captured.exceptions.push({ err, ctx }),
    captureMessage: () => true,
    captureClientError: (r) => captured.client.push(r),
    flush: async () => {},
  };
  before(async () => {
    db = await startPg();
    app = buildApp({ pool: db.pool, identity: fakeIdentity(), hub: null, config: { logger: false, streamSecret: "s", corsOrigins: [], errorTracker: tracker } });
    app.get("/v1/test-boom/:id", async () => { throw new Error("database exploded"); });
    await app.ready();
  });
  after(async () => { await app?.close(); await db?.stop(); });

  test("an unexpected error (500) is captured with the route pattern, not the address", async () => {
    const r = await app.inject({ method: "GET", url: "/v1/test-boom/123?email=a@b.com" });
    assert.equal(r.statusCode, 500);
    assert.equal(captured.exceptions.length, 1);
    assert.equal(captured.exceptions[0].err.message, "database exploded");
    assert.equal(captured.exceptions[0].ctx.request.url, "/v1/test-boom/:id");
  });

  test("a 4xx is not captured", async () => {
    const before = captured.exceptions.length;
    const r = await app.inject({ method: "GET", url: "/v1/contacts" });
    assert.ok(r.statusCode >= 400 && r.statusCode < 500);
    assert.equal(captured.exceptions.length, before);
  });

  test("browser errors posted to /v1/public/client-errors are relayed without the token", async () => {
    const r = await app.inject({ method: "POST", url: "/v1/public/client-errors", headers: { "content-type": "text/plain" },
      payload: JSON.stringify({ name: "TypeError", message: "x", stack: "s", url: "https://crm/x", build: "b", idToken: "tok" }) });
    assert.equal(r.statusCode, 204);
    assert.equal(captured.client.length, 1);
    assert.equal(captured.client[0].idToken, true);
    assert.ok(!JSON.stringify(captured.client[0]).includes("tok\""));
  });
});
