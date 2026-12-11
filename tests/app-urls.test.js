/**
 * The app's canonical public origin (src/lib/appUrls.js, VITE_APP_ORIGIN):
 *  - with nothing configured it is exactly today's production origin, in head tags, JSON-LD and the public files
 *  - a configured origin replaces it everywhere the build writes it (prerendered pages, robots.txt, sitemap.xml,
 *    llms.txt), and the default build leaves those files byte for byte as they are in public/
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_APP_ORIGIN, DEFAULT_SITE_ORIGIN, APP_ORIGIN, ORIGIN_FILES, appOrigin, normalizeOrigin, siteOrigin, withOrigin } from '../src/lib/appUrls.js';
import { SITE_ORIGIN, absoluteUrl, headHtml } from '../src/lib/seo.js';
import { MARKETING_META, authHead, marketingHead } from '../src/pages/landing/meta.js';
import seoPlugin, { renderAuthPage, renderMarketingPage, rewriteOriginFiles } from '../vite-plugin-seo.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const pageHtml = (route) => read(path.join('src/pages/landing', MARKETING_META[route].file));
const APP = 'https://crm.inasuitcase.com';
// The public website. crm.inasuitcase.com/ redirects to the sign-in page, so it must not be a website page's address.
const TODAY = 'https://inasuitcase.com';
const CUSTOM = 'https://app.example.com';

describe('appUrls: the canonical origin', () => {
  it('defaults to today\'s production origin', () => {
    assert.equal(DEFAULT_APP_ORIGIN, APP);
    assert.equal(appOrigin({}), APP);
    assert.equal(appOrigin({ VITE_APP_ORIGIN: '  ' }), APP);
    assert.equal(APP_ORIGIN, APP, 'the test run sets no VITE_APP_ORIGIN');
  });

  it('the website has its own origin: the apex, or the one origin of a custom build', () => {
    assert.equal(DEFAULT_SITE_ORIGIN, TODAY);
    assert.equal(SITE_ORIGIN, TODAY);
    assert.equal(siteOrigin({}), TODAY);
    assert.equal(siteOrigin({ VITE_APP_ORIGIN: APP }), TODAY, 'the VPS build sets VITE_APP_ORIGIN to the app host');
    assert.equal(siteOrigin({ VITE_APP_ORIGIN: CUSTOM }), CUSTOM);
    assert.equal(absoluteUrl('/pricing'), 'https://inasuitcase.com/pricing');
  });

  it('VITE_APP_ORIGIN is reduced to an origin, and an invalid one is refused', () => {
    assert.equal(appOrigin({ VITE_APP_ORIGIN: 'https://app.example.com/' }), CUSTOM);
    assert.equal(appOrigin({ VITE_APP_ORIGIN: 'app.example.com' }), CUSTOM);
    assert.equal(appOrigin({ VITE_APP_ORIGIN: 'https://App.Example.com/some/path' }), CUSTOM);
    assert.equal(appOrigin({ VITE_APP_ORIGIN: 'http://localhost:5173' }), 'http://localhost:5173');
    assert.throws(() => appOrigin({ VITE_APP_ORIGIN: 'ftp://files.example.com' }), /not a web origin/);
    assert.throws(() => appOrigin({ VITE_APP_ORIGIN: 'not a host' }), /not a web origin/);
    assert.equal(normalizeOrigin(''), '');
  });
});

describe('appUrls: prerendered pages', () => {
  const shell = read('index.html');

  it('the default build writes today\'s literal URLs into canonical, Open Graph and JSON-LD', () => {
    const html = renderMarketingPage(shell, '/pricing', pageHtml('/pricing'));
    assert.ok(html.includes('<link rel="canonical" href="https://inasuitcase.com/pricing" data-seo />'));
    assert.ok(html.includes('<meta property="og:url" content="https://inasuitcase.com/pricing" data-seo />'));
    assert.ok(html.includes('<meta property="og:image" content="https://inasuitcase.com/og/nirantar-og.png" data-seo />'));
    assert.ok(html.includes('"@id":"https://inasuitcase.com/#organization"'));
    assert.equal(renderMarketingPage(shell, '/pricing', pageHtml('/pricing'), TODAY), html);
    assert.ok(renderAuthPage(shell, '/login').includes('<link rel="canonical" href="https://crm.inasuitcase.com/login" data-seo />'));
  });

  it('a configured origin replaces every URL in the head', () => {
    for (const route of Object.keys(MARKETING_META)) {
      const html = renderMarketingPage(shell, route, pageHtml(route), CUSTOM);
      const head = html.slice(0, html.indexOf('</head>'));
      assert.ok(!head.includes(TODAY), `${route} still names ${TODAY}`);
      assert.ok(head.includes(`<link rel="canonical" href="${CUSTOM}${route === '/' ? '/' : route}" data-seo />`), route);
    }
    const login = renderAuthPage(shell, '/login', CUSTOM);
    assert.ok(login.includes(`<link rel="canonical" href="${CUSTOM}/login" data-seo />`));
    assert.ok(!login.includes(TODAY));
    assert.ok(!headHtml(authHead('/signup', CUSTOM)).includes(TODAY));
    assert.ok(!JSON.stringify(marketingHead('/faq', pageHtml('/faq'), CUSTOM)).includes(TODAY));
  });
});

describe('appUrls: robots.txt, sitemap.xml, llms.txt', () => {
  const files = Object.fromEntries(ORIGIN_FILES.map((f) => [f, read(path.join('public', f))]));

  it('public/ keeps today\'s origin (vite dev serves these files as they are)', () => {
    assert.ok(files['robots.txt'].includes('Sitemap: https://inasuitcase.com/sitemap.xml'));
    assert.ok(files['sitemap.xml'].includes('<loc>https://inasuitcase.com/</loc>'));
    assert.ok(files['llms.txt'].includes('https://inasuitcase.com/pricing'));
  });

  it('the default origin leaves them byte for byte unchanged', () => {
    for (const [name, text] of Object.entries(files)) assert.equal(withOrigin(text, TODAY), text, name);
  });

  it('a configured origin replaces every occurrence', () => {
    for (const [name, text] of Object.entries(files)) {
      const out = withOrigin(text, `${CUSTOM}/`);
      assert.ok(!out.includes(TODAY), name);
      assert.equal(out.split(CUSTOM).length, text.split(TODAY).length, `${name}: same number of URLs`);
    }
    assert.ok(withOrigin(files['robots.txt'], CUSTOM).includes(`Sitemap: ${CUSTOM}/sitemap.xml`));
  });

  it('the build step rewrites dist only when the origin differs', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-urls-'));
    try {
      for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
      const before = Object.fromEntries(ORIGIN_FILES.map((f) => [f, fs.statSync(path.join(dir, f)).mtimeMs]));
      rewriteOriginFiles(dir, TODAY);
      for (const f of ORIGIN_FILES) {
        assert.equal(fs.readFileSync(path.join(dir, f), 'utf8'), files[f], f);
        assert.equal(fs.statSync(path.join(dir, f)).mtimeMs, before[f], `${f} was not rewritten`);
      }
      rewriteOriginFiles(dir, CUSTOM);
      for (const f of ORIGIN_FILES) assert.ok(!fs.readFileSync(path.join(dir, f), 'utf8').includes(TODAY), f);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the plugin takes VITE_APP_ORIGIN from the build env and fails the build on a bad value', () => {
    const resolved = (env) => ({ root, build: { outDir: 'dist' }, env });
    assert.doesNotThrow(() => seoPlugin().configResolved(resolved({ VITE_APP_ORIGIN: CUSTOM })));
    assert.doesNotThrow(() => seoPlugin().configResolved(resolved({})));
    assert.throws(() => seoPlugin().configResolved(resolved({ VITE_APP_ORIGIN: 'mailto:x@example.com' })), /VITE_APP_ORIGIN/);
  });
});
