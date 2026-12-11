import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { withHttps } from '../src/lib/websiteUrl.js';
import { stateAfterCountryChange, statesOf } from '../src/utils/states.js';

describe('Business Profile', () => {
  it('a website typed without https:// is saved with it', () => {
    assert.equal(withHttps(' brightline.test '), 'https://brightline.test');
    assert.equal(withHttps('//brightline.test'), 'https://brightline.test');
    assert.equal(withHttps('http://brightline.test'), 'http://brightline.test');
    assert.equal(withHttps('HTTPS://brightline.test/a'), 'HTTPS://brightline.test/a');
    assert.equal(withHttps(''), '');
    assert.equal(withHttps(null), '');
  });
  it('the states follow the country; a state of the old country is not kept', () => {
    assert.ok(statesOf('United States').includes('Texas'));
    assert.ok(statesOf('India').includes('Maharashtra'));
    assert.deepEqual(statesOf('France'), [], 'no list: the field is typed');
    assert.equal(stateAfterCountryChange('Texas', 'United States', 'India'), '');
    assert.equal(stateAfterCountryChange('Bavaria', 'Germany', 'France'), 'Bavaria', 'a typed one is kept');
    assert.equal(stateAfterCountryChange('', 'United States', 'India'), '');
  });
  it('nothing is preselected that the customer did not choose', () => {
    const src = readFileSync(new URL('../src/components/settings/BasicDetailsTab.jsx', import.meta.url), 'utf8');
    const form = src.slice(src.indexOf('const defaultForm = {'), src.indexOf('general_settings: {'));
    assert.match(form, /business_niche: ""/);
    assert.match(form, /\n  state: ""/);
  });
});
