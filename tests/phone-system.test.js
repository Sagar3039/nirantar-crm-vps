/**
 * Phone System on the VPS, front-end side (pure): the callables of the Phone System page map to the VPS API for
 * sub-accounts on PostgreSQL, the "Receiving / Webhooks OK" badge, the call-handling form <-> API body, prices and
 * search filters. The page itself: tests/integration/phone-system.integration.mjs.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { callableRoute, phoneCallableRoute } from '../src/lib/conversationsApiModel.js';
import { priceLabel, receivingBadge, routingForm, routingPatch, searchFilters } from '../src/lib/phoneSystemModel.js';

describe('Phone System callables -> VPS API', () => {
  it('every Firebase phone callable has its VPS route', () => {
    const a = { accountId: 'acc1' };
    const r = (name, extra = {}) => callableRoute(name, { ...a, ...extra });
    assert.deepEqual(r('getTwilioStatus'), { method: 'GET', path: '/v1/accounts/acc1/phone/status' });
    assert.deepEqual(r('getTwilioNumbers'), { method: 'GET', path: '/v1/accounts/acc1/phone/numbers' });
    assert.deepEqual(r('assignTwilioNumber', { phoneNumber: '+1555' }), { method: 'POST', path: '/v1/accounts/acc1/phone/numbers/assign', body: { phoneNumber: '+1555' } });
    assert.equal(r('unassignTwilioNumber', { phoneNumber: '+1555' }).path, '/v1/accounts/acc1/phone/numbers/unassign');
    assert.equal(r('setDefaultTwilioNumber', { phoneNumber: '+1555' }).path, '/v1/accounts/acc1/phone/numbers/default');
    assert.deepEqual(r('setDefaultCountryCode', { countryCode: '1' }).body, { countryCode: '1' });
    assert.equal(r('syncTwilioNumberWebhooks').path, '/v1/accounts/acc1/phone/webhooks/repair');
    assert.deepEqual(r('saveTwilioCredentials', { accountName: 'x', account_sid: 'AC1', auth_token: 't' }).body, { account_sid: 'AC1', auth_token: 't' });
    assert.equal(r('deleteTwilioCredentials').method, 'DELETE');
    assert.deepEqual(r('reprovisionTwilioVoice').body, { regenerate_key: true });
  });
  it('VPS-only actions', () => {
    const s = phoneCallableRoute('searchTwilioNumbers', { accountId: 'acc1', country: 'US', type: 'local', area_code: '415', sms: true, mms: false });
    assert.deepEqual(s, { method: 'GET', path: '/v1/accounts/acc1/phone/available', query: { country: 'US', type: 'local', area_code: '415', sms: '1' } });
    assert.deepEqual(phoneCallableRoute('buyTwilioNumber', { accountId: 'acc1', phoneNumber: '+1', confirm: true }).body, { phoneNumber: '+1', confirm: true });
    assert.deepEqual(phoneCallableRoute('releaseTwilioNumber', { accountId: 'acc1', phoneNumber: '+1', confirm: '+1' }).body, { phoneNumber: '+1', confirm: '+1' });
    assert.equal(phoneCallableRoute('saveCallSettings', { accountId: 'acc1', call_routing: {} }).method, 'PATCH');
    assert.equal(phoneCallableRoute('createTwilioSubaccount', { accountId: 'acc1' }).path, '/v1/accounts/acc1/phone/twilio-subaccount');
  });
  it('agency-level and "validate" calls keep Firebase', () => {
    assert.equal(phoneCallableRoute('saveTwilioCredentials', { accountId: 'agency_default' }), null);
    assert.equal(phoneCallableRoute('validateTwilioCredentials', { accountId: 'validate' }), null);
    assert.equal(callableRoute('listTwilioStatuses', { accountId: 'acc1' }), null);
  });
  it('the phone page goes through the routed service, never httpsCallable for numbers; the old page is gone', () => {
    const page = readFileSync(new URL('../src/components/settings/SubAccountPhoneSystem.jsx', import.meta.url), 'utf8');
    assert.doesNotMatch(page, /httpsCallable\(functions, "getTwilioNumbers"\)/);
    assert.match(page, /getTwilioNumbers\(accountId\)/);
    const app = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
    assert.match(app, /<Route path="phone-system" element=\{<AccountSettingsRedirect tab="phone" \/>\} \/>/);
    assert.match(app, /<Route path="settings" element=\{<AccountSettingsRedirect \/>\} \/>/);
    const svc = readFileSync(new URL('../src/lib/twilioCredentialsService.js', import.meta.url), 'utf8');
    assert.match(svc, /callConversations\(name, payload\)/);
  });
});

describe('calling without a phone number', () => {
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  it('the dialer says so and offers "Connect a phone"; it never leaves the page by itself', () => {
    const src = read('src/components/Dialer.jsx');
    const ask = src.slice(src.indexOf('const askForNumber'), src.indexOf('// `ref`: the power dialer'));
    assert.match(ask, /action: \{ label: t\("dialer\.toasts\.connect_phone"\), onClick: goToPhoneSettings \}/);
    assert.doesNotMatch(ask, /navigate\(/);
    assert.match(src, /settings-account\?tab=phone/);
  });
  it('the power dialer says it before the first call', () => {
    assert.match(read('src/pages/account/PowerDialer.jsx'), /\{phoneOff && <NoPhoneBanner accountId=\{accountId\} \/>\}/);
    assert.match(read('src/components/powerDialer/SessionRunner.jsx'), /const noCall = busy \|\| phoneOff/);
  });
  it('a Twilio subaccount is offered only when the agency has a Twilio to make it under', () => {
    assert.match(read('src/components/settings/PhoneSystemVps.jsx'), /canConnectTwilio && status\?\.shared_from && \(/);
  });
  it('a bulk review request that reached nobody is an error, and the contacts stay selected', () => {
    const src = read('src/pages/account/AccountContacts.jsx');
    assert.match(src, /\(sent \? toast\.success : toast\.error\)/);
    assert.match(src, /if \(!sent\) return;/);
    assert.match(src, /const channel = smsOff \? "email" : picked \|\| "sms"/);
  });
});

describe('badge, form, price', () => {
  it('receiving badge', () => {
    assert.equal(receivingBadge('ok').label, 'Receiving');
    assert.match(receivingBadge('ok').hint, /Webhooks OK/);
    assert.equal(receivingBadge('messaging_service').tone, 'amber');
    assert.match(receivingBadge('messaging_service').hint, /Defer to sender's webhook/);
    assert.equal(receivingBadge('firebase').label, 'On the old system');
    assert.equal(receivingBadge('nonsense'), null);
  });
  it('call-handling form round trip', () => {
    const view = {
      timezone: 'Asia/Kolkata',
      stored: { voicemail_message: 'Hi', voicemail_greeting_url: '' },
      settings: {
        timeout: 25, voicemail_enabled: true, missed_text: true, missed_text_message: 'Sorry',
        routing: {
          mode: 'round_robin', ring_seconds_each: 12, users: ['u1'], forward_numbers: ['+14155550100'],
          business_hours: { enabled: true, timezone: 'Asia/Kolkata', hours: { mon: [['09:00', '18:00']], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] } },
          after_hours: { action: 'forward', number: '+15550001111', message: null },
          ivr: { enabled: true, greeting: 'Press 1', options: [{ digit: '1', label: 'Sales', action: 'ring', users: ['u1'], number: null }] },
          whisper: { enabled: true, text: 'Call from {{contact.name}}.' },
        },
      },
    };
    const f = routingForm(view);
    assert.equal(f.hours.mon.open, true);
    assert.equal(f.hours.tue.open, false);
    assert.equal(f.forward_numbers, '+14155550100');
    const p = routingPatch({ ...f, forward_numbers: '+14155550100\n+14155550101' });
    assert.equal(p.incoming_call_timeout, 25);
    assert.equal(p.auto_missed_call_text_back, true);
    assert.deepEqual(p.call_routing.forward_numbers, ['+14155550100', '+14155550101']);
    assert.deepEqual(p.call_routing.business_hours.hours.mon, [['09:00', '18:00']]);
    assert.deepEqual(p.call_routing.business_hours.hours.tue, []);
    assert.deepEqual(p.call_routing.after_hours, { action: 'forward', number: '+15550001111', message: null });
    assert.deepEqual(p.call_routing.ivr.options, [{ digit: '1', label: 'Sales', action: 'ring', users: ['u1'], number: null }]);
    assert.equal(p.call_routing.mode, 'round_robin');
  });
  it('price label and search filters', () => {
    assert.equal(priceLabel({ monthly: 1.15, unit: 'USD' }), '$1.15 / month');
    assert.equal(priceLabel(null), 'See Twilio pricing');
    assert.deepEqual(searchFilters({ country: 'gb', type: 'mobile', area_code: '(20)', contains: '55-5', sms: 1 }), { country: 'GB', type: 'mobile', area_code: '20', contains: '555', sms: true, voice: false, mms: false });
  });
});
