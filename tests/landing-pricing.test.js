/** The landing page must advertise exactly what billing charges. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { LANDING_PRICES } from '../src/lib/landingPlanPrices.js';

const require = createRequire(import.meta.url);
const { PLANS_ON_SALE: PLANS } = require('../functions/src/billing/core.js');

describe('landing page prices vs billing plans', () => {
  it('has a landing price for every billing plan and no extras', () => {
    assert.deepEqual(Object.keys(LANDING_PRICES).sort(), PLANS.map((p) => p.id).sort());
  });
  for (const plan of PLANS) {
    it(`${plan.name}: monthly and per-month annual price match billing`, () => {
      const shown = LANDING_PRICES[plan.id];
      assert.equal(shown.monthly, plan.price_monthly / 100);
      assert.equal(shown.quarterly, plan.price_quarterly / 3 / 100);
      assert.equal(shown.annual, Math.round(plan.price_yearly / 12 / 100));
    });
  }
});
