/**
 * Regression guards for fixes that had no test (docs/vps/RELEASE_GATE.md, "Regression table"). Each test fails when
 * its fix is reverted; the commit is named on the test. Source-level where the fix lives inside a large page component
 * that the page suites do not mount with that data.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import * as N from '../src/lib/customFieldNames.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');

/** The text from `start` up to the first `end` after it (throws when either is missing, so a rename is noticed). */
function slice(src, start, end, label) {
  const i = src.indexOf(start);
  assert.ok(i >= 0, `${label}: "${start}" not found - update this guard if the code moved`);
  const j = src.indexOf(end, i + start.length);
  assert.ok(j > i, `${label}: "${end}" not found after "${start}"`);
  return src.slice(i, j);
}

describe('contact page conversation keeps message attachments (5f27d49)', () => {
  it('the message objects ContactDetail builds carry data.attachments, as the inbox does', () => {
    // The contact page built its own message objects and dropped attachments: an inbound MMS showed an empty bubble.
    const src = read('src/pages/account/ContactDetail.jsx');
    const mapping = slice(src, 'const serverMsgs = streamActs.map(', 'const sorted = serverMsgs', 'ContactDetail message mapping');
    assert.match(mapping, /\battachments:\s*Array\.isArray\(a\.attachments\)\s*\?\s*a\.attachments\s*:\s*\[\]/,
      'every message keeps its attachments (pictures, video, voice notes, files)');
  });
});

describe('Conversations details panel header: name, then company; no phone / email (1ad4920)', () => {
  it('the identity card shows the name and the company / job title, never contact.phone or contact.email', () => {
    // The panel's header moved to contactPanel/PanelHeader.jsx (GHL contact panel).
    const src = read('src/components/conversations/contactPanel/PanelHeader.jsx');
    const card = slice(src, '{/* Identity Card */}', '{/* Owner & Followers', 'Conversations panel identity card');
    assert.doesNotMatch(card, /contact\??\.(phone|email)\b/, 'phone / e-mail are in the fields below, not under the name');
    const name = card.indexOf('{name}');
    const company = card.indexOf('{(company');
    assert.ok(name >= 0 && company > name, 'full name first, then the company');
  });

  it('the thread header and the contact page header use the shared company / job-title line (75e56cd)', () => {
    for (const f of ['src/components/conversations/ChatThread.jsx', 'src/pages/account/ContactDetail.jsx']) {
      const src = read(f);
      assert.match(src, /import \{[^}]*contactHeaderSubline[^}]*\} from "@\/lib\/contactHeaderModel"/, f);
      assert.match(src, /const headerSub = contactHeaderSubline\(/, f);
    }
  });
});

describe('Additional Emails / Additional Phones are built-in lists, never custom fields (e22aba6)', () => {
  const server = createRequire(import.meta.url)('../server/src/admin/vendor/customFieldNames.cjs');
  for (const [label, lib] of [['browser', N], ['server (VPS custom schema)', server]]) {
    it(`${label}: a new contact custom field with those names (or their other spellings) is refused`, () => {
      for (const name of ['Additional Emails', 'additional phones', 'Additional Email', 'Other Phones', 'Secondary Emails']) {
        assert.equal(lib.findFieldDuplicate({ fields: [], name, object: 'Contact' })?.code, 'standard', name);
      }
    });
  }
});
