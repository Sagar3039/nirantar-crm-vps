/**
 * Test-mode payments of the sub-account Payments module (B14). Two kinds of money are not real:
 *   mode "test"       the mock provider (Stripe's published test cards only), billing/payments.js "Test mode"
 *   livemode false    a Stripe payment on a connected account that runs on Stripe test keys
 * Invoices paid by one carry `paid_test_mode: true`.
 *
 * They are left out of revenue (Payments stats, sales reports) everywhere, and in production they do not start
 * workflows: a business trying out its payment page must not enrol the "customer" in real follow-ups. Memberships
 * already work this way (an offer grants on a test payment only when it opts in, growth/memberships.js). In the
 * emulator and in unit tests workflows still fire for them, so a workflow can be tried end to end.
 *
 * Light on purpose (no Firebase requires): automation/engine.js and the browser-side report code mirror it.
 */
const isTestPayment = (doc) => Boolean(doc) && (doc.mode === "test" || doc.livemode === false || doc.paid_test_mode === true);

/** True in production (a real, non-demo project outside the emulator): test-mode payments do not start workflows. */
function testAutomationsMuted(env = process.env) {
  return require("./providers/registry").isProduction(env);
}

module.exports = { isTestPayment, testAutomationsMuted };
