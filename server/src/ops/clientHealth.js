/**
 * Public endpoints the web app used to reach as Cloud Functions (functions/src/observability.js), now on the VPS:
 *
 *   GET  /v1/public/system-health   the /status page (src/pages/StatusPage.jsx): { ok, checks: { firestore: { ok, ms } } }
 *                                   ("firestore" = the database the app runs on, PostgreSQL here; the page's key is kept).
 *                                   200 when the database answered, 503 when not.
 *   POST /v1/public/client-errors   uncaught browser errors (src/lib/errorReporting.js): the JSON comes as text/plain (no
 *                                   CORS preflight, sendBeacon-like keepalive fetch). Written as ONE structured warning
 *                                   log line; nothing is stored, nothing comes back. 30 a minute per IP, 32 kB. Also relayed
 *                                   to GlitchTip when SENTRY_DSN is set (src/ops/errorTracking.js; the sign-in token is not).
 */
import { hit, clientIp, ipHash } from "../lib/rateLimit.js";

const MAX_BYTES = 32 * 1024;
const clip = (v, n) => (typeof v === "string" ? v.slice(0, n) : undefined);

export function clientHealthRoutes(app, { pool, log = () => {}, tracker = null }) {
  app.get("/v1/public/system-health", async (req, reply) => {
    const t = Date.now();
    let ok = false;
    try {
      await Promise.race([pool.query("SELECT 1"), new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 4000))]);
      ok = true;
    } catch { ok = false; }
    reply.header("cache-control", "no-store");
    return reply.code(ok ? 200 : 503).send({ ok, checks: { firestore: ok ? { ok: true, ms: Date.now() - t } : { ok: false, error: "unavailable" } } });
  });

  app.post("/v1/public/client-errors", { bodyLimit: MAX_BYTES }, async (req, reply) => {
    const ip = clientIp(req) || "unknown";
    try {
      if (!(await hit(pool, "client_errors", ipHash(ip), 30)).ok) return reply.code(429).send();
    } catch { /* the limiter's table is not there: still log */ }
    let r = req.body;
    if (typeof r === "string") { try { r = JSON.parse(r); } catch { r = null; } }
    if (!r || typeof r !== "object") return reply.code(400).send();
    log(JSON.stringify({
      severity: "WARNING", kind: "client_error",
      message: clip(r.message, 500), name: clip(r.name, 80), stack: clip(r.stack, 4000), url: clip(r.url, 300), build: clip(r.build, 60),
      component: clip(r.componentStack, 1000), signed_in: Boolean(r.idToken),
    }));
    tracker?.captureClientError({ name: clip(r.name, 80), message: clip(r.message, 500), stack: clip(r.stack, 4000), url: clip(r.url, 300),
      build: clip(r.build, 60), componentStack: clip(r.componentStack, 1000), idToken: Boolean(r.idToken) });
    return reply.code(204).send();
  });
}
