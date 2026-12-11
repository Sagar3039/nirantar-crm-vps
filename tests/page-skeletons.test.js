/** The CRM's loading placeholders and page motion: src/lib/pageShapes.js, src/lib/motion, components/PageSkeleton.jsx. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageKey, pageShape, shellFor } from '../src/lib/pageShapes.js';
import { pairSelections } from '../src/lib/motion/glide.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const app = read('src/App.jsx');

test('another view of the same page keeps the page; a different page does not', () => {
  const same = [
    ['/account/a1/contacts', '/account/a2/contacts'],
    ['/account/a1/contacts/c1', '/account/a1/contacts/c2'],
    ['/account/a1/documents', '/account/a1/documents/templates'],
    ['/account/a1/recordings', '/account/a1/recordings/r1'],
    ['/account/a1/settings-account', '/account/a1/settings-account/'],
    ['/platform', '/platform/dashboard'],
  ];
  for (const [a, b] of same) assert.equal(pageKey(a), pageKey(b), `${a} ${b}`);
  const other = [
    ['/account/a1/contacts', '/account/a1/contacts/c1'],
    ['/account/a1/contacts/import', '/account/a1/contacts/c1'],
    ['/account/a1/documents', '/account/a1/documents/d1'],
    ['/account/a1/automation', '/account/a1/automation/w1'],
    ['/dashboard', '/platform/dashboard'],
    ['/contacts', '/account/a1/contacts'],
    ['/sub-accounts', '/sub-accounts/a1/config'],
  ];
  for (const [a, b] of other) assert.notEqual(pageKey(a), pageKey(b), `${a} ${b}`);
});

test('every page the app loads ahead is a page it really has', () => {
  const keys = [...app.matchAll(/import\('[^']+'\), '([^']+)'\)/g)].map((m) => m[1]);
  assert.ok(keys.length > 40, `${keys.length} pages`);
  assert.equal(new Set(keys).size, keys.length, 'one page per key');
  const paths = new Set([...app.matchAll(/<Route path="([^"]+)"/g)].map((m) => m[1].replace(/^\//, '')));
  for (const k of keys) { const page = k.split('/')[1]; assert.ok(paths.has(page), `${k}: no route "${page}"`); }
});

test('each shape a page may ask for is drawn', () => {
  const drawn = new Set([...read('src/components/PageSkeleton.jsx').matchAll(/^ {2}(\w+): \(\) => \(/gm)].map((m) => m[1]));
  for (const p of ['/dashboard', '/account/a/contacts', '/account/a/contacts/c', '/account/a/conversations', '/account/a/calendars', '/account/a/opportunities', '/account/a/automation/w', '/account/a/settings-account', '/account/a/sites', '/platform/support-desk', '/platform/users', '/notifications', '/account/a/anything-new']) {
    assert.ok(drawn.has(pageShape(p)), `${p}: ${pageShape(p)}`);
  }
});

test('the CRM starts with its own outline, sign-in and public pages with theirs', () => {
  assert.equal(shellFor('/account/a1/contacts'), 'account');
  assert.equal(shellFor('/platform'), 'platform');
  assert.equal(shellFor('/dashboard'), 'agency');
  for (const p of ['/', '/login', '/signup', '/join/x', '/pay/invoice/x', '/book/x']) assert.equal(shellFor(p), null, p);
});

test('the marker slides only between two tabs of the same strip', () => {
  const strip = { id: 'strip' }; const other = { id: 'other' };
  const el = (attr, now, group) => ({ getAttribute: () => now, closest: () => group, isConnected: true, attr });
  const rec = (target, attributeName, oldValue) => ({ target, attributeName, oldValue });
  const a = el('aria-selected', 'false', strip); const b = el('aria-selected', 'true', strip);
  assert.deepEqual(pairSelections([rec(a, 'aria-selected', 'true'), rec(b, 'aria-selected', 'false')]), [{ from: a, to: b }]);
  const c = el('aria-current', 'page', other);
  assert.deepEqual(pairSelections([rec(a, 'aria-selected', 'true'), rec(c, 'aria-current', null)]), [], 'another strip');
  assert.deepEqual(pairSelections([rec(b, 'aria-selected', 'true')]), [], 'nothing changed');
});

test('the motion stays inside the CRM and off for people who ask for less of it', () => {
  const css = read('src/motion.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = css.match(/[^{}]+(?=\{)/g).map((s) => s.trim()).filter((s) => s && !s.startsWith('@') && !/^(from|to|[\d.]+%)$/.test(s) && !/^:root$/.test(s));
  for (const r of rules) assert.match(r, /html\[data-app-motion\]|\[data-glide|main\[data-page\]/, r);
  assert.match(app, /useAppMotion\(!isStaticPublicRoute/);
  assert.match(read('src/index.css'), /prefers-reduced-motion: reduce\)[\s\S]*animation-duration: 0\.01ms !important/);
});
