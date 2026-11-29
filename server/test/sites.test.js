/** Sites and funnels on a real PostgreSQL: builder API, versions, publish, SSR pages, SEO, sitemap, tracking, custom domains, forms. */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { createWorker } from "../src/events/worker.js";
import { siteConversionHandler } from "../src/memberships/handlers.js";
import { upsertSiteDoc, upsertSitePageDoc, upsertSiteSlugDoc, upsertSiteDomainDoc, upsertUrlRedirectDoc, pruneSiteVisits } from "../src/sites/repo.js";
import { parseSiteInput } from "../src/sites/model.js";
import { createShellLoader } from "../src/sites/shell.js";

const SHELL = '<!doctype html><html><head><meta charset="utf-8"><title>Nirantar</title><script type="module" src="/assets/app.js"></script></head><body><div id="root"></div></body></html>';
const dns = { answers: {}, async resolve4(d) { const a = this.answers[d]; if (!a) { const e = new Error("no"); e.code = "ENOTFOUND"; throw e; } return a; }, async resolve6() { const e = new Error("no"); e.code = "ENODATA"; throw e; } };
const sites = { origin: "https://app.test", shellFile: "", shellUrl: "", domainTargets: ["203.0.113.5"], appHosts: ["app.test"], trackPerIpPerMinute: 60 };
let db;
let app;

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  const config = { logger: false, streamSecret: "s", corsOrigins: [], sites, siteShell: { load: async () => SHELL }, dnsResolver: dns };
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
  await app.ready();
});
after(async () => {
  await app?.close();
  await db?.stop();
});

const call = (method, url, uid = "subAdmin", payload, headers = {}) => app.inject({ method, url, headers: { ...auth(uid), ...headers }, payload });
const page = (id, name, sections = [], seo = {}) => ({ id, name, slug: name.toLowerCase(), seo, sections });
const HERO = { id: "s1", type: "hero", props: { heading: "Grow your clinic", subheading: "Book more patients every month with our proven system for clinics.", button_link: "javascript:alert(1)" }, style: {} };
const FAQ = { id: "s2", type: "faq", props: { items: [{ question: "Is it free?", answer: "Yes, the first month." }] }, style: {} };

describe("model", () => {
  test("site input: external links, types, domains, size", () => {
    assert.deepEqual(parseSiteInput({ name: "Blog", url: "https://x.test" }, { create: true }).cols, { type: null, name: "Blog", url: "https://x.test" });
    assert.throws(() => parseSiteInput({ name: "Bad", url: "javascript:x" }, { create: true }), /web address/);
    assert.throws(() => parseSiteInput({ name: "X", type: "shop" }, { create: true }), /funnel or website/);
    assert.throws(() => parseSiteInput({ domain: { name: "not a domain" } }), /Enter a domain/);
    assert.equal(parseSiteInput({ domain: { name: "https://WWW.Example.com/path" } }).cols.domain.name, "www.example.com");
    assert.throws(() => parseSiteInput({ pages: [{ name: "no id" }] }), /needs an id/);
    assert.throws(() => parseSiteInput({ pages: [{ id: "p1", sections: [{ id: "x", type: "text", props: { body: "a".repeat(950000) } }] }] }), /too large/);
  });

  test("shell loader reads a file, keeps the last good copy, refuses shells without #root", async () => {
    let n = 0;
    const fetchImpl = async () => { n++; return n === 1 ? new Response(SHELL, { headers: { etag: "v1" } }) : n === 2 ? new Response(null, { status: 304 }) : new Response("<html>nope</html>"); };
    const l = createShellLoader({ url: "https://app.test/app.html", fetchImpl });
    assert.equal(await l.load(), SHELL);
    assert.equal(await l.load(), SHELL);
    assert.equal(await l.load(), SHELL); // bad shell -> last good copy
  });
});

describe("builder, versions, publish, public pages", () => {
  let funnel;
  test("create, save with If-Match, versions, restore, permissions", async () => {
    let r = await call("POST", "/v1/accounts/S1/sites", "subAdmin", { type: "funnel", name: "Clinic Funnel", pages: [page("p1", "Home")] });
    assert.equal(r.statusCode, 201, r.body);
    funnel = r.json().site;
    assert.equal(funnel.slug, "clinic-funnel");
    assert.equal(funnel.status, "draft");
    r = await call("POST", "/v1/accounts/S1/sites", "viewer", { type: "funnel", name: "Nope" });
    assert.equal(r.statusCode, 403);
    r = await call("PATCH", `/v1/accounts/S1/sites/${funnel.id}`, "subAdmin", { pages: [page("p1", "Home", [HERO, FAQ], { description: "" }), page("p2", "Thanks")], theme: { primary: "#ff0000" }, status: "published" }, { "if-match": String(funnel.version) });
    assert.equal(r.statusCode, 200, r.body);
    const saved = r.json().site;
    assert.equal(saved.status, "draft"); // server-owned
    assert.equal(saved.pages.length, 2);
    r = await call("PATCH", `/v1/accounts/S1/sites/${funnel.id}`, "subAdmin", { name: "Stale" }, { "if-match": String(funnel.version) });
    assert.equal(r.statusCode, 409);
    r = await call("GET", `/v1/accounts/S1/sites/${funnel.id}/versions`);
    const versions = r.json().versions;
    assert.equal(versions.length, 2);
    assert.deepEqual(versions.map((v) => v.kind), ["save", "save"]);
    r = await call("POST", `/v1/accounts/S1/sites/${funnel.id}/versions/${versions[1].id}/restore`);
    assert.equal(r.json().site.pages.length, 1);
    r = await call("POST", `/v1/accounts/S1/sites/${funnel.id}/versions/${versions[0].id}/restore`);
    assert.equal(r.json().site.pages.length, 2);
    r = await call("GET", "/v1/accounts/S1/sites", "outsider");
    assert.equal(r.statusCode, 403);
    r = await call("GET", "/v1/accounts/S1/sites", "viewer");
    assert.equal(r.json().sites.length, 1);
  });

  test("publish: snapshots sanitised, slug index, SSR HTML with SEO tags, sitemap, page JSON", async () => {
    let r = await call("POST", `/v1/accounts/S1/sites/${funnel.id}/publish`, "viewer");
    assert.equal(r.statusCode, 403);
    r = await call("POST", `/v1/accounts/S1/sites/${funnel.id}/publish`);
    assert.equal(r.statusCode, 200, r.body);
    const out = r.json();
    assert.equal(out.path, "/s/S1/clinic-funnel");
    assert.deepEqual(out.pages, [{ name: "Home", slug: "home" }, { name: "Thanks", slug: "thanks" }]);
    assert.equal(out.site.status, "published");
    r = await app.inject({ method: "GET", url: "/sitesPublic/page?accountId=S1&site=clinic-funnel" });
    const d = r.json();
    assert.equal(d.page.slug, "home");
    assert.equal(d.page.is_home, true);
    assert.equal(d.page.next_page_slug, "thanks");
    assert.equal(d.page.sections[0].props.button_link, ""); // javascript: link removed
    assert.equal(d.tracking, undefined);
    r = await app.inject({ method: "GET", url: "/s/S1/clinic-funnel" });
    assert.equal(r.statusCode, 200);
    assert.match(r.headers["content-type"], /text\/html/);
    const html = r.body;
    assert.match(html, /<title>Home \| Clinic Funnel<\/title>/);
    assert.match(html, /<link rel="canonical" href="https:\/\/app.test\/s\/S1\/clinic-funnel" data-seo \/>/);
    assert.match(html, /<meta name="description" content="Book more patients every month/);
    assert.match(html, /"@type":"FAQPage"/);
    assert.match(html, /<noscript><main><h1>Grow your clinic<\/h1>/);
    assert.match(html, /<script type="application\/json" id="site-page-data">/);
    assert.match(html, /\/assets\/app.js/);
    r = await app.inject({ method: "GET", url: "/s/S1/clinic-funnel/thanks" });
    assert.match(r.body, /<title>Thanks \| Clinic Funnel<\/title>/);
    r = await app.inject({ method: "GET", url: "/s/S1/clinic-funnel/missing" });
    assert.equal(r.statusCode, 404);
    assert.match(r.body, /<title>Page not found<\/title>/);
    r = await app.inject({ method: "GET", url: "/s/S1/clinic-funnel/sitemap.xml" });
    assert.match(r.body, /<loc>https:\/\/app.test\/s\/S1\/clinic-funnel<\/loc>/);
    assert.match(r.body, /<loc>https:\/\/app.test\/s\/S1\/clinic-funnel\/thanks<\/loc>/);
    r = await call("GET", `/v1/accounts/S1/sites/${funnel.id}/versions`);
    assert.equal(r.json().versions[0].kind, "publish");
  });

  test("page views and conversions: once per session, counters and days; housekeeping", async () => {
    const t = (body) => app.inject({ method: "POST", url: "/sitesPublic/track", headers: { "content-type": "text/plain" }, payload: JSON.stringify({ accountId: "S1", siteId: funnel.id, pageId: "p1", event: "view", ...body }) });
    assert.equal((await t({ sessionId: "sess1" })).json().counted, true);
    assert.equal((await t({ sessionId: "sess1" })).json().counted, false);
    assert.equal((await t({ sessionId: "sess2" })).json().counted, true);
    assert.equal((await t({ sessionId: "sess2", pageId: "nope" })).json().counted, false);
    assert.equal((await t({ sessionId: "sess2", accountId: "S2" })).json().counted, false);
    // a form submission made on the page counts one conversion (outbox handler)
    await db.pool.query("INSERT INTO forms (id, sub_account_id, name, steps) VALUES ('f1', 'S1', 'Lead', '[]')");
    await db.pool.query(`INSERT INTO form_submissions (id, sub_account_id, form_id, page) VALUES ('sub1', 'S1', 'f1', $1)`, [JSON.stringify({ site_id: funnel.id, page_id: "p1" })]);
    const w = createWorker({ pool: db.pool, handlers: [siteConversionHandler] });
    while ((await w.runOnce()) > 0);
    const r = await call("GET", `/v1/accounts/S1/sites/${funnel.id}/pages`);
    const p1 = r.json().pages.find((p) => p.page_id === "p1");
    assert.equal(p1.views, 2);
    assert.equal(p1.conversions, 1);
    const day = new Date().toISOString().slice(0, 10);
    assert.deepEqual(p1.daily[day], { views: 2, conversions: 1 });
    const list = await call("GET", "/v1/accounts/S1/sites");
    assert.deepEqual(list.json().stats[funnel.id], { views: 2, conversions: 1 });
    await db.pool.query("UPDATE site_visits SET created_at = now() - interval '40 days' WHERE id = (SELECT id FROM site_visits LIMIT 1)");
    assert.equal(await pruneSiteVisits(db.pool), 1);
  });

  test("slug conflicts, pages removed on republish, unpublish, duplicate, delete", async () => {
    let r = await call("POST", "/v1/accounts/S1/sites", "subAdmin", { type: "website", name: "Clinic Funnel", pages: [page("w1", "Home")] });
    const site2 = r.json().site;
    assert.equal(site2.slug, "clinic-funnel-2");
    r = await call("PATCH", `/v1/accounts/S1/sites/${site2.id}`, "subAdmin", { slug: "clinic-funnel" });
    assert.equal(r.statusCode, 409);
    // remove page p2 and republish: it stops being served
    r = await call("PATCH", `/v1/accounts/S1/sites/${funnel.id}`, "subAdmin", { pages: [page("p1", "Home", [HERO])] });
    await call("POST", `/v1/accounts/S1/sites/${funnel.id}/publish`);
    assert.equal((await app.inject({ method: "GET", url: "/s/S1/clinic-funnel/thanks" })).statusCode, 404);
    r = await call("POST", `/v1/accounts/S1/sites/${funnel.id}/duplicate`);
    assert.equal(r.statusCode, 201);
    const copy = r.json().site;
    assert.equal(copy.status, "draft");
    assert.notEqual(copy.pages[0].id, "p1");
    assert.equal(copy.slug, "clinic-funnel-copy");
    r = await call("POST", `/v1/accounts/S1/sites/${funnel.id}/unpublish`);
    assert.equal(r.json().site.status, "draft");
    assert.equal((await app.inject({ method: "GET", url: "/sitesPublic/page?accountId=S1&site=clinic-funnel" })).statusCode, 404);
    r = await call("DELETE", `/v1/accounts/S1/sites/${copy.id}`, "staff");
    assert.equal(r.statusCode, 403); // delete needs an explicit grant
    r = await call("DELETE", `/v1/accounts/S1/sites/${copy.id}`);
    assert.equal(r.statusCode, 200);
    r = await call("POST", "/v1/accounts/S1/sites", "subAdmin", { name: "Docs", url: "https://docs.test" });
    const link = r.json().site;
    r = await call("POST", `/v1/accounts/S1/sites/${link.id}/publish`);
    assert.equal(r.statusCode, 412);
  });
});

describe("custom domains", () => {
  let site;
  test("claim on publish, DNS verification, Caddy ask, host rendering, robots, sitemap, redirects, release", async () => {
    let r = await call("POST", "/v1/accounts/S1/sites", "subAdmin", { type: "website", name: "Dental Care", pages: [page("h1", "Home", [HERO]), page("h2", "About")], domain: { name: "www.dental.test" } });
    site = r.json().site;
    r = await call("POST", `/v1/accounts/S1/sites/${site.id}/publish`);
    assert.equal(r.json().domain_warning, null);
    r = await call("GET", "/v1/accounts/S1/site-domains/www.dental.test");
    assert.equal(r.json().domain.verified, false);
    assert.equal((await app.inject({ method: "GET", url: "/sitesPublic/domain-check?domain=www.dental.test" })).statusCode, 404);
    dns.answers["www.dental.test"] = ["198.51.100.9"];
    r = await call("POST", `/v1/accounts/S1/sites/${site.id}/domain/verify`);
    assert.equal(r.json().domain.verified, false);
    assert.match(r.json().domain.last_check_error, /points to 198.51.100.9, not to this server/);
    dns.answers["www.dental.test"] = ["203.0.113.5"];
    r = await call("POST", `/v1/accounts/S1/sites/${site.id}/domain/verify`);
    assert.equal(r.json().domain.verified, true);
    assert.equal((await app.inject({ method: "GET", url: "/sitesPublic/domain-check?domain=www.dental.test" })).statusCode, 200);
    assert.equal((await app.inject({ method: "GET", url: "/sitesPublic/domain-check?domain=evil.test" })).statusCode, 404);

    const host = (path) => app.inject({ method: "GET", url: `/sites-host${path}`, headers: { "x-forwarded-host": "www.dental.test" } });
    r = await host("/");
    assert.equal(r.statusCode, 200);
    assert.match(r.body, /<link rel="canonical" href="https:\/\/www.dental.test\/" data-seo \/>/);
    r = await host("/about");
    assert.match(r.body, /href="https:\/\/www.dental.test\/about"/);
    r = await host("/robots.txt");
    assert.match(r.body, /Sitemap: https:\/\/www.dental.test\/sitemap.xml/);
    r = await host("/sitemap.xml");
    assert.match(r.body, /<loc>https:\/\/www.dental.test\/about<\/loc>/);
    // the /s/ link's canonical moves to the verified domain
    r = await app.inject({ method: "GET", url: "/s/S1/dental-care" });
    assert.match(r.body, /href="https:\/\/www.dental.test\/"/);
    // tracking code: in the page JSON on the customer's domain, never inlined in the HTML
    await db.pool.query(`UPDATE sub_accounts SET data = data || '{"external_tracking":{"head_html":"<script>gtag()</script>"}}' WHERE id = 'S1'`);
    r = await app.inject({ method: "GET", url: "/sitesPublic/page?host=www.dental.test" });
    assert.equal(r.json().tracking.head_html, "<script>gtag()</script>");
    r = await host("/");
    assert.doesNotMatch(r.body, /gtag/);
    // URL Redirects (Settings) on the custom domain: a real HTTP redirect
    r = await call("POST", "/v1/accounts/S1/url-redirects", "subAdmin", { path: "/old-page", target_url: "https://new.test/x", code: 302 });
    assert.equal(r.statusCode, 201, r.body);
    r = await host("/old-page");
    assert.equal(r.statusCode, 302);
    assert.equal(r.headers.location, "https://new.test/x");
    // the app's own host is never treated as a customer domain
    r = await app.inject({ method: "GET", url: "/sites-host/", headers: { "x-forwarded-host": "app.test" } });
    assert.equal(r.statusCode, 404);
    // another site cannot take a claimed domain
    r = await call("POST", "/v1/accounts/S1/sites", "subAdmin", { type: "website", name: "Other", pages: [page("o1", "Home")], domain: { name: "www.dental.test" } });
    const other = r.json().site;
    r = await call("POST", `/v1/accounts/S1/sites/${other.id}/publish`);
    assert.equal(r.json().domain_warning, "www.dental.test is already claimed by another site.");
    // removing the domain releases the claim at once
    await call("PATCH", `/v1/accounts/S1/sites/${site.id}`, "subAdmin", { domain: { name: "" } });
    assert.equal((await app.inject({ method: "GET", url: "/sitesPublic/domain-check?domain=www.dental.test" })).statusCode, 404);
    r = await call("POST", `/v1/accounts/S1/sites/${other.id}/publish`);
    assert.equal(r.json().domain_warning, null);
    r = await call("GET", "/v1/accounts/S2/site-domains/www.dental.test", "otherOwner");
    assert.equal(r.json().domain.taken, true);
  });

  test("loader upserts (Firestore documents) serve the same public page", async () => {
    await upsertSiteDoc(db.pool, "fsSite", { sub_account_id: "S2", agency_id: "A2", type: "funnel", name: "Imported", slug: "imp", status: "published", pages: [page("ip1", "Start")], created_at: "2026-01-01T00:00:00Z" });
    await upsertSiteSlugDoc(db.pool, "S2__imp", { sub_account_id: "S2", site_id: "fsSite", slug: "imp", first_page_slug: "start", pages: { start: "ip1" }, nav: [{ name: "Start", slug: "start" }] });
    await upsertSitePageDoc(db.pool, "fsSite_ip1", { sub_account_id: "S2", site_id: "fsSite", page_id: "ip1", site_slug: "imp", site_name: "Imported", site_type: "funnel", name: "Start", slug: "start", seo: { title: "Start here" }, sections: [HERO], published: true, published_at: "2026-02-01T00:00:00Z", views: 7, daily: { "2026-02-01": { views: 7 } } });
    await upsertSiteDomainDoc(db.pool, "imp.example.test", { sub_account_id: "S2", site_id: "fsSite", site_slug: "imp", verified: true });
    await upsertUrlRedirectDoc(db.pool, "rd1", { sub_account_id: "S2", path: "promo", target_url: "https://promo.test", active: true });
    const r = await app.inject({ method: "GET", url: "/sites-host/", headers: { "x-forwarded-host": "imp.example.test" } });
    assert.match(r.body, /<title>Start here<\/title>/);
    const red = await app.inject({ method: "GET", url: "/sites-host/promo", headers: { "x-forwarded-host": "imp.example.test" } });
    assert.equal(red.statusCode, 301);
    assert.equal((await app.inject({ method: "GET", url: "/sitesPublic/domain-check?domain=imp.example.test" })).statusCode, 200);
  });
});

describe("forms (builder writes) and submissions", () => {
  test("create, edit, list, submissions page, delete; site form blocks keep working through /submitForm", async () => {
    let r = await call("POST", "/v1/accounts/S1/forms", "subAdmin", { name: "Contact", steps: [{ id: "st", fields: [{ id: "e", type: "email", label: "Email" }] }], settings: { tags: ["web"] }, submission_count: 99 });
    assert.equal(r.statusCode, 201, r.body);
    const form = r.json().form;
    assert.equal(form.submission_count, 0);
    r = await call("PATCH", `/v1/accounts/S1/forms/${form.id}`, "subAdmin", { name: "Contact us", status: "active" });
    assert.equal(r.json().form.name, "Contact us");
    assert.equal(r.json().form.steps.length, 1);
    r = await app.inject({ method: "POST", url: "/submitForm", headers: { "x-forwarded-for": "10.9.9.9" }, payload: { accountId: "S1", formId: form.id, answers: { e: "visitor@x.test" }, _t: 5000 } });
    assert.equal(r.statusCode, 200, r.body);
    r = await call("GET", `/v1/accounts/S1/forms/${form.id}/submissions?limit=1`);
    assert.equal(r.json().submissions[0].email, "visitor@x.test");
    r = await call("GET", "/v1/accounts/S1/forms");
    assert.ok(r.json().forms.some((f) => f.id === form.id && f.submission_count === 1));
    r = await call("GET", "/v1/accounts/S1/custom-fields?object_type=contact");
    assert.equal(r.statusCode, 200);
    r = await call("DELETE", `/v1/accounts/S1/forms/${form.id}`);
    assert.equal(r.statusCode, 200);
  });
});
