/**
 * CI quality gates of the interface languages (docs/vps/I18N.md, master plan 4.2). They fail the build when:
 *   1. a dictionary file (src/i18n/resources/<lng>/...) is not valid JSON, or a language folder is not in the registry;
 *   2. a launch language (every enabled one in src/i18n/languages.js) misses a key English has, has one English does
 *      not, misses a plural form its grammar needs (Spanish: _one, _many, _other), or has an empty message;
 *   3. a translation's {{placeholders}} / $t() differ from English (a lost {{name}} shows a blank to the person);
 *   4. the code asks for a key English does not have (the screen would show the raw key);
 *   5. a NEW hard-coded user-facing string appears in a file that is already translated. Files not translated yet are
 *      listed in tests/i18n-untranslated.json (the baseline). The list only shrinks: a listed file that has become
 *      clean must be removed, and a file that uses t() is never added back (scripts/i18n-audit.mjs --update-baseline).
 * It also prints the coverage report (dictionaries per language, modules) - the full one is docs/vps/I18N_AUDIT.md.
 *
 * Run: node --test tests/i18n-gates.test.js   (also part of `npm test`)
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { ENABLED_LANGUAGES, DEFAULT_LANGUAGE, isKnownLanguage } from '../src/i18n/languages.js';
import { loadLanguage, languagesOnDisk, resourceFiles, compareWithEnglish, leaves, pluralParts } from '../scripts/lib/i18n-resources.mjs';
import { scanProject, scanSource, summarize } from '../scripts/lib/i18n-scan.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const baselineFile = path.join(root, 'tests/i18n-untranslated.json');
const baseline = JSON.parse(readFileSync(baselineFile, 'utf8')).files;
const LAUNCH = ENABLED_LANGUAGES.map((l) => l.code).filter((c) => c !== DEFAULT_LANGUAGE);

describe('dictionaries', () => {
  test('every dictionary file parses, and every language folder is a registry language', () => {
    const langs = languagesOnDisk(root);
    assert.ok(langs.includes('en'));
    for (const lng of langs) {
      assert.ok(isKnownLanguage(lng), `src/i18n/resources/${lng} is not in src/i18n/languages.js`);
      for (const { file } of resourceFiles(root, lng)) {
        assert.doesNotThrow(() => JSON.parse(readFileSync(file, 'utf8')), `${path.relative(root, file)} is not valid JSON`);
      }
      assert.doesNotThrow(() => loadLanguage(root, lng));
    }
  });

  test('a namespace is one file or one folder of sections, never both', () => {
    for (const lng of languagesOnDisk(root)) {
      const kinds = new Map();
      for (const f of resourceFiles(root, lng)) {
        const k = f.section ? 'folder' : 'file';
        assert.ok(!kinds.has(f.ns) || kinds.get(f.ns) === k, `${lng}/${f.ns}: both ${f.ns}.json and ${f.ns}/`);
        kinds.set(f.ns, k);
      }
    }
  });

  test('English: plural keys have both forms (_one, _other), every message is a non-empty string', () => {
    const en = loadLanguage(root, 'en');
    const r = compareWithEnglish(en, en, 'en');
    assert.deepEqual(r.pluralGaps, [], 'English plural keys missing a form');
    assert.deepEqual(r.empty, [], 'empty English messages');
  });

  for (const lng of LAUNCH) {
    test(`${lng}: same keys as English (plural-aware), every plural form, nothing empty`, () => {
      const r = compareWithEnglish(loadLanguage(root, 'en'), loadLanguage(root, lng), lng);
      assert.deepEqual(r.missing, [], `${lng}: keys English has and ${lng} does not`);
      assert.deepEqual(r.extra, [], `${lng}: keys English does not have`);
      assert.deepEqual(r.pluralGaps, [], `${lng}: plural forms missing (${new Intl.PluralRules(lng).resolvedOptions().pluralCategories.join(', ')})`);
      assert.deepEqual(r.empty, [], `${lng}: empty messages`);
    });

    test(`${lng}: same {{placeholders}} and $t() references as English`, () => {
      const r = compareWithEnglish(loadLanguage(root, 'en'), loadLanguage(root, lng), lng);
      assert.deepEqual(r.placeholder, [], `${lng}: placeholders differ from English`);
    });
  }

  test('the parity check itself catches a missing key, a missing plural form and a lost placeholder', () => {
    const en = { contacts: { a: 'Add', n_one: '{{count}} contact', n_other: '{{count}} contacts', hi: 'Hi {{name}}' } };
    const es = { contacts: { n_one: 'un contacto', n_other: '{{count}} contactos', hi: 'Hola', x: 'extra' } };
    const r = compareWithEnglish(en, es, 'es');
    assert.deepEqual(r.missing, ['contacts:a']);
    assert.deepEqual(r.extra, ['contacts:x']);
    assert.deepEqual(r.pluralGaps, ['contacts:n_many']);
    assert.deepEqual(r.placeholder, ['contacts:hi']);
  });
});

const scan = scanProject(root);

describe('code and dictionaries agree', () => {
  test('every t("literal") key used in a translated screen exists in English', () => {
    const en = loadLanguage(root, 'en');
    const keys = {};
    for (const [ns, data] of Object.entries(en)) {
      keys[ns] = new Set(Object.keys(leaves(data)).map((k) => pluralParts(k).base));
    }
    const has = (ns, key) => keys[ns]?.has(key) || keys[ns]?.has(pluralParts(key).base);
    const bad = [];
    for (const f of scan.files) {
      const nsList = f.namespaces;
      for (const { key, line } of f.usedKeys) {
        if (/[{}]|^\s*$/.test(key)) continue;
        const m = key.match(/^([\w-]+):(.+)$/);
        // "ns:key" is checked everywhere; a bare key only where the file names its namespace (useTranslation("ns"))
        if (!m && !nsList.length) continue;
        const ok = m ? has(m[1], m[2]) : nsList.some((ns) => has(ns, key));
        if (!ok) bad.push(`${f.file}:${line} ${key} (${nsList.join(', ')})`);
      }
    }
    assert.deepEqual(bad, [], 'keys the code asks for that English does not have (the screen would show the raw key)');
  });
});

describe('no new hard-coded strings in translated files', () => {
  const byFile = new Map(scan.files.map((f) => [f.file, f]));
  const listed = new Set(baseline);

  test('files not in tests/i18n-untranslated.json have no hard-coded user-facing strings', () => {
    const offenders = [];
    for (const f of scan.files) {
      if (listed.has(f.file) || f.hardcoded === 0) continue;
      const where = f.findings.slice(0, 8).map((x) => `    ${f.file}:${x.line} [${x.kind}] ${JSON.stringify(x.text)}`).join('\n');
      offenders.push(`${f.file}: ${f.hardcoded} hard-coded string(s)${f.translated ? '' : ' (new file? translate it, or run node scripts/i18n-audit.mjs --update-baseline)'}\n${where}`);
    }
    assert.equal(offenders.length, 0, `Translate these with t() (src/i18n/react.js), or mark a deliberate one with an i18n-ignore comment:\n${offenders.join('\n')}`);
  });

  test('the baseline only shrinks: listed files exist and still have hard-coded strings', () => {
    const stale = baseline.filter((f) => !existsSync(path.join(root, f)));
    assert.deepEqual(stale, [], 'listed files that no longer exist: remove them from tests/i18n-untranslated.json');
    const clean = baseline.filter((f) => byFile.get(f) && byFile.get(f).hardcoded === 0);
    assert.deepEqual(clean, [], 'translated now - remove from tests/i18n-untranslated.json (node scripts/i18n-audit.mjs --update-baseline)');
    assert.deepEqual([...baseline].sort(), baseline, 'keep tests/i18n-untranslated.json sorted');
  });

  test('the scanner finds the kinds of strings it promises (and skips what it should)', () => {
    const src = `
      import { toast } from "sonner";
      const OPTIONS = [{ value: "lead", label: "Lead" }];
      export default function X({ busy }) {
        const { t } = useTranslation("contacts");
        toast.success("Contact saved");
        return (<div className="flex gap-2" title="Details">
          Hello <b>{busy ? "Saving..." : "Save"}</b>
          <input placeholder="Search contacts" data-x="Not shown" />
          {t("list.actions.add", { defaultValue: "Add" })}
          <span>{/* i18n-ignore */}WhatsApp Business API</span>
          <span>SMS</span><span>·</span><span>{"https://x.com"}</span>
        </div>);
      }`;
    const r = scanSource(src);
    assert.deepEqual(r.findings.map((f) => `${f.kind}:${f.text}`).sort(), ['attr:Details', 'attr:Search contacts', 'expr:Save', 'expr:Saving...', 'prop:Lead', 'text:Hello', 'toast:Contact saved'].sort());
    assert.equal(r.translated, 1);
    assert.deepEqual(r.usedKeys.map((k) => k.key), ['list.actions.add']);
    assert.deepEqual(r.namespaces, ['contacts']);
  });
});

describe('plain-module labels (src/lib/libText.js)', () => {
  test('lt("key", values, "English") counts as translated and its key is checked in the lib namespace', () => {
    const src = `
      import { lt } from "./libText.js";
      export const OPS = [{ key: "is", get label() { return lt("smartListFilter.operators.is", {}, "is equal to"); } }];
      export const other = [{ key: "x", label: "Not translated" }];`;
    const r = scanSource(src, 'src/lib/x.js');
    assert.deepEqual(r.findings.map((f) => `${f.kind}:${f.text}`), ['prop:Not translated']);
    assert.equal(r.translated, 1);
    assert.deepEqual(r.usedKeys.map((k) => k.key), ['lib:smartListFilter.operators.is']);
  });
  test('ut("key", values, "English") (src/utils/utilsText.js) counts as translated and its key is checked in the utils namespace', () => {
    const src = `
      import { ut } from "./utilsText.js";
      export const LIST = [{ id: "a", get label() { return ut("onboarding.industries.a", {}, "Industry A"); } }];
      export const other = [{ id: "x", label: "Not translated" }];`;
    const r = scanSource(src, 'src/utils/x.js');
    assert.deepEqual(r.findings.map((f) => `${f.kind}:${f.text}`), ['prop:Not translated']);
    assert.equal(r.translated, 1);
    assert.deepEqual(r.usedKeys.map((k) => k.key), ['utils:onboarding.industries.a']);
  });
});

describe('coverage report', () => {
  test('prints dictionary and module coverage; launch languages are complete', (t) => {
    const en = loadLanguage(root, 'en');
    for (const lng of languagesOnDisk(root).filter((l) => l !== 'en')) {
      const r = compareWithEnglish(en, loadLanguage(root, lng), lng);
      const pct = r.total ? Math.round((1000 * r.present) / r.total) / 10 : 100;
      t.diagnostic(`dictionary ${lng}: ${r.present}/${r.total} keys (${pct}%), ${r.same.length} same as English`);
      if (LAUNCH.includes(lng)) assert.equal(pct, 100, `${lng} is a launch language: it needs every key`);
    }
    const { modules, total } = summarize(scan.files);
    t.diagnostic(`code: ${total.translated} translated, ${total.hardcoded} hard-coded in ${total.files} files (${total.coverage}%)`);
    for (const m of modules.filter((x) => x.translated > 0)) t.diagnostic(`module ${m.module}: ${m.coverage}% (${m.translated} translated, ${m.hardcoded} hard-coded, ${m.clean}/${m.files} files clean)`);
    assert.ok(total.files > 100);
  });
});
