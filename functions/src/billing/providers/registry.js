/**
 * Picks the payment provider for platform billing (levels 1 and 2) from the environment, and fails closed.
 *
 *   BILLING_PROVIDER     unset | "mock" | "razorpay" | "stripe"   (functions/.env.<project>)
 *   RAZORPAY_KEY_ID      env (public key id, rzp_test_... / rzp_live_...)
 *   RAZORPAY_KEY_SECRET  Secret Manager, bound only to the functions that charge (billing, billingTick,
 *                        billingLockMirror for auto-recharge, razorpayWebhook)
 *   RAZORPAY_WEBHOOK_SECRET  Secret Manager, bound only to razorpayWebhook
 *   BILLING_STRICT=true  optional: in production, refuse to run without an explicit BILLING_PROVIDER
 *
 * Rules (B1):
 *   - Production = GCLOUD_PROJECT set, not a demo-* project, not the emulator.
 *   - BILLING_PROVIDER unset: the mock (today's behaviour). In production it logs a loud warning once per instance
 *     and reports `live: false` with a warning, so the app can show "payments are not live". With BILLING_STRICT=true
 *     production refuses instead.
 *   - BILLING_PROVIDER=mock: the mock. In production it only accepts published test card numbers.
 *   - BILLING_PROVIDER=razorpay / stripe without working configuration: an unavailable provider whose money calls
 *     throw failed-precondition. It never falls back to the mock.
 *   - Unknown value: unavailable (fails closed).
 *
 * The Razorpay secrets are declared with defineSecret ONLY when BILLING_PROVIDER=razorpay is in the deploy-time
 * dotenv (lib/deployEnv.js): firebase-tools checks every declared secret on deploy and fails a non-interactive deploy
 * when one does not exist, so declaring them unconditionally would break deploys before the owner has set them.
 */
const { deployEnv } = require("../../lib/deployEnv");
const { unavailableProvider, INR_MANDATE_AUTH_LIMIT_MINOR } = require("./types");
const { createMockProvider } = require("./mock");

const KEY_SECRET = "RAZORPAY_KEY_SECRET";
const WEBHOOK_SECRET = "RAZORPAY_WEBHOOK_SECRET";
const trim = (v) => String(v ?? "").trim();

function isProduction(env = process.env) {
  if (env.FUNCTIONS_EMULATOR === "true") return false;
  const project = trim(env.GCLOUD_PROJECT || env.GCP_PROJECT || env.GOOGLE_CLOUD_PROJECT);
  return Boolean(project) && !project.startsWith("demo-");
}

const warned = new Set();
function warnOnce(logger, key, message) {
  if (warned.has(key)) return;
  warned.add(key);
  (logger || console).error(message);
}

/** Builds the provider for `env`. Pure apart from the one-time warning log. */
function resolveProvider({ env = process.env, fetchImpl, clock, logger = console, stripeLegacy = null } = {}) {
  const requested = trim(env.BILLING_PROVIDER).toLowerCase();
  const production = isProduction(env);
  const strict = trim(env.BILLING_STRICT).toLowerCase() === "true";

  if (!requested || requested === "mock") {
    if (!requested && production && strict) {
      return unavailableProvider({ name: "mock", problem: "BILLING_PROVIDER is not set and BILLING_STRICT=true refuses the mock provider in production." });
    }
    const p = createMockProvider({ testCardsOnly: production && requested === "mock" });
    if (production) {
      p.warning = requested
        ? "BILLING_PROVIDER=mock: payments are simulated (test cards only); no money moves."
        : "BILLING_PROVIDER is not set: payments are simulated by the mock provider; no money moves.";
      warnOnce(logger, `mock:${requested}`, `[billing] PAYMENTS ARE NOT LIVE. ${p.warning} Set BILLING_PROVIDER=razorpay (see DEPLOY.md, "Razorpay").`);
    }
    return p;
  }

  if (requested === "razorpay") {
    const keyId = trim(env.RAZORPAY_KEY_ID);
    const keySecret = trim(env[KEY_SECRET]);
    const webhookSecret = trim(env[WEBHOOK_SECRET]) || null;
    const validKeyId = /^rzp_(test|live)_[A-Za-z0-9]+$/.test(keyId);
    let problem = null;
    if (!keyId) problem = "RAZORPAY_KEY_ID is not set.";
    else if (!validKeyId) problem = "RAZORPAY_KEY_ID is not a Razorpay key id (rzp_test_... or rzp_live_...).";
    else if (!keySecret) problem = "RAZORPAY_KEY_SECRET is not available to this function.";
    if (problem) {
      return unavailableProvider({
        name: "razorpay", problem, keyId: validKeyId ? keyId : null,
        capabilities: { currencies: ["inr"], defaultCurrency: "inr", methods: ["card", "upi", "emandate"], hostedCheckout: true, mandateAuthLimitMinor: INR_MANDATE_AUTH_LIMIT_MINOR },
      });
    }
    const { createRazorpayProvider } = require("./razorpay");
    return createRazorpayProvider({ keyId, keySecret, webhookSecret, fetchImpl, clock, merchantName: trim(env.BILLING_MERCHANT_NAME) || "Nirantar CRM" });
  }

  if (requested === "stripe") {
    const missing = [];
    let sdk = true;
    try { require.resolve("stripe"); } catch { sdk = false; }
    if (!sdk) missing.push("stripe npm package");
    if (!trim(env.STRIPE_SECRET_KEY)) missing.push("STRIPE_SECRET_KEY");
    if (missing.length && !stripeLegacy) {
      return unavailableProvider({ name: "stripe", problem: `BILLING_PROVIDER=stripe but Stripe is not configured (missing: ${missing.join(", ")}).` });
    }
    const { createStripeAdapter } = require("./stripe");
    return createStripeAdapter(stripeLegacy || undefined);
  }

  return unavailableProvider({ name: requested, problem: `Unknown BILLING_PROVIDER "${requested}". Use razorpay, mock or stripe.` });
}

let cached = null;
let cachedSig = null;
/** The provider for this function instance (process.env), cached until the relevant env changes. */
function getPaymentProvider() {
  const env = process.env;
  const sig = [env.BILLING_PROVIDER, env.BILLING_STRICT, env.RAZORPAY_KEY_ID, Boolean(env[KEY_SECRET]), Boolean(env[WEBHOOK_SECRET]),
    Boolean(env.STRIPE_SECRET_KEY), env.GCLOUD_PROJECT, env.FUNCTIONS_EMULATOR].join("|");
  if (!cached || sig !== cachedSig) {
    cached = resolveProvider({ env });
    cachedSig = sig;
  }
  return cached;
}

/**
 * What the app shows about payments (`summary.provider`, `catalog.provider`). `live` is true only with live keys on a
 * working provider; `keyId` is null unless the provider can take payments (the app then shows "online payments aren't
 * switched on").
 */
function providerInfo(p, currency = null) {
  return {
    name: p.name,
    keyId: p.configured ? p.keyId || null : null,
    currency: String(currency || p.capabilities?.defaultCurrency || "usd").toUpperCase(),
    live: Boolean(p.live && p.configured),
    mode: p.configured ? p.mode : "unavailable",
    configured: Boolean(p.configured),
    warning: p.warning || (p.configured ? null : p.problem || "Payments are unavailable."),
  };
}

let params = null;
function razorpaySecretParams() {
  if (trim(deployEnv("BILLING_PROVIDER")).toLowerCase() !== "razorpay") return null;
  if (!params) {
    const { defineSecret } = require("firebase-functions/params");
    params = { key: defineSecret(KEY_SECRET), webhook: defineSecret(WEBHOOK_SECRET) };
  }
  return params;
}

/**
 * Function options that bind the Razorpay secrets, or {} when Razorpay is not selected for this deploy.
 * `webhook: true` adds the webhook secret (razorpayWebhook only).
 */
function billingSecretOptions({ webhook = false } = {}) {
  const p = razorpaySecretParams();
  if (!p) return {};
  return { secrets: webhook ? [p.key, p.webhook] : [p.key] };
}

module.exports = { resolveProvider, getPaymentProvider, providerInfo, isProduction, billingSecretOptions, KEY_SECRET, WEBHOOK_SECRET };
