// Run with: node --test tests/fdd-waiting.test.js
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fddStatus, fddHint, isFddDateField } from '../src/components/pipeline/modal/fddWaiting.js';

describe('FDD waiting period', () => {
  it('finds FDD date fields only', () => {
    assert.equal(isFddDateField({ field_type: 'date', field_name: 'FDD Received Date' }), true);
    assert.equal(isFddDateField({ field_type: 'text', field_name: 'FDD Received Date' }), false);
    assert.equal(isFddDateField({ field_type: 'date', field_name: 'Discovery Day Date' }), false);
  });
  it('counts 14 calendar days', () => {
    assert.deepEqual(fddStatus('2027-01-01', '2027-01-05'), { earliest: '2027-01-15', daysLeft: 10, ok: false });
    assert.deepEqual(fddStatus('2027-01-01', '2027-01-15'), { earliest: '2027-01-15', daysLeft: 0, ok: true });
    assert.equal(fddStatus('', '2027-01-15'), null);
    assert.equal(fddHint('2027-01-01', '2027-01-14'), 'Earliest signing: 2027-01-15 (1 day left).');
  });
});
