/**
 * From / caller ID pickers (src/lib/senderNumbers.js): bulk SMS, the dialer and the composers offer only the numbers
 * assigned to the sub-account in Settings > Phone System, default first - never every number of a shared Twilio account.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { defaultSenderOf, senderLabel, senderOptions } from '../src/lib/senderNumbers.js';

const shared = {
  all: [
    { phone_number: '+15550000000', friendly_name: 'Main line' }, { phone_number: '+15550000001', friendly_name: '+15550000001' },
    { phone_number: '+15550000007' }, { phone_number: '+15550000008' }, { phone_number: '+15550000009', friendly_name: 'Other branch' },
  ],
  assigned: ['+15550000001', '+15550000000'],
  available: [{ phone_number: '+15550000007' }],
  defaultNumber: '+15550000000',
};

describe('senderOptions', () => {
  it('lists only the assigned numbers, default first, with their names', () => {
    assert.deepEqual(senderOptions(shared), [
      { phone_number: '+15550000000', friendly_name: 'Main line' },
      { phone_number: '+15550000001', friendly_name: '+15550000001' },
    ]);
  });
  it('never falls back to `all` or `available`', () => {
    assert.deepEqual(senderOptions({ ...shared, assigned: [] }), []);
    assert.deepEqual(senderOptions({ all: shared.all, defaultNumber: null }), []);
    assert.deepEqual(senderOptions(null), []);
  });
  it('a default that is not assigned is not added; duplicates are dropped', () => {
    assert.deepEqual(senderOptions({ assigned: ['+15550000001', '+1 555 000 0001'], defaultNumber: '+15550000009' }).map((o) => o.phone_number), ['+15550000001']);
  });
  it('accepts assigned entries as objects too', () => {
    assert.deepEqual(senderOptions({ assigned: [{ phone_number: '+15550000001' }] }).map((o) => o.phone_number), ['+15550000001']);
  });
});

describe('defaultSenderOf / senderLabel', () => {
  it('preselects the default when assigned, else the first assigned number, else nothing', () => {
    assert.equal(defaultSenderOf(shared), '+15550000000');
    assert.equal(defaultSenderOf({ ...shared, defaultNumber: '+15550000009' }), '+15550000001');
    assert.equal(defaultSenderOf({ all: shared.all, defaultNumber: '+15550000000' }), '');
  });
  it('shows a name only when it differs from the number', () => {
    assert.equal(senderLabel({ phone_number: '+15550000000', friendly_name: 'Main line' }), 'Main line (+15550000000)');
    assert.equal(senderLabel({ phone_number: '+15550000001', friendly_name: '+15550000001' }), '+15550000001');
    assert.equal(senderLabel('+15550000001'), '+15550000001');
  });
});
