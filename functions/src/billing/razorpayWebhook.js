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
 * 4. 200 when processed; 500 when processing failed (the stored event is marked failed and Razorpay retries it).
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
  if (claim === "in_progress") return { status: 200, body: { ok: true, in_progress: true } };

  try {
    const results = [];
    for (const e of normalized) results.push({ type: e.type, ...(await svc.processProviderEvent(e)) });
    await ref.set({ ...(await ref.get()).data(), status: "processed", processed_at: new Date(clock()).toISOString(), lease_until: 0, results, last_error: null });
    return { status: 200, body: { ok: true, results } };
  } catch (err) {
    logger.error(`[razorpayWebhook] ${event.event || "event"} ${eventId} failed:`, err.message);
    await ref.set({ ...(await ref.get()).data(), status: "failed", lease_until: 0, last_error: String(err.message || err).slice(0, 500) }).catch(() => {});
    return { status: 500, body: { error: "Processing failed; Razorpay will retry." } };
  }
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
