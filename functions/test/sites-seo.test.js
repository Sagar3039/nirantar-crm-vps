/** Sites: search and share markup of published pages (seo.js) and the page HTML / sitemap routes of sitesPublic. */
const test = require("node:test");
const assert = require("node:assert");
const { store, fakeDb, stub, stubFirestoreSdk } = require("./helpers/fakeFirestore");

stubFirestoreSdk();
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });
stub("../src/lib/rateLimit.js", { enforceRateLimit: async () => {} });
stub("../src/email.js", { sendEmailInternal: async () => ({ ok: true }) });

const S = require("../src/sites/seo");
const { _internal: api } = require("../src/sites/api");

const SHELL = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>Nirantar</title>
    <script type="module" src="/assets/index-abc.js"></script>
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>`;

const SITE = {
  sub_account_id: "s1",
  type: "website",
  name: "Acme Dental",
  slug: "acme",
  theme: { primary: "#2563eb" },
  pages: [
    {
      id: "p1", name: "Home", slug: "home", seo: { title: "Acme Dental | Family dentist", description: "Gentle family dentistry in Springfield.", og_image: "https://cdn.acme.com/share.png" },
      sections: [
        { id: "h", type: "hero", props: { heading: "Smiles for the whole family", subheading: "Open six days a week, with evening appointments for busy families." } },
        { id: "f", type: "faq", props: { heading: "Questions", items: [{ q: "Do you take new patients?", a: "Yes, book online." }, { q: "<b>Parking?</b>", a: "Free parking behind the clinic." }] } },
      ],
    },
    { id: "p2", name: "Services", slug: "services", sections: [{ id: "t", type: "text", props: { heading: "Services", body: "<p>Cleanings & whitening</p>" } }] },
    { id: "p3", name: "Thanks", slug: "thanks", seo: { noindex: true }, sections: [] },
  ],
};

let fetches = [];
function fakeFetch(status = 200, body = SHELL, etag = '"v1"') {
  return async (url, opts = {}) => {
    fetches.push({ url, headers: opts.headers || {} });
    if (opts.headers?.["If-None-Match"] === etag) return { status: 304, ok: false, headers: { get: () => etag }, text: async () => "" };
    return { status, ok: status >= 200 && status < 300, headers: { get: (k) => (k.toLowerCase() === "etag" ? etag : null) }, text: async () => body };
  };
}

async function publish(site = SITE) {
  store.clear();
  fetches = [];
  api.resetShellCache();
  store.set("SubAccount/s1", { agency_id: "ag1", name: "Acme" });
  store.set("Users/owner", { status: "active", agency_id: "ag1", role: "agency_owner" });
  store.set("Site/site1", JSON.parse(JSON.stringify(site)));
  return api.publishSiteHandler({ auth: { uid: "owner" }, data: { accountId: "s1", siteId: "site1" } });
}

test("seo helpers: addresses, text, FAQ and escaping", () => {
  assert.equal(S.pageUrl({ origin: "https://app.x", accountId: "s1", siteSlug: "acme", pageSlug: "home", isHome: true }), "https://app.x/s/s1/acme");
  assert.equal(S.pageUrl({ origin: "https://app.x", accountId: "s1", siteSlug: "acme", pageSlug: "services", isHome: false }), "https://app.x/s/s1/acme/services");
  assert.equal(S.pageUrl({ origin: "https://app.x", accountId: "s1", siteSlug: "acme", pageSlug: "services", domain: "www.acme.com" }), "https://www.acme.com/services");
  assert.equal(S.pageUrl({ domain: "www.acme.com", isHome: true }), "https://www.acme.com/");

  const text = S.sectionText(SITE.pages[0].sections);
  assert.deepEqual(text[0], { level: 1, text: "Smiles for the whole family" });
  assert.ok(text.some((t) => t.level === 3 && t.text === "Parking?"), "item questions become h3 without their markup");
  assert.deepEqual(S.faqPairs(SITE.pages[0].sections).map((p) => p.q), ["Do you take new patients?", "Parking?"]);

  const xml = S.sitemapXml([{ loc: "https://a.com/?x=1&y=<2>", lastmod: "2026-11-18T10:00:00Z" }]);
  assert.match(xml, /<loc>https:\/\/a\.com\/\?x=1&amp;y=&lt;2&gt;<\/loc>/);
  assert.match(xml, /<lastmod>2026-11-18<\/lastmod>/);
  assert.equal(S.renderSiteHtml("<html>no root</html>", { data: {}, url: "x" }), null, "an unexpected shell is refused");
});

test("sitePageHtml: the page HTML carries its own head tags, noscript text and data", async () => {
  await publish();
  const out = await api.sitePageHtml({ accountId: "s1", site: "acme" }, { fetchImpl: fakeFetch() });
  assert.equal(out.status, 200);
  assert.match(out.type, /text\/html/);
  const html = out.body;
  assert.equal(html.match(/<title>/g).length, 1);
  assert.ok(html.includes("<title>Acme Dental | Family dentist</title>"));
  assert.ok(html.includes('<meta name="description" content="Gentle family dentistry in Springfield." data-seo />'));
  assert.ok(html.includes('<link rel="canonical" href="https://nirantarcrm.web.app/s/s1/acme" data-seo />'), "the first page's address is the site root");
  assert.ok(html.includes('<meta property="og:image" content="https://cdn.acme.com/share.png" data-seo />'));
  assert.ok(html.includes('<meta property="og:site_name" content="Acme Dental" data-seo />'));
  assert.ok(!/nirantar/i.test(html.replace(/https:\/\/nirantarcrm\.web\.app/g, "").replace(/<title>Nirantar<\/title>/, "")), "no Nirantar branding in the business's page");
  const ld = JSON.parse(html.match(/<script type="application\/ld\+json" data-seo>([\s\S]*?)<\/script>/)[1]);
  assert.deepEqual(ld["@graph"].map((g) => g["@type"]), ["WebSite", "WebPage", "FAQPage"]);
  assert.ok(html.includes("<noscript><main><h1>Smiles for the whole family</h1>"));
  assert.ok(html.includes('<nav aria-label="Pages">'), "website pages link each other for crawlers");
  const data = JSON.parse(html.match(/<script type="application\/json" id="site-page-data">([\s\S]*?)<\/script>/)[1]);
  assert.equal(data.page.slug, "home");
  assert.equal(data.page.is_home, true);
  assert.equal(data.site.domain, "");
  assert.ok(!html.includes("</script><script"), "embedded JSON cannot close its script early");

  const services = await api.sitePageHtml({ accountId: "s1", site: "acme", page: "services" }, { fetchImpl: fakeFetch() });
  assert.ok(services.body.includes("<title>Services | Acme Dental</title>"), "page name + site name when no title is set");
  assert.ok(services.body.includes('href="https://nirantarcrm.web.app/s/s1/acme/services"'));
  assert.ok(services.body.includes("<p>Cleanings &amp; whitening</p>"), "text is escaped, markup dropped");

  const hidden = await api.sitePageHtml({ accountId: "s1", site: "acme", page: "thanks" }, { fetchImpl: fakeFetch() });
  assert.ok(hidden.body.includes('<meta name="robots" content="noindex, nofollow" data-seo />'), "Hide from search engines");
});

test("sitePageHtml: unknown pages answer 404 with noindex; the shell is revalidated, never stale", async () => {
  await publish();
  const missing = await api.sitePageHtml({ accountId: "s1", site: "acme", page: "nope" }, { fetchImpl: fakeFetch() });
  assert.equal(missing.status, 404);
  assert.ok(missing.body.includes('<meta name="robots" content="noindex, nofollow" data-seo />'));
  assert.ok(!missing.body.includes("site-page-data"));
  assert.equal((await api.sitePageHtml({ accountId: "s9", site: "acme" }, { fetchImpl: fakeFetch() })).status, 404);

  fetches = [];
  const f = fakeFetch();
  await api.sitePageHtml({ accountId: "s1", site: "acme" }, { fetchImpl: f });
  assert.equal(fetches.at(-1).headers["If-None-Match"], '"v1"', "the cached shell is revalidated with its ETag");
  const failing = async () => { throw new Error("network down"); };
  assert.equal((await api.sitePageHtml({ accountId: "s1", site: "acme" }, { fetchImpl: failing })).status, 200, "a failed check falls back to the last good shell");
  api.resetShellCache();
  assert.equal((await api.sitePageHtml({ accountId: "s1", site: "acme" }, { fetchImpl: failing })).status, 503, "no shell at all: 503, never a broken page");
});

test("a verified custom domain becomes the canonical address and the sitemap host", async () => {
  await publish({ ...SITE, domain: { name: "www.acme.com" } });
  store.set("SiteDomain/www.acme.com", { ...store.get("SiteDomain/www.acme.com"), verified: true });
  const out = await api.sitePageHtml({ accountId: "s1", site: "acme", page: "services" }, { fetchImpl: fakeFetch() });
  assert.ok(out.body.includes('<link rel="canonical" href="https://www.acme.com/services" data-seo />'));

  const byHost = await api.siteSitemap({ host: "www.acme.com" });
  assert.equal(byHost.status, 200);
  assert.match(byHost.type, /application\/xml/);
  const locs = [...byHost.body.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.deepEqual(locs, ["https://www.acme.com/", "https://www.acme.com/services"], "noindex pages are left out");
  assert.equal((await api.siteSitemap({ host: "unknown.example.com" })).status, 404);
  assert.equal((await api.siteSitemap({ host: "nirantarcrm.web.app" })).status, 404, "the app's own host has no site sitemap");
});

test("sitesPublicHandler routes /s/ pages and sitemaps (Hosting rewrites keep the full path)", async () => {
  await publish();
  const sitemap = await api.siteSitemap({ accountId: "s1", site: "acme" });
  assert.deepEqual([...sitemap.body.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]), ["https://nirantarcrm.web.app/s/s1/acme", "https://nirantarcrm.web.app/s/s1/acme/services"]);

  const call = async (path, query = {}, headers = {}) => {
    const res = { headers: {}, statusCode: 0, body: null, set(k, v) { this.headers[k] = v; return this; }, status(c) { this.statusCode = c; return this; }, send(b) { this.body = b; return this; }, json(b) { this.body = b; return this; } };
    await api.sitesPublicHandler({ method: "GET", path, query, headers, get: (k) => headers[k.toLowerCase()] }, res);
    return res;
  };
  const xml = await call("/s/s1/acme/sitemap.xml");
  assert.equal(xml.statusCode, 200);
  assert.match(xml.headers["Content-Type"], /xml/);
  const viaApi = await call("/api/sitesPublic/sitemap.xml", {}, { "x-forwarded-host": "nirantarcrm.web.app" });
  assert.equal(viaApi.statusCode, 404);
  const json = await call("/page", { accountId: "s1", site: "acme" });
  assert.equal(json.statusCode, 200);
  assert.equal(json.body.page.is_home, true, "the JSON API still answers as before");
});
