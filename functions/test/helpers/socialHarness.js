/**
 * Test harness for the Social Planner (functions/src/social): an in-memory Firestore (memoryDb) in place of
 * lib/admin, the platform token key, and a fake HTTP transport for social/http.js that answers from routes and records
 * every call. Each test file runs in its own process, so the stubs never leak into other suites.
 *
 *   const h = require("./helpers/socialHarness").setup();
 *   h.route("POST", /graph\.facebook\.com\/v21\.0\/123\/feed/, () => ({ status: 200, body: { id: "123_1" } }));
 *   h.calls  -> [{ method, url: URL, headers, body (parsed JSON / form object / raw), raw }]
 */
const path = require("node:path");
const { makeDb } = require("./memoryDb");

function stub(rel, exports_) {
  const abs = require.resolve(path.join(__dirname, "..", "..", rel));
  require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exports_ };
}

function setup(seed = {}) {
  process.env.MAILBOX_TOKEN_ENCRYPTION_KEY = "social-test-key-0123456789abcdef";
  process.env.GCLOUD_PROJECT = "nirantarcrm";
  const db = makeDb(seed);
  stub("src/lib/admin.js", { db, admin: {} });
  const http = require("../../src/social/http");
  const routes = [];
  const calls = [];
  http.setTransport(async (url, init = {}) => {
    const u = new URL(url);
    const headers = init.headers || {};
    const ct = String(headers["Content-Type"] || headers["content-type"] || "");
    let body = init.body;
    if (typeof body === "string" && ct.includes("application/json")) {
      try { body = JSON.parse(body); } catch { /* raw */ }
    } else if (typeof body === "string" && ct.includes("x-www-form-urlencoded")) {
      body = Object.fromEntries(new URLSearchParams(body));
    }
    const call = { method: init.method || "GET", url: u, headers, body, raw: init.body };
    calls.push(call);
    const r = routes.find((x) => (!x.method || x.method === call.method) && x.match.test(url));
    const out = r ? await r.reply(call) : { status: 404, body: { error: { message: `no route for ${call.method} ${url}` } } };
    if (out.throw) throw out.throw;
    const status = out.status ?? 200;
    const resHeaders = Object.fromEntries(Object.entries(out.headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
    const bytes = out.bytes ?? null;
    const text = out.text ?? (out.body === undefined ? "" : JSON.stringify(out.body));
    if (bytes && !resHeaders["content-length"]) resHeaders["content-length"] = String(bytes.length);
    return {
      status,
      ok: status >= 200 && status < 300,
      headers: { get: (k) => resHeaders[String(k).toLowerCase()] ?? null },
      text: async () => (bytes ? bytes.toString("utf8") : text),
      arrayBuffer: async () => {
        const b = bytes || Buffer.from(text);
        return b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
      },
      body: bytes || Buffer.from(text),
    };
  });
  const h = {
    db,
    http,
    calls,
    routes,
    route(method, match, reply) {
      routes.unshift({ method, match, reply: typeof reply === "function" ? reply : () => reply });
    },
    reset() {
      routes.length = 0;
      calls.length = 0;
    },
    callsTo(re, method) {
      return calls.filter((c) => re.test(c.url.toString()) && (!method || c.method === method));
    },
  };
  return h;
}

/** A fake Express response for onRequest handlers. */
function fakeRes() {
  const res = { statusCode: 200, headers: {}, body: null, redirectedTo: null };
  res.set = (k, v) => { res.headers[k] = v; return res; };
  res.status = (s) => { res.statusCode = s; return res; };
  res.type = () => res;
  res.send = (b) => { res.body = b; return res; };
  res.redirect = (s, url) => { res.statusCode = s; res.redirectedTo = url; return res; };
  return res;
}

/** Seeds a connected account + its encrypted credential. Returns { accountId, credentialId }. */
async function seedAccount(h, { sub = "S1", agency = "A", network, externalId, name = "Acct", username = null, token = "tok", refresh = null, expiresMs = null, extra = null, secret = null, meta = {} }) {
  const credentials = require("../../src/social/credentials");
  const { accountDocId, credentialDocId } = require("../../src/social/store");
  const accountId = accountDocId(sub, network, externalId);
  const credentialId = credentialDocId(sub, network, externalId);
  await credentials.saveCredential(credentialId, { subAccountId: sub, agencyId: agency, network, providerUserId: externalId, grant: { access_token: token, refresh_token: refresh, expires_ms: expiresMs, extra, secret } });
  await h.db.collection("SocialAccount").doc(accountId).set({ sub_account_id: sub, agency_id: agency, network, kind: "profile", external_id: externalId, name, username, avatar_url: null, profile_url: null, meta, credential_id: credentialId, status: "connected", last_error: null });
  return { accountId, credentialId };
}

module.exports = { setup, fakeRes, seedAccount, stub };
