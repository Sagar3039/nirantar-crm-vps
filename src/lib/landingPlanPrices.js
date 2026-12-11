/**
 * Prices shown on the public landing pages, in whole dollars per month for each billing period (paying monthly,
 * every 3 months or once a year). The billing source of truth is PLANS in functions/src/billing/core.js (cents,
 * the total billed per period). tests/landing-pricing.test.js fails if these ever stop matching it, so the pages
 * cannot advertise a price that checkout will not charge.
 */
export const LANDING_PRICES = {
  package_1: { monthly: 69, quarterly: 59, yearly: 49 },
  package_2: { monthly: 119, quarterly: 109, yearly: 99 },
  package_3: { monthly: 239, quarterly: 219, yearly: 199 },
  package_4: { monthly: 499, quarterly: 449, yearly: 399 },
};

/** Client sub-accounts each package includes (-1 = no limit), for the /compare calculator. Checked against core.js too. */
export const LANDING_SUB_ACCOUNTS = { package_1: 2, package_2: 5, package_3: 20, package_4: -1 };
