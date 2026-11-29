/**
 * Public site rendering (no sign-in): the VPS port of the Firebase `sitesPublic` function, server-side rendered.
 *
 *   GET  /sitesPublic/page?accountId&site&page | ?host&page    page data (JSON) as Firebase answered it
 *   POST /sitesPublic/track {accountId,siteId,pageId,sessionId,event}   view / conversion, once per session (60/min/IP)
 *   GET  /sitesPublic/sitemap.xml?host                          sitemap of a verified custom domain
 *   GET  /sitesPublic/domain-check?domain=                      Caddy on-demand TLS `ask`: 200 when verified, else 404
 *   GET  /s/:accountId/:site[/:page]                            the page as HTML (Caddy routes /s/* here)
 *   GET  /s/:accountId/:site/sitemap.xml
 *   GET  /sites-host/*                                          a customer's own domain (Caddy's catch-all https://
 *                                                               block rewrites every non-file path to /sites-host/...
 *                                                               and passes the visitor's host in X-Forwarded-Host):
 *                                                               page HTML, real 301 / 302 for URL Redirects,
 *                                                               /robots.txt, /sitemap.xml
 *
 * HTML = the SPA shell (shell.js) with the page's title, description, canonical, robots, Open Graph / Twitter tags,
 * JSON-LD, a <noscript> text copy and the page data inline (vendored functions/src/sites/seo.js), so crawlers get the
 * content and the browser paints without a second request; the React app (PublicSitePage) takes over from there.
 * Agency tracking code (Settings > External Tracking) is never put into the HTML by the server: the app adds it only
 * on a customer's own domain, as before.
 */
import { withTx } from "../db/tx.js";
import { clientIp, hit, ipHash } from "../lib/rateLimit.js";
import { isId } from "../lib/ids.js";
import { B, S } from "./vendor/index.js";
import * as R from "./repo.js";
import { sitesConfig } from "./config.js";
import { createShellLoader } from "./shell.js";

function parseBody(raw) {
  let b = raw;
  if (Buffer.isBuffer(b)) b = b.toString("utf8");
  if (typeof b === "string") {
    if (b.length > 64 * 1024) return null;
    try { b = JSON.parse(b); } catch { return null; }
  }
  return b && typeof b === "object" && !Array.isArray(b) ? b : null;
}

const json = (reply, out) => {
  reply.header("cache-control", out.cache || "no-store");
  return reply.code(out.status).send(out.body);
};
const text = (reply, out) => {
  reply.header("cache-control", out.cache || "no-store");
  reply.type(out.type);
  return reply.code(out.status).send(out.body);
};

/** The visitor's host: Caddy's X-Forwarded-Host (custom domains), else Host. Lower-case, no port. */
export function visitorHost(req) {
  const h = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim().toLowerCase();
  return h.replace(/:\d+$/, "");
}

export function sitesPublicRoutes(app, { pool, config = sitesConfig(), shell = null, log = () => {} }) {
  const shellLoader = shell || createShellLoader({ file: config.shellFile, url: config.shellUrl, log });
  const origin = config.origin;

  const pageLink = (d, slug, isHome) => S.pageUrl({ origin, accountId: d.account_id, siteSlug: d.site.slug, pageSlug: slug, isHome, domain: d.site.domain });

  /** The page HTML (or a 404 page) for a getPublicPage result. `onDomain`: links stay on the customer's domain. */
  async function pageHtml(out) {
    const html = await shellLoader.load();
    if (!html) return { status: 503, type: "text/plain; charset=utf-8", body: "This page is temporarily unavailable. Try again in a moment." };
    if (out.status !== 200 || out.body.redirect) {
      return { status: out.status === 400 ? 404 : out.status === 200 ? 404 : out.status, type: "text/html; charset=utf-8", cache: "public, max-age=30, s-maxage=60", body: S.renderSiteHtml(html, { notFound: true }) || html };
    }
    const d = out.body;
    const url = pageLink(d, d.page.slug, d.page.is_home);
    const homeUrl = pageLink(d, "", true);
    const nav = d.site.type === "website" ? d.site.nav || [] : [];
    const links = nav.length > 1 ? nav.map((n, i) => ({ name: n.name, href: pageLink(d, n.slug, i === 0) })) : [];
    const { tracking: _t, ...embedded } = d; // never inline the agency's tracking code
    return { status: 200, type: "text/html; charset=utf-8", cache: out.cache, body: S.renderSiteHtml(html, { data: embedded, url, homeUrl, links }) || html };
  }

  async function sitemap({ accountId, site, host }) {
    const found = await R.resolveSite(pool, { accountId, site, host });
    if (!found) return { status: 404, type: "text/plain; charset=utf-8", cache: "public, max-age=60, s-maxage=300", body: "No published site here." };
    const pages = await R.sitemapPages(pool, found);
    const entries = pages.map((p) => ({ loc: S.pageUrl({ origin, accountId: found.acc, siteSlug: found.siteSlug, pageSlug: p.slug, isHome: p.isHome, domain: found.domain }), lastmod: p.lastmod }));
    return { status: 200, type: "application/xml; charset=utf-8", cache: "public, max-age=600, s-maxage=3600", body: S.sitemapXml(entries) };
  }

  const guarded = (fn) => async (req, reply) => {
    try {
      return await fn(req, reply);
    } catch (err) {
      req.log?.error?.(err);
      return reply.code(500).header("cache-control", "no-store").send({ error: "Something went wrong. Try again." });
    }
  };

  app.get("/sitesPublic/page", guarded(async (req, reply) => {
    const q = req.query || {};
    return json(reply, await R.getPublicPage(pool, { accountId: q.accountId, site: q.site, page: q.page, host: q.host }));
  }));

  app.post("/sitesPublic/track", { bodyLimit: 128 * 1024 }, guarded(async (req, reply) => {
    const body = parseBody(req.body);
    if (!body) return json(reply, { status: 400, body: { error: "Invalid request." } });
    if (!isId(String(body.accountId || ""))) return json(reply, { status: 400, body: { error: "accountId is required." } });
    if (!(await hit(pool, "site_track", ipHash(clientIp(req)), config.trackPerIpPerMinute)).ok) return json(reply, { status: 429, body: { ok: false } });
    const counted = await withTx(pool, { type: "system", id: "site_track" }, (db) => R.recordSiteEvent(db, { accountId: String(body.accountId), siteId: body.siteId, pageId: body.pageId, sessionId: body.sessionId, event: body.event }));
    return json(reply, { status: 200, body: { ok: true, counted } });
  }));

  app.get("/sitesPublic/sitemap.xml", guarded(async (req, reply) => text(reply, await sitemap({ host: String(req.query?.host || "") || visitorHost(req) }))));

  // Caddy on-demand TLS: only verified site domains get a certificate.
  app.get("/sitesPublic/domain-check", guarded(async (req, reply) => {
    const ok = await R.domainAllowed(pool, String(req.query?.domain || ""));
    return reply.code(ok ? 200 : 404).header("cache-control", "no-store").send(ok ? "ok" : "unknown domain");
  }));

  app.get("/s/:accountId/:site/sitemap.xml", guarded(async (req, reply) => text(reply, await sitemap({ accountId: req.params.accountId, site: req.params.site }))));

  const sPage = guarded(async (req, reply) => {
    const { accountId, site, page = "" } = req.params;
    const out = await R.getPublicPage(pool, { accountId, site, page });
    return text(reply, await pageHtml(out));
  });
  app.get("/s/:accountId/:site", sPage);
  app.get("/s/:accountId/:site/:page", sPage);

  /* ---- a customer's own domain ------------------------------------------------------------------------------- */
  app.get("/sites-host/*", guarded(async (req, reply) => {
    const host = visitorHost(req);
    if (!B.normalizeDomain(host) || config.appHosts.includes(host)) return text(reply, { status: 404, type: "text/plain; charset=utf-8", body: "Unknown domain." });
    const rest = String(req.params["*"] || "").split("?")[0].replace(/^\/+|\/+$/g, "");
    if (rest === "robots.txt") {
      const found = await R.resolveSite(pool, { host });
      const body = found ? `User-agent: *\nAllow: /\n\nSitemap: https://${found.domain || host}/sitemap.xml\n` : "User-agent: *\nDisallow: /\n";
      return text(reply, { status: 200, type: "text/plain; charset=utf-8", cache: "public, max-age=3600", body });
    }
    if (rest === "sitemap.xml") return text(reply, await sitemap({ host }));
    if (rest.includes("/")) return text(reply, await pageHtml({ status: 404 }));
    let page = "";
    try { page = decodeURIComponent(rest); } catch { page = rest; }
    const out = await R.getPublicPage(pool, { host, page });
    if (out.status === 200 && out.body.redirect) {
      reply.header("cache-control", "public, max-age=60");
      return reply.redirect(out.body.redirect.url, out.body.redirect.code);
    }
    return text(reply, await pageHtml(out));
  }));
}
