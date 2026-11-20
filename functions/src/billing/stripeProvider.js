/**
 * Real Stripe implementation of the provider contract in provider.js (BILLING_PROVIDER=stripe).
 *
 *   createCustomer({ email, name })                 -> { id }
 *   attachCard(customerId, card)                    -> { id }      card MUST carry `payment_method_id` (pm_...)
 *                                                                  tokenised in the browser by Stripe Elements.
 *   detachCard(paymentMethodId)                     -> { ok }
 *   charge({ customerId, paymentMethodId, amount, currency, description, idempotencyKey, connectedAccount? })
 *                                                   -> { ok, id, failure_code?, failure_message? }
 *   refund({ chargeId, amount, connectedAccount?, idempotencyKey? }) -> { ok, id }
 *
 * Platform billing reaches this through providers/stripe.js (the PaymentProvider interface); it is legacy.
 *   createConnectAccount()                          -> throws: Standard accounts connect through OAuth
 *
 * PCI: this provider never accepts raw card numbers. If the caller passes card fields without a
 * payment_method_id it throws a clear error (the agency card dialog must switch to Stripe Elements first).
 */
const { getStripeGateway, StripeConfigError } = require("./stripe");

function createStripeProvider(gateway = getStripeGateway()) {
  const s = () => gateway.raw();

  return {
    name: "stripe",

    async createCustomer({ email, name } = {}) {
      const c = await s().customers.create({ email: email || undefined, name: name || undefined });
      return { id: c.id };
    },

    /**
     * The browser confirms a SetupIntent with Stripe Elements (3-D Secure handled there, and the card is saved
     * for off-session renewals), then sends us only the pm_ id. Returns the card's display details from Stripe.
     */
    async attachCard(customerId, card = {}) {
      const pm = String(card.payment_method_id || card.paymentMethodId || "");
      if (!/^pm_[A-Za-z0-9_]+$/.test(pm)) {
        throw new StripeConfigError("Stripe mode needs a card tokenised by Stripe Elements (payment_method id). Raw card numbers are never accepted.");
      }
      let method;
      try {
        method = await s().paymentMethods.retrieve(pm);
        const owner = typeof method.customer === "string" ? method.customer : method.customer?.id || null;
        if (owner && owner !== customerId) throw Object.assign(new Error("This card belongs to another customer."), { code: "card_declined" });
        if (!owner) method = await s().paymentMethods.attach(pm, { customer: customerId });
      } catch (err) {
        const e = new Error(err.message || "Your card could not be saved.");
        e.code = err.code || "card_declined";
        throw e;
      }
      const c = method.card || {};
      return { id: pm, card: { brand: c.brand || "card", last4: c.last4 || "", exp_month: c.exp_month || null, exp_year: c.exp_year || null, behavior: "ok" } };
    },

    /** SetupIntent the browser confirms with Stripe Elements to save a card for later off-session charges. */
    async createSetupIntent(customerId = null) {
      const si = await s().setupIntents.create({ ...(customerId ? { customer: customerId } : {}), usage: "off_session", payment_method_types: ["card"] });
      return { client_secret: si.client_secret, id: si.id };
    },

    async detachCard(paymentMethodId) {
      try { await s().paymentMethods.detach(paymentMethodId); } catch (err) {
        if (!/No such|not attached/i.test(err.message || "")) throw err;
      }
      return { ok: true };
    },

    async charge({ customerId, paymentMethodId, amount, currency = "usd", description, idempotencyKey, connectedAccount, transferTo }) {
      if (!(amount > 0)) return { ok: true, id: null, amount: 0 };
      const opts = {};
      if (idempotencyKey) opts.idempotencyKey = String(idempotencyKey).slice(0, 255);
      if (connectedAccount) opts.stripeAccount = connectedAccount;
      try {
        const pi = await s().paymentIntents.create({
          amount, currency, customer: customerId || undefined, payment_method: paymentMethodId || undefined,
          description: description ? String(description).slice(0, 300) : undefined,
          off_session: true, confirm: true,
          // SaaS client: destination charge, the money lands in the agency's connected Stripe account.
          ...(transferTo && !connectedAccount ? { transfer_data: { destination: transferTo }, on_behalf_of: transferTo } : {}),
        }, opts);
        if (pi.status === "succeeded") return { ok: true, id: pi.id, amount };
        return { ok: false, id: pi.id, amount, failure_code: pi.status, failure_message: "The payment needs customer action (for example 3-D Secure)." };
      } catch (err) {
        if (err.type === "StripeCardError" || err.raw?.type === "card_error") {
          return { ok: false, id: err.raw?.payment_intent?.id || null, amount, failure_code: err.code || "card_declined", failure_message: err.message || "Your card was declined." };
        }
        throw err;
      }
    },

    async refund({ chargeId, amount, connectedAccount, idempotencyKey }) {
      const id = String(chargeId || "");
      if (!id) throw new StripeConfigError("Nothing to refund: the payment id is missing.");
      const params = id.startsWith("pi_") ? { payment_intent: id } : { charge: id };
      if (amount) params.amount = amount;
      const opts = {};
      if (connectedAccount) opts.stripeAccount = connectedAccount;
      if (idempotencyKey) opts.idempotencyKey = String(idempotencyKey).slice(0, 255);
      const r = await s().refunds.create(params, Object.keys(opts).length ? opts : undefined);
      return { ok: r.status !== "failed" && r.status !== "canceled", id: r.id };
    },

    async createConnectAccount() {
      throw new StripeConfigError("With live Stripe, accounts connect through Stripe Connect OAuth (Connect with Stripe), not by creating an account here.");
    },
  };
}

module.exports = { createStripeProvider };
