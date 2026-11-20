/**
 * The App Check switch (src/lib/appCheck.js, applied in index.js): off by default, one env var turns it on for every
 * callable, never for onRequest webhooks, and APPCHECK_EXEMPT keeps chosen callables open.
 * Requests go through the real firebase-functions HTTP handlers; nothing here reaches the network.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { setGlobalOptions } = require("firebase-functions/v2/options");
const { appCheckEnforced, appCheckGlobalOptions, applyAppCheckExemptions } = require("../src/lib/appCheck");

/** A callable / HTTP request as the Firebase client SDK sends it, and the response it gets. */
function call(fn, { headers = {}, data = {} } = {}) {
  const lower = Object.fromEntries(Object.entries({ "content-type": "application/json", origin: "https://nirantarcrm.web.app", ...headers }).map(([k, v]) => [k.toLowerCase(), v]));
  const req = { method: "POST", url: "/", headers: lower, body: { data }, header: (n) => lower[String(n).toLowerCase()], get: (n) => lower[String(n).toLowerCase()] };
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, headers: {}, listeners: {},
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, getHeader(k) { return this.headers[k.toLowerCase()]; }, removeHeader(k) { delete this.headers[k.toLowerCase()]; },
      on(ev, cb) { (this.listeners[ev] ||= []).push(cb); return this; },
      status(c) { this.statusCode = c; return this; },
      send(body) { resolve({ status: this.statusCode, body }); (this.listeners.finish || []).forEach((cb) => cb()); return this; },
      json(body) { return this.send(body); },
      end(body) { return this.send(body); },
      write() { return true; },
    };
    Promise.resolve(fn(req, res)).catch((err) => resolve({ status: 500, body: String(err) }));
  });
}

test("the switch is off unless APPCHECK_ENFORCE says on", () => {
  for (const v of [undefined, "", "false", "0", "off", "monitor", "no"]) {
    assert.equal(appCheckEnforced({ APPCHECK_ENFORCE: v }), false, String(v));
    assert.deepEqual(appCheckGlobalOptions({ APPCHECK_ENFORCE: v }), {});
  }
  for (const v of ["true", "TRUE", " 1 ", "on", "enforce"]) assert.deepEqual(appCheckGlobalOptions({ APPCHECK_ENFORCE: v }), { enforceAppCheck: true }, v);
  assert.deepEqual(appCheckGlobalOptions({}), {});
});

test("enforced globally: callables refuse a request without a token, webhooks (onRequest) never ask for one", async () => {
  setGlobalOptions(appCheckGlobalOptions({ APPCHECK_ENFORCE: "true" }));
  const { onCall, onRequest } = require("firebase-functions/v2/https");
  const exportsObj = {
    privateThing: onCall(async () => ({ ok: "private" })),
    bookingCalendar: onCall(async (req) => ({ ok: "booking", got: req.data })),
    twilioWebhook: onRequest((req, res) => { res.status(200).send("<Response/>"); }),
  };

  const refused = await call(exportsObj.privateThing);
  assert.equal(refused.status, 401);
  assert.equal(refused.body.error.status, "UNAUTHENTICATED");
  assert.equal((await call(exportsObj.bookingCalendar)).status, 401);
  assert.deepEqual(await call(exportsObj.twilioWebhook), { status: 200, body: "<Response/>" });

  const log = { errors: [], error(m) { this.errors.push(m); } };
  const done = applyAppCheckExemptions(exportsObj, { APPCHECK_ENFORCE: "true", APPCHECK_EXEMPT: " bookingCalendar , twilioWebhook,missing" }, log);
  assert.deepEqual(done, ["bookingCalendar"]);
  assert.equal(log.errors.length, 2, "an onRequest function or an unknown name is reported, not exempted");
  assert.deepEqual(await call(exportsObj.bookingCalendar, { data: { a: 1 } }), { status: 200, body: { result: { ok: "booking", got: { a: 1 } } } });
  assert.equal((await call(exportsObj.privateThing)).status, 401, "everything not listed stays enforced");
  assert.equal(exportsObj.bookingCalendar.__endpoint.callableTrigger !== undefined, true, "deployment settings kept");
  setGlobalOptions({});
});

test("exemptions do nothing while enforcement is off", () => {
  const original = { a: { __endpoint: { callableTrigger: {} }, run: () => 1 } };
  const before = original.a;
  assert.deepEqual(applyAppCheckExemptions(original, { APPCHECK_EXEMPT: "a" }), []);
  assert.equal(original.a, before);
});

/**
 * Loads the real index.js in a fresh process with `env` and posts to requestPasswordReset without any token, with
 * a bad address (the handler refuses that before touching Firestore). Returns { status, body }.
 */
function statusOfPasswordReset(env) {
  const script = `
    const m = require("./index.js");
    const lower = { "content-type": "application/json" };
    const req = { method: "POST", url: "/", headers: lower, body: { data: { email: "not-an-email" } }, header: (n) => lower[n.toLowerCase()] };
    const res = { statusCode: 200, h: {}, setHeader(k, v) { this.h[k] = v; }, getHeader(k) { return this.h[k]; }, on() { return this; },
      status(c) { this.statusCode = c; return this; }, send(b) { process.stdout.write(JSON.stringify({ status: this.statusCode, body: b })); process.exit(0); }, end(b) { this.send(b); } };
    m.requestPasswordReset(req, res);`;
  const childEnv = { ...process.env, GCLOUD_PROJECT: "demo-appcheck-test", FUNCTIONS_CONTROL_API: "" };
  delete childEnv.APPCHECK_ENFORCE;
  delete childEnv.APPCHECK_EXEMPT;
  Object.assign(childEnv, env);
  const lines = execFileSync(process.execPath, ["-e", script], { cwd: path.join(__dirname, ".."), env: childEnv, encoding: "utf8", timeout: 60000 })
    .split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l));
  // firebase-functions logs every callable's token check as a structured line: the monitoring data (DEPLOY.md).
  const verification = lines.find((l) => l["logging.googleapis.com/labels"]?.["firebase-log-type"] === "callable-request-verification");
  return { ...lines.find((l) => typeof l.status === "number"), verification: verification?.verifications };
}

test("index.js: off by default (today's behaviour), on with APPCHECK_ENFORCE, open again with APPCHECK_EXEMPT", () => {
  const off = statusOfPasswordReset({});
  assert.equal(off.status, 400, "no token needed: the handler itself answers");
  assert.equal(off.body.error.status, "INVALID_ARGUMENT");
  assert.deepEqual(off.verification, { app: "MISSING", auth: "MISSING" }, "the token check is logged even while off");

  const on = statusOfPasswordReset({ APPCHECK_ENFORCE: "true" });
  assert.equal(on.status, 401);
  assert.equal(on.body.error.status, "UNAUTHENTICATED");

  const exempt = statusOfPasswordReset({ APPCHECK_ENFORCE: "true", APPCHECK_EXEMPT: "requestPasswordReset" });
  assert.equal(exempt.status, 400);
});
