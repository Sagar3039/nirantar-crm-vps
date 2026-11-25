/**
 * AWS SES email receiving -> Conversations (POST /webhooks/ses-inbound, function sesInbound).
 *
 * The platform's SES receipt rule hands every email for the inbound domain to one SNS topic, subscribed to this URL
 * (Platform Settings > Email, platformEmail "setup_inbound"; record: inboundDomain.js). Two shapes are accepted:
 *   - S3 action (normal): SES stores the raw message in the platform's bucket and publishes where it is; it is fetched
 *     here with the platform's own AWS keys. Up to 40 MB.
 *   - SNS action: the raw message itself is in the notification (UTF-8 or Base64). Up to 150 KB.
 *
 * Only notifications signed by Amazon SNS from the platform's own topic are processed, and only mail for our own
 * domain. Spam and viruses (SES verdicts) are dropped; mail whose sender could not be verified is kept and marked.
 * SNS delivers at least once and gives up waiting after 15 seconds, so each message is claimed by its SES message id:
 * a repeat during the work is told to come back (503), a repeat after it is a no-op. The answers SNS retries are 429
 * and 5xx; every other answer is final.
 */
const crypto = require("node:crypto");
const { onRequest } = require("firebase-functions/v2/https");
const { db } = require("../lib/admin");
const { parseInboundMime } = require("../lib/inboundMime");
const H = require("./helpers");
const inboundDomain = require("./inboundDomain");
const inbound = require("./inboundEmail");

const MAX_BODY_BYTES = 2 * 1024 * 1024; // SNS messages are at most 256 KB (escaped twice in the post)
const MAX_RAW_BYTES = 40 * 1024 * 1024;
const LEASE_MS = 75 * 1000; // longer than this function may run
const SEEN_TTL_MS = 7 * 86400000;
const CONFIG_MS = 60 * 1000;
const STAMP_MS = 5 * 60 * 1000;
// Received message ids of every channel live here (conversations/meta/store.js): server-only, expires_at TTL.
const SEEN = "MetaSeen";

const deps = {
  verify: (payload) => require("../growth/snsVerify").verifySnsSignature(payload),
  loadConfig: () => inboundDomain.loadInboundConfig(),
  awsFetch: (args) => require("../lib/awsRequest").awsFetch(args),
  fetch: (url, opts) => fetch(url, opts),
  now: () => Date.now(),
};

// ---- the platform's setup ----------------------------------------------------------------------

let config = null; // { at, value }

/** The inbound setup, remembered for a minute; a topic we don't know yet is looked up again (at most every 5 seconds). */
async function configFor(topicArn) {
  const age = config ? deps.now() - config.at : Infinity;
  if (age > CONFIG_MS || (age > 5000 && config.value.topicArn !== topicArn)) config = { at: deps.now(), value: await deps.loadConfig() };
  return config.value;
}

let stamped = 0;

/** Leaves a time on the platform's record, for the setup page (best effort). */
async function stamp(cfg, field, { always = false } = {}) {
  if (!cfg.docId || (!always && deps.now() - stamped < STAMP_MS)) return;
  if (!always) stamped = deps.now();
  await db.collection("EmailSettings").doc(cfg.docId).update({ [`ses.${field}`]: new Date(deps.now()).toISOString() })
    .catch((err) => console.warn("[sesInbound] could not update the inbound status:", err.message));
}

// ---- one message, once -------------------------------------------------------------------------

const seenRef = (sesId) => db.collection(SEEN).doc(`email_${crypto.createHash("sha256").update(sesId).digest("hex").slice(0, 40)}`);

/** "claimed" (ours to process) | "busy" (another delivery is processing it) | "done". */
async function claim(sesId) {
  const ref = seenRef(sesId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const cur = snap.exists ? snap.data() : null;
    if (cur?.state === "done") return "done";
    if (cur && Number(cur.lease_until) > deps.now()) return "busy";
    tx.set(ref, {
      channel: "email", state: "processing", lease_until: deps.now() + LEASE_MS,
      created_at: new Date(deps.now()).toISOString(), expires_at: new Date(deps.now() + SEEN_TTL_MS),
    });
    return "claimed";
  });
}

// ---- reading the notification -------------------------------------------------------------------

const verdict = (receipt, name) => String(receipt?.[name]?.status || "").toUpperCase();
const domainOf = (address) => String(address || "").toLowerCase().split("@")[1] || "";

/**
 * Could SES verify that the From address is really who wrote it? DMARC decides; without a DMARC policy a DKIM pass
 * (SES: signed by the From domain) or an SPF pass of the same domain does.
 */
function senderVerified(receipt, fromEmail, envelopeFrom) {
  if (verdict(receipt, "dmarcVerdict") === "FAIL") return false;
  if (verdict(receipt, "dmarcVerdict") === "PASS" || verdict(receipt, "dkimVerdict") === "PASS") return true;
  const from = domainOf(fromEmail);
  const envelope = domainOf(envelopeFrom);
  if (verdict(receipt, "spfVerdict") !== "PASS" || !from || !envelope) return false;
  return from === envelope || from.endsWith(`.${envelope}`) || envelope.endsWith(`.${from}`);
}

const BUCKET = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/; // no dots: virtual-hosted HTTPS
const OBJECT_KEY = /^[A-Za-z0-9_\-./=+]{1,900}$/;

/** An error no retry can change. */
const finalError = (message) => Object.assign(new Error(message), { final: true });

async function fetchFromS3(action, cfg) {
  const bucket = String(action.bucketName || "");
  const key = String(action.objectKey || "");
  const prefix = String(action.objectKeyPrefix || "");
  // The key normally includes the rule's prefix.
  const keys = [key, ...(prefix && !key.startsWith(prefix) ? [`${prefix.replace(/\/$/, "")}/${key}`] : [])];
  if (!BUCKET.test(bucket) || (cfg.bucket && bucket !== cfg.bucket) || keys.some((k) => !OBJECT_KEY.test(k) || k.includes(".."))) {
    throw finalError("The notification names a bucket or file that isn't ours.");
  }
  if (!cfg.credentials) throw new Error("The platform has no AWS keys to read received mail with.");
  let res = null;
  for (const k of keys) {
    const url = `https://${bucket}.s3.${cfg.region}.amazonaws.com/${k.split("/").map(encodeURIComponent).join("/")}`;
    res = await deps.awsFetch({ service: "s3", region: cfg.region, method: "GET", url, credentials: cfg.credentials });
    if (res.ok) break;
  }
  if (!res.ok) throw new Error(`Reading the received message from S3 failed (HTTP ${res.status}).`);
  if (Number(res.headers?.get?.("content-length")) > MAX_RAW_BYTES) throw finalError("The received message is too large.");
  return Buffer.from(await res.arrayBuffer());
}

/** The raw message (Buffer) behind a notification, or null when it carries none. */
async function rawMessage(msg, cfg) {
  const action = msg.receipt?.action || {};
  if (String(action.type).toUpperCase() === "S3") return fetchFromS3(action, cfg);
  if (typeof msg.content !== "string" || !msg.content) return null;
  return Buffer.from(msg.content, /^base64$/i.test(String(action.encoding || "")) ? "base64" : "utf8");
}

/** A parsed message as inboundEmail.recordInboundEmail wants it. */
function toEmail(raw, { msg, sesId, recipients }) {
  const parsed = parseInboundMime(raw);
  const envelopeFrom = H.extractAddresses(msg.mail?.source)[0] || "";
  const fromEmail = parsed.from?.address || envelopeFrom;
  // "<>" as the envelope sender: only delivery reports and automatic replies are sent that way.
  const nullSender = typeof msg.mail?.source === "string" && !msg.mail.source.replace(/[<>\s]/g, "");
  const received = Date.parse(msg.mail?.timestamp || "");
  return {
    recipients,
    fromEmail,
    subject: parsed.subject,
    text: parsed.text,
    html: parsed.html,
    messageId: parsed.messageId || `ses:${sesId}`,
    inReplyTo: parsed.inReplyTo,
    references: parsed.references.join(" "),
    autoReply: H.autoReplyKind({ header: parsed.header, subject: parsed.subject, from: fromEmail, contentType: parsed.contentType }) || (nullSender ? "auto_reply" : ""),
    senderVerified: senderVerified(msg.receipt, fromEmail, envelopeFrom),
    files: parsed.attachments,
    provider: "ses",
    receivedAt: new Date(Number.isFinite(received) ? Math.min(received, deps.now()) : deps.now()).toISOString(),
  };
}

/** One "Received" notification -> { status, outcome }. */
async function receive(msg, cfg) {
  const sesId = String(msg.mail?.messageId || "").trim().slice(0, 200);
  if (msg.notificationType !== "Received" || !sesId) return { status: 200, outcome: "ignored" };
  const envelope = H.extractAddresses(msg.receipt?.recipients);
  const recipients = envelope.length ? envelope : H.extractAddresses(msg.mail?.destination);
  if (!cfg.domain || !recipients.some((a) => domainOf(a) === cfg.domain)) return { status: 200, outcome: "not_our_domain" };
  await stamp(cfg, "inbound_last_email_at");
  if (verdict(msg.receipt, "virusVerdict") === "FAIL") return { status: 200, outcome: "virus" };
  if (verdict(msg.receipt, "spamVerdict") === "FAIL") return { status: 200, outcome: "spam" };

  const sender = H.extractAddresses(msg.mail?.commonHeaders?.from)[0] || H.extractAddresses(msg.mail?.source)[0] || "";
  const { routes, reason } = await inbound.findInboundRoutes(recipients, cfg.domain, sender);
  if (!routes.length) return { status: 200, outcome: reason };

  const state = await claim(sesId);
  if (state === "done") return { status: 200, outcome: "duplicate" };
  if (state === "busy") return { status: 503, outcome: "busy" };
  try {
    const raw = await rawMessage(msg, cfg);
    const result = raw
      ? await inbound.recordInboundEmail(toEmail(raw, { msg, sesId, recipients }), { domain: cfg.domain, routes })
      : { outcome: "no_content" };
    await seenRef(sesId).set({ channel: "email", state: "done", outcome: result.outcome, created_at: new Date(deps.now()).toISOString(), expires_at: new Date(deps.now() + SEEN_TTL_MS) });
    return { status: 200, outcome: result.outcome };
  } catch (err) {
    await seenRef(sesId).delete().catch(() => {});
    if (err?.final) {
      console.warn(`[sesInbound] ${sesId}: ${err.message}`);
      return { status: 200, outcome: "refused" };
    }
    if (err?.code === "resource-exhausted") return { status: 429, outcome: "slow_down" };
    throw err;
  }
}

/** Confirms the topic's subscription to this URL (Amazon sends it once, right after "setup_inbound" subscribes). */
async function confirmSubscription(payload, cfg) {
  let url = null;
  try { url = new URL(String(payload.SubscribeURL || "")); } catch { url = null; }
  const ok = url && url.protocol === "https:" && [`sns.${cfg.region}.amazonaws.com`, `sns.${cfg.region}.amazonaws.com.cn`].includes(url.hostname)
    && !url.port && !url.username && url.searchParams.get("Action") === "ConfirmSubscription" && url.searchParams.get("TopicArn") === cfg.topicArn;
  if (!ok) return { status: 400, outcome: "invalid_subscribe_url" };
  const res = await deps.fetch(url.toString(), { method: "GET", redirect: "error", signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`Confirming the SNS subscription failed (HTTP ${res.status}).`);
  await stamp(cfg, "inbound_confirmed_at", { always: true });
  return { status: 200, outcome: "subscribed" };
}

function readPayload(req) {
  try {
    if (Buffer.isBuffer(req.rawBody)) return req.rawBody.length > MAX_BODY_BYTES ? null : JSON.parse(req.rawBody.toString("utf8"));
    if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) return req.body;
    return JSON.parse(String(req.body || ""));
  } catch {
    return null;
  }
}

async function sesInboundHandler(req, res) {
  const answer = (status, outcome) => res.status(status).json({ status: outcome });
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return answer(405, "method_not_allowed");
  }
  const payload = readPayload(req);
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return answer(400, "invalid_payload");
  if (!["Notification", "SubscriptionConfirmation", "UnsubscribeConfirmation"].includes(payload.Type)) return answer(400, "unsupported_type");

  try {
    const cfg = await configFor(String(payload.TopicArn || ""));
    if (!cfg.topicArn || payload.TopicArn !== cfg.topicArn) {
      console.warn("[sesInbound] refused: not the platform's inbound topic.");
      return answer(403, "wrong_topic");
    }
    if ((await deps.verify(payload)) !== true) {
      console.warn("[sesInbound] refused: invalid SNS signature.");
      return answer(403, "invalid_signature");
    }
    if (payload.Type === "UnsubscribeConfirmation") {
      console.warn("[sesInbound] the inbound topic was unsubscribed from this URL.");
      return answer(200, "unsubscribed");
    }
    if (payload.Type === "SubscriptionConfirmation") {
      const r = await confirmSubscription(payload, cfg);
      return answer(r.status, r.outcome);
    }
    let msg = null;
    try { msg = JSON.parse(String(payload.Message || "")); } catch { msg = null; } // SES's "topic validated" notice is plain text
    if (!msg || typeof msg !== "object") return answer(200, "ignored");
    const r = await receive(msg, cfg);
    console.log(`[sesInbound] ${r.outcome}`);
    return answer(r.status, r.outcome);
  } catch (err) {
    // An error-log alert: if it lasts, received mail is not reaching the inbox (S3 permissions, missing keys, ...).
    require("firebase-functions/logger").error(`[sesInbound] failed: ${err?.message || err}`);
    return answer(503, "error"); // SNS delivers it again
  }
}

const sesInbound = onRequest({ cors: false, timeoutSeconds: 60, memory: "512MiB", maxInstances: 5, invoker: "public" }, sesInboundHandler);

/** Tests: forget the remembered setup. */
function resetState() {
  config = null;
  stamped = 0;
}

module.exports = { cloudFunctions: { sesInbound }, sesInboundHandler, senderVerified, deps, resetState };
