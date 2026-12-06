/**
 * PageTabs (src/components/app/kit.jsx) scrolls sideways on narrow screens but never shows a stray vertical scrollbar:
 * the 2px active underline sits 1px below the strip, which made overflow-x-auto scroll 1px up and down on every page
 * with tabs (Calendars, Opportunities, Contacts…). The no-scrollbar utility it relies on must exist.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

describe('PageTabs strip', () => {
  it('scrolls only sideways and hides the scrollbar', () => {
    const kit = read('src/components/app/kit.jsx');
    const nav = kit.match(/export function PageTabs[\s\S]*?<nav role="tablist" className=\{cn\("([^"]+)"/);
    assert.ok(nav, 'PageTabs nav not found');
    for (const c of ['overflow-x-auto', 'overflow-y-hidden', 'no-scrollbar']) assert.ok(nav[1].split(/\s+/).includes(c), `PageTabs needs ${c}`);
  });

  it('no-scrollbar is a real utility', () => {
    const css = read('src/index.css');
    assert.match(css, /\.no-scrollbar[^{]*\{[^}]*scrollbar-width:\s*none/);
    assert.match(css, /\.no-scrollbar::-webkit-scrollbar[^{]*\{[^}]*display:\s*none/);
  });
});

describe('Saved-view chip rows', () => {
  it('Contacts and Tasks view rows keep their height on phones (they collapsed to 2px inside the flex column)', () => {
    for (const [file, key] of [['src/pages/account/AccountContacts.jsx', 'list.views.label'], ['src/components/contacts/tasks/GHLTasksView.jsx', 'tasks.views.label']]) {
      const src = read(file);
      const at = src.indexOf(`("${key}")`);
      const open = src.lastIndexOf('<div className="', at);
      const m = at > 0 && open > 0 ? src.slice(open, at).match(/^<div className="([^"]+)" role="group"/) : null;
      assert.ok(m, `${file}: views row not found`);
      for (const c of ['shrink-0', 'overflow-x-auto']) assert.ok(m[1].split(/\s+/).includes(c), `${file}: views row needs ${c}`);
    }
  });
});

describe('Table scroll boxes', () => {
  it('contain absolutely positioned children, so a table never widens the page on phones', () => {
    const css = read('src/index.css');
    assert.match(css, /:where\(\.overflow-x-auto, \.overflow-auto\):has\(> table\) \{ position: relative; \}/);
  });
});

describe('One accent colour', () => {
  it('opportunity card badges use status colours or neutral, never violet/purple ("Unassigned" was purple)', () => {
    const src = read('src/components/pipeline/OpportunityCard.jsx');
    assert.doesNotMatch(src, /\b(?:bg|text|border)-(?:purple|violet|indigo|fuchsia|pink)-\d/);
  });
});

describe('Kit pieces on phones', () => {
  const kit = read('src/components/app/kit.jsx');
  it('Section header wraps its actions under the title instead of squeezing the title to one word per line', () => {
    const sec = kit.slice(kit.indexOf('export function Section'), kit.indexOf('export function StatCard'));
    assert.match(sec, /className="flex flex-wrap items-start justify-between[^"]*"/);
    assert.match(sec, /<div className="min-w-0 flex-1 basis-48">/);
  });
  it('Segmented labels never break inside a pill ("7 days" stayed as "7 / days" at 375px)', () => {
    const seg = kit.slice(kit.indexOf('export function Segmented'), kit.indexOf('export function Section'));
    assert.match(seg, /whitespace-nowrap/);
    assert.match(seg, /max-w-full[^"]*overflow-x-auto/);
  });
});
