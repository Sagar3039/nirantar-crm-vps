/**
 * Keyboard focus stays visible: a <select> styled with outline-none needs its own focus style, or a wrapping <label>
 * that shows focus-within (filter pills on Sub-Accounts, Platform > Sub-Accounts and Users lost their focus ring).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.jsx$/.test(e.name)) out.push(p);
  }
  return out;
}

const FOCUS = /focus-visible:|focus:(ring|border|outline)|peer-focus/;

/** Class string a className={NAME} points at, when NAME is a string constant in the same file. */
function constantClass(src, name) {
  const at = src.search(new RegExp(`\\b${name}\\s*=\\s*["'\`]`));
  if (at < 0) return '';
  const rest = src.slice(at);
  const q = rest.search(/["'`]/);
  const end = rest.indexOf(rest[q], q + 1);
  return end > q ? rest.slice(q + 1, end) : '';
}

export function selectsWithoutFocus(src) {
  const bad = [];
  // the opening tag, past any arrow function in its props (onChange={(e) => …})
  for (const m of src.matchAll(/<select\b(?:=>|[^>])*>/g)) {
    const tag = m[0];
    let cls = (tag.match(/className=(?:"([^"]*)"|\{([^}]*)\})/) || []).slice(1).find(Boolean) || '';
    const ref = cls.match(/^\s*([A-Za-z_$][\w$]*)\s*$/);
    if (ref) cls = constantClass(src, ref[1]) || cls;
    if (!/outline-none/.test(cls) || FOCUS.test(cls)) continue;
    const before = src.slice(Math.max(0, m.index - 600), m.index);
    // a wrapper (label/div/span) still open above the select that shows focus-within
    const wrappers = [...before.matchAll(/<(label|div|span)\b[^>]*className="([^"]*)"/g)].slice(-3);
    if (wrappers.some((w) => /focus-within:/.test(w[2]) && !before.slice(w.index).includes(`</${w[1]}>`))) continue;
    bad.push(src.slice(0, m.index).split('\n').length);
  }
  return bad;
}

describe('Visible keyboard focus', () => {
  it('finds a select that hides its focus', () => {
    assert.deepEqual(selectsWithoutFocus('<label className="flex">\n<select className="outline-none">'), [2]);
    assert.deepEqual(selectsWithoutFocus('<label className="flex focus-within:ring-1">\n<select className="outline-none">'), []);
    assert.deepEqual(selectsWithoutFocus('const cls = "outline-none focus-visible:ring-1";\n<select className={cls}>'), []);
    assert.deepEqual(selectsWithoutFocus('const cls = "outline-none";\n<select className={cls}>'), [2]);
    assert.deepEqual(selectsWithoutFocus('<select className="h-8 rounded-lg">'), []);
    assert.deepEqual(selectsWithoutFocus('<label className="flex">\n<select\n onChange={(e) => go(e)}\n className="outline-none">'), [2]);
  });

  it('no <select> in the app hides keyboard focus', () => {
    const found = [];
    for (const file of walk(path.join(ROOT, 'src'))) {
      const lines = selectsWithoutFocus(fs.readFileSync(file, 'utf8'));
      if (lines.length) found.push(`${path.relative(ROOT, file)}:${lines.join(',')}`);
    }
    assert.deepEqual(found, []);
  });
});

describe('Accessible names (found by the 2026-12-06 page audit)', () => {
  const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

  it('PhoneInput names its number field when no <label htmlFor> points at it', () => {
    const src = read('src/components/ui/phone-input.jsx');
    assert.match(src, /type="tel"/);
    assert.match(src, /aria-label=\{ariaLabel \|\| \(id \? undefined : t\("phone\.number"\)\)\}/);
    for (const lang of ['en', 'es']) {
      const common = JSON.parse(read(`src/i18n/resources/${lang}/common.json`));
      assert.ok(common.phone?.number, `${lang} common.phone.number missing`);
    }
  });

  it('Custom Fields, Custom Values and Tags use the kit <Pagination> (labelled "Rows per page"), not a hand-rolled pager', () => {
    for (const file of [
      'src/components/settings/CustomFieldsManager.jsx',
      'src/components/settings/CustomValuesManager.jsx',
      'src/components/settings/TagsManager.jsx',
    ]) {
      const src = read(file);
      assert.match(src, /import \{[^}]*\bPagination\b[^}]*\} from "@\/components\/app\/kit"/, `${file}: imports kit Pagination`);
      assert.match(src, /<Pagination\b[^>]*onPageSizeChange=\{setPageSize\}/, `${file}: renders <Pagination> with a page-size picker`);
      assert.doesNotMatch(src, /setPage\(p => Math\.(max|min)\(/, `${file}: hand-rolled Previous/Next buttons are back`);
    }
    const kit = read('src/components/app/kit.jsx');
    assert.match(kit, /<label className="flex items-center gap-2 whitespace-nowrap">\s*\{t\("pagination\.rows_per_page"\)\}/, 'rows-per-page label stays on one line on phones');
    assert.match(kit, /<span className="whitespace-nowrap tabular-nums">\{t\("pagination\.page_of"/, '"Page X of Y" stays on one line on phones');
  });

  it('secret fields (API tokens, auth keys) never take the saved login: no type="password" input uses autoComplete="off"', () => {
    // Chrome ignores autocomplete="off" on password inputs and filled the owner's own e-mail and password into the
    // agency Twilio "Account SID" / "Auth token" fields (2026-12-06); "new-password" stops it.
    const found = [];
    for (const file of walk(path.join(ROOT, 'src'))) {
      const src = fs.readFileSync(file, 'utf8');
      for (const m of src.matchAll(/<(?:Input|TextInput|input)\b(?:=>|[^>])*>/g)) {
        if (/type="password"/.test(m[0]) && /autoComplete="off"/.test(m[0])) found.push(`${path.relative(ROOT, file)}:${src.slice(0, m.index).split('\n').length}`);
      }
    }
    assert.deepEqual(found, []);
  });

  it('Conversations contact panel: phone field tied to its label, field search named', () => {
    const src = read('src/components/conversations/ConversationContextPanel.jsx');
    assert.match(src, /<PhoneInput\s+id=\{fieldId\}/);
    assert.match(src, /aria-label=\{t\("context\.search_fields"\)\}/);
  });
});
