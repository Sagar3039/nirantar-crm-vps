import { test } from 'node:test';
import assert from 'node:assert/strict';
import { documentTotals, docForEdit, saveInput, docProblems, blankDoc, canEditDoc, moveItem, templateOf, withTemplate, totalsFromView, toQty } from '../src/lib/invoiceDoc.js';
import { computeTotals, gstTotals } from '../server/src/payments/model.js';

// a fixed generator: the same documents on every run
let seed = 20261210;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
const pick = (list) => list[rnd(list.length)];
const COUPONS = [null, { type: 'percent', value: 10 }, { type: 'percent', value: 33.33 }, { type: 'percent', value: 100 }, { type: 'amount', value: 1 }, { type: 'amount', value: 12345 }, { type: 'amount', value: 99999999 }];
const RATES = [{ id: 'r1', name: 'VAT', percent: 8.25 }, { id: 'r2', name: 'GST', percent: 18 }, { id: 'r3', name: 'Odd', percent: 0.005 }];
const price = () => `${rnd(5000)}.${String(rnd(100)).padStart(2, '0')}`;
const form = (gst) => ({
  customer_gstin: '', customer_state_code: pick(['', '27', '29']), customer_abroad: rnd(6) === 0, customer_country: 'US',
  items: Array.from({ length: 1 + rnd(6) }, (_, k) => ({ name: `Item ${k}`, qty: String(1 + rnd(9)), price: price(), ...(gst ? { hsn_sac: '998314', gst_rate: pick([0, 5, 12, 18, 28, 40]) } : {}) })),
  discount_percent: pick([0, 0, 5, 7.5, 12.345, 33, 100]), tax_rate_id: pick([null, 'r1', 'r2', 'r3']), tax_percent: pick([0, 0, 6.5]),
});

test('plain totals: the page and the server agree on every document (discount, coupon, tax rate, rounding)', () => {
  for (let n = 0; n < 3000; n++) {
    const e = form(false);
    const coupon = pick(COUPONS);
    const input = saveInput('invoice', e, { currency: 'usd' });
    const percent = e.tax_rate_id ? RATES.find((r) => r.id === e.tax_rate_id).percent : input.tax_percent || 0;
    const s = computeTotals(input.items, { discountPercent: input.discount_percent, coupon, taxPercent: percent });
    const c = documentTotals(e, { taxRates: RATES, currency: 'usd', coupon });
    assert.deepEqual([c.sub, c.disc, c.coupon, c.tax, c.total], [s.subtotal_cents, s.discount_cents, s.coupon_discount_cents, s.tax_cents, s.total_cents], JSON.stringify({ e, coupon }));
  }
});

test('GST totals: the page and the server agree (CGST + SGST, IGST, export, composition; discount and coupon spread per line)', () => {
  const sellers = [
    { registration: 'regular', state_code: '27', default_gst_rate: 18, default_sac: '998314' }, { registration: 'regular', state_code: '27', export_with_igst: true },
    { registration: 'composition', state_code: '27' }, { registration: 'unregistered', state_code: '29' },
  ];
  for (let n = 0; n < 3000; n++) {
    const seller = { enabled: true, ...pick(sellers) };
    const e = form(true);
    const coupon = pick(COUPONS);
    const input = saveInput('invoice', e, { currency: 'inr', gst: seller });
    const buyer = { gstin: input.customer_gstin, state_code: input.customer_state_code, country: input.customer_country };
    const s = gstTotals(input.items, { seller, buyer, discountPercent: input.discount_percent, coupon });
    const c = documentTotals(e, { currency: 'inr', gst: seller, coupon });
    const t = s.gst.totals;
    assert.deepEqual([c.sub, c.disc, c.cgst, c.sgst, c.igst, c.tax, c.total, c.kind], [s.subtotal_cents, s.discount_cents, t.cgst_minor, t.sgst_minor, t.igst_minor, s.tax_cents, s.total_cents, s.gst.supply.tax], JSON.stringify({ seller, e, coupon }));
  }
});

test('known totals: 3 x 10.00 less 10% less a 2.00 coupon, 18% tax; half a paisa rounds up', () => {
  const e = { items: [{ name: 'a', qty: 3, price: '10' }], discount_percent: 10, tax_rate_id: 'r2' };
  assert.deepEqual(documentTotals(e, { taxRates: RATES, coupon: { type: 'amount', value: 200 } }), { sub: 3000, disc: 500, coupon: 200, tax: 450, total: 2950, rate: RATES[1] });
  const g = documentTotals({ items: [{ name: 'a', qty: 1, price: '0.50', gst_rate: 5 }], customer_state_code: '29' }, { currency: 'inr', gst: { registration: 'regular', state_code: '27' } });
  assert.deepEqual([g.igst, g.total], [3, 53]); // 2.5 paise
});

test('a stored document goes through the form and back without losing anything', () => {
  const stored = {
    id: 'x', status: 'draft', number: 'INV-1', customer_name: 'Asha', customer_email: 'a@example.test', customer_phone: '+911234567890', contact_id: 'c1', customer_address: '1 Road', title: 'Work',
    items: [{ name: 'A', description: 'Long words', qty: 2, unit_cents: 12345, product_id: 'p1', hsn_sac: '998314', gst_rate: 12 }, { name: 'B', qty: 1, unit_cents: 5, product_id: null, hsn_sac: '', gst_rate: 0 }],
    discount_percent: 7.5, tax_rate_id: null, tax_percent: 6.5, coupon_code: 'TEN', notes: 'n', terms: 't', issue_date: '2026-12-01', due_date: '2026-12-20', currency: 'inr',
  };
  const back = saveInput('invoice', docForEdit(stored), { currency: 'inr' });
  for (const k of ['customer_name', 'customer_email', 'customer_phone', 'contact_id', 'customer_address', 'title', 'discount_percent', 'tax_rate_id', 'tax_percent', 'coupon_code', 'notes', 'terms', 'issue_date', 'due_date']) assert.deepEqual(back[k], stored[k], k);
  assert.deepEqual(back.items, stored.items.map(({ hsn_sac, gst_rate, ...i }) => i));
  const gst = { enabled: true, registration: 'regular', state_code: '27' };
  const g = saveInput('invoice', docForEdit({ ...stored, gst: {}, customer_gstin: '', customer_state_code: '29', customer_country: 'IN' }), { currency: 'inr', gst });
  assert.deepEqual(g.items, stored.items);
  assert.deepEqual([g.customer_state_code, g.customer_country, g.tax_percent], ['29', 'IN', undefined]);
  const rec = { interval: 'month', interval_count: 2, start_date: '2027-01-01', end_date: null, due_in_days: 5, channels: { email: false, sms: true } };
  const r = saveInput('invoice', docForEdit({ ...stored, status: 'recurring', recurring: rec })).recurring;
  assert.deepEqual({ ...r, end_date: r.end_date || null }, { ...rec, enabled: true });
  const est = saveInput('estimate', docForEdit({ ...stored, expires_on: '2027-01-31' }));
  assert.equal(est.expires_on, '2027-01-31');
  assert.equal('due_date' in est, false);
});

test('what cannot be priced or saved is named; quantities are whole numbers', () => {
  const e = { ...blankDoc('invoice', { payment_terms_days: 10 }, { today: '2026-12-10', title: 'Invoice' }), items: [{ name: '', qty: '1.5', price: 'abc' }, { name: 'B', qty: '0', price: '-1' }], discount_percent: 101 };
  assert.equal(e.due_date, '2026-12-20');
  assert.deepEqual(docProblems(e), [{ code: 'qty', n: 1 }, { code: 'price', n: 1 }, { code: 'qty', n: 2 }, { code: 'price', n: 2 }, { code: 'discount' }]);
  assert.deepEqual(docProblems({ ...e, discount_percent: 0, items: [{ name: '', qty: 1, price: '1', hsn_sac: '12' }] }, { gst: {}, save: true }).map((p) => p.code), ['customer', 'name', 'hsn']);
  assert.equal(toQty(''), 1);
});

test('what can be edited: as the server allows', () => {
  assert.equal(canEditDoc('invoice', {}), true);
  assert.equal(canEditDoc('invoice', { id: '1', status: 'sent', number: 'INV-1' }), true);
  assert.equal(canEditDoc('invoice', { id: '1', status: 'sent', number: 'INV/26-27/1', gst: {} }), false);
  assert.equal(canEditDoc('invoice', { id: '1', status: 'recurring', number: 'RECURRING' }), true);
  for (const s of ['paid', 'partially_paid', 'void', 'refunded']) assert.equal(canEditDoc('invoice', { id: '1', status: s }), false);
  assert.equal(canEditDoc('estimate', { id: '1', status: 'accepted' }), false);
});

test('rows move; templates keep the document and leave the customer; a removed tax rate is left out', () => {
  assert.deepEqual(moveItem([1, 2, 3], 0, 2), [2, 3, 1]);
  assert.deepEqual(moveItem([1, 2], 0, -1), [1, 2]);
  const e = { ...blankDoc('invoice', {}, { today: '2026-12-10', title: 'Retainer' }), customer_name: 'Asha', items: [{ name: 'Care', description: 'Monthly', qty: 2, price: '15.50' }], tax_rate_id: 'r1', discount_percent: 5, notes: 'n', terms: 't' };
  const tpl = templateOf('invoice', ' Care plan ', e, { currency: 'usd' });
  assert.equal(tpl.name, 'Care plan');
  assert.equal(JSON.stringify(tpl).includes('Asha'), false);
  const next = withTemplate({ ...blankDoc('invoice', {}, { today: '2026-12-11' }), customer_name: 'Ravi' }, tpl, { taxRates: RATES });
  assert.deepEqual([next.customer_name, next.title, next.items[0].description, next.items[0].price, next.tax_rate_id, next.terms], ['Ravi', 'Retainer', 'Monthly', '15.5', 'r1', 't']);
  assert.equal(withTemplate(e, tpl, { taxRates: [] }).tax_rate_id, null);
});

test("the server's preview gives the same totals shape", () => {
  assert.deepEqual(totalsFromView({ subtotal_cents: 100, discount_cents: 10, tax_cents: 9, total_cents: 99, coupon: { discount_cents: 4 } }), { sub: 100, disc: 10, coupon: 4, tax: 9, total: 99 });
});
