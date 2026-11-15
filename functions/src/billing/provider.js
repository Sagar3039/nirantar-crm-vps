/**
 * Payment provider adapter.
 *
 * THIS IS THE ONLY FILE THAT KNOWS HOW MONEY MOVES. Today it is a mock that
 * mimics Stripe's behaviour (test cards, declines, ids, Connect accounts).
 * To go live, implement the same methods with the real `stripe` SDK and set
 * BILLING_PROVIDER=stripe - nothing in service.js / api.js changes.
 *
 * Contract (all async):
 *   createCustomer({ email, name })                       -> { id }
 *   attachCard(customerId, card)                          -> { id }           throws { code, message } if the bank rejects at save time
 *   detachCard(paymentMethodId)                           -> { ok }
 *   charge({ customerId, paymentMethodId, behavior,
 *            amount, currency, description, idempotencyKey,
 *            connectedAccount? })                          -> { ok, id, failure_code?, failure_message? }
 *   refund({ chargeId, amount })                          -> { ok, id }
 *   createConnectAccount({ email, businessName })         -> { id, charges_enabled, payouts_enabled }
 *
 * `card` / `behavior` come from core.validateCard: only brand, last4, expiry
 * and a simulated outcome - the raw card number is never stored or logged.
 * With real Stripe the browser would tokenise the card via Stripe Elements and
 * the backend would receive a payment_method id instead of raw card fields.
 */
const crypto = require("node:crypto");
const core = require("./core");

const rid = (prefix) => `${prefix}_mock_${crypto.randomBytes(9).toString("hex")}`;

const seenCharges = new Map(); // idempotencyKey -> result (per instance; real Stripe stores this server-side)

const mock = {
  name: "mock",

  async createCustomer() {
    return { id: rid("cus") };
  },

  async attachCard(_customerId, card) {
    const failure = core.attachFailure(card.behavior);
    if (failure) {
      const err = new Error(failure.message);
      err.code = failure.code;
      throw err;
    }
    return { id: rid("pm") };
  },

  async detachCard() {
    return { ok: true };
  },

  /** Test mode has no SetupIntent: the card form posts Stripe test-card numbers directly. */
  async createSetupIntent() {
    return null;
  },

  async charge({ behavior, amount, idempotencyKey }) {
    if (idempotencyKey && seenCharges.has(idempotencyKey)) return seenCharges.get(idempotencyKey);
    let result;
    if (!(amount > 0)) {
      result = { ok: true, id: rid("ch"), amount: 0 };
    } else {
      const outcome = core.chargeOutcome(behavior);
      result = outcome.ok
        ? { ok: true, id: rid("ch"), amount }
        : { ok: false, id: rid("ch"), amount, failure_code: outcome.code, failure_message: outcome.message };
    }
    if (idempotencyKey) {
      seenCharges.set(idempotencyKey, result);
      if (seenCharges.size > 5000) seenCharges.delete(seenCharges.keys().next().value);
    }
    return result;
  },

  async refund() {
    return { ok: true, id: rid("re") };
  },

  async createConnectAccount() {
    return { id: rid("acct"), charges_enabled: true, payouts_enabled: true };
  },
};

function getProvider() {
  const which = process.env.BILLING_PROVIDER || "mock";
  if (which === "mock") return mock;
  if (which === "stripe") {
    // Real Stripe (official SDK). If the package or STRIPE_SECRET_KEY is missing we fall back to the mock
    // with a loud log instead of crashing every billing function.
    const { stripeStatus } = require("./stripe");
    const st = stripeStatus();
    if (!st.configured) {
      console.error(`[billing] BILLING_PROVIDER=stripe but Stripe is not configured (missing: ${st.missing.join(", ")}). Using the mock provider.`);
      return mock;
    }
    return require("./stripeProvider").createStripeProvider();
  }
  throw new Error(`Unsupported BILLING_PROVIDER "${which}". Use "mock" or "stripe".`);
}

module.exports = { getProvider, mock, rid };
