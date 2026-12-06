/**
 * Rich-text editor on the maintained fork (security agent, 2026-12-06). react-quill 2.0.0 pulled in quill 1.3.7, which
 * is unmaintained and has a published XSS advisory (CVE-2021-3163, GHSA-4943-9vgg-gr5r). The documents text block and
 * the help-center article editor now use react-quill-new (Quill 2). This test fails if react-quill or Quill 1 comes
 * back, if an editor imports the old package or passes Quill 1-only options, or if Quill 2's "&nbsp;" for every space
 * reaches stored html (text would never wrap in documents, PDFs and emails).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { plainSpaces, editorValue } from '../src/components/documents/editor/quillHtml.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(path.join(root, p), 'utf8');
const EDITORS = ['src/components/documents/editor/blocks/TextBlock.jsx', 'src/components/support/kb/KbEditor.jsx'];

test('package.json and the lockfile have react-quill-new and Quill 2, not react-quill or Quill 1', () => {
  const pkg = JSON.parse(read('package.json'));
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  assert.equal(deps['react-quill'], undefined, 'react-quill (unmaintained, Quill 1) is back in package.json');
  assert.ok(deps['react-quill-new'], 'react-quill-new missing from package.json');
  const lock = JSON.parse(read('package-lock.json')).packages;
  for (const [key, meta] of Object.entries(lock)) {
    assert.ok(!/(^|\/)node_modules\/react-quill$/.test(key), `${key} is in the lockfile`);
    if (/(^|\/)node_modules\/quill$/.test(key)) assert.ok(Number(meta.version.split('.')[0]) >= 2, `${key}@${meta.version} is Quill 1`);
  }
});

test('the editors import react-quill-new and pass no Quill 1-only options', () => {
  for (const f of EDITORS) {
    const src = read(f);
    assert.doesNotMatch(src, /from ["']react-quill["']|["']react-quill\/dist/, `${f} imports react-quill`);
    assert.match(src, /from "react-quill-new"/, `${f} does not import react-quill-new`);
    assert.match(src, /react-quill-new\/dist\/quill\.snow\.css/, `${f} lost the editor styles`);
    assert.doesNotMatch(src, /matchVisual/, `${f} passes clipboard.matchVisual (removed in Quill 2)`);
    assert.match(src, /plainSpaces\(next\)/, `${f} saves Quill 2 html without turning "&nbsp;" back into spaces`);
  }
});

test('stored html keeps plain spaces', () => {
  assert.equal(plainSpaces('<p>Hello&nbsp;there&nbsp;<strong>you</strong></p>'), '<p>Hello there <strong>you</strong></p>');
  assert.equal(plainSpaces('<ul><li>a&nbsp;b</li></ul>'), '<ul><li>a b</li></ul>');
  assert.equal(plainSpaces(undefined), '');
});

test('the editor gets its own html back while typing, and stored html otherwise', () => {
  const own = { raw: '<p>a&nbsp;b</p>', clean: '<p>a b</p>' };
  assert.equal(editorValue('<p>a b</p>', own, 'sanitized'), '<p>a&nbsp;b</p>');
  assert.equal(editorValue('<p>other</p>', own, 'sanitized'), 'sanitized');
  assert.equal(editorValue('<p>a b</p>', null, 'sanitized'), 'sanitized');
});
