/**
 * India SMS (DLT) in the browser: src/lib/smsDlt.js must decide exactly like the server (functions/src/sms/dlt.js),
 * because the composers promise "matches template X" / "won't send: ..." before the server checks again on Send.
 * Also: the CSV import preview, the promotional window shown in the composer, and the settings wiring.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as web from '../src/lib/smsDlt.js';

const require = createRequire(import.meta.url);
const server = require('../functions/src/sms/dlt.js');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n');

const TEMPLATES = [
  { id: 'a', name: 'Order ready', template_id: '1107161234567890123', category: 'Service Implicit', content: 'Dear {#var#}, your order {#var#} is ready. - NIRANTAR', msg91_template_id: '65a1b2c3d4e5f60718293a4b' },
  { id: 'b', name: 'Offer', template_id: '1107161234567890124', category: 'promotional', content: 'Flat {#numeric#}% off at {#var#}. T&C apply.' },
  { id: 'c', name: 'OTP', template_id: '1107161234567890125', category: 'transactional', content: '{#var#} is your OTP. Do not share it.' },
];
const MESSAGES = [
  'Dear Ann, your order 12 is ready. - NIRANTAR',
  'Dear   Ann Lee,\r\nyour order #9 is ready. - NIRANTAR',
  'Dear {#var#}, your order 12 is ready. - NIRANTAR',
  `Dear ${'x'.repeat(31)}, your order 1 is ready. - NIRANTAR`,
  'Dear {{contact.first_name}}, your order {{custom_values.order}} is ready. - NIRANTAR',
  'Flat ten% off at Acme. T&C apply.',
  'Flat 10% off at Acme. T&C apply.',
  '4321 is your OTP. Do not share it.',
  'Hello there',
  '',
];

describe('India SMS: browser DLT rules = server DLT rules', () => {
  it('src/lib/smsDlt.js is the server module with an ES export (edit both together)', () => {
    const cjs = read('functions/src/sms/dlt.js').replace('module.exports = {', 'export {');
    assert.equal(read('src/lib/smsDlt.js'), cjs, 'src/lib/smsDlt.js drifted from functions/src/sms/dlt.js');
  });

  it('both decide the same for every message, strict and draft', () => {
    for (const draft of [false, true]) {
      for (const m of MESSAGES) {
        const a = web.findTemplate(m, TEMPLATES, { draft });
        const b = server.findTemplate(m, TEMPLATES, { draft });
        assert.deepEqual({ ok: a.ok, code: a.code, id: a.template?.id, values: a.values, message: a.message }, { ok: b.ok, code: b.code, id: b.template?.id, values: b.values, message: b.message }, `${draft ? 'draft' : 'strict'}: ${m}`);
      }
    }
  });

  it('composer view: a match, a refusal with the reason, merge tags allowed while writing', () => {
    const ok = web.findTemplate('Dear Ann, your order 12 is ready. - NIRANTAR', TEMPLATES);
    assert.equal(ok.ok, true);
    assert.equal(ok.template.name, 'Order ready');
    assert.deepEqual(ok.values, ['Ann', '12']);
    const no = web.findTemplate('Hi Ann, your order is ready', TEMPLATES);
    assert.equal(no.ok, false);
    assert.match(no.message, /does not match any approved DLT template/);
    assert.equal(web.findTemplate('Dear {{first_name}}, your order {{order}} is ready. - NIRANTAR', TEMPLATES, { draft: true }).ok, true);
  });

  it('promotional window shown in the composer (IST)', () => {
    assert.deepEqual(web.sendTiming('promotional', new Date('2026-11-21T06:00:00Z')), { now: true });
    const night = web.sendTiming('Promotional', new Date('2026-11-21T18:00:00Z'));
    assert.equal(night.now, false);
    assert.equal(night.sendAfter.toISOString(), '2026-11-22T04:30:00.000Z');
    assert.deepEqual(web.sendTiming('service_implicit', new Date('2026-11-21T18:00:00Z')), { now: true });
  });

  it('CSV import preview parses a DLT portal export the same way the server imports it', () => {
    const csv = 'Template Id,Template Name,Template Content,Template Type,Header,Status\n1107161234567890123,Order,"Dear {#var#}, see you",Service Implicit,NIRNTR,Approved\n1107161234567890124,Bad,"x",Promotional,123456,Rejected\n';
    assert.deepEqual(web.parseDltCsv(csv), server.parseDltCsv(csv));
    assert.equal(web.parseDltCsv(csv).templates.length, 1);
  });
});

describe('India SMS: settings wiring', () => {
  it('SMS Provider is an admin-only settings tab with a page, and Compliance holds the DLT registry', () => {
    assert.match(read('src/components/access/SubAccountLocks.js'), /"sms-provider": \{\s*who: "admin"/);
    assert.match(read('src/components/SubAccountLayout.jsx'), /\{ id: "sms-provider", label: "SMS Provider"/);
    assert.match(read('src/pages/account/AccountSettings.jsx'), /tab === "sms-provider" && \(/);
    assert.match(read('src/components/settings/subaccount/ComplianceSettings.jsx'), /<DltRegistry accountId=\{accountId\} canEdit=\{canEdit\} \/>/);
  });

  it('the India-only screens are offered to sub-accounts in India, or already on MSG91', () => {
    const hook = read('src/hooks/useIndiaSms.js');
    assert.match(hook, /countryCode === "IN"/);
    assert.match(hook, /india \|\| isMsg91/);
    assert.match(read('src/components/SubAccountLayout.jsx'), /item\.id !== "sms-provider" \|\| indiaSms/);
    assert.match(read('src/pages/account/AccountSettings.jsx'), /<ComplianceSettings accountId=\{accountId\} canEdit=\{isAdmin\} india=\{indiaSms\} \/>/);
    assert.match(read('src/components/settings/subaccount/ComplianceSettings.jsx'), /india \? picked \|\| "india" : "us"/);
  });

  it('the callable and its functions are registered with a region; the collections are server-only', () => {
    const regions = JSON.parse(read('functions/src/functionRegions.json'));
    for (const name of ['smsSettings', 'smsQueueDrain', 'msg91Webhook']) assert.ok(regions['us-east1'].includes(name), name);
    assert.ok(regions._http_outside_central.includes('msg91Webhook'));
    const rules = read('firestore.rules');
    for (const c of ['SmsProviderConfig', 'DltRegistry', 'DltTemplate', 'SmsQueue', 'SmsMessageLog']) {
      assert.match(rules, new RegExp(`match /${c}/\\{docId\\} \\{ allow read, write: if false; \\}`), c);
    }
  });
});
