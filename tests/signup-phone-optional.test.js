/**
 * New-client journey (2026-11-26): an agency owner who signs up with an email address is not sent to a "verify your
 * phone" step. Before, every self-signed-up agency owner without a phone was redirected to /login to link one by SMS,
 * so a new client without a phone (or without a phone plan) could not get past sign-up.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { needsPhoneVerification } from '../src/lib/phoneVerification.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

describe('phone verification after sign-up', () => {
  it('an agency owner who signed up with email and password is not asked for a phone', () => {
    assert.equal(needsPhoneVerification({ isAgencyOwner: true, phone: null, email: 'new.client@example.com' }), false);
    assert.equal(needsPhoneVerification({ isAgencyOwner: true, phone: '', email: 'new.client@example.com' }), false);
  });

  it('an agency owner who already has a phone is not asked again', () => {
    assert.equal(needsPhoneVerification({ isAgencyOwner: true, phone: '+919800000000', email: null }), false);
  });

  it('only an agency owner with neither email nor phone must add a phone', () => {
    assert.equal(needsPhoneVerification({ isAgencyOwner: true, phone: null, email: null }), true);
    assert.equal(needsPhoneVerification({ isAgencyOwner: true, phone: '  ', email: '  ' }), true);
  });

  it('team members, sub-account users and platform admins are never forced through SMS', () => {
    assert.equal(needsPhoneVerification({ isAgencyOwner: false, phone: null, email: null }), false);
    assert.equal(needsPhoneVerification(), false);
  });

  it('AuthContext derives the flag from the rule, with the login email or the profile email', () => {
    const src = read('src/lib/AuthContext.jsx');
    assert.match(src, /from '@\/lib\/phoneVerification'/);
    assert.match(src, /needsPhoneVerificationRule\(\{ isAgencyOwner, phone, email: firebaseUser\.email \|\| data\.email \}\)/);
    assert.doesNotMatch(src, /needsPhoneVerification = isAgencyOwner && \(!phone/, 'the old "every owner without a phone" rule is gone');
  });
});
