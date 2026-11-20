/**
 * Razorpay webhook endpoint (`razorpayWebhook`, onRequest, us-central1).
 *
 *   URL:    https://us-central1-<project>.cloudfunctions.net/razorpayWebhook
 *   Events: payment.captured, payment.failed, order.paid, refund.processed, refund.failed,
 *           payment.dispute.created / .action_required / .under_review / .won / .lost / .closed,
 *           token.confirmed, token.rejected, token.cancelled, token.paused          (DEPLOY.md, "Razorpay")
 *
 * 1. The signature (X-Razorpay-Signature: hex HMAC-SHA256 of the RAW body with RAZORPAY_WEBHOOK_SECRET) is checked
 *    before anything is parsed or stored. Bad signature -> 400; not configured -> 503.
 * 2. The event is stored once: BillingWebhookEvent/razorpay_<x-razorpay-event-id> is created in a transaction.
 *    A delivery of an event that is already processed answers 200 at once (Razorpay delivers at least once).
 * 3. Its normalized events go to billing.processProviderEvent (payments -> applyPaymentOutcome, refunds, disputes,
 *    token status). Every handler is idempotent, so a retried or out-of-order event is harmless.
 * 4. 200 when processed; 500 when processing failed (the stored event is marked failed and Razorpay retries it);
 *    409 while another delivery of the same event is still being processed (so a delivery whose processing died is
 *    redelivered); 200 + status "poison" for an error that will repeat on every delivery or after MAX_ATTEMPTS.
 *
 * Only ids and event types are logged and stored, never the payload's customer details.
 */
const crypto = require("node:crypto");

const LEASE_MS = 60 * 1000;

/** Pure-ish handler (no Express): returns { status, body }. Used by the function and by the tests. */
async function handleRazorpayWebhook({ rawBody, headers, provider, svc, db, clock = () => Date.now(), logger = console }) {
  if (!provider || provider.name !== "razorpay") return { status: 503, body: { error: "Razorpay is not the billing provider here." } };
  let verified;
  try {
    verified = provider.verifyWebhook(rawBody, headers);
  } catch (err) {
    if (err.providerCode === "provider_unavailable") {
      logger.error("[razorpayWebhook] not configured:", err.message);
      return { status: 503, body: { error: "Webhook not configured" } };
    }
    logger.warn("[razorpayWebhook] rejected:", err.message);
    return { status: 400, body: { error: "Invalid signature" } };
  }
  const raw = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody || ""), "utf8");
  const eventId = verified.eventId || `body_${crypto.createHash("sha256").update(raw).digest("hex").slice(0, 40)}`;
  const event = verified.event || {};
  const normalized = provider.normalizeEvent(event, { eventId });
  const ref = db.collection("BillingWebhookEvent").doc(`razorpay_${String(eventId).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 120)}`);
  const now = clock();

  const claim = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const cur = snap.exists ? snap.data() : null;
    if (cur?.status === "processed") return "duplicate";
    if (cur?.status === "processing" && (cur.lease_until || 0) > now) return "in_progress";
    tx.set(ref, {
      provider: "razorpay", event_id: eventId, raw_type: String(event.event || ""), account_id: event.account_id || null,
      status: "processing", attempts: (cur?.attempts || 0) + 1, lease_until: now + LEASE_MS,
      received_at: cur?.received_at || new Date(now).toISOString(), last_attempt_at: new Date(now).toISOString(),
      // Normalized ids only (no email / phone from the payload).
      events: normalized.map((e) => ({ type: e.type, payment_id: e.paymentId, order_id: e.orderId, refund_id: e.refundId, dispute_id: e.disputeId, token_id: e.tokenId })),
    });
    return "claimed";
  });
  if (claim === "duplicate") return { status: 200, body: { ok: true, duplicate: true } };
  // Another delivery is processing it right now. Not 2xx: if that processing dies, Razorpay must deliver it again.
  if (claim === "in_progress") return { status: 409, body: { error: "This event is being processed; retry later.", in_progress: true } };

  try {
    const results = [];
    for (const e of normalized) results.push({ type: e.type, ...(await svc.processProviderEvent(e)) });
    await ref.set({ ...(await ref.get()).data(), status: "processed", processed_at: new Date(clock()).toISOString(), lease_until: 0, results, last_error: null });
    return { status: 200, body: { ok: true, results } };
  } catch (err) {
    const stored = (await ref.get().catch(() => null))?.data?.() || {};
    // An error that will be the same on every delivery (bad data, a refused request), or one that has already been
    // retried MAX_ATTEMPTS times, is "poison": stored for a person to look at, acknowledged so Razorpay stops
    // redelivering it for days (and disabling the webhook). Transient errors answer 500 so Razorpay retries.
    const poison = isDeterministic(err) || (stored.attempts || 0) >= MAX_ATTEMPTS;
    logger.error(`[razorpayWebhook] ${event.event || "event"} ${eventId} failed${poison ? " (poison: stored, not retried)" : ""}:`, err.message);
    await ref.set({ ...stored, status: poison ? "poison" : "failed", lease_until: 0, last_error: String(err.message || err).slice(0, 500), ...(poison ? { poison_at: new Date(clock()).toISOString() } : {}) }).catch(() => {});
    if (poison) return { status: 200, body: { ok: false, poison: true } };
    return { status: 500, body: { error: "Processing failed; Razorpay will retry." } };
  }
}

/** Razorpay retries a failed delivery for ~24 hours; after this many attempts the event is parked as poison. */
const MAX_ATTEMPTS = 8;
const DETERMINISTIC_CODES = ["invalid-argument", "failed-precondition", "not-found", "permission-denied", "already-exists", "out-of-range"];
/** A refusal that will repeat on every redelivery (not an outage, not a transient provider error). */
function isDeterministic(err) {
  if (!err || err.name !== "BillingError" || err.retryable) return false;
  // Outages and the platform's own configuration (rejected API keys) are fixed on our side: keep retrying.
  if (["provider_unavailable", "provider_auth", "network_error", "timeout"].includes(err.providerCode)) return false;
  return DETERMINISTIC_CODES.includes(err.code);
}

/** The Cloud Function (built lazily so tests can require the handler without firebase-functions side effects). */
function createRazorpayWebhookFunction() {
  const { onRequest } = require("firebase-functions/v2/https");
  const { billingSecretOptions, getPaymentProvider } = require("./providers/registry");
  return onRequest({ ...billingSecretOptions({ webhook: true }), timeoutSeconds: 60, memory: "256MiB" }, async (req, res) => {
    if (req.method !== "POST") {
      res.status(405).send("Method Not Allowed");
      return;
    }
    const { db } = require("../lib/admin");
    const { billingService } = require("./hooks");
    const out = await handleRazorpayWebhook({ rawBody: req.rawBody || Buffer.alloc(0), headers: req.headers || {}, provider: getPaymentProvider(), svc: billingService(), db });
    res.status(out.status).json(out.body);
  });
}

module.exports = { handleRazorpayWebhook, createRazorpayWebhookFunction };
