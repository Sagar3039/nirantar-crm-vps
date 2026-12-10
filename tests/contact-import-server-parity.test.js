/**
 * Contact imports moved to the server (functions/src/contacts/importJob.js). Its copy of the import rules
 * (functions/src/contacts/importModel.js) must decide exactly as the browser rules did (src/utils/csvHelper.js,
 * src/lib/importDuplicates.js): the same plan for the same rows, the same update of an existing contact, the same forms
 * an email / phone is looked up in. This runs both on the same inputs.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { planContactImport, buildImportUpdate, importRowFields, importEmailKey, importPhoneKey } from '../src/utils/csvHelper.js';
import { storedEmailForms, storedFormats, storedPhoneForms } from '../src/lib/importDuplicates.js';

import * as V from '../server/src/lib/importModel.js';
import { phoneChangePatch } from '../server/src/lib/contactMatch.js';

const require = createRequire(import.meta.url);
// The forms an email / phone is looked up in (Firestore lookups) are only in the Cloud Functions copy; the plan and
// the update are compared with the VPS API's copy (server/src/lib/importModel.js), which runs contact imports now.
const S = require('../functions/src/contacts/importModel.js');

const EXISTING = [
  { id: 'a1', email: 'Asha.Rao@Gmail.com', phone: '+91 98765-43210', status: 'customer', tags: ['VIP'], custom_fields: { f1: 'x' } },
  { id: 'a2', email: 'raj@x.com', phone: '(555) 123-4567', source: '', import_lists: ['import_old'] },
  { id: 'a3', first_name: 'NoKeys' },
  { id: 'imp00000000000000001', first_name: 'Only a name' },
];
const ROWS = [
  { first_name: 'Asha', email: 'asha.rao@gmail.com', status: 'lead', tags: ['vip', 'New'], 'custom_fields.f1': 'y', custom_fields: { 'f.2': 'z' } },
  { first_name: 'Raj', phone: '5551234567', source: 'Expo', import_lists: ['import_expo'], _clear: ['company', 'custom_fields.f9'] },
  { first_name: 'Dup', email: 'NEW@x.com' },
  { first_name: 'Dup2', email: 'new@x.com', city: 'Pune' },
  { first_name: 'ById', _contact_id: 'a3', email: 'other@x.com' },
  { first_name: 'Only a name', _import_id: 'imp00000000000000001' },
  { first_name: 'Fresh', phone: '+1 202 555 0101', last_activity_at: '2026-01-01', last_activity_type: 'call', updated_by: 'x', _row: 9, _warnings: ['w'] },
];
const MODES = ['create', 'create_update', 'update', 'create_all', undefined];
// The VPS planner also names the contact a duplicate row matched (the HubSpot import links records with it).
const sameAsBrowser = (plan) => plan.map((p) => (p.action === 'skip' && p.reason === 'duplicate' ? { ...p, target: null } : p));
const shape = (plan, rows) => plan.map((p) => ({ action: p.action, row: rows.indexOf(p.row), reason: p.reason || null, by: p.by || null, target: p.target ? (p.target.id || `row${rows.indexOf(p.target.row)}`) : null }));

describe('server import rules = browser import rules', () => {
  for (const mode of MODES) {
    for (const allow of [false, true]) {
      it(`plan: mode ${mode ?? '(none)'}, duplicates ${allow ? 'allowed' : 'skipped'}`, () => {
        const opts = { mode, deduplicationSettings: { allow_duplicates: allow } };
        assert.deepEqual(shape(sameAsBrowser(V.planContactImport(ROWS, EXISTING, opts)), ROWS), shape(planContactImport(ROWS, EXISTING, opts), ROWS));
        assert.deepEqual(shape(S.planContactImport(ROWS, EXISTING, opts), ROWS), shape(planContactImport(ROWS, EXISTING, opts), ROWS), 'the Cloud Functions copy too');
      });
    }
  }
  it('the update of an existing contact', () => {
    for (const row of ROWS) for (const c of EXISTING) assert.deepEqual(V.buildImportUpdate(row, c), buildImportUpdate(row, c), JSON.stringify([row, c]));
    for (const [c, phone] of [[EXISTING[0], '+91 90000 11111'], [EXISTING[0], '9876543210'], [EXISTING[2], '9876500000']]) {
      assert.deepEqual(S.phoneChangePatch(c, phone), phoneChangePatch(c, phone), 'the phone rule: the same in both server copies');
    }
  });
  it('the contact data of a row', () => {
    for (const row of ROWS) assert.deepEqual(V.importRowFields(row), importRowFields(row));
  });
  it('the duplicate rule: email first (update), phone only (left unchanged, every mode), neither (create)', () => {
    const existing = [{ id: 'e1', email: 'same@x.com', phone: '+91 98765 00001' }, { id: 'p1', email: 'other@x.com', phone: '+91 98765 00002' }, { id: 'n1', phone: '98765 00003' }];
    const rows = [
      { first_name: 'A', email: 'SAME@x.com ', phone: '+91 98765 99999' }, // email match, new phone
      { first_name: 'B', email: 'new@x.com', phone: '098765 00002' },      // phone match only
      { first_name: 'C', email: 'c@x.com', phone: '9876500003' },          // phone match; existing has no email
      { first_name: 'D', email: 'd@x.com', phone: '+91 11111 22222' },      // neither
    ];
    for (const plan of [V.planContactImport(rows, existing, { mode: 'create_update' }), S.planContactImport(rows, existing, { mode: 'create_update' }), planContactImport(rows, existing, { mode: 'create_update' })]) {
      assert.deepEqual(shape(plan, rows), [
        { action: 'update', row: 0, reason: null, by: 'email', target: 'e1' },
        { action: 'skip', row: 1, reason: 'phone_match', by: null, target: 'p1' },
        { action: 'skip', row: 2, reason: 'phone_match', by: null, target: 'n1' },
        { action: 'create', row: 3, reason: null, by: null, target: null },
      ]);
    }
    for (const mode of ['create', 'update']) {
      const plan = V.planContactImport(rows, existing, { mode });
      assert.equal(plan[1].reason, 'phone_match', mode);
      assert.equal(plan[0].action, mode === 'create' ? 'skip' : 'update', mode);
    }
  });
  it('email / phone keys and the forms they are looked up in', () => {
    const sample = [...EXISTING, { email: 'ASHA@X.COM' }, { email: 'Asha@x.com' }, { phone: '98765 43210' }];
    const browserF = storedFormats(sample);
    const serverF = S.storedFormats(sample);
    assert.deepEqual(serverF.phones, browserF.phones);
    for (const v of ['asha.rao@gmail.com', ' Raj@X.com ', '', 'a@b']) {
      assert.equal(S.importEmailKey(v), importEmailKey(v));
      assert.deepEqual([...S.storedEmailForms(v, serverF)].sort(), [...storedEmailForms(v, browserF)].sort(), v); // the same forms (looked up together)
    }
    for (const v of ['9876543210', '+91 98765 43210', '555-1234', '12', '0091 98765 43210']) {
      assert.equal(S.importPhoneKey(v), importPhoneKey(v));
      assert.deepEqual(S.storedPhoneForms(v, serverF, ['91', '1']), storedPhoneForms(v, browserF, ['91', '1']), v);
    }
  });
});
