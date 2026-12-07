/**
 * The language of the pages a sub-account's customers open (docs/vps/I18N.md "Public pages"): the visitor's browser
 * languages among the enabled ones, else English. A CRM user's saved choice (profile or this device) never applies.
 * Run: node --test tests/i18n-public-language.test.js   (also part of `npm test`)
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { visitorLanguage, browserLanguages } from '../src/i18n/publicLanguage.js';
import { isEnabledLanguage } from '../src/i18n/languages.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(path.join(root, f), 'utf8');

describe('public pages: the visitor language', () => {
  test('the first enabled language among the browser languages, else English', () => {
    assert.equal(visitorLanguage({ browser: ['es-MX', 'en-US'] }), 'es');
    assert.equal(visitorLanguage({ browser: ['en-GB', 'es'] }), 'en');
    assert.equal(visitorLanguage({ browser: ['zz', 'es-AR'] }), 'es');
    assert.equal(visitorLanguage({ browser: ['zz'] }), 'en');
    assert.equal(visitorLanguage({ browser: [] }), 'en');
    // A language the product knows but has not shipped yet is skipped.
    if (!isEnabledLanguage('fr')) assert.equal(visitorLanguage({ browser: ['fr-FR'] }), 'en');
  });

  test('the browser languages are read from navigator.languages, then navigator.language', () => {
    assert.deepEqual(browserLanguages({ languages: ['es-ES', 'en'], language: 'en' }), ['es-ES', 'en']);
    assert.deepEqual(browserLanguages({ languages: [], language: 'es' }), ['es']);
    assert.deepEqual(browserLanguages({}), []);
    assert.deepEqual(browserLanguages(null), []);
  });

  test('a CRM user\'s saved choice is not an input: the rule only reads the browser', () => {
    const saved = globalThis.localStorage;
    globalThis.localStorage = { getItem: () => 'es', setItem() {} };
    try {
      assert.equal(visitorLanguage({ browser: ['en-US'] }), 'en');
    } finally {
      if (saved === undefined) delete globalThis.localStorage;
      else globalThis.localStorage = saved;
    }
  });

  test('the customer-facing pages translate with the visitor language', () => {
    for (const f of [
      'src/pages/public/AppointmentManage.jsx',
      'src/pages/public/SignDocument.jsx',
      'src/pages/public/SocialConnectInvite.jsx',
      'src/pages/public/sites/PublicForm.jsx',
      'src/pages/public/sites/PublicSitePage.jsx',
    ]) {
      const src = read(f);
      assert.match(src, /usePublicTranslation\(\)/, f);
      assert.doesNotMatch(src, /\buseTranslation\(/, `${f} must not use the CRM's language`);
    }
  });
});
