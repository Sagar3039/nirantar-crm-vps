/**
 * Cross-cutting HTTP hardening of the API (installed by buildApp, see docs/vps/SECURITY.md):
 *   - request ids: X-Request-Id from Caddy (or a new UUID) is the pino reqId of every log line and is echoed back
 *   - response headers: nosniff everywhere; JSON / text answers get CSP "default-src 'none'; frame-ancestors 'none'"
 *     (routes that render HTML or files set their own CSP first and keep it); signed-in answers are never cached
 *   - a coarse per-IP limit (per API process, fixed one-minute window) on the anonymous public routes, on top of the
 *     routes' own limits; signed provider webhooks (Twilio, SES, Razorpay, Meta) are not limited here
 *   - the last server errors (5xx) in memory for GET /v1/admin/status
 */
import { randomUUID } from "node:crypto";

const REQ_ID = /^[A-Za-z0-9._:-]{8,80}$/;

/** Fastify genReqId: Caddy's X-Request-Id when it looks like one, else a new UUID. */
export function genReqId(req) {
  const h = req.headers?.["x-request-id"];
  return typeof h === "string" && REQ_ID.test(h) ? h : randomUUID();
}

/** Anonymous public routes limited per IP (path prefixes, after Caddy strips /api). */
export const PUBLIC_LIMITED = /^\/(v1\/public\/|v1\/callables\/(?:getSubAccountInvite|getPlatformStatus)(?:\?|$)|v1\/hooks\/workflows\/|v1\/calendar-oauth\/|v1\/portal\/|t\/|unsubscribe\/|submitForm|sitesPublic\/|membersPublic\/|s\/|sites-host\/|hooks\/mailbox\/|hooks\/meta\/oauth|hooks\/social\/oauth)/;

export function createIpLimiter({ limit = 300, windowMs = 60000, now = () => Date.now() } = {}) {
  let windowStart = 0;
  let counts = new Map();
  return {
    take(ip) {
      const t = now();
      if (t - windowStart >= windowMs) {
        windowStart = t - (t % windowMs);
        counts = new Map();
      }
      const n = (counts.get(ip) || 0) + 1;
      counts.set(ip, n);
      return { ok: n <= limit, retryAfter: Math.max(1, Math.ceil((windowStart + windowMs - t) / 1000)) };
    },
  };
}

/** The visitor's address: Caddy's X-Real-IP ({remote_host}), else the first X-Forwarded-For entry, else the socket. */
export function realIp(req) {
  const real = String(req.headers?.["x-real-ip"] || "").trim();
  if (real) return real;
  const xf = String(req.headers?.["x-forwarded-for"] || "").split(",")[0].trim();
  return xf || req.ip || req.socket?.remoteAddress || "unknown";
}

/** A URL for the logs: workflow hook secrets, stream tickets, file signatures and tokens replaced by "***". */
export function redactUrl(url) {
  return String(url || "")
    .replace(/^(\/v1\/hooks\/workflows\/[^/?]+\/)[^/?]+/, "$1***")
    .replace(/^(\/(?:unsubscribe|v1\/public\/appointments)\/)[^/?]+/, "$1***")
    .replace(/([?&](?:ticket|sig|signature|token|key|exp_sig|code|state)=)[^&]*/gi, "$1***");
}

/** pino serializers: the default request fields with the URL redacted. */
export const logSerializers = {
  req(req) {
    return { method: req.method, url: redactUrl(req.url), host: req.host, remoteAddress: req.ip };
  },
};

export function createErrorLog(max = 50) {
  const items = [];
  let total = 0;
  return {
    add(e) {
      total += 1;
      items.unshift({ at: new Date().toISOString(), ...e });
      if (items.length > max) items.length = max;
    },
    recent: () => items.slice(),
    total: () => total,
  };
}

export function installHttpSecurity(app, { publicLimitPerMinute = 300, errorLog = createErrorLog() } = {}) {
  const limiter = createIpLimiter({ limit: publicLimitPerMinute });
  app.decorate("errorLog", errorLog);

  app.addHook("onRequest", async (req, reply) => {
    if (req.method === "OPTIONS" || !PUBLIC_LIMITED.test(String(req.url).replace(/^\/+/, "/").slice(0, 200))) return;
    const r = limiter.take(realIp(req));
    if (!r.ok) {
      reply.header("retry-after", String(r.retryAfter));
      return reply.code(429).send({ error: { code: "resource-exhausted", message: "Too many requests. Try again in a minute." } });
    }
  });

  app.addHook("onSend", async (req, reply, payload) => {
    reply.header("x-request-id", req.id);
    if (!reply.hasHeader("x-content-type-options")) reply.header("x-content-type-options", "nosniff");
    const type = String(reply.getHeader("content-type") || "");
    if (!reply.hasHeader("content-security-policy") && !/^text\/html/i.test(type)) reply.header("content-security-policy", "default-src 'none'; frame-ancestors 'none'");
    if (req.headers.authorization && !reply.hasHeader("cache-control")) reply.header("cache-control", "no-store");
    return payload;
  });

  app.addHook("onResponse", async (req, reply) => {
    if (reply.statusCode >= 500) errorLog.add({ reqId: req.id, method: req.method, route: req.routeOptions?.url || null, status: reply.statusCode, message: req.serverError ? String(req.serverError).slice(0, 200) : null });
  });
}
