// The browser's plain-language error-code texts (src/lib/smsErrorCodes.js) match the API's (server smsErrorCodes.js),
// and every code has a Spanish text.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SMS_ERROR_CODE_TEXT, smsErrorText } from '../src/lib/smsErrorCodes.js';
import { SMS_ERROR_CODES } from '../server/src/conversations/smsErrorCodes.js';

const json = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));

describe('bulk SMS error codes', () => {
  it('browser and server know the same codes with the same English text', () => {
    assert.deepEqual({ ...SMS_ERROR_CODE_TEXT }, { ...SMS_ERROR_CODES });
  });
  it('the codes the owner named read in plain English', () => {
    assert.match(smsErrorText('30003'), /Unreachable/);
    assert.match(smsErrorText(30005), /Unknown number/);
    assert.match(smsErrorText('30006'), /Landline/);
    assert.match(smsErrorText('30007'), /Carrier filtering/);
    assert.match(smsErrorText('21610'), /Opted out/);
    assert.match(smsErrorText('30008'), /Unknown error/);
    assert.equal(smsErrorText('12345'), 'Error 12345');
    assert.equal(smsErrorText(null), 'No error code reported');
  });
  it('English and Spanish resources cover every code', () => {
    const en = json('../src/i18n/resources/en/lib/smsErrorCodes.json');
    const es = json('../src/i18n/resources/es/lib/smsErrorCodes.json');
    assert.deepEqual(Object.keys(en.codes).sort(), Object.keys(SMS_ERROR_CODE_TEXT).sort());
    assert.deepEqual(Object.keys(es.codes).sort(), Object.keys(SMS_ERROR_CODE_TEXT).sort());
    for (const [k, v] of Object.entries(en.codes)) assert.equal(v, SMS_ERROR_CODE_TEXT[k]);
    for (const v of Object.values(es.codes)) assert.ok(v && !SMS_ERROR_CODE_TEXT[v]);
  });
});
