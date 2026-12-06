/**
 * Design round 2 (2026-12-06 audit follow-ups): page widths, Business Profile contact fields, settings sidebar label.
 * Each check fails if the layout problem the audit found comes back.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

describe('One page width (GHL: lists, boards and dashboards use the full width)', () => {
  for (const file of ['src/pages/account/AccountDashboard.jsx', 'src/pages/account/AccountCalendars.jsx', 'src/pages/Dashboard.jsx']) {
    it(`${file} renders <Page width="full">, not the narrow centred column`, () => {
      const pages = read(file).match(/<Page\b[^>]*>/g) || [];
      assert.ok(pages.length > 0, 'no <Page>');
      for (const tag of pages) assert.match(tag, /width="full"/, `${file}: ${tag}`);
    });
  }
});

describe('Business Profile', () => {
  it('Business Email and Business Phone each take a full row (the address was cut off beside "Change" in the half-width card)', () => {
    const src = read('src/components/settings/BasicDetailsTab.jsx');
    const at = src.indexOf('{/* Business Email & Business Phone */}');
    assert.ok(at > 0, 'block not found');
    const grid = src.slice(at).match(/<div className="([^"]+)">/);
    assert.ok(grid && grid[1].split(/\s+/).includes('grid-cols-1'), 'grid-cols-1');
    assert.doesNotMatch(grid[1], /(sm|md|lg):grid-cols-2/);
  });
});

describe('Settings sidebar', () => {
  it('"Email Synchronization" has no side badge, so the label is not cut to "Email Synchroni…"', () => {
    const src = read('src/components/SubAccountLayout.jsx');
    const line = src.split('\n').find((l) => l.includes('id: "email-sync"'));
    assert.ok(line, 'email-sync nav item');
    assert.match(line, /label: "Email Synchronization"/);
    assert.doesNotMatch(line, /badge:/);
  });
});
