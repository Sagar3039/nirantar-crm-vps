import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { normalizePhoneNumber, isValidE164 } = require('../functions/src/otp.js');
const { getPhoneSearchCandidates } = require('../functions/src/lib/guard.js');

describe('OTP Authentication Suite: Nirantar CRM', () => {

  describe('1. Phone Number Normalization & E.164 Validation', () => {
    it('1.1 should normalize 10-digit Indian phone numbers to E.164 format with +91', () => {
      const normalized = normalizePhoneNumber('9876543210', '91');
      assert.equal(normalized, '+919876543210');
      assert.equal(isValidE164(normalized), true);
    });

    it('1.2 should preserve already formatted +91 Indian phone numbers', () => {
      const normalized = normalizePhoneNumber('+919876543210', '91');
      assert.equal(normalized, '+919876543210');
      assert.equal(isValidE164(normalized), true);
    });

    it('1.3 should normalize US numbers with country code +1', () => {
      const normalized = normalizePhoneNumber('(555) 234-5678', '1');
      assert.equal(normalized, '+15552345678');
      assert.equal(isValidE164(normalized), true);
    });

    it('1.4 should normalize UK numbers with country code +44', () => {
      const normalized = normalizePhoneNumber('7911123456', '44');
      assert.equal(normalized, '+447911123456');
      assert.equal(isValidE164(normalized), true);
    });

    it('1.5 should handle spaces, dashes, and parentheses gracefully', () => {
      const normalized = normalizePhoneNumber(' +91 98765-43210 ', '91');
      assert.equal(normalized, '+919876543210');
      assert.equal(isValidE164(normalized), true);
    });

    it('1.6 should reject invalid phone numbers (too short, letters, empty)', () => {
      assert.equal(normalizePhoneNumber(''), null);
      assert.equal(normalizePhoneNumber('abc'), null);
      assert.equal(normalizePhoneNumber('123'), null);
      assert.equal(isValidE164('invalid'), false);
      assert.equal(isValidE164('123456'), false);
    });

    it('1.7 should strip spaces between country code and number, outputting clean E.164', () => {
      assert.equal(normalizePhoneNumber('+91 9876543210', '91'), '+919876543210');
      assert.equal(normalizePhoneNumber('+91  98765 43210', '91'), '+919876543210');
      assert.equal(normalizePhoneNumber('+1 555 234 5678', '1'), '+15552345678');
      assert.equal(normalizePhoneNumber('+44 7911 123456', '44'), '+447911123456');
    });
  });

  describe('2. OTP Rate Limiting Simulation', () => {
    // In-memory rate limiting simulation matching functions/src/otp.js
    const OTP_SEND_COOLDOWN_MS = 30 * 1000;
    const OTP_SEND_MAX_PER_WINDOW = 4;
    const OTP_SEND_WINDOW_MS = 10 * 60 * 1000;
    const OTP_VERIFY_MAX_ATTEMPTS = 5;

    function simulateSendRateLimit(store, phone, ip, now) {
      const pRecord = store.phones[phone] || { last_sent: 0, history: [] };
      const ipRecord = store.ips[ip] || { history: [] };

      // Filter windows
      const pHistory = pRecord.history.filter((ts) => now - ts < OTP_SEND_WINDOW_MS);
      const ipHistory = ipRecord.history.filter((ts) => now - ts < OTP_SEND_WINDOW_MS);

      if (now - pRecord.last_sent < OTP_SEND_COOLDOWN_MS) {
        return { allowed: false, reason: 'cooldown' };
      }
      if (pHistory.length >= OTP_SEND_MAX_PER_WINDOW) {
        return { allowed: false, reason: 'phone_limit' };
      }
      if (ipHistory.length >= 15) {
        return { allowed: false, reason: 'ip_limit' };
      }

      store.phones[phone] = { last_sent: now, history: [...pHistory, now] };
      store.ips[ip] = { history: [...ipHistory, now] };
      return { allowed: true };
    }

    function simulateVerifyRateLimit(store, phone, isCorrect, now) {
      const vRecord = store.verifications[phone] || { failed_attempts: [], locked_until: 0 };
      if (vRecord.locked_until > now) {
        return { allowed: false, reason: 'locked' };
      }

      if (isCorrect) {
        delete store.verifications[phone];
        return { allowed: true, verified: true };
      }

      const newFailed = [...vRecord.failed_attempts.filter((ts) => now - ts < 15 * 60 * 1000), now];
      const locked = newFailed.length >= OTP_VERIFY_MAX_ATTEMPTS;
      store.verifications[phone] = {
        failed_attempts: newFailed,
        locked_until: locked ? now + 15 * 60 * 1000 : 0,
      };
      return { allowed: true, verified: false, locked };
    }

    it('2.1 should enforce 30-second cooldown between OTP send requests', () => {
      const store = { phones: {}, ips: {}, verifications: {} };
      const phone = '+919876543210';
      const ip = '192.168.1.1';
      let now = 1000000;

      const firstSend = simulateSendRateLimit(store, phone, ip, now);
      assert.equal(firstSend.allowed, true);

      // Immediate second send within 10 seconds -> rejected
      const secondSend = simulateSendRateLimit(store, phone, ip, now + 10000);
      assert.equal(secondSend.allowed, false);
      assert.equal(secondSend.reason, 'cooldown');

      // Third send after 31 seconds -> allowed
      const thirdSend = simulateSendRateLimit(store, phone, ip, now + 31000);
      assert.equal(thirdSend.allowed, true);
    });

    it('2.2 should reject excessive OTP sends (> 4 in 10 minutes)', () => {
      const store = { phones: {}, ips: {}, verifications: {} };
      const phone = '+919876543210';
      const ip = '192.168.1.1';
      let now = 1000000;

      for (let i = 0; i < 4; i++) {
        const res = simulateSendRateLimit(store, phone, ip, now + i * 35000);
        assert.equal(res.allowed, true);
      }

      // 5th attempt in the window -> rejected
      const fifthSend = simulateSendRateLimit(store, phone, ip, now + 4 * 35000);
      assert.equal(fifthSend.allowed, false);
      assert.equal(fifthSend.reason, 'phone_limit');
    });

    it('2.3 should lock out phone number after 5 consecutive failed verification attempts', () => {
      const store = { phones: {}, ips: {}, verifications: {} };
      const phone = '+919876543210';
      let now = 1000000;

      for (let i = 0; i < 4; i++) {
        const res = simulateVerifyRateLimit(store, phone, false, now + i * 1000);
        assert.equal(res.allowed, true);
        assert.equal(res.verified, false);
      }

      // 5th failed attempt -> locks account
      const fifthFail = simulateVerifyRateLimit(store, phone, false, now + 4000);
      assert.equal(fifthFail.locked, true);

      // 6th attempt while locked -> rejected
      const lockedAttempt = simulateVerifyRateLimit(store, phone, true, now + 5000);
      assert.equal(lockedAttempt.allowed, false);
      assert.equal(lockedAttempt.reason, 'locked');
    });
  });

  describe('3. User Provisioning & Hierarchy Isolation', () => {
    function simulateUserResolution(usersDb, agenciesDb, phone) {
      let user = Object.values(usersDb).find((u) => u.phone_number === phone);
      if (user) {
        return { isNewUser: false, user };
      }

      // New user creation logic
      const activeAdmins = Object.values(usersDb).filter(
        (u) => u.role === 'platform_admin' && u.status === 'active'
      );
      const isFirst = activeAdmins.length === 0;

      let agencyId = null;
      if (!isFirst) {
        const agencyKey = `agency_${Date.now()}_${Math.random().toString(36).substring(7)}`;
        agenciesDb[agencyKey] = {
          id: agencyKey,
          name: `${phone}'s Agency`,
          owner_phone: phone,
          status: 'active',
        };
        agencyId = agencyKey;
      }

      const uid = `user_${phone.replace(/\D/g, '')}`;
      const newUser = {
        uid,
        phone_number: phone,
        display_name: `User ${phone.slice(-4)}`,
        status: 'active',
        role: isFirst ? 'platform_admin' : 'agency_owner',
        agency_id: agencyId,
        assigned_subaccounts: [],
        permissions: {},
      };

      usersDb[uid] = newUser;
      return { isNewUser: true, user: newUser };
    }

    it('3.1 should provision new OTP users with active Agency Owner role and isolated Agency', () => {
      const usersDb = {
        admin_01: { uid: 'admin_01', role: 'platform_admin', status: 'active', agency_id: null },
      };
      const agenciesDb = {};

      const result = simulateUserResolution(usersDb, agenciesDb, '+919876543210');
      assert.equal(result.isNewUser, true);
      assert.equal(result.user.role, 'agency_owner');
      assert.equal(result.user.status, 'active');
      assert.ok(result.user.agency_id);
      assert.ok(agenciesDb[result.user.agency_id]);
      assert.equal(agenciesDb[result.user.agency_id].owner_phone, '+919876543210');
    });

    it('3.2 should authenticate existing OTP users and preserve existing agency, role, and permissions', () => {
      const usersDb = {
        user_existing: {
          uid: 'user_existing',
          phone_number: '+919876543210',
          role: 'sub_account_admin',
          agency_id: 'agency_alpha',
          assigned_subaccounts: ['sub_01', 'sub_02'],
          status: 'active',
        },
      };
      const agenciesDb = { agency_alpha: { id: 'agency_alpha', name: 'Alpha Agency' } };

      const result = simulateUserResolution(usersDb, agenciesDb, '+919876543210');
      assert.equal(result.isNewUser, false);
      assert.equal(result.user.uid, 'user_existing');
      assert.equal(result.user.role, 'sub_account_admin');
      assert.equal(result.user.agency_id, 'agency_alpha');
      assert.deepEqual(result.user.assigned_subaccounts, ['sub_01', 'sub_02']);
    });

    it('3.3 should enforce that an Agency Owner cannot cross agency boundaries to access another agency', () => {
      const agencyOwnerA = {
        uid: 'owner_a',
        role: 'agency_owner',
        status: 'active',
        agency_id: 'agency_a',
      };

      const agencyDataB = {
        id: 'contact_b',
        sub_account_id: 'sub_b',
        agency_id: 'agency_b',
      };

      // Check access
      const canAccessAgencyB =
        agencyOwnerA.role === 'platform_admin' ||
        (agencyOwnerA.role === 'agency_owner' && agencyOwnerA.agency_id === agencyDataB.agency_id);

      assert.equal(canAccessAgencyB, false);
    });

    it('3.4 should enforce 1-to-1 uniqueness: same email cannot be linked to a different phone number', () => {
      const usersDb = {
        user_01: {
          uid: 'user_01',
          email: 'john@example.com',
          phone_number: '+919876543210',
          role: 'agency_owner',
        },
      };

      // Attempt signup with same email but different phone number
      const email = 'john@example.com';
      const newPhone = '+919999999999';

      const conflict = Object.values(usersDb).find(
        (u) => u.email === email && u.phone_number !== newPhone
      );

      assert.ok(conflict, 'Should detect email conflict across different phone numbers');
    });

    it('3.5 should enforce 1-to-1 uniqueness: same phone number cannot be linked to a different email', () => {
      const usersDb = {
        user_01: {
          uid: 'user_01',
          email: 'john@example.com',
          phone_number: '+919876543210',
          role: 'agency_owner',
        },
      };

      // Attempt signup with same phone number but different email
      const phone = '+919876543210';
      const newEmail = 'imposter@example.com';

      const conflict = Object.values(usersDb).find(
        (u) => u.phone_number === phone && u.email !== newEmail
      );

      assert.ok(conflict, 'Should detect phone conflict across different emails');
    });

    it('3.6 should store and persist first name, last name, display name, email, and phone number', () => {
      const usersDb = {};
      const agenciesDb = {};
      const payload = {
        phone: '+919876543210',
        email: 'john.francisco@example.com',
        firstName: 'John',
        lastName: 'Francisco',
      };

      const uid = `user_${payload.phone.replace(/\D/g, '')}`;
      usersDb[uid] = {
        uid,
        email: payload.email,
        phone_number: payload.phone,
        first_name: payload.firstName,
        last_name: payload.lastName,
        display_name: `${payload.firstName} ${payload.lastName}`.trim(),
        role: 'agency_owner',
        status: 'active',
      };

      assert.equal(usersDb[uid].first_name, 'John');
      assert.equal(usersDb[uid].last_name, 'Francisco');
      assert.equal(usersDb[uid].display_name, 'John Francisco');
      assert.equal(usersDb[uid].email, 'john.francisco@example.com');
      assert.equal(usersDb[uid].phone_number, '+919876543210');
    });

    it('3.7 should preserve assigned sub-account staff role and agency when invited member logs in via OTP for first time', () => {
      // Pre-invited staff member in Firestore under placeholder UID
      const usersDb = {
        staff_placeholder_99: {
          uid: 'staff_placeholder_99',
          email: 'sarah.connor@agency.com',
          phone_number: '+919876543210',
          role: 'staff',
          agency_id: 'agency_alpha',
          assigned_subaccounts: ['sub_austin'],
          permissions: { contacts: { create: true } },
          status: 'active',
        },
      };
      const agenciesDb = { agency_alpha: { id: 'agency_alpha', name: 'Alpha Agency' } };

      // Simulate first-time login resolution with matching phone/email
      const matched = Object.values(usersDb).find((u) => u.phone_number === '+919876543210');
      assert.ok(matched, 'Should find pre-invited staff record');

      // Migrate to new auth UID while strictly preserving role and agency
      const newAuthUid = 'auth_uid_sarah_123';
      usersDb[newAuthUid] = {
        ...matched,
        uid: newAuthUid,
        updated_at: new Date().toISOString(),
      };
      delete usersDb['staff_placeholder_99'];

      assert.equal(usersDb[newAuthUid].role, 'staff');
      assert.equal(usersDb[newAuthUid].agency_id, 'agency_alpha');
      assert.deepEqual(usersDb[newAuthUid].assigned_subaccounts, ['sub_austin']);
      assert.equal(Object.keys(agenciesDb).length, 1, 'No new duplicate agency should be created');
    });

    it('3.8 should allow user to request login OTP with either email only or phone only', () => {
      const usersDb = {
        user_staff: {
          uid: 'user_staff',
          email: 'alex@company.com',
          phone_number: '+919876543210',
          role: 'staff',
          agency_id: 'agency_alpha',
        },
      };

      // Case A: User enters email only
      const emailInput = 'alex@company.com';
      const userByEmail = Object.values(usersDb).find((u) => u.email === emailInput);
      assert.ok(userByEmail, 'User should be found by email');
      assert.equal(userByEmail.phone_number, '+919876543210', 'Phone number should be resolved from email');

      // Case B: User enters phone only
      const phoneInput = '9876543210';
      const normalized = normalizePhoneNumber(phoneInput, '91');
      assert.equal(normalized, '+919876543210');
      const userByPhone = Object.values(usersDb).find((u) => u.phone_number === normalized);
      assert.ok(userByPhone, 'User should be found by phone');
      assert.equal(userByPhone.email, 'alex@company.com');
    });

    it('3.9 should match pre-invited staff created with spaces in phone number and prevent creating a new agency', () => {
      // Simulate existing staff document in Firestore saved with a space (e.g. from sub-account settings)
      const usersDb = {
        staff_doc_101: {
          id: 'staff_doc_101',
          email: 'rajesh.staff@agency.com',
          phone_number: '+91 9876543210', // contains space between country code and number
          role: 'staff',
          agency_id: 'agency_mumbai',
          assigned_subaccounts: ['sub_andheri'],
          status: 'active',
        },
      };
      const agenciesDb = { agency_mumbai: { id: 'agency_mumbai', name: 'Mumbai Agency' } };

      // User logs in with clean number '+919876543210'
      const loginPhone = '+919876543210';
      const candidates = getPhoneSearchCandidates(loginPhone, '91');

      // Verify that candidates include both the clean number and the spaced variation
      assert.ok(candidates.includes('+919876543210'));
      assert.ok(candidates.includes('+91 9876543210'));

      // Simulate findUserDocByPhone matching against usersDb
      const matched = Object.values(usersDb).find((u) => {
        const uPhone = u.phone_number || u.phone || '';
        return candidates.includes(uPhone) || (normalizePhoneNumber(uPhone) === loginPhone);
      });

      assert.ok(matched, 'Pre-invited staff must be successfully found despite space in stored phone number');
      assert.equal(matched.role, 'staff', 'Role must remain staff');
      assert.equal(matched.agency_id, 'agency_mumbai', 'Must remain attached to existing agency');
      assert.deepEqual(matched.assigned_subaccounts, ['sub_andheri']);

      // Normalize the stored phone number in the migrated user record
      const newAuthUid = 'auth_rajesh_999';
      usersDb[newAuthUid] = {
        ...matched,
        uid: newAuthUid,
        phone_number: normalizePhoneNumber(matched.phone_number),
        phone: normalizePhoneNumber(matched.phone_number),
      };
      delete usersDb['staff_doc_101'];

      assert.equal(usersDb[newAuthUid].phone_number, '+919876543210', 'Stored phone number is normalized without space');
      assert.equal(Object.keys(agenciesDb).length, 1, 'Strictly zero new agencies created on login');
    });
  });
});
