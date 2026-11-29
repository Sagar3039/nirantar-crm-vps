/* VPS replacement for functions/src/billing/testMode.js (same rule): test-mode payments start no workflow in production.
 * "Production" here = NODE_ENV=production (the api / worker containers); tests and local runs keep workflows firing. */
const isTestPayment = (doc) => Boolean(doc) && (doc.mode === "test" || doc.livemode === false || doc.paid_test_mode === true);
function testAutomationsMuted(env = process.env) {
  return env.NODE_ENV === "production" && env.WORKFLOWS_TEST_PAYMENTS !== "on";
}
module.exports = { isTestPayment, testAutomationsMuted };
