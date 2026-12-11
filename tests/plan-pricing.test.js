import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { bestSavingPercent, catalogIntervals, intervalMonths, planPerMonth, planSaving, planTotal } from "../src/lib/planPricing.js";

const core = createRequire(import.meta.url)("../functions/src/billing/core.js");
const byId = Object.fromEntries(core.PLANS.map((p) => [p.id, p]));

test("each package costs less per month the longer the period", () => {
  const expected = { package_1: [69, 59, 49], package_2: [119, 109, 99], package_3: [239, 219, 199], package_4: [499, 449, 399] };
  for (const [id, [monthly, quarterly, yearly]] of Object.entries(expected)) {
    const plan = byId[id];
    assert.equal(planPerMonth(plan, "monthly"), monthly * 100, id);
    assert.equal(planPerMonth(plan, "quarterly"), quarterly * 100, id);
    assert.equal(planPerMonth(plan, "yearly"), yearly * 100, id);
    assert.equal(planTotal(plan, "quarterly"), quarterly * 300, id);
    assert.equal(planTotal(plan, "yearly"), yearly * 1200, id);
  }
});

test("savings against monthly", () => {
  assert.equal(planSaving(byId.package_1, "yearly"), (69 - 49) * 1200);
  assert.equal(planSaving(byId.package_1, "quarterly"), (69 - 59) * 300);
  assert.equal(planSaving(byId.package_1, "monthly"), 0);
  const sellable = core.sellablePlans();
  assert.equal(bestSavingPercent(sellable, "yearly"), 28); // Package 1: 20 of 69 a month
  assert.equal(bestSavingPercent(sellable, "quarterly"), 14);
  assert.equal(bestSavingPercent(sellable, "monthly"), 0);
});

test("periods offered by the catalogue", () => {
  assert.deepEqual(catalogIntervals({ intervals: core.INTERVALS }), ["monthly", "quarterly", "yearly"]);
  assert.deepEqual(catalogIntervals({}), ["monthly", "yearly"]);
  assert.equal(intervalMonths("quarterly"), 3);
  assert.equal(intervalMonths("weekly"), 1);
});

test("a plan without a quarterly price bills three months", () => {
  assert.equal(planTotal({ price_monthly: 1000, price_yearly: 10000 }, "quarterly"), 3000);
});
