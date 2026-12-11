// Run with: node --test tests/gst-model.test.js
/**
 * GST in the browser (src/lib/gstModel.js): the GSTIN check the forms run before saving, which tax applies, and the
 * live totals preview, which must match the server's arithmetic (functions/src/billing/gst.js) to the paisa.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  STATES, STATE_OPTIONS, GST_RATES, gstinCheckChar, gstinProblem, gstinState, stateLabel, taxKind, allocate, previewGst,
  financialYearShort, previousMonth,
} from '../src/lib/gstModel.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = createRequire(import.meta.url)('../functions/src/billing/gst.js');

describe('GSTIN check', () => {
  it('accepts valid GSTINs and explains what is wrong with the others', () => {
    assert.equal(gstinProblem(''), '');
    assert.equal(gstinProblem('27aapfu0939f1zv'), '');
    assert.equal(gstinCheckChar('27AAPFU0939F1Z'), 'V');
    assert.match(gstinProblem('27AAPFU0939F1ZX'), /typo/);
    assert.match(gstinProblem('27AAPFU0939F'), /15 characters/);
    assert.match(gstinProblem('99AAPFU0939F1ZV'), /state code/);
    assert.equal(gstinState('29AAGCB7383J1Z4'), '29');
    assert.equal(gstinState('29AAGCB7383J1Z5'), '');
    assert.equal(stateLabel('27'), '27-Maharashtra');
  });
  it('agrees with the server on every state and rate list', () => {
    assert.deepEqual(STATES, server.STATES);
    assert.deepEqual([...GST_RATES], [...server.GST_RATES]);
    assert.equal(STATE_OPTIONS.length, Object.keys(STATES).length);
    for (const g of ['27AAPFU0939F1ZV', '29AAGCB7383J1Z4', '24AAACC1206D1ZM']) assert.equal(gstinCheckChar(g.slice(0, 14)), server.gstinCheckChar(g.slice(0, 14)));
  });
});

describe('which tax applies', () => {
  const seller = { registration: 'regular', state_code: '27' };
  it('same state, other state, export, composition', () => {
    assert.equal(taxKind(seller, { state_code: '27' }), 'cgst_sgst');
    assert.equal(taxKind(seller, { gstin: '29AAGCB7383J1Z4', state_code: '27' }), 'igst', 'the GSTIN decides');
    assert.equal(taxKind(seller, {}), 'cgst_sgst', 'unknown address: the supplier\'s state');
    assert.equal(taxKind(seller, { country: 'US' }), 'zero_rated');
    assert.equal(taxKind({ ...seller, export_with_igst: true }, { country: 'US' }), 'igst');
    assert.equal(taxKind({ ...seller, registration: 'composition' }, { state_code: '29' }), 'none');
  });
});

describe('totals preview matches the server', () => {
  it('per-line rounding, discount spread, CGST = SGST', () => {
    const items = [{ qty: 1, unit_cents: 3333, gst_rate: 18 }, { qty: 3, unit_cents: 1005, gst_rate: 5 }, { qty: 1, unit_cents: 1000, gst_rate: 0 }];
    for (const kind of ['cgst_sgst', 'igst', 'zero_rated', 'none']) {
      for (const discount of [0, 1000, 7348]) {
        const p = previewGst(items, { kind, discount });
        const s = server.computeLines(items.map((i, k) => ({ name: `i${k}`, qty: i.qty, unit_minor: i.unit_cents, gst_rate: i.gst_rate })), { tax: kind }, { discountMinor: discount }).totals;
        assert.deepEqual([p.taxable, p.cgst, p.sgst, p.igst, p.total], [s.taxable_minor, s.cgst_minor, s.sgst_minor, s.igst_minor, s.total_minor], `${kind} ${discount}`);
      }
    }
    assert.deepEqual(allocate(100, [1, 1, 1]), server.allocate(100, [1, 1, 1]));
  });
  it('financial year and the default GSTR-1 period', () => {
    assert.equal(financialYearShort('2027-03-31'), '26-27');
    assert.equal(financialYearShort('2027-04-01'), '27-28');
    assert.deepEqual(previousMonth('2026-11-21'), { from: '2026-10-01', to: '2026-10-31' });
    assert.deepEqual(previousMonth('2027-01-05'), { from: '2026-12-01', to: '2026-12-31' });
  });
});

describe('wiring', () => {
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  it('the Payments page offers GST and credit notes through real callable actions, and no GSTR-1 button (the server has none)', () => {
    // the page, its shared parts and the invoice editor
    const src = ['src/pages/account/AccountPayments.jsx', 'src/components/payments/shared.jsx', 'src/components/payments/InvoiceItems.jsx'].map(read).join('\n');
    for (const s of ['"credit_note"', 'type: "credit_note"', 'customer_gstin', 'hsn_sac', 'gst_rate']) assert.ok(src.includes(s), s);
    assert.ok(!src.includes('"gstr1"'));
    assert.ok(!/fmtUsd\(/.test(src), 'amounts are shown in the document currency');
  });
  it('billing screens download server PDFs and the platform settings save the tax profile', () => {
    const panels = read('src/components/billing/panels.jsx');
    for (const s of ['"invoice_pdf"', '"credit_note_pdf"', '"credit_notes"', '"gstr1_export"', 'gst_seller']) assert.ok(panels.includes(s), s);
    const platform = read('src/components/billing/PlatformTaxProfile.jsx');
    for (const s of ['"tax_profile"', '"tax_profile_save"', '"gstr1_export"']) assert.ok(platform.includes(s), s);
    assert.ok(read('src/pages/platform/PlatformSettings.jsx').includes('PlatformTaxProfile'));
    assert.ok(read('src/components/payments/PublicDocument.jsx').includes('gst'));
  });
});
