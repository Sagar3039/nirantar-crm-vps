/**
 * Payment providers of the Payments module (a sub-account taking money from its customers) and of platform billing.
 *
 * PaymentProvider (every amount in minor units, every money call carries our own reference / idempotency key):
 *   name               "manual" | "razorpay"
 *   configured         false = money calls throw failed-precondition (fail closed)
 *   live               true only when real money moves (rzp_live_ keys)
 *   capabilities       { hostedCheckout, refunds, webhooks, currencies }
 *   createCheckout({ amountMinor, currency, reference, description, prefill, account }) -> { checkout, orderId }
 *   confirmCheckout({ orderId, paymentId, signature, expectedAmountMinor, currency, account }) -> { status, paymentId, orderId, amountMinor, currency }
 *   refund({ paymentId, amountMinor, idempotencyKey, account }) -> { refundId, status, amountMinor }
 *   verifyWebhook(rawBody, headers) -> { eventId, event }            throws on a bad signature
 *   normalizeEvent(event, { eventId }) -> NormalizedEvent[]          (billing/vendor/providerTypes.cjs)
 *
 * "manual" (the default; DECISIONS.md #10): no gateway. Payments are recorded by hand (cash, cheque, bank transfer,
 * UPI to the business's own account); there is no online checkout and no webhook.
 * "razorpay": the Firebase adapter (billing/vendor/razorpay.cjs: Orders, Checkout, refunds, webhooks) behind config.
 * It is OFF unless PAYMENTS_RAZORPAY_ENABLED=true AND RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET / RAZORPAY_WEBHOOK_SECRET
 * are set in the server environment (never in git). Connecting Razorpay later is configuration only:
 *   1. set the four variables in /etc/nirantar/api.env (+ the worker), restart;
 *   2. in the Razorpay dashboard point a webhook (payment.captured, payment.failed, order.paid, refund.processed,
 *      refund.failed) at  https://<site>/api/v1/hooks/payments/razorpay  with the same webhook secret;
 *   3. a sub-account switches Settings -> Payments -> provider to "razorpay" (PaySettings.provider).
 */
import { BRAND } from "../lib/brand.js";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const types = require("../billing/vendor/providerTypes.cjs");
const razorpay = require("../billing/vendor/razorpay.cjs");

export const { ProviderError, unavailableProvider, EVENT_TYPES } = types;

const notAvailable = (what) => async () => {
  throw new ProviderError(`${what} is not available: online payments are not connected. Record the payment by hand instead.`, { code: "failed-precondition", providerCode: "provider_unavailable" });
};

/** The manual provider: records only. */
export function createManualProvider() {
  return {
    name: "manual",
    configured: true,
    live: false,
    mode: "manual",
    keyId: null,
    capabilities: { hostedCheckout: false, refunds: "record_only", webhooks: false, currencies: ["inr", "usd", "eur", "gbp", "aud", "cad", "sgd", "aed"] },
    createCheckout: notAvailable("Online checkout"),
    confirmCheckout: notAvailable("Online checkout"),
    /** A refund of a manual payment is money the business gives back itself: recorded, nothing is sent. */
    async refund({ amountMinor = null } = {}) {
      return { refundId: null, status: "succeeded", amountMinor, manual: true };
    },
    verifyWebhook() {
      throw new ProviderError("The manual provider has no webhook.", { code: "failed-precondition", providerCode: "provider_unavailable" });
    },
    normalizeEvent: () => [],
  };
}

/** Razorpay adapter, or an unavailable provider (with the reason) when it is not switched on / not configured. */
export function createRazorpayPaymentsProvider(env = process.env, { fetchImpl, client } = {}) {
  const enabled = ["1", "true", "yes", "on"].includes(String(env.PAYMENTS_RAZORPAY_ENABLED || "").toLowerCase());
  const keyId = String(env.RAZORPAY_KEY_ID || "").trim();
  const keySecret = String(env.RAZORPAY_KEY_SECRET || "").trim();
  const webhookSecret = String(env.RAZORPAY_WEBHOOK_SECRET || "").trim();
  const problem = !enabled ? "Razorpay is switched off (PAYMENTS_RAZORPAY_ENABLED)." : !keyId || !keySecret ? "RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET are not set." : !webhookSecret ? "RAZORPAY_WEBHOOK_SECRET is not set." : null;
  if (problem) {
    const p = unavailableProvider({ name: "razorpay", problem, keyId: keyId || null });
    return { ...p, createCheckout: p.startOneTimePayment, confirmCheckout: p.confirmOneTimePayment };
  }
  const rp = razorpay.createRazorpayProvider({ keyId, keySecret, webhookSecret, fetchImpl, client, merchantName: env.RAZORPAY_MERCHANT_NAME || BRAND.name });
  return {
    ...rp,
    name: "razorpay",
    configured: true,
    mode: rp.live ? "live" : "test",
    capabilities: { ...(rp.capabilities || {}), hostedCheckout: true, refunds: "provider", webhooks: true },
    createCheckout: (a) => rp.startOneTimePayment(a),
    confirmCheckout: (a) => rp.confirmOneTimePayment(a),
    refund: (a) => rp.refund(a),
    verifyWebhook: (raw, headers) => rp.verifyWebhook(raw, headers),
    normalizeEvent: (e, o) => razorpay.normalizeEvent(e, o),
  };
}

/** Pure Razorpay webhook body -> normalized events (exported for tests). */
export const normalizeRazorpayEvent = razorpay.normalizeEvent;

/** { manual, razorpay } for a process; `forSettings(settings)` picks a sub-account's provider. */
export function createProviders(env = process.env, opts = {}) {
  const manual = createManualProvider();
  const rzp = createRazorpayPaymentsProvider(env, opts);
  return {
    manual,
    razorpay: rzp,
    forSettings(settings) {
      return settings?.provider === "razorpay" && rzp.configured ? rzp : manual;
    },
    info(settings) {
      const p = this.forSettings(settings);
      return { provider: p.name, configured: p.configured, live: Boolean(p.live), online_checkout: Boolean(p.capabilities?.hostedCheckout), razorpay_available: rzp.configured, razorpay_problem: rzp.configured ? null : rzp.problem || null };
    },
  };
}
