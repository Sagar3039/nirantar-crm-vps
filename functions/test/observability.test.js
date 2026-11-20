/**
 * Observability endpoints (functions/src/observability.js): the browser error intake (reportClientError) and the
 * uptime check (healthz). Covers payload checks and caps, secret / personal-data scrubbing, the Error Reporting log
 * format, origin checks, per-IP / per-user / overall rate limits and the health check's caching and timeout.
 * No network, no Firestore: token verification, the log writer, the clock and the Firestore probe are stubs.
 * Run: cd functions && node --test test/observability.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

process.env.GCLOUD_PROJECT = "nirantarcrm";

const obs = require("../src/observability");
const {
  LIMITS, CAPS, createRateLimiter, clientIp, isAllowedOrigin, redactPath, stripUrl, scrubText, formatStack, parseReport,
  buildLogEntry, createReportHandler, createHealthHandler,
} = obs;

const ORIGIN = "https://nirantarcrm.web.app";
const ENV = { GCLOUD_PROJECT: "nirantarcrm" };
const ERROR_TYPE = "type.googleapis.com/google.devtools.clouderrorreporting.v1beta1.ReportedErrorEvent";

function fakeRes() {
  const res = { statusCode: 200, headers: {}, body: undefined, ended: false };
  res.set = (k, v) => { res.headers[String(k).toLowerCase()] = String(v); return res; };
  res.status = (code) => { res.statusCode = code; return res; };
  res.end = (body) => { res.body = body; res.ended = true; return res; };
  res.send = res.end;
  res.json = (value) => { res.body = JSON.stringify(value); res.ended = true; return res; };
  return res;
}

const goodReport = (over = {}) => ({
  source: "error",
  kind: "error",
  name: "TypeError",
  message: "x is not a function",
  stack: "TypeError: x is not a function\n    at save (https://nirantarcrm.web.app/assets/Contacts-AbCdEf12.js:1:2345)\n    at onClick (https://nirantarcrm.web.app/assets/index-ZyXwVu98.js:9:10)",
  url: "https://nirantarcrm.web.app/account/acc_1/contacts",
  build: "20261119-1432-695366c",
  accountId: "acc_1",
  ...over,
});

function postReq(body, { ip = "203.0.113.7", origin = ORIGIN, method = "POST", headers = {} } = {}) {
  const raw = body === undefined ? undefined : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
  return {
    method,
    headers: { ...(origin ? { origin } : {}), "x-forwarded-for": ip, "user-agent": "Mozilla/5.0 (test)", ...headers },
    rawBody: raw,
    body: raw ? raw.toString() : undefined,
  };
}

function harness({ verifyIdToken, env = ENV } = {}) {
  const lines = [];
  const clock = { t: Date.parse("2026-11-19T12:00:00Z") };
  const verified = [];
  const handler = createReportHandler({
    verifyIdToken: verifyIdToken || (async (token) => { verified.push(token); if (token === TOKEN) return { uid: "user_1" }; throw new Error("bad token"); }),
    writeLine: (line) => lines.push(line),
    now: () => clock.t,
    env,
  });
  const send = async (body, opts) => { const res = fakeRes(); await handler(postReq(body, opts), res); return res; };
  const entries = () => lines.map((l) => JSON.parse(l));
  return { handler, send, lines, entries, clock, verified };
}

const TOKEN = "eyJhbGciOiJSUzI1NiJ9.eyJ1aWQiOiJ1c2VyXzEifQ.c2lnbmF0dXJl";

// ---------------------------------------------------------------- rate limiter

test("rate limiter: allows up to the limit per key, then refuses until the window passes", () => {
  let t = 0;
  const rl = createRateLimiter({ limit: 3, windowMs: 1000, now: () => t });
  assert.deepStrictEqual([1, 2, 3, 4].map(() => rl.take("a")), [true, true, true, false]);
  assert.strictEqual(rl.take("b"), true, "another key has its own count");
  t = 999;
  assert.strictEqual(rl.take("a"), false);
  t = 1000;
  assert.strictEqual(rl.take("a"), true, "a new window starts");
});

test("rate limiter: a full table drops expired keys, and refuses new keys when none have expired", () => {
  let t = 0;
  const rl = createRateLimiter({ limit: 5, windowMs: 1000, maxKeys: 3, now: () => t });
  for (const k of ["a", "b", "c"]) assert.strictEqual(rl.take(k), true);
  assert.strictEqual(rl.take("d"), false, "table is full of live keys: new callers are refused, memory does not grow");
  assert.strictEqual(rl.take("a"), true, "known keys still count normally");
  assert.strictEqual(rl.size(), 3);
  t = 1500;
  assert.strictEqual(rl.take("d"), true, "expired keys were cleared to make room");
  assert.strictEqual(rl.size(), 1);
});

test("clientIp: uses the last X-Forwarded-For entry (the one Google adds), not what the caller sent", () => {
  assert.strictEqual(clientIp({ headers: { "x-forwarded-for": "1.1.1.1, 2.2.2.2 , 203.0.113.9" } }), "203.0.113.9");
  assert.strictEqual(clientIp({ headers: { "x-forwarded-for": "203.0.113.9" } }), "203.0.113.9");
  assert.strictEqual(clientIp({ headers: {}, socket: { remoteAddress: "10.0.0.1" } }), "10.0.0.1");
  assert.strictEqual(clientIp({ headers: {} }), "unknown");
  assert.strictEqual(clientIp({ headers: { "x-forwarded-for": "x".repeat(500) } }).length, 64);
});

// ---------------------------------------------------------------- origins

test("origins: only our own web origins are accepted", () => {
  for (const ok of ["https://nirantarcrm.web.app", "https://nirantarcrm.firebaseapp.com", "https://nirantarcrm--pr-12-abc123.web.app"]) {
    assert.strictEqual(isAllowedOrigin(ok, ENV), true, ok);
  }
  for (const bad of [
    "", "null", "https://evil.example", "http://nirantarcrm.web.app", "https://nirantarcrm.web.app.evil.example",
    "https://evil--nirantarcrm.web.app", "https://nirantarcrmx.web.app", "https://nirantarcrm--x.web.app.evil.example",
    "http://localhost:5173", "http://127.0.0.1:5173", `https://${"a".repeat(300)}.web.app`,
  ]) {
    assert.strictEqual(isAllowedOrigin(bad, ENV), false, bad);
  }
});

test("origins: APP_BASE_URL adds custom app domains; localhost only inside the emulator", () => {
  const env = { ...ENV, APP_BASE_URL: "https://app.example.com/, https://crm.example.org/some/path ,not-a-url" };
  assert.strictEqual(isAllowedOrigin("https://app.example.com", env), true);
  assert.strictEqual(isAllowedOrigin("https://crm.example.org", env), true);
  assert.strictEqual(isAllowedOrigin("https://other.example.com", env), false);
  assert.strictEqual(isAllowedOrigin("http://localhost:5173", { ...ENV, FUNCTIONS_EMULATOR: "true" }), true);
  assert.strictEqual(isAllowedOrigin("http://localhost:5173.evil.example", { ...ENV, FUNCTIONS_EMULATOR: "true" }), false);
});

// ---------------------------------------------------------------- scrubbing

test("stripUrl: drops query strings and fragments, keeps a stack frame's line and column", () => {
  assert.strictEqual(stripUrl("https://nirantarcrm.web.app/login?mode=signIn&oobCode=SECRET#frag"), "https://nirantarcrm.web.app/login");
  assert.strictEqual(stripUrl("https://nirantarcrm.web.app/signup?ref=PARTNER1"), "https://nirantarcrm.web.app/signup");
  assert.strictEqual(stripUrl("https://nirantarcrm.web.app/assets/index-AbCdEf12.js:1:2345"), "https://nirantarcrm.web.app/assets/index-AbCdEf12.js:1:2345");
  assert.strictEqual(stripUrl("https://nirantarcrm.web.app/assets/a.js?token=123456:7:8"), "https://nirantarcrm.web.app/assets/a.js");
  assert.strictEqual(stripUrl("https://nirantarcrm.web.app/assets/AccountWorkflowBuilderWithAVeryLongName-AbCdEf12.js:1:2"), "https://nirantarcrm.web.app/assets/AccountWorkflowBuilderWithAVeryLongName-AbCdEf12.js:1:2");
  assert.strictEqual(stripUrl("javascript:alert(1)"), "");
  assert.strictEqual(stripUrl(""), "");
});

test("redactPath: links whose path is the secret never keep it", () => {
  assert.strictEqual(redactPath("/sign/AbC-dEf_123"), "/sign/[redacted]");
  assert.strictEqual(redactPath("/appointment/appt123.Zm9vYmFy_-"), "/appointment/[redacted]");
  assert.strictEqual(redactPath("/join/inv_abc-DEF_1"), "/join/[redacted]");
  assert.strictEqual(redactPath("/invite/tok/extra"), "/invite/[redacted]/extra");
  assert.strictEqual(redactPath("/pay/invoice/0a1b2c"), "/pay/invoice/[redacted]");
  assert.strictEqual(redactPath(`/anything/${"a1B2".repeat(10)}`), "/anything/[redacted]");
  assert.strictEqual(redactPath("/account/acc_1/contacts/c_123"), "/account/acc_1/contacts/c_123");
  assert.strictEqual(redactPath("/book/acct/discovery-call"), "/book/acct/discovery-call");
});

test("scrubText: blanks e-mail addresses, sign-in tokens, phone numbers and long random strings", () => {
  const out = scrubText(`Could not save bob.smith+x@example.co.uk (call +1 (415) 555-0100) token ${TOKEN} key ${"k9".repeat(20)} see https://nirantarcrm.web.app/pay/invoice/tok123?sig=abc`, { numbers: true });
  assert.strictEqual(out, "Could not save [email] (call [number]) token [token] key [redacted] see https://nirantarcrm.web.app/pay/invoice/[redacted]");
  // Stack lines keep :line:column and file names (numbers are only blanked in messages).
  assert.strictEqual(scrubText("    at save (https://nirantarcrm.web.app/assets/Contacts-AbCdEf12.js:1:1234567)"), "    at save (https://nirantarcrm.web.app/assets/Contacts-AbCdEf12.js:1:1234567)");
  assert.strictEqual(scrubText("Minified React error #310 at position 12345", { numbers: true }), "Minified React error #310 at position 12345");
});

// ---------------------------------------------------------------- parseReport

test("parseReport: accepts a normal report and keeps only the known fields", () => {
  const parsed = parseReport(Buffer.from(JSON.stringify({ ...goodReport(), uid: "attacker", user: "attacker", extra: { nested: true }, severity: "DEBUG" })));
  assert.strictEqual(parsed.ok, true);
  assert.deepStrictEqual(Object.keys(parsed.report).sort(), ["accountId", "build", "componentStack", "kind", "message", "name", "source", "stack", "url"]);
  assert.strictEqual(parsed.report.name, "TypeError");
  assert.strictEqual(parsed.report.url, "https://nirantarcrm.web.app/account/acc_1/contacts");
  assert.strictEqual(parsed.idToken, "");
});

test("parseReport: refuses oversized, malformed and mistyped payloads", () => {
  assert.deepStrictEqual(parseReport(Buffer.alloc(LIMITS.bodyBytes + 1, "a")), { ok: false, status: 413 });
  assert.deepStrictEqual(parseReport(JSON.stringify(goodReport({ stack: "x".repeat(LIMITS.bodyBytes) }))), { ok: false, status: 413 });
  assert.deepStrictEqual(parseReport({ message: "m", stack: "x".repeat(LIMITS.bodyBytes) }), { ok: false, status: 413 });
  for (const bad of ["", "not json", "[]", "null", "42", '"text"', "{}", JSON.stringify({ message: "" }), JSON.stringify({ message: "   " })]) {
    assert.deepStrictEqual(parseReport(bad), { ok: false, status: 400 }, bad);
  }
  for (const bad of [{ message: 42 }, { message: ["a"] }, { message: "m", stack: { a: 1 } }, { message: "m", name: 7 }, { message: "m", url: [] },
    { message: "m", source: "console" }, { message: "m", kind: "warning" }, { message: "m", idToken: { a: 1 } }]) {
    assert.deepStrictEqual(parseReport(JSON.stringify(bad)), { ok: false, status: 400 }, JSON.stringify(bad));
  }
  assert.deepStrictEqual(parseReport(undefined), { ok: false, status: 400 });
});

test("parseReport: every field is capped", () => {
  const { report } = parseReport(JSON.stringify({
    message: "word ".repeat(300),
    name: "N".repeat(200),
    stack: Array.from({ length: 45 }, (_, i) => `    at fn${i} (https://nirantarcrm.web.app/assets/a.js:${i}:1) ${"p".repeat(i < 2 ? 400 : 150)}`).join("\n"),
    componentStack: Array.from({ length: 100 }, (_, i) => `    at Comp${i}`).join("\n"),
    url: `https://nirantarcrm.web.app/${"seg/".repeat(150)}`,
    build: "b".repeat(41),
    accountId: "a".repeat(65),
  }));
  assert.strictEqual(report.message.length, CAPS.message);
  assert.strictEqual(report.name, "N".repeat(CAPS.name));
  assert.ok(report.stack.length <= CAPS.stack);
  assert.ok(report.stack.split("\n").length <= CAPS.stackLines);
  assert.ok(report.stack.split("\n").every((l) => l.length <= CAPS.line));
  assert.ok(report.componentStack.length <= CAPS.componentStack);
  assert.ok(report.url.length <= CAPS.url);
  assert.strictEqual(report.build, "unknown");
  assert.strictEqual(report.accountId, "");
  assert.ok(JSON.stringify(report).length < LIMITS.bodyBytes);
});

test("parseReport: cleans secrets, personal details and control characters even if the browser did not", () => {
  const sep = String.fromCharCode(0x2028);
  const { report } = parseReport(JSON.stringify({
    message: `Saving bob@example.com failed\n\u0000\u001b[31m second line${sep}third https://nirantarcrm.web.app/login?oobCode=SECRET`,
    name: "Type Error<script>",
    stack: "Error: x\r\n    at f (https://nirantarcrm.web.app/sign/SIGNTOKEN123?sig=abc:3:4)\u0007\n    at g (https://nirantarcrm.web.app/assets/a.js:1:2)",
    url: "https://nirantarcrm.web.app/appointment/appt123.Zm9v?email=bob@example.com#x",
    accountId: "acc 1; drop",
    build: "v1 beta",
  }));
  assert.strictEqual(report.message, "Saving [email] failed [31m second line third https://nirantarcrm.web.app/login");
  assert.strictEqual(report.name, "Error");
  assert.strictEqual(report.stack, "Error: x\n    at f (https://nirantarcrm.web.app/sign/[redacted])\n    at g (https://nirantarcrm.web.app/assets/a.js:1:2)");
  assert.strictEqual(report.url, "https://nirantarcrm.web.app/appointment/[redacted]");
  assert.strictEqual(report.accountId, "");
  assert.strictEqual(report.build, "unknown");
  for (const bad of ["javascript:alert(1)", "ftp://x/y", "not a url", "x".repeat(3000)]) {
    assert.strictEqual(parseReport(JSON.stringify({ message: "m", url: bad })).report.url, "", bad);
  }
});

test("parseReport: an ID token is only passed on when it looks like one", () => {
  assert.strictEqual(parseReport(JSON.stringify({ message: "m", idToken: TOKEN })).idToken, TOKEN);
  assert.strictEqual(parseReport(JSON.stringify({ message: "m", idToken: "not-a-token" })).idToken, "");
  assert.strictEqual(parseReport(JSON.stringify({ message: "m", idToken: `a.b.${"c".repeat(CAPS.idToken)}` })).idToken, "");
  assert.ok(!("idToken" in parseReport(JSON.stringify({ message: "m", idToken: TOKEN })).report), "the token never becomes part of the report");
});

// ---------------------------------------------------------------- log entry

test("formatStack: Chrome stacks pass through, Firefox / Safari stacks are converted, junk lines are dropped", () => {
  assert.strictEqual(
    formatStack("TypeError", "x is not a function", "TypeError: x is not a function\n    at save (https://a.web.app/assets/a.js:1:2)\n  at async Promise.all (index 0)"),
    "TypeError: x is not a function\n    at save (https://a.web.app/assets/a.js:1:2)\n    at async Promise.all (index 0)"
  );
  assert.strictEqual(
    formatStack("TypeError", "x", "save@https://a.web.app/assets/a.js:1:2\n@https://a.web.app/assets/b.js:3:4\npromiseReactionJob@[native code]\nhttps://a.web.app/assets/c.js:5:6"),
    "TypeError: x\n    at save (https://a.web.app/assets/a.js:1:2)\n    at <anonymous> (https://a.web.app/assets/b.js:3:4)\n    at <anonymous> (https://a.web.app/assets/c.js:5:6)"
  );
  assert.strictEqual(formatStack("Error", "no stack", ""), "Error: no stack");
});

test("buildLogEntry: Cloud Error Reporting format, one JSON line", () => {
  const { report } = parseReport(JSON.stringify(goodReport({ componentStack: "\n    at Contacts\n    at Layout" })));
  const entry = buildLogEntry({ report, uid: "user_1", userAgent: "Mozilla/5.0\r\n(injected)", time: new Date("2026-11-19T12:00:00Z") });
  assert.strictEqual(entry["@type"], ERROR_TYPE);
  assert.strictEqual(entry.severity, "ERROR");
  assert.strictEqual(entry.eventTime, "2026-11-19T12:00:00.000Z");
  assert.ok(entry.message.startsWith("TypeError: x is not a function\n    at save (https://nirantarcrm.web.app/assets/Contacts-AbCdEf12.js:1:2345)"));
  assert.deepStrictEqual(entry.serviceContext, { service: "web-client", version: "20261119-1432-695366c" });
  assert.deepStrictEqual(entry.context, {
    httpRequest: { url: "https://nirantarcrm.web.app/account/acc_1/contacts", userAgent: "Mozilla/5.0 (injected)" },
    user: "user_1",
  });
  assert.deepStrictEqual(entry.client, { source: "error", kind: "error", accountId: "acc_1", componentStack: "    at Contacts\n    at Layout" });
  const line = JSON.stringify(entry);
  assert.ok(!/[\r\n]/.test(line), "a single log line");
  assert.ok(!("user" in buildLogEntry({ report }).context), "no user when nobody is signed in");
  assert.strictEqual(buildLogEntry({ report, userAgent: "u".repeat(2000) }).context.httpRequest.userAgent.length, CAPS.userAgent);
  assert.ok(!("reportLocation" in entry.context), "a stack trace says where it happened");
});

test("buildLogEntry: a report without stack frames carries context.reportLocation (string throws, non-Error rejections)", () => {
  const at = (over) => buildLogEntry({ report: parseReport(JSON.stringify(goodReport(over))).report }).context.reportLocation;
  // Shape from https://cloud.google.com/error-reporting/docs/formatting-error-messages: filePath, lineNumber, functionName.
  assert.deepStrictEqual(at({ source: "unhandledrejection", name: "Error", message: "Request failed", stack: "" }), {
    filePath: "https://nirantarcrm.web.app/account/acc_1/contacts", lineNumber: 0, functionName: "unhandledrejection",
  });
  assert.deepStrictEqual(at({ stack: "Error: thrown string\n[native code]", url: "" }), { filePath: "unknown", lineNumber: 0, functionName: "error" });
  // the page URL used is the cleaned one: no query string, secret paths redacted
  assert.strictEqual(at({ stack: undefined, url: "https://nirantarcrm.web.app/sign/SECRETTOKEN?email=a@b.co" }).filePath, "https://nirantarcrm.web.app/sign/[redacted]");
  // Firefox / Safari frames count as frames too
  assert.strictEqual(at({ stack: "save@https://nirantarcrm.web.app/assets/a.js:1:2" }), undefined);
  assert.strictEqual(at({}), undefined);
});

// ---------------------------------------------------------------- reportClientError handler

test("report: an accepted report writes exactly one Error Reporting line and answers 204 with no body", async () => {
  const h = harness();
  const res = await h.send(goodReport());
  assert.strictEqual(res.statusCode, 204);
  assert.strictEqual(res.body, undefined);
  assert.strictEqual(res.headers["access-control-allow-origin"], ORIGIN);
  assert.strictEqual(res.headers["cache-control"], "no-store");
  assert.strictEqual(h.lines.length, 1);
  const [entry] = h.entries();
  assert.strictEqual(entry["@type"], ERROR_TYPE);
  assert.strictEqual(entry.serviceContext.service, "web-client");
  assert.strictEqual(entry.context.httpRequest.userAgent, "Mozilla/5.0 (test)");
  assert.ok(!("user" in entry.context), "signed-out pages report without a user");
  assert.ok(!h.lines[0].includes("203.0.113.7"), "the caller's IP address is not logged");
  assert.ok(!("reportLocation" in entry.context));

  // a rejected promise with a plain string: no frames, so the line says where it came from
  await h.send(goodReport({ source: "unhandledrejection", name: "Error", message: "network down", stack: "" }));
  assert.deepStrictEqual(h.entries()[1].context.reportLocation, {
    filePath: "https://nirantarcrm.web.app/account/acc_1/contacts", lineNumber: 0, functionName: "unhandledrejection",
  });
  assert.strictEqual(h.entries()[1].message, "Error: network down");
});

test("report: works for text/plain bodies and for bodies the framework already parsed", async () => {
  const h = harness();
  const res1 = fakeRes();
  await h.handler({ method: "POST", headers: { origin: ORIGIN, "x-forwarded-for": "203.0.113.1" }, rawBody: undefined, body: goodReport() }, res1);
  assert.strictEqual(res1.statusCode, 204);
  const res2 = fakeRes();
  await h.handler({ method: "POST", headers: { origin: ORIGIN, "x-forwarded-for": "203.0.113.1" }, body: JSON.stringify(goodReport()) }, res2);
  assert.strictEqual(res2.statusCode, 204);
  assert.strictEqual(h.lines.length, 2);
});

test("report: the user comes only from a verified ID token, never from the body", async () => {
  const h = harness();
  await h.send(goodReport({ uid: "attacker", user: "attacker", context: { user: "attacker" } }));
  await h.send(goodReport({ idToken: TOKEN, uid: "attacker" }));
  await h.send(goodReport({ idToken: "aaaa.bbbb.cccc", uid: "attacker" }));
  const [anonymous, signedIn, badToken] = h.entries();
  assert.ok(!("user" in anonymous.context));
  assert.strictEqual(signedIn.context.user, "user_1");
  assert.ok(!("user" in badToken.context), "a token that fails verification still reports, without a user");
  assert.deepStrictEqual(h.verified, [TOKEN, "aaaa.bbbb.cccc"]);
  for (const line of h.lines) {
    assert.ok(!line.includes("attacker"));
    assert.ok(!line.includes(TOKEN), "the token itself is never logged");
  }
});

test("report: other websites, missing origins and wrong methods are turned away without logging", async () => {
  const h = harness();
  assert.strictEqual((await h.send(goodReport(), { origin: "https://evil.example" })).statusCode, 403);
  assert.strictEqual((await h.send(goodReport(), { origin: "" })).statusCode, 403);
  assert.strictEqual((await h.send(goodReport(), { origin: "http://localhost:5173" })).statusCode, 403);
  const evil = await h.send(goodReport(), { origin: "https://evil.example" });
  assert.strictEqual(evil.headers["access-control-allow-origin"], undefined);
  for (const method of ["GET", "PUT", "DELETE", "HEAD"]) {
    const res = await h.send(goodReport(), { method });
    assert.strictEqual(res.statusCode, 405, method);
    assert.strictEqual(res.headers.allow, "POST");
  }
  assert.strictEqual(h.lines.length, 0);
  assert.strictEqual(h.verified.length, 0, "tokens are not even verified for refused requests");
});

test("report: preflight is answered for our origins only", async () => {
  const h = harness();
  const ok = await h.send(undefined, { method: "OPTIONS" });
  assert.strictEqual(ok.statusCode, 204);
  assert.strictEqual(ok.headers["access-control-allow-origin"], ORIGIN);
  assert.strictEqual(ok.headers["access-control-allow-methods"], "POST");
  assert.strictEqual(ok.headers["access-control-max-age"], "3600");
  const other = await h.send(undefined, { method: "OPTIONS", origin: "https://evil.example" });
  assert.strictEqual(other.headers["access-control-allow-origin"], undefined);
  assert.strictEqual(other.headers["access-control-allow-methods"], undefined);
});

test("report: bad payloads get a bare status and nothing is echoed or logged", async () => {
  const h = harness();
  const marker = "ECHO_ME_12345";
  const cases = [
    [`{"message": "${marker}"`, 400],
    [JSON.stringify({ note: marker }), 400],
    [JSON.stringify({ message: marker, source: marker }), 400],
    [JSON.stringify({ message: marker, stack: "x".repeat(LIMITS.bodyBytes) }), 413],
  ];
  for (const [body, status] of cases) {
    const res = await h.send(body);
    assert.strictEqual(res.statusCode, status);
    assert.strictEqual(res.body, undefined, "empty response body");
    assert.ok(!JSON.stringify(res.headers).includes(marker));
  }
  const big = await h.send(goodReport(), { headers: { "content-length": String(LIMITS.bodyBytes + 1) } });
  assert.strictEqual(big.statusCode, 413);
  assert.strictEqual(h.lines.length, 0);
});

test("report: per-IP limit, and a made-up X-Forwarded-For prefix does not get around it", async () => {
  const h = harness();
  const statuses = [];
  for (let i = 0; i < LIMITS.perIpPerMinute + 5; i++) {
    statuses.push((await h.send(goodReport({ message: `error ${i}` }), { ip: `10.9.${i}.1, 198.51.100.4` })).statusCode);
  }
  assert.deepStrictEqual(statuses.slice(0, LIMITS.perIpPerMinute), Array(LIMITS.perIpPerMinute).fill(204));
  assert.deepStrictEqual(statuses.slice(LIMITS.perIpPerMinute), Array(5).fill(429));
  const errorLines = h.entries().filter((e) => e.severity === "ERROR");
  assert.strictEqual(errorLines.length, LIMITS.perIpPerMinute);
  const limited = await h.send(goodReport(), { ip: "198.51.100.4" });
  assert.strictEqual(limited.headers["retry-after"], "60");
  assert.strictEqual(limited.body, undefined);
  assert.strictEqual((await h.send(goodReport(), { ip: "198.51.100.5" })).statusCode, 204, "another address is unaffected");
  h.clock.t += 60000;
  assert.strictEqual((await h.send(goodReport(), { ip: "198.51.100.4" })).statusCode, 204, "allowed again a minute later");
});

test("report: per-IP hourly cap, and what it refuses does not use up the shared hourly budget", async () => {
  assert.ok(LIMITS.perIpPerHour > LIMITS.perIpPerMinute && LIMITS.perIpPerHour * 10 <= LIMITS.perHour, "well below the overall ceiling");
  const h = harness();
  const ip = "198.51.100.77";
  let mine = 0;
  // One address sends as much as its per-minute limit allows, for 20 minutes.
  for (let minute = 0; minute < 20; minute++) {
    for (let i = 0; i < LIMITS.perIpPerMinute; i++) {
      if ((await h.send(goodReport({ message: `loop ${i}` }), { ip })).statusCode === 204) mine += 1;
    }
    h.clock.t += 60000;
  }
  assert.strictEqual(mine, LIMITS.perIpPerHour);
  const refused = await h.send(goodReport(), { ip });
  assert.strictEqual(refused.statusCode, 429);
  assert.strictEqual(refused.headers["retry-after"], "60");

  // Everyone else still has the rest of the hour's budget: the refused reports were never counted against it.
  let others = 0;
  for (let minute = 20; minute < 59; minute++) {
    for (let i = 0; i < LIMITS.perMinute; i++) {
      if ((await h.send(goodReport({ message: "other" }), { ip: `10.${minute}.${i}.1` })).statusCode === 204) others += 1;
    }
    h.clock.t += 60000;
  }
  assert.strictEqual(others, LIMITS.perHour - LIMITS.perIpPerHour);
  assert.strictEqual(h.entries().filter((e) => e.severity === "ERROR").length, LIMITS.perHour);

  // The next hour the address may report again.
  h.clock.t += 3600000;
  assert.strictEqual((await h.send(goodReport(), { ip })).statusCode, 204);
});

test("report: invalid requests also count against the caller's IP limit", async () => {
  const h = harness();
  for (let i = 0; i < LIMITS.perIpPerMinute; i++) assert.strictEqual((await h.send("garbage", { ip: "198.51.100.9" })).statusCode, 400);
  assert.strictEqual((await h.send(goodReport(), { ip: "198.51.100.9" })).statusCode, 429);
  assert.strictEqual(h.entries().filter((e) => e.severity === "ERROR").length, 0);
});

test("report: per-user limit follows the signed-in person across IP addresses", async () => {
  const h = harness();
  const statuses = [];
  for (let i = 0; i < LIMITS.perUserPerMinute + 3; i++) {
    statuses.push((await h.send(goodReport({ idToken: TOKEN, message: `error ${i}` }), { ip: `198.51.100.${i}` })).statusCode);
  }
  assert.deepStrictEqual(statuses.slice(0, LIMITS.perUserPerMinute), Array(LIMITS.perUserPerMinute).fill(204));
  assert.deepStrictEqual(statuses.slice(LIMITS.perUserPerMinute), [429, 429, 429]);
  assert.strictEqual((await h.send(goodReport(), { ip: "198.51.100.200" })).statusCode, 204, "signed-out reports are not held back by that user's limit");
});

test("report: an overall ceiling bounds log volume however many addresses take part", async () => {
  const h = harness();
  let accepted = 0;
  for (let i = 0; i < LIMITS.perMinute + 50; i++) {
    if ((await h.send(goodReport({ message: `flood ${i}` }), { ip: `100.${Math.floor(i / 250)}.${i % 250}.1` })).statusCode === 204) accepted += 1;
  }
  assert.strictEqual(accepted, LIMITS.perMinute);
  assert.strictEqual(h.entries().filter((e) => e.severity === "ERROR").length, LIMITS.perMinute);

  // Hour ceiling: keep flooding minute after minute.
  for (let minute = 1; minute < 30; minute++) {
    h.clock.t += 60000;
    for (let i = 0; i < LIMITS.perMinute + 10; i++) {
      if ((await h.send(goodReport({ message: "flood" }), { ip: `101.${minute}.${i}.1` })).statusCode === 204) accepted += 1;
    }
  }
  assert.strictEqual(accepted, LIMITS.perHour);
  const all = h.entries();
  assert.strictEqual(all.filter((e) => e.severity === "ERROR").length, LIMITS.perHour);
  const notices = all.filter((e) => e.severity === "WARNING");
  assert.ok(notices.length >= 1 && notices.length <= 7, `refusals are summarised (at most one line per five minutes), got ${notices.length}`);
  assert.ok(notices.every((n) => /refused by the rate limits/.test(n.message) && n.dropped >= 1));
  assert.ok(h.lines.every((l) => Buffer.byteLength(l) < LIMITS.bodyBytes), "no log line is larger than the request cap");
});

test("report: the deployed function is public HTTP, single instance, in the default region", () => {
  const ep = obs.reportClientError.__endpoint;
  assert.ok(ep.httpsTrigger, "onRequest");
  assert.strictEqual(ep.maxInstances, 1, "one instance keeps the in-memory limits authoritative and the cost bounded");
  assert.strictEqual(ep.timeoutSeconds, 10);
  assert.ok(obs.healthz.__endpoint.httpsTrigger);
  assert.strictEqual(obs.healthz.__endpoint.maxInstances, 2);
  const regions = JSON.parse(fs.readFileSync(path.join(__dirname, "../src/functionRegions.json"), "utf8"));
  for (const [region, names] of Object.entries(regions)) {
    if (!Array.isArray(names)) continue;
    assert.ok(!names.includes("reportClientError") && !names.includes("systemHealth"), `onRequest endpoints stay in us-central1 (found in ${region})`);
  }
  const index = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");
  assert.match(index, /reportClientError: require\("\.\/src\/observability"\)\.reportClientError/);
  assert.match(index, /systemHealth: require\("\.\/src\/observability"\)\.healthz/);
  const hot = /const HOT_FUNCTIONS = \[([\s\S]*?)\];/.exec(index)[1];
  assert.ok(!hot.includes("reportClientError"), "never raised to the hot-path instance count");
});

// ---------------------------------------------------------------- healthz

function healthHarness({ probe, ttlMs = 15000, timeoutMs = 50, firstTimeoutMs = timeoutMs } = {}) {
  const clock = { t: Date.parse("2026-11-19T12:00:00Z") };
  const errors = [];
  const calls = { n: 0 };
  const handler = createHealthHandler({
    probe: () => { calls.n += 1; return probe ? probe() : Promise.resolve({ exists: false }); },
    now: () => clock.t,
    ttlMs,
    timeoutMs,
    firstTimeoutMs,
    logError: (m) => errors.push(m),
  });
  const get = async (method = "GET") => { const res = fakeRes(); await handler({ method, headers: {} }, res); return res; };
  return { get, clock, errors, calls };
}

test("healthz: 200 with the documented body when Firestore answers", async () => {
  const h = healthHarness();
  const res = await h.get();
  assert.strictEqual(res.statusCode, 200);
  assert.deepStrictEqual(JSON.parse(res.body), {
    ok: true,
    time: "2026-11-19T12:00:00.000Z",
    checks: { functions: { ok: true }, firestore: { ok: true, ms: 0, checkedAt: "2026-11-19T12:00:00.000Z" } },
  });
  assert.strictEqual(res.headers["cache-control"], "no-store");
  assert.strictEqual(res.headers["access-control-allow-origin"], "*");
  assert.strictEqual(res.headers["x-robots-tag"], "noindex");
});

test("healthz: 503 when Firestore fails, without leaking the reason", async () => {
  const h = healthHarness({ probe: () => Promise.reject(new Error("7 PERMISSION_DENIED: service account key projects/secret-project")) });
  const res = await h.get();
  assert.strictEqual(res.statusCode, 503);
  const body = JSON.parse(res.body);
  assert.strictEqual(body.ok, false);
  assert.deepStrictEqual(body.checks.functions, { ok: true });
  assert.strictEqual(body.checks.firestore.ok, false);
  assert.strictEqual(body.checks.firestore.error, "unavailable");
  assert.ok(!res.body.includes("PERMISSION_DENIED") && !res.body.includes("secret-project"));
  assert.strictEqual(h.errors.length, 1, "the real reason goes to the server log");
  assert.match(h.errors[0], /PERMISSION_DENIED/);
});

test("healthz: a Firestore read that hangs is cut off and reported as a timeout", async () => {
  const h = healthHarness({ probe: () => new Promise(() => {}), timeoutMs: 20 });
  const started = Date.now();
  const res = await h.get();
  assert.ok(Date.now() - started < 1000, "does not wait for the hung read");
  assert.strictEqual(res.statusCode, 503);
  assert.strictEqual(JSON.parse(res.body).checks.firestore.error, "timeout");
});

test("healthz: the first read on a fresh instance gets the longer cold-start allowance, later reads the short one", async () => {
  let delay = 60; // slower than timeoutMs, faster than firstTimeoutMs: a cold connection
  const h = healthHarness({ probe: () => new Promise((r) => setTimeout(r, delay)), ttlMs: 0, timeoutMs: 20, firstTimeoutMs: 500 });
  assert.strictEqual((await h.get()).statusCode, 200, "a slow first connection is not reported as down");
  delay = 60;
  assert.strictEqual((await h.get()).statusCode, 503, "once connected, the same delay counts as a timeout");
});

test("healthz: a probe that throws synchronously is still a clean 503", async () => {
  const h = healthHarness({ probe: () => { throw new Error("boom"); } });
  assert.strictEqual((await h.get()).statusCode, 503);
});

test("healthz: a burst of requests costs one Firestore read; the next read happens after the cache expires", async () => {
  const h = healthHarness();
  for (let i = 0; i < 50; i++) assert.strictEqual((await h.get()).statusCode, 200);
  assert.strictEqual(h.calls.n, 1);
  h.clock.t += 14999;
  await h.get();
  assert.strictEqual(h.calls.n, 1);
  h.clock.t += 1;
  const res = await h.get();
  assert.strictEqual(h.calls.n, 2);
  assert.strictEqual(JSON.parse(res.body).time, new Date(h.clock.t).toISOString(), "time is always the time of the answer");
  // Simultaneous requests share one read.
  h.clock.t += 60000;
  await Promise.all([h.get(), h.get(), h.get()]);
  assert.strictEqual(h.calls.n, 3);
});

test("healthz: failures are cached too, then it recovers", async () => {
  let fail = true;
  const h = healthHarness({ probe: () => (fail ? Promise.reject(new Error("down")) : Promise.resolve({})) });
  assert.strictEqual((await h.get()).statusCode, 503);
  assert.strictEqual((await h.get()).statusCode, 503);
  assert.strictEqual(h.calls.n, 1);
  assert.strictEqual(h.errors.length, 1, "one log line per failed read, not per request");
  fail = false;
  h.clock.t += 15000;
  assert.strictEqual((await h.get()).statusCode, 200);
});

test("healthz: read-only. GET and HEAD are answered, everything else is 405 and reads nothing", async () => {
  const h = healthHarness();
  for (const method of ["POST", "PUT", "DELETE", "PATCH", "OPTIONS"]) {
    const res = await h.get(method);
    assert.strictEqual(res.statusCode, 405, method);
    assert.strictEqual(res.headers.allow, "GET, HEAD");
    assert.strictEqual(res.body, undefined);
  }
  assert.strictEqual(h.calls.n, 0);
  assert.strictEqual((await h.get("HEAD")).statusCode, 200);
});

test("healthz: the body never carries versions, project ids or environment details", async () => {
  const h = healthHarness();
  const body = (await h.get()).body;
  assert.deepStrictEqual(Object.keys(JSON.parse(body)).sort(), ["checks", "ok", "time"]);
  assert.deepStrictEqual(Object.keys(JSON.parse(body).checks).sort(), ["firestore", "functions"]);
  for (const word of ["nirantarcrm", "node", "version", process.version]) assert.ok(!body.toLowerCase().includes(word.toLowerCase()), word);
});
