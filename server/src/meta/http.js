/**
 * Glue between Fastify and the vendored Firebase handlers of the Meta / WhatsApp / social planner modules:
 *   callableRequest(req, { pool, guard })  the `request` a vendored onCall handler reads (auth, data, rawRequest) plus
 *                                          `vps` for src/apps/fb/guard.cjs (the API's own permission checks)
 *   httpError(HttpError, err)              HttpsError codes -> HTTP statuses ({ error: { code, message } })
 *   runExpress(handle, req, reply)         an Express-style (req, res) handler: rawBody, get(), status / type / set /
 *                                          send / json / redirect
 */
import { getUserDoc } from "../repo/tenancy.js";

export const STATUS_OF = Object.freeze({
  "invalid-argument": 400, "failed-precondition": 412, "out-of-range": 400, unauthenticated: 401, "permission-denied": 403, "not-found": 404,
  "already-exists": 409, aborted: 409, "resource-exhausted": 429, cancelled: 499, unimplemented: 501, unavailable: 503, "deadline-exceeded": 504,
  internal: 500, unknown: 500, "data-loss": 500,
});

export function callableRequest(req, { pool, guard }) {
  return {
    auth: req.uid ? { uid: req.uid, token: req.token || {} } : null,
    data: req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {},
    rawRequest: { headers: req.headers || {}, ip: req.ip },
    vps: req.uid ? { guard: (accountId, need) => guard(req, accountId, need), profile: () => getUserDoc(pool, req.uid) } : null,
  };
}

/** A vendored HttpsError (string code, no statusCode) -> the API's HttpError; anything else passes through. */
export function httpError(HttpError, err) {
  if (!err || err.statusCode || typeof err.code !== "string" || !STATUS_OF[err.code]) return err;
  const e = new HttpError(STATUS_OF[err.code], err.code, err.message);
  if (err.details) e.details = err.details;
  return e;
}

const TYPES = { html: "text/html; charset=utf-8", "text/html": "text/html; charset=utf-8", "text/plain": "text/plain; charset=utf-8", json: "application/json; charset=utf-8" };

export async function runExpress(handle, req, reply, { rawBody = null } = {}) {
  const headers = {};
  let status = 200;
  let body = "";
  const res = {
    set(k, v) { headers[String(k).toLowerCase()] = v; return res; },
    setHeader(k, v) { return res.set(k, v); },
    status(c) { status = c; return res; },
    type(t) { headers["content-type"] = TYPES[t] || t; return res; },
    json(b) { body = JSON.stringify(b); headers["content-type"] = TYPES.json; return res; },
    send(b) { body = b ?? ""; return res; },
    end(b) { body = b ?? ""; return res; },
    redirect(a, b) {
      const [code, url] = typeof a === "number" ? [a, b] : [302, a];
      status = code;
      headers.location = String(url);
      body = "";
      return res;
    },
  };
  let parsed = req.body;
  if (Buffer.isBuffer(parsed)) {
    try { parsed = JSON.parse(parsed.toString("utf8")); } catch { parsed = {}; }
  }
  const r = {
    method: req.method, query: req.query || {}, body: parsed, rawBody: rawBody ?? (Buffer.isBuffer(req.body) ? req.body : null), headers: req.headers, ip: req.ip,
    get: (h) => req.headers[String(h).toLowerCase()],
  };
  await handle(r, res);
  reply.code(status).headers(headers);
  return reply.send(typeof body === "object" && body !== null && !Buffer.isBuffer(body) ? JSON.stringify(body) : body);
}
