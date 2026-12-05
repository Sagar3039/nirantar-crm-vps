/**
 * The app's copy of the phone default rule (src/lib/phoneDefault.js; the server copy is kept equal by
 * server/test/phone-default.test.js): a number without "+" takes the SUB-ACCOUNT's calling code, "+" numbers keep
 * theirs; the CSV import builder applies it with the sub-account's code.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePhoneWithDefault, subAccountDialCode, subAccountPhoneCountry } from '../src/lib/phoneDefault.js';
import { buildContactImportRecords } from '../src/lib/contactImportModel.js';

describe('phone default (sub-account country)', () => {
  test('US 10 / 11 digits, India 10 / 0-prefixed, UK 0-prefixed, 00, + kept, junk', () => {
    assert.equal(normalizePhoneWithDefault('3174134633', '1'), '+13174134633');
    assert.equal(normalizePhoneWithDefault('13174134633', '1'), '+13174134633');
    assert.equal(normalizePhoneWithDefault('9876543210', '91'), '+919876543210');
    assert.equal(normalizePhoneWithDefault('09876543210', '91'), '+919876543210');
    assert.equal(normalizePhoneWithDefault('07700 900123', '44'), '+447700900123');
    assert.equal(normalizePhoneWithDefault('0044 7700 900123', '91'), '+447700900123');
    assert.equal(normalizePhoneWithDefault('+44 7700 900123', '1'), '+447700900123');
    assert.equal(normalizePhoneWithDefault('n/a', '1'), '');
    assert.equal(normalizePhoneWithDefault('1.31741E+10', '1'), '');
  });
  test('the sub-account decides, never the contact or the browser', () => {
    assert.equal(subAccountDialCode({ timezone: 'America/New_York', country: 'United States' }), '1');
    assert.equal(subAccountDialCode({ timezone: 'Asia/Kolkata' }), '91');
    assert.equal(subAccountPhoneCountry({ timezone: 'America/New_York' }), 'US');
    assert.equal(subAccountPhoneCountry({ timezone: 'Asia/Kolkata', country: 'India' }), 'IN');
  });
  test('CSV import rows: phones without + take the sub-account code; + numbers and unreadable values stay', () => {
    const { records } = buildContactImportRecords({
      rows: [['A', '13174134633', '317 413 0000'], ['B', '+44 7700 900123', ''], ['C', 'call me', '']],
      mapping: ['first_name', 'phone', 'additional_phones'], dialCode: '1', now: '2026-12-05T00:00:00.000Z',
    });
    assert.equal(records[0].phone, '+13174134633');
    assert.deepEqual(records[0].additional_phones, ['+13174130000']);
    assert.equal(records[1].phone, '+44 7700 900123');
    assert.equal(records[2].phone, 'call me');
  });
});
