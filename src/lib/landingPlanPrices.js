/**
 * Prices shown on the public pages, in whole dollars a month for each way of paying. The billing source of truth is
 * PLANS in functions/src/billing/core.js (cents, whole cycle). tests/landing-pricing.test.js fails if these ever stop
 * matching it, so the page cannot advertise a price that checkout will not charge.
 */
export const LANDING_PRICES = {
  solo: { monthly: 69, quarterly: 59, annual: 49 },
  team: { monthly: 119, quarterly: 109, annual: 99 },
  agency: { monthly: 239, quarterly: 219, annual: 199 },
  enterprise: { monthly: 499, quarterly: 449, annual: 399 },
};
