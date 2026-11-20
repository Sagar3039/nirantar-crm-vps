/**
 * Real Stripe gateway (official `stripe` Node SDK) for sub-account Payments + Stripe Connect (Standard, OAuth).
 *
 * Everything here degrades gracefully: if the `stripe` package is not installed or STRIPE_SECRET_KEY is not
 * set, `getStripeGateway()` returns a gateway with `configured: false` and every money call throws a clear
 * failed-precondition error instead of crashing the function. Callers check `configured` first and fall back
 * to the mock provider (labelled "Test mode") when Stripe is absent.
 *
 * Env / secrets (read from process.env so a missing secret never breaks deploys):
 *   STRIPE_SECRET_KEY          sk_live_... / sk_test_...  (platform account)
 *   STRIPE_WEBHOOK_SECRET      whsec_... of the *Connect* webhook endpoint (paymentsStripeWebhook)
 *   STRIPE_CONNECT_CLIENT_ID   ca_...  (Connect settings -> OAuth -> client id)
 *
 * No raw card data ever reaches this file: customers pay on Stripe-hosted Checkout.
 */

let _sdk; // undefined = not tried, null = missing
function loadSdk() {
  if (_sdk !== undefined) return _sdk;
  try {
    _sdk = require("stripe"); // eslint-disable-line global-require
  } catch {
    _sdk = null;
  }
  return _sdk;
}

class StripeConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = "BillingError"; // shape-compatible with BillingError (api wrappers map .code)
    this.code = "failed-precondition";
  }
}

const env = (k) => String(process.env[k] || "").trim();

function stripeStatus() {
  const sdk = loadSdk();
  const key = env("STRIPE_SECRET_KEY");
  const missing = [];
  if (!sdk) missing.push("stripe npm package");
  if (!key) missing.push("STRIPE_SECRET_KEY");
  return {
    configured: Boolean(sdk && key),
    connect_ready: Boolean(sdk && key && env("STRIPE_CONNECT_CLIENT_ID")),
    webhook_ready: Boolean(sdk && key && env("STRIPE_WEBHOOK_SECRET")),
    livemode: key.startsWith("sk_live_"),
    missing,
  };
}

/**
 * Build a gateway. `client` can be injected (tests); otherwise the SDK is instantiated from STRIPE_SECRET_KEY.
 */
function createStripeGateway({ client = null, clientId = null, webhookSecret = null } = {}) {
  let stripe = client;
  if (!stripe) {
    const sdk = loadSdk();
    const key = env("STRIPE_SECRET_KEY");
    if (sdk && key) {
      const Stripe = sdk.default || sdk;
      stripe = new Stripe(key, { maxNetworkRetries: 2, appInfo: { name: "Nirantar CRM Payments" } });
    }
  }
  const cid = clientId ?? env("STRIPE_CONNECT_CLIENT_ID");
  const whsec = webhookSecret ?? env("STRIPE_WEBHOOK_SECRET");
  const configured = Boolean(stripe);

  const need = () => {
    if (!stripe) {
      const s = stripeStatus();
      throw new StripeConfigError(`Stripe is not configured on the server (missing: ${s.missing.join(", ") || "STRIPE_SECRET_KEY"}).`);
    }
    return stripe;
  };
  const on = (accountId) => {
    if (!accountId) throw new StripeConfigError("This account has not connected Stripe yet.");
    return { stripeAccount: accountId };
  };

  return {
    configured,
    connectReady: configured && Boolean(cid),

    /** Stripe Connect (Standard) OAuth authorize URL. */
    connectUrl({ state, redirectUri, email, businessName }) {
      need();
      if (!cid) throw new StripeConfigError("STRIPE_CONNECT_CLIENT_ID is not set on the server.");
      const q = new URLSearchParams({ response_type: "code", client_id: cid, scope: "read_write", state, redirect_uri: redirectUri });
      if (email) q.set("stripe_user[email]", email);
      if (businessName) q.set("stripe_user[business_name]", businessName);
      return `https://connect.stripe.com/oauth/authorize?${q.toString()}`;
    },

    async exchangeCode(code) {
      const res = await need().oauth.token({ grant_type: "authorization_code", code });
      return { account_id: res.stripe_user_id, livemode: Boolean(res.livemode), scope: res.scope || "read_write" };
    },

    async retrieveAccount(accountId) {
      const a = await need().accounts.retrieve(accountId);
      return {
        charges_enabled: Boolean(a.charges_enabled), payouts_enabled: Boolean(a.payouts_enabled),
        business_name: a.business_profile?.name || a.settings?.dashboard?.display_name || "", email: a.email || "",
        default_currency: a.default_currency || "usd",
      };
    },

    async deauthorize(accountId) {
      if (!cid) return { ok: true };
      try { await need().oauth.deauthorize({ client_id: cid, stripe_user_id: accountId }); } catch (err) {
        // Already disconnected on Stripe's side: treat as success.
        if (!/not connected|No such|invalid_client/i.test(err.message || "")) throw err;
      }
      return { ok: true };
    },

    async createCheckoutSession(accountId, params, idempotencyKey) {
      const s = await need().checkout.sessions.create(params, { ...on(accountId), ...(idempotencyKey ? { idempotencyKey } : {}) });
      return { id: s.id, url: s.url };
    },

    async retrieveCheckoutSession(accountId, id) {
      return need().checkout.sessions.retrieve(id, {}, on(accountId));
    },

    /** Expires an open Checkout Session so it can no longer be paid (Stripe refuses for a completed one: throws). */
    async expireCheckoutSession(accountId, id) {
      return need().checkout.sessions.expire(id, {}, on(accountId));
    },

    /**
     * The paid InvoicePayment objects of an invoice (API 2025-03-31.basil and later: Invoice has no payment_intent /
     * charge any more). Each: { status, is_default, payment: { type, payment_intent | charge } }.
     */
    async listInvoicePayments(accountId, invoiceId) {
      const r = await need().invoicePayments.list({ invoice: invoiceId, status: "paid", limit: 10 }, on(accountId));
      return r.data || [];
    },

    async createCoupon(accountId, { percentOff, amountOffCents, currency = "usd", name }) {
      const params = { duration: "once", name: String(name || "Discount").slice(0, 40) };
      if (percentOff) params.percent_off = percentOff; else { params.amount_off = amountOffCents; params.currency = currency; }
      const c = await need().coupons.create(params, on(accountId));
      return { id: c.id };
    },

    async refund(accountId, { paymentIntent, chargeId, amount }) {
      const params = paymentIntent ? { payment_intent: paymentIntent } : { charge: chargeId };
      if (amount) params.amount = amount;
      const r = await need().refunds.create(params, on(accountId));
      return { ok: r.status !== "failed" && r.status !== "canceled", id: r.id, status: r.status };
    },

    async setCancelAtPeriodEnd(accountId, subscriptionId, flag) {
      const s = await need().subscriptions.update(subscriptionId, { cancel_at_period_end: Boolean(flag) }, on(accountId));
      return { status: s.status, cancel_at_period_end: s.cancel_at_period_end };
    },

    async cancelSubscriptionNow(accountId, subscriptionId) {
      const s = await need().subscriptions.cancel(subscriptionId, {}, on(accountId));
      return { status: s.status };
    },

    /** Verifies the Stripe-Signature header and returns the parsed event (throws on a bad signature). */
    constructEvent(rawBody, signature) {
      if (!whsec) throw new StripeConfigError("STRIPE_WEBHOOK_SECRET is not set on the server.");
      return need().webhooks.constructEvent(rawBody, signature, whsec);
    },

    // ---- platform-level (agency billing) helpers used by stripeProvider.js ----
    raw: () => need(),
  };
}

let _gateway = null;
/** Process-wide gateway (re-created if the env changes between tests). */
function getStripeGateway() {
  const sig = `${env("STRIPE_SECRET_KEY").slice(0, 12)}|${env("STRIPE_CONNECT_CLIENT_ID")}|${Boolean(env("STRIPE_WEBHOOK_SECRET"))}`;
  if (!_gateway || _gateway._sig !== sig) {
    _gateway = createStripeGateway();
    _gateway._sig = sig;
  }
  return _gateway;
}

module.exports = { createStripeGateway, getStripeGateway, stripeStatus, StripeConfigError, loadSdk };
