/**
 * Wraps a provider written to the old contract (billing/provider.js `mock`, billing/stripeProvider.js) in the
 * PaymentProvider interface (./types.js). Used by providers/mock.js and providers/stripe.js, and by the billing
 * service when a test passes the old `mock` object directly.
 *
 * Old contract: createCustomer({ email, name }) -> { id }; attachCard(customerId, card) -> { id, card? };
 * detachCard(pmId); charge({ customerId, paymentMethodId, behavior, amount, currency, description, idempotencyKey,
 * transferTo }) -> { ok, id, failure_code?, failure_message? }; refund({ chargeId, amount, idempotencyKey }) -> { ok, id };
 * createSetupIntent(customerId); createConnectAccount(...).
 *
 * These providers charge synchronously and have no hosted checkout: the card is added with the legacy card form
 * (`add_card`: Stripe test cards for the mock, a Stripe Elements pm_ id for Stripe).
 */
const { ProviderError } = require("./types");

const notSupported = (name, what) => async () => {
  throw new ProviderError(`${what} is not available with the ${name} payment provider. Use the card form instead.`, { providerCode: "not_supported" });
};

function fromLegacy(legacy, { name = legacy.name || "mock", live = false, mode = name === "mock" ? "mock" : live ? "live" : "test", capabilities = {} } = {}) {
  // The mock's own idempotency cache is process-wide; keep ours per adapter so separate services (and tests) never
  // replay each other's outcomes. Stripe gets the key and dedupes server-side.
  const seen = new Map();
  return {
    name,
    configured: true,
    live,
    mode,
    keyId: null,
    legacy,
    capabilities: {
      currencies: ["usd", "inr", "eur", "gbp"],
      defaultCurrency: "usd",
      methods: ["card"],
      offSessionCharges: true,
      asyncCharges: false,
      hostedCheckout: false,
      eagerCustomer: true,
      serverCardForm: name === "stripe" ? "stripe_elements" : "test_cards",
      testCardsOnly: false,
      mandateAuthLimitMinor: null,
      preDebitNotice: "none",
      partialRefunds: true,
      disputes: name === "stripe",
      partnerAccounts: false,
      ...capabilities,
    },

    async createCustomer({ email, name: customerName } = {}) {
      const c = await legacy.createCustomer({ email, name: customerName });
      return { customerId: c.id };
    },
    startPaymentMethodSetup: notSupported(name, "Hosted payment method setup"),
    completePaymentMethodSetup: notSupported(name, "Hosted payment method setup"),
    startOneTimePayment: notSupported(name, "Hosted checkout"),
    confirmOneTimePayment: notSupported(name, "Hosted checkout"),

    async chargeOffSession({ customerId, paymentMethod = {}, amountMinor, currency = "usd", description, idempotencyKey, transferTo = null } = {}) {
      const local = name === "mock" && idempotencyKey;
      if (local && seen.has(idempotencyKey)) return { ...seen.get(idempotencyKey) };
      const r = await legacy.charge({
        customerId, paymentMethodId: paymentMethod.tokenId || paymentMethod.provider_id || null, behavior: paymentMethod.behavior,
        amount: amountMinor, currency: String(currency).toLowerCase(), description, idempotencyKey: local ? undefined : idempotencyKey, transferTo,
      });
      const out = r.ok
        ? { status: "succeeded", paymentId: r.id || null, orderId: null, failureCode: null, failureMessage: null }
        : { status: "failed", paymentId: r.id || null, orderId: null, failureCode: r.failure_code || "card_declined", failureMessage: r.failure_message || "Your card was declined." };
      if (local) {
        seen.set(idempotencyKey, out);
        if (seen.size > 5000) seen.delete(seen.keys().next().value);
      }
      return { ...out };
    },

    /** B6: one object argument, the same shape every caller uses (the old service passed positional arguments). */
    async refund({ paymentId, amountMinor = null, idempotencyKey = null } = {}) {
      const r = await legacy.refund({ chargeId: paymentId, amount: amountMinor || undefined, idempotencyKey });
      return { refundId: r.id || null, status: r.ok === false ? "failed" : "succeeded", amountMinor };
    },

    async cancelPaymentMethod({ tokenId } = {}) {
      if (tokenId && legacy.detachCard) await legacy.detachCard(tokenId);
      return { ok: true };
    },

    verifyWebhook() {
      throw new ProviderError(`The ${name} provider has no webhook endpoint here.`, { providerCode: "not_supported" });
    },
    normalizeEvent: () => [],

    // ---- legacy card form (add_card / card_setup / stripe_connect) ----
    attachCard: (customerId, card) => legacy.attachCard(customerId, card),
    detachCard: (id) => (legacy.detachCard ? legacy.detachCard(id) : { ok: true }),
    createSetupIntent: legacy.createSetupIntent ? (customerId) => legacy.createSetupIntent(customerId) : undefined,
    createConnectAccount: legacy.createConnectAccount ? (args) => legacy.createConnectAccount(args) : undefined,
  };
}

/** Accepts either interface: a PaymentProvider is returned as is, an old-contract object is wrapped. */
function asPaymentProvider(p) {
  if (!p) throw new Error("A payment provider is required.");
  if (typeof p.chargeOffSession === "function") return p;
  return fromLegacy(p, { name: p.name || "mock" });
}

module.exports = { fromLegacy, asPaymentProvider };
