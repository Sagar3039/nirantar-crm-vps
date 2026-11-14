/**
 * Prices shown on the public landing page, in whole dollars. The billing source of truth is PLANS in
 * functions/src/billing/core.js (cents; yearly = 10 months' price). tests/landing-pricing.test.js fails if these
 * ever stop matching it, so the page cannot advertise a price that checkout will not charge.
 */
export const LANDING_PRICES = {
  starter: { monthly: 97, annual: 81 },
  unlimited: { monthly: 297, annual: 248 },
  agency_pro: { monthly: 497, annual: 414 },
};
