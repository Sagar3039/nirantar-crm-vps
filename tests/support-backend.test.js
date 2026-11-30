/** Customer support + suggestions board callables: on the VPS once the app runs against it (src/lib/tenancyApiModel.js). */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { platformCallableOnVps, PLATFORM_VPS_CALLABLES } from '../src/lib/tenancyApiModel.js';
import { effectiveEnv } from '../src/lib/backendFlagsModel.js';
import { apiError } from '../src/lib/contactsApiModel.js';

describe('support / ideas callables', () => {
  it('go to the VPS when any sub-account runs there, else Firebase', () => {
    const on = effectiveEnv({ VITE_CRM_API_URL: '/api' }, { pgAccounts: ['QbJGv6Nt5zXrHbSt4phT'], frozenAccounts: [], platformBilling: false });
    const off = effectiveEnv({ VITE_CRM_API_URL: '/api' }, { pgAccounts: [], frozenAccounts: [], platformBilling: false });
    for (const name of PLATFORM_VPS_CALLABLES) {
      assert.equal(platformCallableOnVps(name, on), true, name);
      assert.equal(platformCallableOnVps(name, off), false, name);
      assert.equal(platformCallableOnVps(name, effectiveEnv({}, null)), false, name);
    }
    assert.equal(platformCallableOnVps('sendSms', on), false);
  });
  it('VPS errors keep their details like the callable SDK ({ requestId } of a duplicate)', () => {
    const e = apiError(409, { error: { code: 'already-exists', message: 'You already asked this.', details: { requestId: 'r1' } } });
    assert.equal(e.code, 'already-exists');
    assert.deepEqual(e.details, { requestId: 'r1' });
  });
});
