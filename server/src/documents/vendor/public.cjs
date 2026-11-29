/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/documents/public.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Documents & Contracts - HTTP plumbing of the public documentsPublic endpoint (no sign-in; the signing token is the
 * credential, no cookies are used or accepted).
 *
 *   GET  /doc?t=<token>       -> the signer's view (records the first view)
 *   POST /sign    { t, values, signature?, initials?, consent: true } -> { status, completed, payUrl? }
 *   POST /decline { t, reason }                                       -> { status }
 *   GET  /final?t=<token>     -> the completed document, values (signature images inlined) and audit trail
 *
 * CORS: any https origin (agencies serve the app on their own domains) or http://localhost / 127.0.0.1, echoed back,
 * never with credentials. Errors: JSON { error, code } - code "invalid" (404) for any bad / unknown / revoked token,
 * "expired" (410), "declined", "signed", "waiting_for_turn", "consent", "rate_limited" (429) ...
 * Rate limits: 60 requests a minute per IP; 10 sign / decline attempts a minute per link.
 */
const crypto = require("node:crypto");
const M = require("./model.cjs") /* VPS: was ./model */;

const LIMITS = { bodyBytes: 600 * 1024, perIp: 60, perToken: 10 };
const STATUS_BY_CODE = { "invalid-argument": 400, "not-found": 404, "failed-precondition": 409, "permission-denied": 403, "resource-exhausted": 429 };

function createPublicHandler(service, { rateLimit, salt = "nirantar-documents" } = {}) {
  const ipKey = (ip) => crypto.createHash("sha256").update(`${salt}|${ip || "unknown"}`).digest("hex").slice(0, 24);

  function clientIp(req) {
    const fwd = String(req.get?.("x-forwarded-for") || req.headers?.["x-forwarded-for"] || "").split(",")[0].trim();
    return (fwd || req.ip || req.socket?.remoteAddress || "").slice(0, 64);
  }

  function cors(req, res) {
    const origin = M.cleanOrigin(req.headers?.origin);
    if (!origin) return null;
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type");
    res.set("Access-Control-Max-Age", "3600");
    return origin;
  }

  function parseBody(req) {
    let b = req.body;
    if (Buffer.isBuffer(b)) b = b.toString("utf8");
    if (typeof b === "string") {
      if (b.length > LIMITS.bodyBytes) return null;
      try { b = b ? JSON.parse(b) : {}; } catch { return null; }
    }
    if (b === undefined || b === null) b = {};
    if (typeof b !== "object" || Array.isArray(b)) return null;
    if (JSON.stringify(b).length > LIMITS.bodyBytes) return null;
    return b;
  }

  function reply(res, status, body) {
    res.set("Cache-Control", "no-store");
    res.status(status).json(body);
  }

  async function limit(bucket, key, perMinute) {
    if (!rateLimit) return;
    try {
      await rateLimit(bucket, key, perMinute);
    } catch (err) {
      if (err?.code === "resource-exhausted") throw new M.DocError("resource-exhausted", "Too many attempts. Please wait a minute and try again.", { status: 429, reason: "rate_limited" });
      console.warn("[documentsPublic] rate limit unavailable:", err?.message); // never lock signers out over a counter
    }
  }

  async function handle(req, res) {
    const path = String(req.path || "/").replace(/^\/documentsPublic(?=\/|$)/, "").replace(/\/+$/, "") || "/";
    res.set("Vary", "Origin");
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Referrer-Policy", "no-referrer");
    cors(req, res);
    if (req.method === "OPTIONS") return res.status(204).send("");
    try {
      const ip = clientIp(req);
      const userAgent = String(req.headers?.["user-agent"] || "").slice(0, 300);
      if (req.method === "GET" && path === "/doc") {
        // The rate-limit counter and the link lookup run together; the view is only recorded once the limit passed.
        const token = String(req.query?.t || "");
        return reply(res, 200, await service.publicDoc({ token, ip, userAgent, gate: limit("docpub_ip", ipKey(ip), LIMITS.perIp) }));
      }
      if (req.method === "GET" && path === "/final") {
        await limit("docpub_ip", ipKey(ip), LIMITS.perIp);
        return reply(res, 200, await service.publicFinal({ token: String(req.query?.t || "") }));
      }
      if (req.method === "POST" && (path === "/sign" || path === "/decline")) {
        await limit("docpub_ip", ipKey(ip), LIMITS.perIp);
        const body = parseBody(req);
        if (!body) throw new M.DocError("invalid-argument", "Invalid request.", { status: 400, reason: "bad_request" });
        const token = String(body.t || "");
        if (!M.isToken(token)) throw M.invalidLink();
        await limit(path === "/sign" ? "docpub_sign" : "docpub_decline", M.hashToken(token).slice(0, 24), LIMITS.perToken);
        if (path === "/sign") return reply(res, 200, await service.publicSign({ token, body, ip, userAgent }));
        return reply(res, 200, await service.publicDecline({ token, reason: body.reason, ip, userAgent }));
      }
      return reply(res, 404, { error: "Not found.", code: "not_found" });
    } catch (err) {
      if (err instanceof M.DocError) {
        return reply(res, err.status || STATUS_BY_CODE[err.code] || 400, { error: err.message, ...(err.reason ? { code: err.reason } : {}) });
      }
      console.error("[documentsPublic]", err);
      return reply(res, 500, { error: "Something went wrong. Please try again.", code: "error" });
    }
  }

  return { handle, clientIp, parseBody, LIMITS };
}

module.exports = { createPublicHandler, LIMITS };
