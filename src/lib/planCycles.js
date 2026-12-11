/**
 * Billing cycles of the agency plans (core.js INTERVAL_MONTHS): a plan's price is the whole amount of one cycle, and
 * the screens show what that comes to a month.
 */
export const CYCLE_MONTHS = { monthly: 1, quarterly: 3, yearly: 12 };
export const CYCLES = Object.keys(CYCLE_MONTHS);
export const cycleMonths = (interval) => CYCLE_MONTHS[interval] || 1;
/** Whole amount of one cycle (minor units); null when the plan is not sold for it. */
export const cyclePrice = (plan, interval) => plan?.[`price_${interval}`] ?? null;
/** What one month costs (minor units); null when the plan is not sold for the cycle. */
export const monthlyPrice = (plan, interval) => {
  const p = cyclePrice(plan, interval);
  return p === null ? null : Math.round(p / cycleMonths(interval));
};
/** The most a cycle saves against paying monthly, in whole percent, over all plans. */
export const bestSaving = (plans, interval) => Math.max(0, ...(plans || []).map((p) => {
  const m = monthlyPrice(p, interval);
  return m === null || !p.price_monthly ? 0 : Math.round((1 - m / p.price_monthly) * 100);
}));
/**
 * The free-trial offer running now, or null. The same offer as functions/src/billing/core.js TRIAL_OFFER (the server
 * is what grants it); here so the sign-up page can say it before anyone is signed in. tests/landing-pricing.test.js
 * keeps the two the same.
 */
export const TRIAL_OFFER = { plan_id: "solo", trial_days: 60, ends_at: "2027-01-01T08:00:00.000Z" };
export const runningOffer = (now = Date.now()) => (now < Date.parse(TRIAL_OFFER.ends_at) ? TRIAL_OFFER : null);
/** localStorage: the plan picked on the website (/signup?plan=solo), preselected when the trial starts. */
export const SIGNUP_PLAN_KEY = "signup_plan";
