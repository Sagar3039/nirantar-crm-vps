/**
 * Search engine and link-preview markup for the public pages:
 *  - every marketing / sign-in page has its own title, description, canonical, share tags and valid JSON-LD
 *  - sitemap.xml lists exactly those pages, robots.txt points at it and blocks none of them
 *  - the build prerenders each page into the shell (vite-plugin-seo.js) with its content and one <title>
 *  - firebase.json serves them, sends app / private URLs to the neutral app.html shell with noindex, and
 *    never noindexes a public page
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { MARKETING_PATHS } from '../src/lib/publicPaths.js';
import { SITE_ORIGIN, headTags, headHtml, jsonLdText, absoluteUrl, canonicalPath } from '../src/lib/seo.js';
import { MARKETING_META, AUTH_META, SITEMAP_PATHS, marketingHead, authHead, faqPairs } from '../src/pages/landing/meta.js';
import { LANDING_PRICES } from '../src/lib/landingPlanPrices.js';
import { renderMarketingPage, renderAuthPage, render404Page, htmlFileFor, hostGuard, bootHead, bootScript, BOOT_SCRIPT_PATH } from '../vite-plugin-seo.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const pageHtml = (route) => read(path.join('src/pages/landing', MARKETING_META[route].file));

const tagsOf = (head) => Object.fromEntries(head.tags.filter((t) => t.tag !== 'script').map((t) => [t.attrs.name || t.attrs.property || t.attrs.rel, t.attrs.content || t.attrs.href]));
const ldOf = (head) => head.tags.filter((t) => t.tag === 'script').map((t) => JSON.parse(t.text));

describe('seo: page metadata', () => {
  const heads = {
    ...Object.fromEntries(MARKETING_PATHS.map((p) => [p, marketingHead(p, pageHtml(p))])),
    ...Object.fromEntries(Object.keys(AUTH_META).map((p) => [p, authHead(p)])),
  };

  it('meta.js covers every marketing route', () => {
    assert.deepEqual(Object.keys(MARKETING_META).sort(), [...MARKETING_PATHS].sort());
  });

  it('titles and descriptions are unique and fit in search results', () => {
    const titles = new Set();
    const descriptions = new Set();
    for (const [route, head] of Object.entries(heads)) {
      const t = tagsOf(head);
      assert.ok(head.title.length >= 15 && head.title.length <= 60, `${route}: title is ${head.title.length} characters`);
      assert.ok(t.description.length >= 50 && t.description.length <= 160, `${route}: description is ${t.description.length} characters`);
      assert.ok(!titles.has(head.title), `${route}: duplicate title`);
      assert.ok(!descriptions.has(t.description), `${route}: duplicate description`);
      titles.add(head.title);
      descriptions.add(t.description);
    }
  });

  it('canonical, og:url and twitter tags agree and are absolute', () => {
    for (const [route, head] of Object.entries(heads)) {
      const t = tagsOf(head);
      // sign-in and sign-up are on the CRM's own address
      const auth = route === '/login' || route === '/signup';
      assert.equal(t.canonical, auth ? `https://crm.inasuitcase.com${route}` : absoluteUrl(route), route);
      assert.equal(t['og:url'], t.canonical, route);
      assert.equal(t['og:title'], head.title, route);
      assert.equal(t['twitter:title'], head.title, route);
      assert.equal(t['twitter:card'], 'summary_large_image', route);
      assert.match(t['og:image'], /^https:\/\/.+\.png$/, route);
      assert.match(t.robots, /^index, follow/, route);
    }
  });

  it('every marketing page has Organization, WebSite and WebPage JSON-LD; inner pages a breadcrumb', () => {
    for (const route of MARKETING_PATHS) {
      const [ld] = ldOf(heads[route]);
      assert.equal(ld['@context'], 'https://schema.org');
      const types = ld['@graph'].map((g) => [].concat(g['@type'])).flat();
      for (const type of ['Organization', 'WebSite', 'WebPage']) assert.ok(types.includes(type), `${route}: ${type}`);
      const page = ld['@graph'].find((g) => [].concat(g['@type']).includes('WebPage'));
      assert.equal(page.url, absoluteUrl(route));
      if (route !== '/') assert.equal(page.breadcrumb.itemListElement.at(-1).item, absoluteUrl(route), route);
    }
  });

  it('pricing JSON-LD offers match the prices on the page', () => {
    const [ld] = ldOf(heads['/pricing']);
    const app = ld['@graph'].find((g) => g['@type'] === 'SoftwareApplication');
    assert.deepEqual(app.offers.map((o) => Number(o.price)).sort((a, b) => a - b), Object.values(LANDING_PRICES).map((p) => p.monthly).sort((a, b) => a - b));
  });

  it('the FAQ page carries every question it shows', () => {
    const pairs = faqPairs(pageHtml('/faq'));
    assert.ok(pairs.length >= 10, `${pairs.length} questions`);
    const [ld] = ldOf(heads['/faq']);
    const page = ld['@graph'].find((g) => [].concat(g['@type']).includes('FAQPage'));
    assert.equal(page.mainEntity.length, pairs.length);
    for (const q of page.mainEntity) assert.ok(q.name && q.acceptedAnswer.text && !/[<>]/.test(q.acceptedAnswer.text), q.name);
  });

  it('JSON-LD and attributes cannot break out of the head', () => {
    assert.ok(!jsonLdText({ a: '</script><script>alert(1)</script>' }).includes('</script'));
    const html = headHtml(headTags({ title: 'A "quoted" <b>title</b>', description: 'x" onload="y', path: '/x' }));
    assert.ok(!html.includes('<b>') && !html.includes('" onload='), html);
  });

  it('canonical paths drop queries, hashes and trailing slashes', () => {
    assert.equal(canonicalPath('/pricing/?a=1#usage'), '/pricing');
    assert.equal(canonicalPath('/'), '/');
    assert.equal(absoluteUrl('/faq'), `${SITE_ORIGIN}/faq`);
  });
});

describe('seo: sitemap.xml and robots.txt', () => {
  const sitemap = read('public/sitemap.xml');
  const robots = read('public/robots.txt');
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);

  it('the sitemap lists every public page once, at its canonical URL', () => {
    assert.deepEqual([...locs].sort(), SITEMAP_PATHS.map((p) => absoluteUrl(p)).sort());
    assert.equal(new Set(locs).size, locs.length);
    for (const m of sitemap.matchAll(/<lastmod>([^<]+)<\/lastmod>/g)) assert.match(m[1], /^\d{4}-\d{2}-\d{2}$/);
  });

  it('robots.txt points at the sitemap and blocks no public page', () => {
    assert.ok(robots.includes(`Sitemap: ${SITE_ORIGIN}/sitemap.xml`));
    assert.ok(robots.includes(`Sitemap: ${SITE_ORIGIN}/help-desk/sitemap.xml`), 'the help center sitemap (Caddy -> the API)');
    assert.match(robots, /^Allow: \/api\/v1\/public\/help\/$/m, 'crawlers may read the help center articles while rendering');
    const disallow = [...robots.matchAll(/^Disallow:\s*(\S+)/gm)].map((m) => m[1]);
    for (const p of [...SITEMAP_PATHS, '/s/acct/site', '/book/acct/intro', '/assets/x.js', '/taste/assets/system.css', '/widget/chat.js']) {
      for (const rule of disallow) {
        const re = new RegExp(`^${rule.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$')}`);
        assert.ok(!re.test(p), `${p} is blocked by Disallow: ${rule}`);
      }
    }
  });

  it('llms.txt links every marketing page', () => {
    const llms = read('public/llms.txt');
    for (const p of MARKETING_PATHS.filter((x) => x !== '/')) assert.ok(llms.includes(absoluteUrl(p)), p);
  });
});

describe('seo: prerendered HTML (vite-plugin-seo.js)', () => {
  const shell = read('index.html');

  it('maps routes to the files Hosting serves with cleanUrls', () => {
    assert.equal(htmlFileFor('/'), 'index.html');
    assert.equal(htmlFileFor('/pricing'), 'pricing.html');
    assert.equal(htmlFileFor('/product/inbox'), 'product/inbox.html');
  });

  for (const route of MARKETING_PATHS) {
    it(`${route}: content, one title, head tags and kit styles`, () => {
      const html = renderMarketingPage(shell, route, pageHtml(route));
      assert.equal(html.match(/<title>/g).length, 1);
      assert.ok(html.includes(`<title>${MARKETING_META[route].title.replace(/&/g, '&amp;')}</title>`));
      assert.ok(html.includes(`<link rel="canonical" href="${absoluteUrl(route)}" data-seo />`));
      assert.ok(html.includes(`data-prerendered="${route}"`));
      assert.match(html, /<main id="top"[^>]*>/);
      assert.equal((html.match(/<h1[ >]/g) || []).length, 1, 'one h1');
      assert.ok(html.includes('data-taste-tokens'));
      assert.ok(html.includes('rel="stylesheet" href="/taste/assets/system.css"'));
      assert.ok(html.includes('<html lang="en" data-type="software"'));
      assert.ok(!html.includes('fonts.googleapis.com'), 'no third-party font CSS');
    });
  }

  it('sign-in pages get their own head tags and no page content', () => {
    for (const route of Object.keys(AUTH_META)) {
      const html = renderAuthPage(shell, route);
      assert.ok(html.includes(`<title>${AUTH_META[route].title}</title>`));
      assert.ok(html.includes('<div id="root"></div>'));
    }
  });

  it('the host guard marks only hosts that are not the app', () => {
    const script = hostGuard('app.example.com').match(/<script>([\s\S]*?)<\/script>/)[1];
    const run = (hostname) => {
      const attrs = {};
      vm.runInNewContext(script, { location: { hostname }, document: { documentElement: { setAttribute: (k, v) => { attrs[k] = v; } } } });
      return 'data-site-host' in attrs;
    };
    for (const h of ['nirantarcrm.web.app', 'nirantarcrm.firebaseapp.com', 'localhost', 'app.example.com']) assert.equal(run(h), false, h);
    for (const h of ['www.acme.com', 'acme.com']) assert.equal(run(h), true, h);
  });

  it('the head scripts are served from /boot.js, never inline (the staff CSP has no unsafe-inline)', () => {
    const head = bootHead('app.example.com');
    assert.equal(BOOT_SCRIPT_PATH, '/boot.js');
    assert.ok(head.includes('<script src="/boot.js"></script>'));
    assert.equal((head.match(/<script/g) || []).length, 1, 'only the external script tag');
    assert.match(head, /<style>html\[data-site-host\]/);
    // the file holds both scripts and runs: host guard (marks a customer host), theme boot (never throws)
    const attrs = {};
    vm.runInNewContext(bootScript('app.example.com'), {
      location: { hostname: 'www.acme.com', pathname: '/account/a1/contacts' },
      localStorage: { getItem: () => 'light' },
      document: { documentElement: { setAttribute: (k, v) => { attrs[k] = v; } } },
    });
    assert.ok('data-site-host' in attrs);
  });

  it('the static 404 page is noindex and links back into the site', () => {
    const html = render404Page();
    assert.ok(html.includes('<meta name="robots" content="noindex, nofollow" />'));
    assert.ok(html.includes('<h1>Page not found</h1>'));
    assert.ok(html.includes('href="/"') && !html.includes('<script'));
  });

  it('index.html (the shell) carries no page-specific tags', () => {
    assert.ok(!/<meta name="description"|rel="canonical"|og:/.test(shell));
    assert.ok(!shell.includes('fonts.googleapis.com'));
    assert.ok(shell.includes('<div id="root"></div>'));
  });
});

/** Firebase Hosting glob subset used in firebase.json: **, *, @(a|b) and !(a|b) (a whole last segment). */
function globToRegExp(glob) {
  const alt = (body) => body.split('|').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')).join('|');
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') { re += '.*'; i++; }
    else if (c === '*') re += '[^/]*';
    else if ((c === '@' || c === '!') && glob[i + 1] === '(') {
      const end = glob.indexOf(')', i);
      const body = alt(glob.slice(i + 2, end));
      re += c === '@' ? `(?:${body})` : `(?!(?:${body})$)[^/]*`;
      i = end;
    } else re += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

describe('seo: firebase.json hosting', () => {
  const hosting = JSON.parse(read('firebase.json')).hosting;
  const noindexGlobs = hosting.headers.filter((h) => h.headers.some((x) => x.key === 'X-Robots-Tag' && /noindex/.test(x.value))).map((h) => globToRegExp(h.source));
  const noindexed = (p) => noindexGlobs.some((re) => re.test(p));

  const rewriteFor = (p) => hosting.rewrites.find((r) => globToRegExp(r.source).test(p));

  it('serves prerendered pages by clean URL and the rest from the neutral shell', () => {
    assert.equal(hosting.cleanUrls, true);
    assert.equal(hosting.trailingSlash, false);
    assert.equal(rewriteFor('/s/acct/site').function, 'sitesPublic', '/s/** goes to sitesPublic');
    assert.equal(rewriteFor('/s/acct/site/sitemap.xml').function, 'sitesPublic');
    assert.ok(!hosting.rewrites.some((r) => r.destination === '/index.html'), 'the home page is never the fallback');
  });

  it('every app and visitor route reaches the SPA shell, dotted tokens included', () => {
    const app = read('src/App.jsx');
    const routes = [...app.matchAll(/<Route path="(\/[^"]*)"/g)].map((m) => m[1].replace(/:[^/]+/g, 'x1'));
    const extra = ['/appointment/appt123.Zm9vYmFy_-', '/join/inv_abc-DEF_1', '/sign/AbC-dEf_123', '/pay/invoice/0a1b2c', '/book/acct/discovery-call', '/my-landing-page', '/dashboard'];
    for (const p of [...routes, ...extra]) {
      if (p.startsWith('/s/')) continue;
      assert.equal(rewriteFor(p)?.destination, '/app.html', `${p} must load the app`);
    }
  });

  it('file-like URLs that do not exist get a real 404 (no rewrite matches them)', () => {
    for (const p of ['/.well-known/ai-catalog.json', '/llms-full.txt', '/wp-login.php', '/assets/old-chunk-abc.js']) {
      assert.equal(rewriteFor(p), undefined, p);
    }
  });

  it('noindexes the signed-in app and private links', () => {
    const app = read('src/App.jsx');
    const routes = [...app.matchAll(/<Route path="(\/[^"]*)"/g)].map((m) => m[1].replace(/:[^/]+/g, 'x'));
    // The help center (/help-desk, its categories and articles) is public; its search results, the contact form and the
    // survey links stay out of search results.
    const helpCenter = (p) => p === '/help-desk' || p.startsWith('/help-desk/categories/') || p.startsWith('/help-desk/articles/');
    const publicRoutes = (p) => p === '/login' || p === '/signup' || p.startsWith('/book') || p.startsWith('/s/') || helpCenter(p);
    for (const r of routes.filter((p) => !publicRoutes(p))) assert.ok(noindexed(r), `${r} should send X-Robots-Tag: noindex`);
    for (const r of ['/account/a1/dashboard', '/platform/settings', '/taste/assets/ui/index.html', '/widget/frame.html']) assert.ok(noindexed(r), r);
    for (const r of ['/help-desk/contact', '/help-desk/feedback/c1.abc-DEF_1', '/help-desk/search']) assert.ok(noindexed(r), r);
  });

  it('the help center home, categories and articles are indexable', () => {
    for (const p of ['/help-desk', '/help-desk/categories/contacts', '/help-desk/articles/import-contacts-from-a-csv-file']) assert.equal(noindexed(p), false, p);
  });

  it('never noindexes a public page', () => {
    for (const p of [...SITEMAP_PATHS, '/book/acct/intro', '/booking/intro', '/s/acct/site', '/s/acct/site/thanks', '/my-landing-page']) {
      assert.equal(noindexed(p), false, p);
    }
  });
});
