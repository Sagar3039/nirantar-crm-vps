/**
 * Interface languages (src/i18n): the registry, the language-resolution rules, the dictionaries and the formatters.
 *
 * These are the CI gates of the i18n plan:
 *   - every enabled language ships every namespace English has, with exactly the same keys (key parity),
 *   - every message keeps the same {{placeholders}} as English (placeholder parity), and none is empty,
 *   - the server accepts exactly the registry's codes (server/src/admin/team.js INTERFACE_LANGUAGES),
 *   - every menu item of the sub-account sidebar has a key in English.
 * Run: node --test tests/i18n-resources.test.js   (also part of `npm test`)
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  LANGUAGES, ENABLED_LANGUAGES, DEFAULT_LANGUAGE, LANGUAGE_CODES, matchLanguage, resolveLanguage, directionOf, isEnabledLanguage, isKnownLanguage,
} from '../src/i18n/languages.js';
import i18next from 'i18next';
import { loadLanguage, compareWithEnglish } from '../scripts/lib/i18n-resources.mjs';
import { formatDate, formatDateTime, formatNumber, formatCurrency, formatRelative, formatPercent, formatList, formatTime, formatRegion, isEnglish } from '../src/i18n/format.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RES = path.join(root, 'src/i18n/resources');
// A namespace is resources/<lng>/<ns>.json or a folder of section files (scripts/lib/i18n-resources.mjs).
const read = (lng, ns) => loadLanguage(root, lng)[ns];
const namespaces = Object.keys(loadLanguage(root, 'en'));

/** { "a.b": "text" } for every leaf of a nested dictionary. */
function leaves(obj, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) leaves(v, key, out);
    else out[key] = v;
  }
  return out;
}
const placeholders = (s) => [...String(s).matchAll(/\{\{\s*([\w.]+)\s*(?:,[^}]*)?\}\}/g)].map((m) => m[1]).sort();

describe('language registry', () => {
  test('codes are unique, directions are ltr/rtl, English is the enabled source', () => {
    assert.equal(new Set(LANGUAGE_CODES.map((c) => c.toLowerCase())).size, LANGUAGE_CODES.length);
    for (const l of LANGUAGES) {
      assert.ok(['ltr', 'rtl'].includes(l.dir), l.code);
      assert.ok(l.nativeName && l.englishName, l.code);
    }
    assert.equal(DEFAULT_LANGUAGE, 'en');
    assert.ok(isEnabledLanguage('en'));
    assert.equal(directionOf('ar'), 'rtl');
    assert.equal(directionOf('es'), 'ltr');
    assert.equal(directionOf('xx'), 'ltr');
  });

  test('the server accepts exactly the registry codes', () => {
    const team = readFileSync(path.join(root, 'server/src/admin/team.js'), 'utf8');
    const m = team.match(/INTERFACE_LANGUAGES = new Set\(\[([^\]]*)\]\)/);
    assert.ok(m, 'INTERFACE_LANGUAGES not found in server/src/admin/team.js');
    const server = JSON.parse(`[${m[1]}]`);
    assert.deepEqual([...server].sort(), [...LANGUAGE_CODES].sort());
  });
});

describe('choosing the language', () => {
  test('browser and profile tags map to registry codes, enabled ones only', () => {
    assert.equal(matchLanguage('es-MX'), 'es');
    assert.equal(matchLanguage('ES'), 'es');
    assert.equal(matchLanguage('en_GB'), 'en');
    assert.equal(matchLanguage('xx'), null);
    assert.equal(matchLanguage(''), null);
    assert.equal(matchLanguage(42), null);
    // Not enabled yet: known to the registry, but not offered.
    assert.ok(isKnownLanguage('fr'));
    if (!isEnabledLanguage('fr')) {
      assert.equal(matchLanguage('fr'), null);
      assert.equal(matchLanguage('fr', { enabledOnly: false }), 'fr');
    }
    assert.equal(matchLanguage('pt', { enabledOnly: false }), 'pt-BR');
  });

  test('precedence: profile, then this device, then the browser, then English', () => {
    assert.equal(resolveLanguage({ profile: 'es', saved: 'en', browser: ['en-US'] }), 'es');
    assert.equal(resolveLanguage({ profile: null, saved: 'es', browser: ['en-US'] }), 'es');
    assert.equal(resolveLanguage({ profile: 'en', saved: 'es', browser: ['es'] }), 'en');
    assert.equal(resolveLanguage({ browser: ['de-DE', 'es-AR', 'en'] }), isEnabledLanguage('de') ? 'de' : 'es');
    assert.equal(resolveLanguage({ browser: ['zz'] }), 'en');
    assert.equal(resolveLanguage(), 'en');
    // A value saved by something else (or a language not shipped yet) is skipped, never trusted.
    assert.equal(resolveLanguage({ profile: 'klingon', saved: 'es' }), 'es');
  });
});

describe('dictionaries', () => {
  test('English has the namespaces the runtime loads', () => {
    const index = readFileSync(path.join(root, 'src/i18n/index.js'), 'utf8');
    const list = (name) => JSON.parse(index.slice(index.indexOf(`${name} = `) + name.length + 3).match(/^\[[^\]]*\]/)[0]);
    const declared = [...list('CORE_NAMESPACES'), ...list('MODULE_NAMESPACES')];
    assert.deepEqual([...declared].sort(), [...namespaces].sort());
    assert.deepEqual(list('CORE_NAMESPACES'), ['common', 'nav'], 'only the shell loads with the app; module namespaces load with their screens');
  });

  // Plural-aware: Spanish has _one / _many / _other where English has _one / _other (scripts/lib/i18n-resources.mjs).
  for (const l of ENABLED_LANGUAGES.filter((x) => x.code !== DEFAULT_LANGUAGE)) {
    for (const ns of namespaces) {
      test(`${l.code}/${ns}: same keys as English, same placeholders, nothing empty`, () => {
        assert.ok(existsSync(path.join(RES, l.code, `${ns}.json`)) || existsSync(path.join(RES, l.code, ns)), `missing ${l.code}/${ns}`);
        const r = compareWithEnglish({ [ns]: read('en', ns) }, { [ns]: read(l.code, ns) || {} }, l.code);
        assert.deepEqual([...r.missing, ...r.extra, ...r.pluralGaps], [], `${l.code}/${ns}: keys differ from English`);
        assert.deepEqual(r.empty, [], `${l.code}/${ns}: empty messages`);
        assert.deepEqual(r.placeholder, [], `${l.code}/${ns}: placeholders differ from English`);
      });
    }
  }

  test('no dictionary folder for a language the registry does not know', () => {
    for (const dir of readdirSync(RES)) assert.ok(isKnownLanguage(dir), `src/i18n/resources/${dir} is not in the registry`);
  });

  test('every sub-account menu item and settings tab has an English key', () => {
    const src = readFileSync(path.join(root, 'src/components/SubAccountLayout.jsx'), 'utf8');
    const nav = leaves(read('en', 'nav'));
    const main = src.slice(src.indexOf('const mainNavItems'), src.indexOf('const settingsNavSections'));
    const settings = src.slice(src.indexOf('const settingsNavSections'), src.indexOf('export default function SubAccountLayout'));
    const paths = [...main.matchAll(/path: "([^"]+)"/g)].map((m) => m[1]);
    const ids = [...settings.matchAll(/id: "([^"]+)"/g)].map((m) => m[1]);
    const sections = [...settings.matchAll(/key: "([^"]+)"/g)].map((m) => m[1]);
    assert.ok(paths.length > 10 && ids.length > 20 && sections.length === 3, `${paths.length} ${ids.length} ${sections.length}`);
    for (const p of paths) assert.ok(nav[`main.${p}`], `nav.json has no main.${p}`);
    for (const id of ids) assert.ok(nav[`settings.${id}`], `nav.json has no settings.${id}`);
    for (const k of sections) assert.ok(nav[`settings_sections.${k}`], `nav.json has no settings_sections.${k}`);
  });
});

describe('locale-aware formatting', () => {
  const when = new Date(Date.UTC(2026, 11, 4, 16, 11, 0)); // 4 Dec 2026, 16:11 UTC

  test('dates and times follow the locale and the time zone given', () => {
    assert.equal(formatDate(when, { locale: 'en', timeZone: 'UTC' }), 'Dec 4, 2026');
    assert.match(formatDate(when, { locale: 'es', timeZone: 'UTC' }), /^4 dic 2026$/);
    assert.equal(formatDate(when, { locale: 'en', timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }), '12/04/2026');
    assert.match(formatDateTime(when, { locale: 'en', timeZone: 'Asia/Kolkata' }), /Dec 4, 2026.*9:41\sPM/);
    assert.match(formatTime(when, { locale: 'es', timeZone: 'UTC' }), /^16:11$/);
    assert.equal(formatDate('not a date', { locale: 'en' }), '');
    assert.equal(formatDate(null), '');
    assert.equal(formatDate({ toDate: () => when }, { locale: 'en', timeZone: 'UTC' }), 'Dec 4, 2026');
  });

  test('numbers, percentages and currency: currency is always given, never guessed', () => {
    assert.equal(formatNumber(1234567.5, { locale: 'en' }), '1,234,567.5');
    assert.equal(formatNumber(1234567.5, { locale: 'de' }), '1.234.567,5');
    assert.equal(formatNumber('x'), '');
    assert.equal(formatPercent(0.125, { locale: 'en' }), '12.5%');
    assert.equal(formatPercent(12.5, { fromPercent: true, locale: 'en' }), '12.5%');
    assert.equal(formatCurrency(1234.5, 'USD', { locale: 'en' }), '$1,234.50');
    assert.match(formatCurrency(1234.5, 'EUR', { locale: 'es' }), /^1234,50\s€$/);
    assert.throws(() => formatCurrency(10), TypeError);
  });

  test('country names follow the language; unknown codes give ""', () => {
    assert.equal(formatRegion('ES', { locale: 'es' }), 'España');
    assert.equal(formatRegion('es', { locale: 'en' }), 'Spain');
    assert.equal(formatRegion('ZZZ', { locale: 'es' }), '');
    assert.equal(formatRegion(null), '');
    assert.ok(isEnglish('en-GB') && !isEnglish('es'));
  });

  test('relative time and lists', () => {
    const now = when.getTime();
    assert.equal(formatRelative(now - 3 * 86400000, { now, locale: 'en' }), '3 days ago');
    assert.equal(formatRelative(now - 3 * 86400000, { now, locale: 'es' }), 'hace 3 días');
    assert.equal(formatRelative(now + 2 * 3600000, { now, locale: 'en' }), 'in 2 hours');
    assert.equal(formatRelative(now - 10000, { now, locale: 'en' }), 'now');
    assert.equal(formatList(['Ana', 'Luis', 'Marta'], { locale: 'es' }), 'Ana, Luis y Marta');
    assert.equal(formatList([], { locale: 'en' }), '');
  });

  test('without a locale they follow the current interface language', async () => {
    await i18next.init({ lng: 'es', resources: {} });
    assert.equal(formatNumber(1234.5), '1234,5');
    await i18next.changeLanguage('en');
    assert.equal(formatNumber(1234.5), '1,234.5');
  });
});
