/**
 * The /compare calculator: the totals written in the page (what crawlers and the first paint show) must be what
 * calculator.js computes for the page's own default inputs, and the plan it picks must exist at that price.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { calcTotals, planFor, usd } from '../src/pages/landing/calculator.js';
import { LANDING_PRICES } from '../src/lib/landingPlanPrices.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const html = fs.readFileSync(path.join(__dirname, '../src/pages/landing/pages/compare.html'), 'utf8');

const rows = [...html.matchAll(/<li data-calc-tool([^>]*)>([\s\S]*?)<\/li>/g)].map((m) => ({
  on: /<input type="checkbox" checked/.test(m[2]),
  cost: Number(m[2].match(/type="number"[^>]*value="(\d+)"/)[1]),
}));
const clients = Number(html.match(/data-calc-clients/) && html.match(/name="clients"[^>]*value="(\d+)"/)[1]);
const out = (name) => html.match(new RegExp(`data-calc-out="${name}">([^<]+)<`))[1];

describe('compare calculator', () => {
  it('the page has tools to add up', () => {
    assert.ok(rows.length >= 8, `${rows.length} tools`);
    for (const r of rows) assert.ok(Number.isFinite(r.cost) && r.cost >= 0);
  });

  it('the prerendered totals match the calculator for the default inputs', () => {
    const t = calcTotals(clients, rows);
    assert.equal(out('clients'), String(t.clients));
    assert.equal(out('separate'), usd(t.separate));
    assert.equal(out('plan-name'), t.plan.name);
    assert.equal(out('plan'), usd(t.plan.price));
    assert.equal(out('saving'), usd(t.saving));
    assert.equal(out('yearly'), usd(t.yearly));
  });

  it('picks the cheapest package with enough client sub-accounts', () => {
    assert.deepEqual(planFor(2), { name: 'Package 1', price: LANDING_PRICES.package_1.monthly });
    assert.deepEqual(planFor(3), { name: 'Package 2', price: LANDING_PRICES.package_2.monthly });
    assert.deepEqual(planFor(5), { name: 'Package 2', price: LANDING_PRICES.package_2.monthly });
    assert.deepEqual(planFor(6), { name: 'Package 3', price: LANDING_PRICES.package_3.monthly });
    assert.deepEqual(planFor(21), { name: 'Package 4', price: LANDING_PRICES.package_4.monthly });
    assert.equal(calcTotals(1000, []).plan.name, 'Package 4');
  });

  it('never shows a negative saving and clamps silly inputs', () => {
    assert.equal(calcTotals(1, [{ on: true, cost: 5 }]).saving, 0);
    assert.equal(calcTotals(-4, [{ on: true, cost: 'abc' }]).clients, 1);
    assert.equal(calcTotals(99999, []).clients, 1000);
  });
});
