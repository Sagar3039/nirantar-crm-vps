/**
 * Live UI audit fixes (front end): display time zone / currency / phone defaults, plain error messages, the agency
 * Contacts sort and filters, the phone-integration CSV export, 2FA eligibility, start-up caching, the Sub-Accounts
 * agency scope, wallet amount precision, pending tags on save and the default workflow name.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../src/lib/localeDefaults.js';
import { stripStatusSuffix, tidyCallableError, userErrorMessage, friendlySendError } from '../src/lib/errorMessage.js';
import * as C from '../src/lib/contactListModel.js';
import { PHONE_STATUS_FILTERS, filterSubAccountsByPhone, subAccountPhoneCsv, PHONE_CSV_HEADER } from '../src/lib/phoneIntegrationModel.js';
import { csvCell, toCsv } from '../src/lib/csv.js';
import { twoFactorEligibility, mfaErrorMessage, providerIdsOf } from '../src/lib/twoFactorModel.js';
import * as B from '../src/lib/authBoot.js';
import { scopeSubAccounts, subAccountScopeHint } from '../src/lib/subAccountScope.js';
import { formatMicros, microsDigits } from '../src/lib/money.js';
import { withPendingTag } from '../src/utils/validation.js';
import { defaultWorkflowName } from '../src/components/automation/workflowModel.js';
import { normalizeTimezone, timezoneOptionsWith, TIMEZONES } from '../src/utils/countries.js';

describe('display time zone defaults', () => {
  it('canonicalises aliases and legacy values', () => {
    assert.equal(L.canonicalTimeZone('Asia/Calcutta'), 'Asia/Kolkata');
    assert.equal(L.canonicalTimeZone('America/New_York_EDT'), 'America/New_York');
    assert.equal(L.canonicalTimeZone(' Europe/London '), 'Europe/London');
    assert.equal(L.canonicalTimeZone(undefined), '');
  });

  it('lets an explicit setting win and falls back to the browser zone (never a hard-coded US zone)', () => {
    assert.equal(L.resolveTimeZone('Asia/Kolkata', 'America/New_York'), 'Asia/Kolkata');
    assert.equal(L.resolveTimeZone('', null, 'Europe/Paris'), 'Europe/Paris');
    assert.equal(L.resolveTimeZone('Not/AZone'), L.browserTimeZone());
    assert.equal(L.resolveTimeZone(), L.browserTimeZone());
    assert.ok(L.isValidTimeZone(L.browserTimeZone()));
  });

  it('names the zone for column headers and formats in that zone', () => {
    const summer = new Date('2026-07-01T12:00:00Z');
    assert.equal(L.timeZoneAbbr('America/New_York', { date: summer, locale: 'en-US' }), 'EDT');
    assert.equal(L.timeZoneAbbr('Asia/Kolkata', { date: summer, locale: 'en-US' }), 'GMT+5:30');
    assert.equal(L.formatDateTimeInZone('2026-11-21T09:45:00Z', 'Asia/Kolkata'), 'Nov 21, 2026, 3:15 PM');
    assert.equal(L.formatDateTimeInZone('2026-11-21T09:45:00Z', 'America/New_York'), 'Nov 21, 2026, 4:45 AM');
    assert.equal(L.formatDateTimeInZone('', 'Asia/Kolkata'), '');
    assert.equal(L.formatDateTimeInZone('not a date', 'Asia/Kolkata'), '');
  });

  it('normalizeTimezone no longer defaults to New York', () => {
    assert.equal(normalizeTimezone(''), L.browserTimeZone());
    assert.equal(normalizeTimezone('America/New_York_EDT'), 'America/New_York');
    assert.equal(normalizeTimezone(undefined, 'Asia/Kolkata'), 'Asia/Kolkata');
  });

  it('timezone options include a saved zone that is not in the list', () => {
    assert.equal(timezoneOptionsWith('Asia/Kolkata'), TIMEZONES);
    const withBerlin = timezoneOptionsWith('Europe/Berlin');
    assert.equal(withBerlin.length, TIMEZONES.length + 1);
    assert.deepEqual(withBerlin.at(-1), { value: 'Europe/Berlin', label: 'Europe/Berlin' });
  });
});

describe('country, currency and phone defaults', () => {
  it('guesses the country from the time zone first, then the language', () => {
    assert.equal(L.guessCountryCode({ timeZone: 'Asia/Calcutta', language: 'en-US' }), 'IN');
    assert.equal(L.guessCountryCode({ timeZone: 'America/Chicago', language: 'en-IN' }), 'US');
    assert.equal(L.guessCountryCode({ timeZone: 'Europe/Berlin', language: 'en-GB' }), 'GB');
    assert.equal(L.guessCountryCode({ timeZone: 'Australia/Sydney', language: '' }), 'AU');
    assert.equal(L.guessCountryCode({ timeZone: 'Europe/Berlin', language: '' }), 'IN');
  });

  it('uses the saved currency, then the country, then the viewer', () => {
    assert.equal(L.currencyForAccount({ business_currency: 'usd' }), 'USD');
    assert.equal(L.currencyForAccount({ currency: 'EUR', country: 'India' }), 'EUR');
    assert.equal(L.currencyForAccount({ country: 'India' }), 'INR');
    assert.equal(L.currencyForAccount({ country: 'GB' }), 'GBP');
    assert.equal(L.currencyForAccount({}, { timeZone: 'Asia/Kolkata' }), 'INR');
    assert.equal(L.currencyForAccount(null, { timeZone: 'America/New_York' }), 'USD');
    assert.equal(L.currencyForCountry('Atlantis'), null);
    assert.equal(L.defaultCurrency({ timeZone: 'Europe/Berlin', language: 'de-DE' }), 'EUR');
  });

  it('shows a phone example for the selected country, not a US number', () => {
    assert.equal(L.phoneExample('IN'), '98765 43210');
    assert.equal(L.phoneExample('us'), '201 555 0123');
    assert.equal(L.phoneExample('ZZ'), 'Phone number');
    assert.equal(L.phoneExampleE164('IN'), '+91 98765 43210');
    assert.equal(L.phoneExampleE164('ZZ'), '+91 98765 43210');
  });
});

describe('plain error messages', () => {
  it('strips the status the callable SDK appends and Firebase codes', () => {
    assert.equal(stripStatusSuffix("AI agents is not included in this account's plan. Upgrade in Settings → Billing. [403]"),
      "AI agents is not included in this account's plan. Upgrade in Settings → Billing.");
    assert.equal(stripStatusSuffix('SendGrid: Maximum credits exceeded (400)'), 'SendGrid: Maximum credits exceeded');
    assert.equal(stripStatusSuffix('Firebase: MFA is not available for the given first factor. (auth/unsupported-first-factor).'),
      'MFA is not available for the given first factor.');
    assert.equal(stripStatusSuffix('Imported rows (12)'), 'Imported rows (12)');
    assert.equal(stripStatusSuffix(undefined), '');
  });

  it('cleans a callable error in place and keeps its code', () => {
    const err = Object.assign(new Error('Agent not found. [404]'), { code: 'functions/not-found', details: { x: 1 } });
    assert.equal(tidyCallableError(err), err);
    assert.equal(err.message, 'Agent not found.');
    assert.equal(err.code, 'functions/not-found');
    assert.deepEqual(err.details, { x: 1 });
    assert.equal(tidyCallableError(null), null);
  });

  it('falls back when there is nothing readable', () => {
    assert.equal(userErrorMessage({ message: 'internal [500]' }, 'Try again.'), 'Try again.');
    assert.equal(userErrorMessage({ message: 'internal [0]' }, 'Could not reach the server.'), 'Could not reach the server.', 'no answer at all');
    assert.equal(userErrorMessage('Saved? [409]'), 'Saved?');
  });

  it('replaces raw provider errors on send but keeps plain server messages', () => {
    const credits = friendlySendError(Object.assign(new Error('SendGrid: Maximum credits exceeded [400]'), { code: 'functions/invalid-argument' }), 'email');
    assert.match(credits.message, /^This email couldn't be sent because the email service is unavailable right now/);
    assert.doesNotMatch(credits.message, /SendGrid|400|credits/);
    assert.equal(credits.detail, 'SendGrid: Maximum credits exceeded');

    assert.match(friendlySendError(new Error('SendGrid API key is invalid or lacks Mail Send permission. [400]'), 'email').message, /isn't connected correctly.*Email Services/);
    assert.match(friendlySendError(new Error('SendGrid: The from address does not match a verified Sender Identity.'), 'email').message, /sender address isn't verified/);
    assert.match(friendlySendError(new Error('Twilio: Authenticate'), 'sms').message, /messaging service isn't connected correctly.*Phone System/);
    assert.match(friendlySendError({ message: 'internal' }, 'whatsapp').message, /^This WhatsApp message couldn't be sent/);

    // nothing connected yet is said plainly, even when the server's message was translated
    assert.match(friendlySendError(new Error('Twilio is not configured. Add your Account SID and Auth Token (or API Key) in Settings.'), 'sms').message, /^Texts can't be sent yet because no phone number is connected/);
    assert.match(friendlySendError(new Error('No Twilio phone number assigned to this sub-account. Assign one in Settings → Phone Numbers.'), 'sms').message, /Phone System/);
    assert.match(friendlySendError({ message: 'Twilio no está configurado.', serverMessage: 'Twilio is not configured for this account.' }, 'whatsapp').message, /no WhatsApp number is connected/);
    assert.match(friendlySendError(new Error("E-mail sending isn't set up on the server yet."), 'email').message, /^Emails can't be sent yet/);

    const plain = 'This contact has no email address.';
    assert.equal(friendlySendError(new Error(`${plain} [400]`), 'email').message, plain);
  });
});

describe('agency contacts sort and filters', () => {
  const ann = { id: 'a', first_name: 'Ann', last_name: 'Zed', status: 'lead', tags: ['VIP'], phone: '1', email: '', sub_account_id: 's1', created_date: '2026-01-02T00:00:00Z', last_activity_at: '2026-03-01T00:00:00Z' };
  const bob = { id: 'b', first_name: 'bob', status: 'customer', tags: ['vip', 'Dental'], phone: '', email: 'b@x.com', sub_account_id: 's2', created_date: '2026-01-03T00:00:00Z' };
  const cat = { id: 'c', first_name: 'Cat', status: 'lead', tags: [], phone: '2', email: 'c@x.com', sub_account_id: 's1', created_at: '2026-01-01T00:00:00Z', last_activity_at: '2026-04-01T00:00:00Z' };
  const noName = { id: 'n', status: 'lead', created_date: '2025-12-31T00:00:00Z' };
  const all = [ann, bob, cat, noName];
  const ids = (l) => l.map((c) => c.id).join('');

  it('sorts by name, created and last activity, with empty values last either way', () => {
    assert.equal(ids(C.sortContacts(all, 'name', 'asc')), 'abcn');
    assert.equal(ids(C.sortContacts(all, 'name', 'desc')), 'cban');
    assert.equal(ids(C.sortContacts(all, 'created_date', 'desc')), 'bacn');
    assert.equal(ids(C.sortContacts(all, 'created_date', 'asc')), 'ncab');
    assert.equal(ids(C.sortContacts(all, 'last_activity', 'desc')), 'cabn');
  });

  it('puts never-active contacts last when sorting by activity', () => {
    const sorted = C.sortContacts(all, 'last_activity', 'desc');
    assert.deepEqual(sorted.slice(0, 2).map((c) => c.id), ['c', 'a']);
    assert.deepEqual(new Set(sorted.slice(2).map((c) => c.id)), new Set(['b', 'n']));
    assert.deepEqual(C.sortContacts(all, 'last_activity', 'asc').slice(0, 2).map((c) => c.id), ['a', 'c']);
    assert.equal(C.lastActivityOf(ann), '2026-03-01T00:00:00Z');
    assert.equal(C.lastActivityOf(noName), null);
    assert.equal(C.lastActivityOf({ ...bob, last_contacted: '2026-03-01T00:00:00Z' }), null, 'legacy last_contacted is not activity');
  });

  it('has a sort option for each direction', () => {
    const keys = C.CONTACT_SORT_OPTIONS.map((o) => `${o.field}:${o.dir}`);
    for (const f of ['created_date', 'name', 'last_activity']) for (const d of ['asc', 'desc']) assert.ok(keys.includes(`${f}:${d}`), `${f}:${d}`);
  });

  it('filters by status, tag (any case), sub-account and phone / email', () => {
    assert.equal(ids(C.filterContacts(all, { status: 'lead' })), 'acn');
    assert.equal(ids(C.filterContacts(all, { tag: 'vip' })), 'ab');
    assert.equal(ids(C.filterContacts(all, { tag: 'DENTAL' })), 'b');
    assert.equal(ids(C.filterContacts(all, { subAccount: 's1' })), 'ac');
    assert.equal(ids(C.filterContacts(all, { hasPhone: true, hasEmail: true })), 'c');
    assert.equal(ids(C.filterContacts(all, C.EMPTY_CONTACT_FILTERS)), 'abcn');
    assert.equal(C.countActiveContactFilters({ status: 'lead', tag: 'all', hasEmail: true }), 2);
    assert.equal(C.countActiveContactFilters(), 0);
  });

  it('lists each tag once', () => {
    assert.deepEqual(C.contactTagOptions(all), ['Dental', 'VIP']);
  });
});

describe('phone integration export and filter', () => {
  const accounts = [{ id: 's1', name: 'Acme "Dental"' }, { id: 's2', name: 'Beta' }, { id: 's3', name: '=HYPERLINK("x")' }];
  const statusByAccount = {
    s1: { connected: true, account_sid_masked: 'AC••••1234', default_number: '+919876543210', assigned_numbers: ['+919876543210', '+911234567890'], voice_configured: true, whatsapp_configured: false },
    s2: { connected: false },
  };

  it('filters by provider status and name', () => {
    assert.deepEqual(PHONE_STATUS_FILTERS.map((f) => f.key), ['all', 'connected', 'not_set']);
    assert.deepEqual(filterSubAccountsByPhone(accounts, statusByAccount, { status: 'connected' }).map((a) => a.id), ['s1']);
    assert.deepEqual(filterSubAccountsByPhone(accounts, statusByAccount, { status: 'not_set' }).map((a) => a.id), ['s2', 's3']);
    assert.deepEqual(filterSubAccountsByPhone(accounts, statusByAccount, { search: 'bet' }).map((a) => a.id), ['s2']);
  });

  it('exports one escaped row per listed sub-account', () => {
    const lines = subAccountPhoneCsv(accounts, statusByAccount).split('\r\n');
    assert.equal(lines.length, 4);
    assert.equal(lines[0], PHONE_CSV_HEADER.map((h) => `"${h}"`).join(','));
    assert.equal(lines[1], '"Acme ""Dental""","s1","Twilio","AC••••1234","+919876543210","+919876543210; +911234567890","On","Not configured"');
    assert.equal(lines[2], '"Beta","s2","Not set (uses the agency account)","","","","",""');
    assert.ok(lines[3].startsWith('"\'=HYPERLINK(""x"")"'), lines[3]);
  });

  it('csvCell guards formulas but leaves phone numbers alone', () => {
    assert.equal(csvCell('+91 98765'), '"+91 98765"');
    assert.equal(csvCell('-5'), '"-5"');
    assert.equal(csvCell('+SUM(A1)'), '"\'+SUM(A1)"');
    assert.equal(csvCell('@cmd'), '"\'@cmd"');
    assert.equal(csvCell(null), '""');
    assert.equal(toCsv([['a', 'b'], [1, 'x"y']]), '"a","b"\r\n"1","x""y"');
  });
});

describe('two-step verification eligibility', () => {
  it('allows password accounts that signed in with their password', () => {
    assert.equal(twoFactorEligibility({ providerIds: ['password'] }).eligible, true);
    assert.equal(twoFactorEligibility({ providerIds: ['password', 'google.com'], signInProvider: 'password' }).eligible, true);
  });

  it('explains instead of failing for Google, one-time-code and mixed sessions', () => {
    const google = twoFactorEligibility({ providerIds: ['google.com'], signInProvider: 'google.com' });
    assert.equal(google.eligible, false);
    assert.match(google.message, /signs in with Google, which has its own 2-step verification/);
    const otp = twoFactorEligibility({ providerIds: [], signInProvider: 'custom' });
    assert.equal(otp.reason, 'one_time_code');
    assert.match(otp.message, /one-time code/);
    const mixed = twoFactorEligibility({ providerIds: ['password', 'google.com'], signInProvider: 'google.com' });
    assert.equal(mixed.reason, 'session_not_password');
    assert.match(mixed.message, /signed in with Google this time/);
    assert.equal(twoFactorEligibility({ providerIds: ['phone'] }).eligible, false);
  });

  it('reads provider ids from a Firebase user', () => {
    assert.deepEqual(providerIdsOf({ providerData: [{ providerId: 'google.com' }, null, { providerId: 'password' }] }), ['google.com', 'password']);
    assert.deepEqual(providerIdsOf(null), []);
  });

  it('never shows raw Firebase codes', () => {
    for (const code of ['auth/unsupported-first-factor', 'auth/requires-recent-login', 'auth/invalid-verification-code', 'auth/something-new', undefined]) {
      const msg = mfaErrorMessage({ code, message: 'Firebase: raw (auth/x).' });
      assert.doesNotMatch(msg, /auth\/|Firebase/);
      assert.ok(msg.length > 10);
    }
  });
});

describe('start-up caching', () => {
  const memory = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };

  it('caches the public auth config for ten minutes', () => {
    const s = memory();
    assert.equal(B.readCachedAuthConfig(s, 1000), null);
    B.writeCachedAuthConfig(s, { smsEnabled: true, emailCodeEnabled: true, needsBootstrap: false }, 1000);
    assert.deepEqual(B.readCachedAuthConfig(s, 1000 + 60_000), { smsEnabled: true, emailCodeEnabled: true, needsBootstrap: false });
    assert.equal(B.readCachedAuthConfig(s, 1000 + B.AUTH_CONFIG_TTL_MS + 1), null);
    s.setItem(B.AUTH_CONFIG_KEY, '{broken');
    assert.equal(B.readCachedAuthConfig(s, 1000), null);
    assert.equal(B.readCachedAuthConfig(null, 1000), null);
  });

  it('remembers a profile sync per user', () => {
    const s = memory();
    B.markProfileSynced(s, 'u1', 5000);
    assert.equal(B.profileRecentlySynced(s, 'u1', 6000), true);
    assert.equal(B.profileRecentlySynced(s, 'u2', 6000), false);
    assert.equal(B.profileRecentlySynced(s, 'u1', 5000 + B.PROFILE_SYNC_TTL_MS + 1), false);
    B.clearProfileSynced(s);
    assert.equal(B.profileRecentlySynced(s, 'u1', 6000), false);
  });

  it('only renders from the stored profile for a synced, active, complete profile', () => {
    const stored = { status: 'active', role: 'agency_owner', agency_id: 'ag1' };
    const ok = { stored, recentlySynced: true, pendingInvite: undefined, pendingReferral: undefined, memberPortal: false };
    assert.equal(B.canRenderFromStoredProfile(ok), true);
    assert.equal(B.canRenderFromStoredProfile({ ...ok, recentlySynced: false }), false);
    assert.equal(B.canRenderFromStoredProfile({ ...ok, pendingInvite: 'tok' }), false);
    assert.equal(B.canRenderFromStoredProfile({ ...ok, pendingReferral: 'REF' }), false);
    assert.equal(B.canRenderFromStoredProfile({ ...ok, memberPortal: true }), false);
    assert.equal(B.canRenderFromStoredProfile({ ...ok, stored: {} }), false);
    assert.equal(B.canRenderFromStoredProfile({ ...ok, stored: { ...stored, status: 'suspended' } }), false);
    assert.equal(B.canRenderFromStoredProfile({ ...ok, stored: { status: 'active', role: 'agency_owner' } }), false, 'owner without an agency waits for the server');
    assert.equal(B.canRenderFromStoredProfile({ ...ok, stored: { status: 'active', role: 'platform_admin' } }), true);
    assert.equal(B.canRenderFromStoredProfile({ ...ok, stored: { status: 'active', role: 'staff', assigned_subaccounts: ['s1'] } }), true);
  });
});

describe('sub-accounts agency scope', () => {
  const accounts = [{ id: '1', agency_id: 'A' }, { id: '2', agency_id: 'B' }, { id: '3', agency_id: 'A' }];
  it('counts the selected agency only for platform admins', () => {
    assert.equal(scopeSubAccounts(accounts, { isPlatformAdmin: true, agencyFilter: 'A' }).length, 2);
    assert.equal(scopeSubAccounts(accounts, { isPlatformAdmin: true, agencyFilter: 'all' }).length, 3);
    assert.equal(scopeSubAccounts(accounts, { isPlatformAdmin: false, agencyFilter: 'A' }).length, 3);
  });
  it('labels the stats truthfully', () => {
    assert.equal(subAccountScopeHint({ isPlatformAdmin: false }), 'Across your agency');
    assert.equal(subAccountScopeHint({ isPlatformAdmin: true, agencyFilter: 'all' }), 'Across all agencies');
    assert.equal(subAccountScopeHint({ isPlatformAdmin: true, agencyFilter: 'A', agencyName: 'Acme' }), 'In Acme');
  });
});

describe('wallet amounts', () => {
  it('shows 2 decimals unless the amount has sub-cent precision', () => {
    assert.equal(microsDigits(30_000_000), 2);
    assert.equal(microsDigits(700), 4);
    assert.equal(microsDigits(1_230_000), 2);
    assert.equal(microsDigits(1_234_000), 3);
    assert.equal(formatMicros(30_000_000, 'USD', undefined, { digits: 'auto' }), '$30.00');
    assert.equal(formatMicros(700, 'USD', undefined, { digits: 'auto' }), '$0.0007');
    assert.equal(formatMicros(-7_900, 'USD', undefined, { digits: 'auto' }), '-$0.0079');
    assert.equal(formatMicros(2_500_000_000, 'INR', undefined, { digits: 'auto' }), '₹2,500.00');
    assert.equal(formatMicros(30_000_000, 'USD', undefined, { digits: 2 }), '$30.00');
    assert.equal(formatMicros(12345600, 'INR'), '₹12.3456', 'the default stays 4 decimals');
  });
});

describe('pending tag on save', () => {
  it('adds the text still in the tag box', () => {
    assert.deepEqual(withPendingTag(['vip'], ' new lead '), ['vip', 'new lead']);
    assert.deepEqual(withPendingTag(['vip'], 'VIP'), ['vip']);
    assert.deepEqual(withPendingTag(['vip'], 'a, b'), ['vip', 'a', 'b']);
    assert.deepEqual(withPendingTag(undefined, ''), []);
    assert.deepEqual(withPendingTag(['x'], '   '), ['x']);
  });
});

describe('default workflow name', () => {
  it('is readable, not epoch milliseconds', () => {
    const at = new Date('2026-11-21T09:45:00Z');
    assert.equal(defaultWorkflowName(at, { timeZone: 'Asia/Kolkata' }), 'New workflow, 21 Nov 3:15 PM');
    assert.equal(defaultWorkflowName(at, { timeZone: 'America/New_York' }), 'New workflow, 21 Nov 4:45 AM');
    assert.equal(defaultWorkflowName(new Date('x')), 'New workflow');
    assert.doesNotMatch(defaultWorkflowName(), /\d{10,}/);
  });
});

describe("contact country / time zone defaults", () => {
  it("follow the contact's address, else the sub-account - never the viewer", async () => {
    const { effectiveContactLocation } = await import("../src/lib/contactLocation.js");
    const us = { id: "S1", timezone: "America/New_York", country: "United States" };
    assert.deepEqual([effectiveContactLocation({}, us).country, effectiveContactLocation({}, us).timezone], ["United States", "America/New_York"]);
    assert.equal(effectiveContactLocation({ state: "Texas" }, us).timezone, "America/New_York", "time zone = sub-account zone (owner 2026-12-05)");
    assert.equal(effectiveContactLocation({}, { id: "S2", timezone: "Asia/Kolkata" }).country, "India");
    assert.equal(typeof L.contactFormDefaults, "undefined", "the viewer-based default is gone");
    const fs = await import("node:fs");
    for (const f of ["src/pages/account/ContactDetail.jsx", "src/components/ContactDetailDrawer.jsx", "src/components/contactWorkspace/AllFieldsTab.jsx"]) {
      const src = fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
      assert.doesNotMatch(src, /contactFormDefaults|guessCountryCode|browserTimeZone/, `${f} must not use the viewer's locale for contact data`);
    }
  });
});

describe("sub-account switcher matches GHL", () => {
  it("shows name and location only - no Owner / Agency / Staff role badges (owner, 2026-12-05)", async () => {
    const fs = await import("node:fs");
    const src = fs.readFileSync(new URL("../src/components/SubAccountSwitcher.jsx", import.meta.url), "utf8");
    assert.ok(!/roleIn\s*\(/.test(src), "no per-account role label");
    assert.ok(!/return "(Owner|Agency|Admin|Staff|Viewer)"/.test(src), "no role words rendered in the list");
  });
});
