// The app (src/lib/contactVerification.js) and the server (functions/src/lib/contactVerification.js, the rule
// passwordReset.js sends codes by) must agree on which email / phone counts as verified.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { contactStatus as inApp } from '../src/lib/contactVerification.js';

const require = createRequire(import.meta.url);
const { contactStatus: onServer } = require('../functions/src/lib/contactVerification.js');

const PHONE = '+919876543210';
const CASES = [
  [{ email: 'Pat@Corp.com', emailVerified: true }, {}],
  [{ email: 'pat@corp.com', emailVerified: false }, {}],
  [{ email: 'pat@corp.com', providerData: [{ providerId: 'google.com', email: 'PAT@corp.com' }] }, {}],
  [{ email: 'pat@corp.com', providerData: [{ providerId: 'apple.com', email: 'other@corp.com' }] }, {}],
  [{ email: 'pat@corp.com', providerData: [{ providerId: 'microsoft.com', email: 'pat@corp.com' }] }, {}],
  [{ email: 'pat@corp.com' }, { phone_number: PHONE }],
  [{ email: 'pat@corp.com' }, { phone_number: PHONE, phone_verified: PHONE }],
  [{ email: 'pat@corp.com' }, { phone: PHONE }],
  [{ email: 'pat@corp.com' }, { phone_verified: '9876543210' }],
  [{ phoneNumber: PHONE }, { phone_number: '+15550001111' }],
  [{}, {}],
  [null, {}],
];

describe('contact verification: the app and the server agree', () => {
  for (const [login, profile] of CASES) {
    it(JSON.stringify({ login, profile }), () => assert.deepEqual(inApp(login, profile), onServer(login, profile)));
  }
  it('a number typed on a profile never counts, a texted-code-proven one does', () => {
    assert.equal(inApp({ email: 'a@b.co' }, { phone_number: PHONE }).phoneVerified, false);
    assert.equal(inApp({ email: 'a@b.co' }, { phone_verified: PHONE }).canResetByCode, true);
  });
});
