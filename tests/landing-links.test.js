/**
 * Every link on the public marketing pages (navbar, footer and page bodies) must lead somewhere real:
 * another marketing page (and, with "#id", a section that exists on it), a section on the same page,
 * or the sign-in / sign-up screens. Prices on the pages must match what billing charges.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { MARKETING_PATHS, isMarketingPath, isVisitorPath } from '../src/lib/publicPaths.js';
import { BRAND } from '../src/lib/brand.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const landingDir = path.join(__dirname, '../src/pages/landing');
const require = createRequire(import.meta.url);
const { sellablePlans, RATE_CARD, ADDONS, PAUSE_PRICE_CENTS } = require('../functions/src/billing/core.js');
const PLANS = sellablePlans();

import { MARKETING_META } from '../src/pages/landing/meta.js';

// pages.js imports HTML with Vite's ?raw (not loadable in Node); meta.js names each route's file, and
// pages.js must import every one of those files under the same name.
const pagesSrc = fs.readFileSync(path.join(landingDir, 'pages.js'), 'utf8');
const importedFiles = new Set([...pagesSrc.matchAll(/import \w+ from "\.\/([^"?]+)\?raw";/g)].map((m) => m[1]));
const mappedFiles = new Set([...pagesSrc.matchAll(/"([^"]+\.html)": \w+,/g)].map((m) => m[1]));
const routeVar = Object.fromEntries(Object.entries(MARKETING_META).map(([route, m]) => [route, m.file]));
const importFile = Object.fromEntries(Object.values(routeVar).map((f) => [f, f]));

const chromeSrc = fs.readFileSync(path.join(landingDir, 'chrome.js'), 'utf8');
const pageHtml = Object.fromEntries(Object.entries(routeVar).map(([route, f]) => [route, fs.readFileSync(path.join(landingDir, f), 'utf8')]));
const fullHtml = (route) => chromeSrc + pageHtml[route];

const hrefs = (html) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
const ids = (html) => new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]).concat('top'));
// The app's own pages: sign in / up and the public Help Center (src/main.jsx routes /help-desk).
const APP_LINKS = new Set(['/login', '/signup', '/help-desk']);
const EXTERNAL_LINKS = new Set();

describe('marketing pages: routes', () => {
  it('every route in MARKETING_PATHS has content in meta.js / pages.js, and nothing extra', () => {
    assert.deepEqual(Object.keys(routeVar).sort(), [...MARKETING_PATHS].sort());
    for (const f of Object.values(routeVar)) {
      assert.ok(importFile[f], `${f} is listed`);
      assert.ok(importedFiles.has(f), `pages.js imports ${f}`);
      assert.ok(mappedFiles.has(f), `pages.js maps ${f}`);
    }
  });

  it('isMarketingPath accepts the routes (with or without a trailing slash) and nothing else', () => {
    for (const p of MARKETING_PATHS) assert.ok(isMarketingPath(p), p);
    assert.ok(isMarketingPath('/pricing/'));
    for (const p of ['/login', '/dashboard', '/product', '/product/nope', '/account/x/dashboard']) assert.equal(isMarketingPath(p), false, p);
  });
});

describe('marketing pages: no dead links', () => {
  for (const route of MARKETING_PATHS) {
    it(`${route}: every link resolves`, () => {
      const html = fullHtml(route);
      const here = ids(html);
      for (const href of hrefs(html)) {
        if (href.startsWith('#')) {
          assert.ok(here.has(href.slice(1)), `${route}: ${href} has no matching id on the page`);
          continue;
        }
        const [p, hash] = href.split('#');
        if (APP_LINKS.has(p) || EXTERNAL_LINKS.has(href)) continue;
        assert.ok(isMarketingPath(p), `${route}: ${href} is not a page`);
        if (hash) assert.ok(ids(fullHtml(p)).has(hash), `${route}: ${href} - no #${hash} on ${p}`);
      }
    });
  }

  it('the footer "Help center" goes to /help-desk, not the old docs site', () => {
    assert.match(chromeSrc, /<a href="\/help-desk">Help center<\/a>/);
    assert.equal(chromeSrc.includes('docs.inasuitcase.com'), false);
    assert.ok(isVisitorPath('/help-desk'), 'served on the landing host too');
    assert.equal(BRAND.urls.helpCenter, `${BRAND.urls.landing}/help-desk`);
  });

  it('the navbar and footer link to every page', () => {
    const linked = new Set(hrefs(chromeSrc).map((h) => h.split('#')[0]));
    for (const p of MARKETING_PATHS) assert.ok(linked.has(p), `${p} is not linked from the navbar or footer`);
  });
});

describe('marketing pages: prices match billing', () => {
  const money = (cents) => `$${(cents / 100).toLocaleString('en-US')}`;
  const pricing = pageHtml['/pricing'];
  const PERIODS = [
    { id: 'yearly', months: 12, total: (p) => p.price_yearly, billed: 'billed once a year' },
    { id: 'quarterly', months: 3, total: (p) => p.price_quarterly, billed: 'billed every 3 months' },
    { id: 'monthly', months: 1, total: (p) => p.price_monthly, billed: 'billed every month' },
  ];
  for (const plan of PLANS) {
    it(`${plan.name}: per-month price and total billed for each period`, () => {
      for (const route of ['/', '/pricing']) {
        const html = pageHtml[route];
        const card = html.slice(html.indexOf(`<h3>${plan.name}</h3>`), html.indexOf('</article>', html.indexOf(`<h3>${plan.name}</h3>`)));
        assert.ok(card.length > 0, `${route}: no ${plan.name} card`);
        for (const per of PERIODS) {
          const perMonth = money(Math.round(per.total(plan) / per.months));
          assert.ok(card.includes(`data-period="${per.id}"${per.id === 'yearly' ? '' : ' hidden'}><span class="t-stat">${perMonth}</span>`), `${route}: ${plan.name} ${per.id} per month`);
          assert.ok(card.includes(`>${money(per.total(plan))} ${per.billed}</p>`), `${route}: ${plan.name} ${per.id} total`);
        }
      }
    });
  }
  it('the period switch offers every billing period, yearly first and chosen', () => {
    for (const route of ['/', '/pricing']) {
      const values = [...pageHtml[route].matchAll(/<input type="radio" name="period" value="(\w+)"/g)].map((m) => m[1]);
      assert.deepEqual(values, ['yearly', 'quarterly', 'monthly'], route);
      assert.ok(pageHtml[route].includes('name="period" value="yearly" checked'), route);
    }
  });
  it('usage rates, add-ons and the pause plan', () => {
    const rate = (key) => `$${(RATE_CARD[key].micros / 1e6).toString()}`;
    for (const key of ['sms_outbound', 'mms_outbound', 'mms_inbound', 'whatsapp', 'call_outbound', 'call_inbound', 'call_recording', 'workflow_premium', 'ai_agent']) {
      assert.ok(pricing.includes(rate(key)), `usage rate ${key} (${rate(key)})`);
    }
    assert.equal(RATE_CARD.sms_inbound.micros, RATE_CARD.sms_outbound.micros, 'SMS is listed once for sent and received');
    assert.ok(pricing.includes(`$${(RATE_CARD.email.micros * 1000 / 1e6).toString()} per 1,000`), 'email per 1,000');
    for (const id of ['conversation_ai', 'workflow_premium']) {
      const a = ADDONS.find((x) => x.id === id);
      assert.ok(pricing.includes(`${money(a.price_monthly)} a month`), `add-on ${id}`);
    }
    assert.ok(pricing.includes(`${money(PAUSE_PRICE_CENTS)} a month`), 'pause plan');
  });
});
