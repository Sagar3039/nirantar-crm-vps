/**
 * SendGrid Event Webhook on the VPS (functions/src/growth/emailEvents.js sendgridEvents): what happened to e-mail a
 * workspace sent through its own SendGrid key (src/email/ownProviders.js).
 *
 *   POST /hooks/sendgrid-events   (Caddy: /webhooks/sendgrid-events) a batch of events (delivered, bounce, dropped,
 *     spamreport, unsubscribe, group_unsubscribe, open, click, deferred). Signed Event Webhook: every request must carry
 *     a valid ECDSA P-256 signature over timestamp + raw body (SENDGRID_WEBHOOK_PUBLIC_KEY, the verification key from
 *     SendGrid > Mail Settings > Event Webhook; several keys, one per SendGrid account, separated by commas). Without
 *     a key events are refused unless SENDGRID_EVENTS_ALLOW_UNSIGNED=true (local testing only, never in production).
 * Each event is normalized to the shape of the SES events (src/email/events.js normalizeSesEvent: the custom_args the
 * send attached - recipient_id, campaign_id, sub_account_id, category, message_ref - and SendGrid's message id) and
 * applied by the same applyEvent: recipient rows, campaign counters, contact DND / suppression, receipts.
 */
import { createHash, createPublicKey, verify } from "node:crypto";
import { applyEvent } from "./events.js";

const SIGNATURE_HEADER = "x-twilio-email-event-webhook-signature";
const TIMESTAMP_HEADER = "x-twilio-email-event-webhook-timestamp";
const MAX_EVENTS = 1000;
const MAX_SKEW_SECONDS = 10 * 60;
const KIND = {
  delivered: "delivered", deferred: "delayed", bounce: "bounce", dropped: "bounce",
  spamreport: "complaint", unsubscribe: "unsubscribe", group_unsubscribe: "unsubscribe", open: "open", click: "click",
};

export function publicKeyObject(raw) {
  const value = String(raw || "").trim();
  if (!value) return null;
  if (value.includes("BEGIN PUBLIC KEY")) return createPublicKey(value);
  return createPublicKey({ key: Buffer.from(value, "base64"), format: "der", type: "spki" });
}

export function sendgridKeys(env = process.env) {
  return String(env.SENDGRID_WEBHOOK_PUBLIC_KEY || "").split(/[,\n]/).map((s) => s.trim()).filter(Boolean).map((k) => {
    try { return publicKeyObject(k); } catch { return null; }
  }).filter(Boolean);
}

/** SendGrid signs `timestamp + rawBody` with ECDSA P-256 / SHA-256; the header is base64 DER. */
export function verifySendgridSignature({ keys, rawBody, signature, timestamp, now = Date.now() }) {
  if (!keys?.length || !signature || !timestamp) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(now / 1000 - ts) > MAX_SKEW_SECONDS) return false;
  const data = Buffer.concat([Buffer.from(String(timestamp), "utf8"), Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody || ""), "utf8")]);
  let sig;
  try { sig = Buffer.from(String(signature), "base64"); } catch { return false; }
  return keys.some((key) => {
    try { return verify("sha256", data, { key, dsaEncoding: "der" }, sig); } catch { return false; }
  });
}

const id = (v) => (typeof v === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(v) ? v : null);

/** One SendGrid event -> the normalized event applyEvent takes, or null. */
export function normalizeSendgridEvent(e) {
  if (!e || typeof e !== "object") return null;
  const name = String(e.event || "");
  const kind = Object.prototype.hasOwnProperty.call(KIND, name) ? KIND[name] : null;
  if (!kind) return null;
  const messageId = String(e.sg_message_id || "").split(".")[0].trim();
  const eventKey = String(e.sg_event_id || "") || [messageId, name, e.timestamp, e.url || ""].join("|");
  const at = Number(e.timestamp) ? new Date(Math.round(Number(e.timestamp) * 1000)) : new Date();
  const email = String(e.email || "").trim().toLowerCase();
  const base = {
    provider: "sendgrid",
    event_id: `sg_${createHash("sha256").update(eventKey).digest("hex").slice(0, 40)}`,
    message_id: messageId || null,
    recipient_id: id(e.recipient_id),
    campaign_id: id(e.campaign_id),
    sub_account_id: id(e.sub_account_id),
    category: typeof e.category === "string" ? e.category.slice(0, 60) : null,
    message_ref: id(e.message_ref),
    sent_at: null,
    at: at.toISOString(),
    ...(email ? { addresses: [email] } : {}),
  };
  switch (kind) {
    case "bounce": {
      // functions/src/growth/emailEvents.js isPermanent: a block is not a dead address; only drops of bounced addresses
      const permanent = name === "dropped" ? /bounced address/i.test(String(e.reason || "")) : String(e.type || "") !== "blocked";
      return { ...base, kind, permanent, type: permanent ? "Permanent" : "Transient", sub_type: String(e.type || ""), reason: String(e.reason || e.response || "").slice(0, 300) };
    }
    case "delayed": return { ...base, kind, reason: String(e.response || e.reason || "").slice(0, 300) };
    case "complaint": return { ...base, kind, reason: "abuse" };
    case "open": return { ...base, kind, machine: e.sg_machine_open === true };
    case "click": return { ...base, kind, url: String(e.url || "").slice(0, 2000) };
    default: return { ...base, kind };
  }
}

export function sendgridEventRoutes(app, { pool, env = process.env, log = () => {} }) {
  const keys = sendgridKeys(env);
  const allowUnsigned = env.SENDGRID_EVENTS_ALLOW_UNSIGNED === "true" && env.NODE_ENV !== "production";
  app.register(async (s) => {
    s.addContentTypeParser("application/json", { parseAs: "buffer", bodyLimit: 5 * 1024 * 1024 }, (_req, body, done) => done(null, body));
    s.post("/hooks/sendgrid-events", { bodyLimit: 5 * 1024 * 1024 }, async (req, reply) => {
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(typeof req.body === "string" ? req.body : JSON.stringify(req.body || []));
      if (keys.length) {
        if (!verifySendgridSignature({ keys, rawBody: raw, signature: req.headers[SIGNATURE_HEADER], timestamp: req.headers[TIMESTAMP_HEADER] })) {
          return reply.code(403).send({ error: "Invalid signature." });
        }
      } else if (!allowUnsigned) {
        log("[sendgrid-events] SENDGRID_WEBHOOK_PUBLIC_KEY is not set: unsigned events refused.");
        return reply.code(403).send({ error: "Event webhook signing is not configured." });
      }
      let list;
      try { list = JSON.parse(raw.toString("utf8")); } catch { return reply.code(400).send({ error: "Invalid JSON." }); }
      const events = Array.isArray(list) ? list.slice(0, MAX_EVENTS) : [];
      const outcome = {};
      for (const e of events) {
        try {
          const ev = normalizeSendgridEvent(e);
          const r = ev ? await applyEvent(pool, ev) : "ignored";
          outcome[r] = (outcome[r] || 0) + 1;
        } catch (err) {
          log(`[sendgrid-events] event failed: ${err.message}`);
          outcome.error = (outcome.error || 0) + 1;
        }
      }
      return { received: events.length, ...outcome };
    });
  });
}
