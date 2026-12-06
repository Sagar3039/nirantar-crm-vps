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

describe('Conversations list on phones', () => {
  const src = read('src/components/conversations/InboxList.jsx');
  it('channel and sort sit behind one button below 640px, so the search box keeps its width', () => {
    assert.match(src, /data-list-options-toggle=""[\s\S]{0,600}sm:hidden/, 'toggle button only on phones');
    assert.match(src, /aria-expanded=\{listOptionsOpen\}/);
    assert.match(src, /className=\{cn\("basis-full items-center gap-2 sm:flex sm:basis-auto", listOptionsOpen \? "flex" : "hidden"\)\}/);
    const box = src.slice(src.indexOf('id="inbox-list-options"'));
    assert.ok(box.indexOf('aria-label={t("inbox.list.channel_filter")}') > 0, 'channel select inside the options box');
    assert.ok(box.indexOf('aria-label={t("inbox.list.sort_label")}') > 0, 'sort select inside the options box');
  });
  it('the button label is translated', () => {
    for (const lang of ['en', 'es']) {
      const j = JSON.parse(read(`src/i18n/resources/${lang}/conversations/inbox.json`));
      assert.ok((j.inbox?.list ?? j.list)?.view_options, `${lang} inbox.list.view_options`);
    }
  });
});

describe('Destructive actions are solid red (GHL)', () => {
  const lum = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };

  it('Button variant="destructive" is white on red-600 (was a pale red tint), readable at AA', () => {
    const src = read('src/components/ui/button.jsx');
    const m = src.match(/destructive:\s*"([^"]+)"/);
    assert.ok(m, 'destructive variant');
    for (const c of ['bg-red-600', 'text-white', 'hover:bg-red-700']) assert.ok(m[1].split(/\s+/).includes(c), c);
    assert.doesNotMatch(m[1], /bg-red-500\/|text-red-300/);
    assert.ok(ratio('#ffffff', '#dc2626') >= 4.5, 'white on red-600');
    assert.ok(ratio('#ffffff', '#b91c1c') >= 4.5, 'white on red-700 (hover)');
  });

  it('confirmAction and FormDialog danger buttons use the destructive variant, not their own colours', () => {
    assert.match(read('src/components/app/confirm.jsx'), /variant=\{danger \? "destructive" : "default"\}/);
    assert.match(read('src/components/app/kit.jsx'), /variant=\{danger \? "destructive" : "default"\}/);
  });
});
