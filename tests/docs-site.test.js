/**
 * Help site (docs-site/, https://docs.inasuitcase.com): every page builds, no broken internal links or anchors
 * (the build itself refuses them; checked again here on the output), sitemap and robots are valid, every page has
 * its SEO tags, the search index covers every page, and the build refuses a broken link.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, loadContent, SITE } from '../docs-site/build.mjs';
import { renderMarkdown, inline } from '../docs-site/lib/markdown.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const contentDir = path.join(__dirname, '../docs-site/content');
let out;
let result;
const read = (rel) => fs.readFileSync(path.join(out, rel), 'utf8');
const fileOf = (route) => (route === '/' ? 'index.html' : `${route.slice(1)}index.html`);

before(() => {
  out = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-site-'));
  result = build({ outDir: out, today: '2026-11-30' });
});
after(() => fs.rmSync(out, { recursive: true, force: true }));

describe('docs site: build', () => {
  it('builds 25-40 pages, every page in nav.json exactly once', () => {
    const { nav, pages } = loadContent(contentDir);
    assert.ok(result.pages.length >= 25 && result.pages.length <= 40, `${result.pages.length} pages`);
    const listed = nav.flatMap((s) => s.pages);
    assert.equal(new Set(listed).size, listed.length);
    assert.deepEqual([...pages.keys()].filter((k) => k !== 'index').sort(), [...listed].sort());
  });

  it('writes every page, the search page, 404, sitemap and robots', () => {
    for (const p of result.pages) assert.ok(fs.existsSync(path.join(out, fileOf(p.route))), p.route);
    for (const f of ['404.html', 'search/index.html', 'sitemap.xml', 'robots.txt']) assert.ok(fs.existsSync(path.join(out, f)), f);
  });

  it('every page has one h1, a title, a description, a canonical URL and lang', () => {
    for (const p of result.pages) {
      const html = read(fileOf(p.route));
      assert.match(html, /<html lang="en">/);
      assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, `${p.route}: one h1`);
      assert.match(html, /<title>[^<]+Inasuitcase Help Center<\/title>|<title>Inasuitcase Help Center<\/title>/, p.route);
      const desc = html.match(/<meta name="description" content="([^"]+)">/);
      assert.ok(desc && desc[1].length >= 50 && desc[1].length <= 170, `${p.route}: description`);
      assert.ok(html.includes(`<link rel="canonical" href="${SITE.url}${p.route}">`), `${p.route}: canonical`);
    }
    assert.match(read('404.html'), /<meta name="robots" content="noindex, follow">/);
    assert.match(read('search/index.html'), /<meta name="robots" content="noindex, follow">/);
  });

  it('no broken internal links or anchors in the output', () => {
    const htmlFiles = result.files.filter((f) => f.endsWith('.html'));
    const ids = Object.fromEntries(htmlFiles.map((f) => [f, new Set([...read(f).matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]))]));
    let checked = 0;
    for (const f of htmlFiles) {
      for (const [, href] of read(f).matchAll(/\shref="([^"]+)"/g)) {
        if (/^(https?:|mailto:)/.test(href)) continue;
        const [p, hash] = href.split('#');
        const target = !p ? f : p.startsWith('/assets/') ? p.slice(1) : fileOf(p);
        assert.ok(fs.existsSync(path.join(out, target)), `${f}: ${href}`);
        if (hash && target.endsWith('.html')) assert.ok(ids[target].has(hash), `${f}: ${href} (no #${hash})`);
        checked++;
      }
    }
    assert.ok(checked > 1000, `${checked} links checked`);
  });

  it('external links point at the brand hosts or https', () => {
    for (const f of result.files.filter((x) => x.endsWith('.html'))) {
      for (const [, href] of read(f).matchAll(/\shref="(http[^"]+)"/g)) assert.match(href, /^https:\/\//, `${f}: ${href}`);
    }
  });

  it('sitemap.xml lists every page once with absolute https URLs', () => {
    const xml = read('sitemap.xml');
    assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<urlset xmlns="http:\/\/www.sitemaps.org\/schemas\/sitemap\/0.9">/);
    assert.match(xml, /<\/urlset>\n$/);
    const locs = [...xml.matchAll(/<url><loc>([^<]+)<\/loc><lastmod>(\d{4}-\d{2}-\d{2})<\/lastmod><\/url>/g)].map((m) => m[1]);
    assert.equal((xml.match(/<url>/g) || []).length, locs.length, 'every <url> is well formed');
    assert.equal(new Set(locs).size, locs.length);
    assert.deepEqual([...locs].sort(), result.pages.map((p) => SITE.url + p.route).sort());
    for (const l of locs) assert.ok(l.startsWith('https://docs.inasuitcase.com/') && l.endsWith('/'), l);
    assert.ok(!xml.includes('/search/') && !xml.includes('404'));
  });

  it('robots.txt allows crawling and names the sitemap', () => {
    const robots = read('robots.txt');
    assert.match(robots, /^User-agent: \*$/m);
    assert.match(robots, /^Allow: \/$/m);
    assert.match(robots, /^Sitemap: https:\/\/docs\.inasuitcase\.com\/sitemap\.xml$/m);
  });

  it('assets are content-hashed and the search index covers every page', () => {
    for (const k of ['css', 'js', 'favicon', 'index']) assert.match(result.assets[k], /\.[0-9a-f]{10}\.\w+$/, k);
    const index = JSON.parse(read(`assets/${result.assets.index}`));
    assert.deepEqual(index.map((e) => e.u).sort(), result.pages.map((p) => p.route).sort());
    for (const e of index) assert.ok(e.t && e.d && e.x.length > 100, e.u);
    assert.ok(read('index.html').includes(`data-index="/assets/${result.assets.index}"`));
  });

  it('pages work without JavaScript: the menu is a link to #nav, search is a GET form', () => {
    const html = read('contacts/tags/index.html');
    assert.match(html, /<a class="menu-btn" href="#nav"/);
    assert.match(html, /<nav class="sidebar" id="nav"/);
    assert.match(html, /<form class="search" role="search" action="\/search\/" method="get">/);
    assert.match(html, /<a href="\/contacts\/tags\/" aria-current="page">/);
    assert.match(read('search/index.html'), /<div id="all-topics">.*href="\/api\/overview\/"/s);
  });
});

describe('docs site: the build refuses mistakes', () => {
  const tmpContent = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-content-'));
    fs.writeFileSync(path.join(dir, 'nav.json'), JSON.stringify([{ title: 'A', pages: ['a/one'] }]));
    fs.mkdirSync(path.join(dir, 'a'));
    fs.writeFileSync(path.join(dir, 'index.md'), '---\ntitle: Home\ndescription: Home page of the test help site.\n---\n# Home\n\n[One](/a/one/)\n');
    return dir;
  };
  const page = (body) => `---\ntitle: One\ndescription: The first test page of the test help site.\n---\n# One\n\n${body}\n`;

  it('a broken page link', () => {
    const dir = tmpContent();
    fs.writeFileSync(path.join(dir, 'a/one.md'), page('See [missing](/a/two/).'));
    assert.throws(() => build({ contentDir: dir, outDir: path.join(dir, 'out') }), /broken link \/a\/two\//);
  });

  it('a missing anchor', () => {
    const dir = tmpContent();
    fs.writeFileSync(path.join(dir, 'a/one.md'), page('## Here\n\nSee [here](/a/one/#there).'));
    assert.throws(() => build({ contentDir: dir, outDir: path.join(dir, 'out') }), /no #there/);
  });

  it('a page missing from nav.json, and a relative link', () => {
    const dir = tmpContent();
    fs.writeFileSync(path.join(dir, 'a/one.md'), page('[rel](two/)'));
    fs.writeFileSync(path.join(dir, 'a/extra.md'), page('x'));
    assert.throws(() => build({ contentDir: dir, outDir: path.join(dir, 'out') }), /a\/extra\.md is not in nav\.json/);
    fs.rmSync(path.join(dir, 'a/extra.md'));
    assert.throws(() => build({ contentDir: dir, outDir: path.join(dir, 'out') }), /relative link/);
  });
});

describe('docs site: markdown', () => {
  it('escapes HTML, keeps kbd, renders links, code, emphasis', () => {
    assert.equal(inline('<script>x</script>'), '&lt;script&gt;x&lt;/script&gt;');
    assert.equal(inline('<kbd>Ctrl</kbd>+<kbd>J</kbd>'), '<kbd>Ctrl</kbd>+<kbd>J</kbd>');
    assert.equal(inline('**Save** and *then* `a<b`'), '<strong>Save</strong> and <em>then</em> <code>a&lt;b</code>');
    assert.equal(inline('[API](/api/overview/)'), '<a href="/api/overview/">API</a>');
    assert.equal(inline('[Twilio](https://twilio.com)'), '<a href="https://twilio.com" rel="noopener">Twilio</a>');
  });

  it('headings get unique ids; lists nest; tables and callouts render', () => {
    const { html, headings } = renderMarkdown('# T\n\n## Same\n\n## Same\n\n- a\n  - b\n- c\n\n| x | y |\n|---|---|\n| 1 | 2 |\n\n> [!NOTE]\n> Hi');
    assert.deepEqual(headings.map((h) => h.id), ['t', 'same', 'same-2']);
    assert.match(html, /<ul><li>a<ul><li>b<\/li><\/ul><\/li><li>c<\/li><\/ul>/);
    assert.match(html, /<th scope="col">x<\/th>/);
    assert.match(html, /<aside class="callout callout--note" role="note"><p class="callout__title">Note<\/p><p>Hi<\/p><\/aside>/);
  });
});
