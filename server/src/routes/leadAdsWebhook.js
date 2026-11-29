/**
 * Meta lead ads webhook (no sign-in): GET verification and POST leadgen events, signature checked on the raw body.
 *   GET  /hooks/meta/leadgen?hub.mode=subscribe&hub.verify_token=..&hub.challenge=..   -> the challenge (text/plain)
 *   POST /hooks/meta/leadgen   X-Hub-Signature-256: sha256=<hmac>   -> 200 EVENT_RECEIVED (always, once the signature holds)
 * On Firebase leads arrive on the shared `metaWebhook` (conversations/meta/webhook.js). When the conversations module
 * moves its Meta webhook here, it calls ingestLeadgen() for object "page" leadgen changes and this route can go.
 * Registered in its own encapsulated scope (the raw-body JSON parser applies only here).
 */
import { timingSafeEqual } from "node:crypto";
import { ingestLeadgen, isConfigured, verifySignature } from "../leadAds/process.js";

const sameText = (a, b) => {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
};

export function leadAdsWebhookRoutes(app, { pool, config, graph, budgetMs = 15000, log = () => {} }) {
  app.addContentTypeParser("application/json", { parseAs: "buffer", bodyLimit: 1024 * 1024 }, (req, body, done) => done(null, body));

  app.get("/hooks/meta/leadgen", async (req, reply) => {
    const q = req.query || {};
    if (isConfigured(config) && q["hub.mode"] === "subscribe" && sameText(q["hub.verify_token"], config.verifyToken)) {
      return reply.type("text/plain").send(String(q["hub.challenge"] || ""));
    }
    return reply.code(403).type("text/plain").send("Forbidden");
  });

  app.post("/hooks/meta/leadgen", async (req, reply) => {
    if (!isConfigured(config)) return reply.code(404).type("text/plain").send("Not configured");
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(typeof req.body === "string" ? req.body : JSON.stringify(req.body || {}));
    if (!verifySignature(raw, req.headers["x-hub-signature-256"], config.appSecret)) return reply.code(403).type("text/plain").send("Bad signature");
    let payload;
    try { payload = JSON.parse(raw.toString("utf8")); } catch { return reply.type("text/plain").send("EVENT_RECEIVED"); }
    if (payload?.object === "page") {
      try {
        await ingestLeadgen(pool, payload, { config, graph, stopAt: Date.now() + budgetMs });
      } catch (err) {
        log(`leadgen webhook failed: ${err.message}`); // leads already recorded are retried by the sweep
      }
    }
    return reply.type("text/plain").send("EVENT_RECEIVED");
  });
}
