/** The landing page must advertise exactly what billing charges. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { LANDING_PRICES } from '../src/lib/landingPlanPrices.js';
import { TRIAL_OFFER } from '../src/lib/planCycles.js';
import { offerTimeLeft } from '../src/pages/landing/pricing.js';

const require = createRequire(import.meta.url);
const { PLANS_ON_SALE: PLANS } = require('../functions/src/billing/core.js');

describe('landing page prices vs billing plans', () => {
  it('the sign-up page names the offer billing grants', () => {
    const { plan_id, trial_days, ends_at } = require('../functions/src/billing/core.js').TRIAL_OFFER;
    assert.deepEqual(TRIAL_OFFER, { plan_id, trial_days, ends_at });
  });
  it('counts the days left on the visitor\'s calendar, to December 31', () => {
    const at = (m, d, h = 12) => offerTimeLeft(TRIAL_OFFER.ends_at, new Date(2026, m - 1, d, h).getTime());
    assert.equal(at(12, 11), '20 days left');
    assert.equal(at(12, 30), '1 day left');
    assert.equal(at(12, 31), 'Last day');
    assert.equal(offerTimeLeft(TRIAL_OFFER.ends_at, Date.parse(TRIAL_OFFER.ends_at)), null);
  });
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
