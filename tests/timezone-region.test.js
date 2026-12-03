/**
 * The sub-account's location from its time zone (src/lib/timezoneRegion.js) and the number search it drives
 * (src/lib/phoneSystemModel.js searchAttempts): "the default phone number should be according to the sub-account's
 * location which is defined by its timezone".
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { regionForTimezone, phoneSearchDefaults, phoneCountryForSubAccount, timezoneForCountry } from '../src/lib/timezoneRegion.js';
import { searchAttempts } from '../src/lib/phoneSystemModel.js';

describe('time zone -> country and area codes', () => {
  test('US zones pick their city area codes', () => {
    assert.deepEqual(regionForTimezone('America/New_York'), { country: 'US', dialCode: '1', areaCodes: ['212', '646', '917', '718', '347'], region: 'New York' });
    assert.deepEqual(regionForTimezone('America/Chicago').areaCodes.slice(0, 2), ['312', '773']);
    assert.deepEqual(regionForTimezone('America/Los_Angeles').areaCodes.slice(0, 3), ['213', '310', '415']);
    assert.equal(regionForTimezone('US/Pacific').areaCodes[0], '213', 'old alias');
    assert.equal(regionForTimezone('America/Indiana/Knox').country, 'US', 'other Indiana zones: the country');
  });
  test('Canada and Australia', () => {
    assert.equal(regionForTimezone('America/Toronto').country, 'CA');
    assert.equal(regionForTimezone('America/Vancouver').areaCodes[0], '604');
    assert.deepEqual(regionForTimezone('Australia/Sydney'), { country: 'AU', dialCode: '61', areaCodes: ['2'], region: 'New South Wales' });
    assert.equal(regionForTimezone('Australia/Melbourne').areaCodes[0], '3');
    assert.equal(regionForTimezone('Australia/Lord_Howe').country, 'AU');
  });
  test('other countries: the country and its dial code, no area code', () => {
    assert.deepEqual(regionForTimezone('Asia/Kolkata'), { country: 'IN', dialCode: '91', areaCodes: [], region: null });
    assert.equal(regionForTimezone('Asia/Calcutta').country, 'IN');
    assert.equal(regionForTimezone('Europe/London').dialCode, '44');
    assert.equal(regionForTimezone('Asia/Dubai').country, 'AE');
    assert.equal(regionForTimezone('Antarctica/Troll'), null);
    assert.equal(regionForTimezone(''), null);
    assert.equal(regionForTimezone(null), null);
  });
  test('search defaults', () => {
    assert.deepEqual(phoneSearchDefaults('America/Chicago'), { country: 'US', area_code: '312', areaCodes: ['312', '773', '872'], region: 'Chicago' });
    assert.deepEqual(phoneSearchDefaults('Asia/Kolkata'), { country: 'IN', area_code: '', areaCodes: [], region: null });
    assert.deepEqual(phoneSearchDefaults('Nowhere/Else'), { country: '', area_code: '', areaCodes: [], region: null });
  });
  test('contact phone inputs: time zone first, then the country fields', () => {
    assert.equal(phoneCountryForSubAccount({ timezone: 'Australia/Sydney', country: 'India' }), 'AU');
    assert.equal(phoneCountryForSubAccount({ country: 'gb' }), 'GB');
    assert.equal(phoneCountryForSubAccount({ country: 'India' }, (n) => (n === 'India' ? 'IN' : null)), 'IN');
    assert.equal(phoneCountryForSubAccount({ phone_country_code: '+61' }), 'AU');
    assert.equal(phoneCountryForSubAccount({ phone_country_code: '1' }), 'US');
    assert.equal(phoneCountryForSubAccount({}), null);
    assert.equal(phoneCountryForSubAccount(null), null);
  });
  test('a country gives the wizard a default time zone', () => {
    assert.equal(timezoneForCountry('AU'), 'Australia/Sydney');
    assert.equal(timezoneForCountry('in'), 'Asia/Kolkata');
    assert.equal(timezoneForCountry('ZZ'), '');
  });
});

describe('number search attempts', () => {
  const suggested = phoneSearchDefaults('America/New_York');
  test('the suggested area code falls back to the region, then to the whole country', () => {
    const tries = searchAttempts({ country: 'US', type: 'local', area_code: '212', sms: true, voice: true }, suggested);
    assert.deepEqual(tries.map((t) => t.area_code), ['212', '646', '917', '718', '347', '']);
    assert.ok(tries.every((t) => t.country === 'US' && t.type === 'local'));
  });
  test('a typed area code, another country or no area code is searched as is', () => {
    assert.deepEqual(searchAttempts({ country: 'US', area_code: '305' }, suggested).map((t) => t.area_code), ['305']);
    assert.deepEqual(searchAttempts({ country: 'CA', area_code: '212' }, suggested).length, 1);
    assert.deepEqual(searchAttempts({ country: 'US', area_code: '' }, suggested).length, 1);
    assert.deepEqual(searchAttempts({ country: 'IN' }, null).length, 1);
  });
});
