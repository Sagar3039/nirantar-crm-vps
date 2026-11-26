// Run with: node --test tests/notification-emails.test.js
// The email switches people see are the ones the server obeys (functions/src/lib/notifyEmail.js).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { EMAIL_SWITCHES, STAFF_PREF_DEFAULTS, categoryOf, staffPrefOn } from '../src/components/notifications/notificationUtils.js';

const require = createRequire(import.meta.url);
const server = require('../functions/src/lib/notifyEmail.js');
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

describe('notification email switches', () => {
  it('the settings screen has every switch the server knows, and no other', () => {
    assert.deepEqual(EMAIL_SWITCHES.map((s) => s.key).sort(), Object.keys(server.EMAIL_SWITCHES).sort());
    for (const s of EMAIL_SWITCHES) assert.ok(s.label, s.key);
    assert.match(read('src/components/notifications/NotificationPreferences.jsx'), /\.\.\.EMAIL_SWITCHES\.map\(\(s\) => \(\{ \.\.\.s, parent: "email" \}\)\)/);
  });

  it('a switch nobody touched means the same on both sides', () => {
    for (const { key } of EMAIL_SWITCHES) {
      assert.equal(staffPrefOn({}, key), server.emailSwitchOn({}, key), key);
      assert.equal(staffPrefOn({ [key]: true }, key), server.emailSwitchOn({ [key]: true }, key), key);
      assert.equal(staffPrefOn({ [key]: false }, key), server.emailSwitchOn({ [key]: false }, key), key);
      assert.ok(key in STAFF_PREF_DEFAULTS, key);
    }
  });

  it('My Staff offers the same switches for team members', () => {
    const staff = read('src/components/settings/SubAccountStaffManager.jsx');
    for (const key of ['email', 'new_lead', 'new_deal', 'appointment_booked', 'email_tasks', 'email_payments', 'email_messages', 'email_forms', 'email_other']) {
      assert.match(staff, new RegExp(`key: "${key}"`), key);
    }
    for (const key of server.OFF_BY_DEFAULT.filter((k) => k !== 'email_suggestions')) assert.match(staff, new RegExp(`key: "${key}"[^\\n]*defaultOff: true`), key);
  });

  it('every emailed type lands in a bell category', () => {
    for (const t of Object.values(server.EMAIL_SWITCHES).flat()) assert.ok(categoryOf(t), t);
    assert.equal(categoryOf('contact_assigned'), 'leads');
    assert.equal(categoryOf('estimate_answered'), 'payments');
  });
});
