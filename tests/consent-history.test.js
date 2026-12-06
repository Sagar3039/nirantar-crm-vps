/**
 * Consent history on the contact page (src/lib/consentHistory.js, plan task 1.9): where an opt event came from in
 * plain words, Opted out / Opted in, and the current-state line per channel; every key exists in English.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { consentEventLabel, consentSourceLabel, consentStatusLine, readableSource } from '../src/lib/consentHistory.js';

const en = JSON.parse(readFileSync(new URL('../src/i18n/resources/en/contacts/detail.json', import.meta.url), 'utf8'));
const english = (key) => key.replace(/^detail\./, '').split('.').reduce((o, k) => (o == null ? undefined : o[k]), en);

describe('consent history labels', () => {
  it('keyword replies read as Replied STOP / Replied START', () => {
    for (const source of ['keyword', 'carrier_keyword', null, undefined]) {
      assert.equal(english(consentSourceLabel({ source, keyword: 'stop' }).key), 'Replied STOP');
      assert.equal(english(consentSourceLabel({ source, keyword: 'start' }).key), 'Replied START');
    }
    assert.equal(english(consentSourceLabel({ source: 'custom_keyword', keyword: 'stop' }).key), 'Replied with an opt-out word');
    assert.equal(english(consentSourceLabel({ source: 'twilio_opt_out_type', keyword: 'start' }).key), 'Opted in through Twilio Advanced Opt-Out');
  });

  it('Twilio 21610 and unknown sources', () => {
    assert.equal(english(consentSourceLabel({ source: 'twilio_21610', keyword: 'stop' }).key), 'Carrier reported unsubscribed (Twilio 21610)');
    const other = consentSourceLabel({ source: 'manual_import-file', keyword: 'stop' });
    assert.equal(other.key, 'detail.consent.source.other');
    assert.deepEqual(other.values, { source: 'Manual import file' });
    assert.equal(readableSource(''), '');
  });

  it('Opted out / Opted in', () => {
    assert.equal(english(consentEventLabel('stop')), 'Opted out');
    assert.equal(english(consentEventLabel('start')), 'Opted in');
  });

  it('status line per channel', () => {
    assert.equal(english(consentStatusLine('sms', { opted_out: false }).key), 'Not opted out of SMS');
    assert.equal(english(consentStatusLine('whatsapp', null).key), 'Not opted out of WhatsApp');
    assert.equal(english(consentStatusLine('sms', { opted_out: true }).key), 'Opted out of SMS');
    const line = consentStatusLine('sms', { opted_out: true, since: '2026-11-01T10:00:00.000Z', source: 'carrier_keyword' });
    assert.equal(english(line.key), 'Opted out of SMS since {{date}} ({{source}})');
    assert.equal(line.values.date, '2026-11-01T10:00:00.000Z');
    assert.equal(english(line.source.key), 'Replied STOP');
    assert.equal(english(consentStatusLine('whatsapp', { opted_out: true, since: 'x', source: 'keyword' }).key), 'Opted out of WhatsApp since {{date}} ({{source}})');
  });
});
