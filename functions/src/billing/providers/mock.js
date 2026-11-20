/**
 * Mock provider (tests, local development, and today's production until BILLING_PROVIDER is set): the old
 * billing/provider.js mock behind the PaymentProvider interface. Outcomes come from Stripe's published test cards.
 * `testCardsOnly` (set by the registry for an explicit BILLING_PROVIDER=mock in production) refuses any card number
 * that is not a published test card, so real card numbers never reach the server.
 */
const { mock } = require("../provider");
const { fromLegacy } = require("./legacy");

function createMockProvider({ testCardsOnly = false } = {}) {
  return fromLegacy(mock, { name: "mock", live: false, mode: "mock", capabilities: { testCardsOnly } });
}

module.exports = { createMockProvider };
