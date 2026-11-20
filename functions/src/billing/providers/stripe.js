/**
 * Stripe (legacy) behind the PaymentProvider interface: billing/stripeProvider.js (PaymentIntents off-session,
 * cards added with Stripe Elements). Kept working; nothing new is built on it. Razorpay is the live rail.
 */
const { fromLegacy } = require("./legacy");

function createStripeAdapter(legacy = require("../stripeProvider").createStripeProvider()) {
  const key = String(process.env.STRIPE_SECRET_KEY || "");
  return fromLegacy(legacy, { name: "stripe", live: key.startsWith("sk_live_"), mode: key.startsWith("sk_live_") ? "live" : "test" });
}

module.exports = { createStripeAdapter };
