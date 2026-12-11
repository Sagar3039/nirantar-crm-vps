/** The landing page must advertise exactly what billing charges. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { LANDING_PRICES, LANDING_SUB_ACCOUNTS } from '../src/lib/landingPlanPrices.js';

const require = createRequire(import.meta.url);
const { sellablePlans } = require('../functions/src/billing/core.js');
const PLANS = sellablePlans();

describe('landing page prices vs billing plans', () => {
  it('has a landing price for every plan on sale and no extras', () => {
    assert.deepEqual(Object.keys(LANDING_PRICES).sort(), PLANS.map((p) => p.id).sort());
    assert.deepEqual(Object.keys(LANDING_SUB_ACCOUNTS).sort(), PLANS.map((p) => p.id).sort());
  });
  for (const plan of PLANS) {
    it(`${plan.name}: per-month price for each billing period matches billing`, () => {
      const shown = LANDING_PRICES[plan.id];
      assert.equal(shown.monthly, plan.price_monthly / 100);
      assert.equal(shown.quarterly, plan.price_quarterly / 3 / 100);
      assert.equal(shown.yearly, plan.price_yearly / 12 / 100);
      assert.ok(shown.yearly < shown.quarterly && shown.quarterly < shown.monthly, 'a longer period costs less per month');
      assert.equal(LANDING_SUB_ACCOUNTS[plan.id], plan.limits.sub_accounts);
    });
  }
});
