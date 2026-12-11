/**
 * Plan prices for each billing period, as the plan cards show them.
 *
 * A catalogue plan carries the total billed per period in minor units: price_monthly,
 * price_quarterly (3 months) and price_yearly (12 months). A longer period costs less per
 * month, so the cards lead with the per-month price and show the total billed under it.
 */

/** Billing periods in the order the toggle shows them. */
export const PLAN_INTERVALS = ["monthly", "quarterly", "yearly"];

const MONTHS = { monthly: 1, quarterly: 3, yearly: 12 };

/** Months one billing period covers (1, 3 or 12). */
export const intervalMonths = (interval) => MONTHS[interval] || 1;

/** The periods the catalogue offers, falling back to monthly and yearly for an older server. */
export const catalogIntervals = (catalog) => {
  const offered = Array.isArray(catalog?.intervals) ? catalog.intervals.filter((i) => MONTHS[i]) : [];
  return offered.length ? PLAN_INTERVALS.filter((i) => offered.includes(i)) : ["monthly", "yearly"];
};

/** Total billed for one period (minor units). */
export const planTotal = (plan, interval) => {
  if (interval === "yearly") return plan.price_yearly;
  if (interval === "quarterly") return plan.price_quarterly ?? plan.price_monthly * 3;
  return plan.price_monthly;
};

/** What the period works out to per month (minor units, rounded to the nearest unit). */
export const planPerMonth = (plan, interval) => Math.round(planTotal(plan, interval) / intervalMonths(interval));

/** How much one period saves against paying monthly for the same months (minor units, never negative). */
export const planSaving = (plan, interval) => Math.max(plan.price_monthly * intervalMonths(interval) - planTotal(plan, interval), 0);

/** The biggest whole-percent saving any plan gets on this period against monthly ("Save up to 29%"). */
export const bestSavingPercent = (plans, interval) => {
  let best = 0;
  for (const plan of plans || []) {
    const full = plan.price_monthly * intervalMonths(interval);
    if (full > 0) best = Math.max(best, Math.floor((planSaving(plan, interval) * 100) / full));
  }
  return best;
};
