/* Vendored unchanged from functions/src/sites/seo.js. Re-copy when the Firebase file changes. */
/**
 * Sites: search and share markup for published funnel / website pages (pure helpers, no I/O).
 *
 * The hosting rewrite sends /s/<account>/<site>[/<page>] to sitesPublic, which answers with the SPA shell
 * (dist/app.html) carrying this page's head tags (title, description, canonical, robots, Open Graph, Twitter,
 * JSON-LD), a <noscript> copy of its text for crawlers that do not run JavaScript, and the page data itself
 * (so the browser renders without a second request). Also builds each site's sitemap.xml.
 */

const esc = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const plain = (v) => String(v ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
/** JSON inside <script>: no "</script>" or "<!--" can end it early. */
const scriptJson = (data) => JSON.stringify(data).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

const truncate = (s, n) => (s.length > n ? `${s.slice(0, n - 1).replace(/\s+\S*$/, "")}…` : s);

/** https://host/path for a page: the site's verified domain when it has one, else the app's /s/ link. */
function pageUrl({ origin, accountId, siteSlug, pageSlug, isHome, domain }) {
  if (domain) return `https://${domain}/${isHome ? "" : encodeURIComponent(pageSlug)}`;
  const base = `${String(origin).replace(/\/+$/, "")}/s/${encodeURIComponent(accountId)}/${encodeURIComponent(siteSlug)}`;
  return isHome ? base : `${base}/${encodeURIComponent(pageSlug)}`;
}

/** Visible text of a page's sections, in reading order: [{ level, text }] (level 1-3 = heading, 0 = paragraph). */
function sectionText(sections = []) {
  const out = [];
  let h1Done = false;
  const HEAD = ["heading", "title"];
  const ITEM_HEAD = ["title", "heading", "name", "q", "question", "label"];
  const PARA = ["eyebrow", "subheading", "body", "text", "description", "quote", "a", "answer", "price", "period", "expired_text"];
  for (const sec of Array.isArray(sections) ? sections : []) {
    const p = sec?.props || {};
    if (["form", "calendar", "video", "countdown"].includes(sec?.type) && !p.heading) continue;
    for (const k of HEAD) {
      const t = plain(p[k]);
      if (!t) continue;
      const level = !h1Done && sec.type === "hero" ? 1 : 2;
      if (level === 1) h1Done = true;
      out.push({ level, text: t });
      break;
    }
    for (const k of PARA) {
      const t = plain(p[k]);
      if (t) out.push({ level: 0, text: t });
    }
    for (const item of Array.isArray(p.items) ? p.items : []) {
      if (!item || typeof item !== "object") continue;
      for (const k of ITEM_HEAD) {
        const t = plain(item[k]);
        if (t) { out.push({ level: 3, text: t }); break; }
      }
      for (const k of PARA) {
        const t = plain(item[k]);
        if (t) out.push({ level: 0, text: t });
      }
    }
  }
  return out;
}

/** Question / answer pairs from FAQ sections (for FAQPage structured data). */
function faqPairs(sections = []) {
  const pairs = [];
  for (const sec of Array.isArray(sections) ? sections : []) {
    if (sec?.type !== "faq") continue;
    for (const item of Array.isArray(sec.props?.items) ? sec.props.items : []) {
      const q = plain(item?.q || item?.question);
      const a = plain(item?.a || item?.answer);
      if (q && a) pairs.push({ q, a });
    }
  }
  return pairs;
}

/** First image of the page (hero / image section), used as the share image when the page sets none. */
function firstImage(sections = []) {
  for (const sec of Array.isArray(sections) ? sections : []) {
    const url = sec?.props?.image_url || sec?.props?.image;
    if (typeof url === "string" && /^https:\/\//i.test(url)) return url;
  }
  return "";
}

/**
 * Head tags (HTML) for a published page. data = the getPublicPage body; url = canonical address.
 * The page's own SEO settings win; otherwise the title is the page / site name and the description the page's
 * first paragraph.
 */
function headTagsHtml({ data, url, homeUrl = url, notFound = false }) {
  if (notFound) {
    return [`<title>Page not found</title>`, `<meta name="robots" content="noindex, nofollow" data-seo />`].join("\n    ");
  }
  const { site, page } = data;
  const seo = page.seo || {};
  const text = sectionText(page.sections);
  // Publishing fills an empty title with the page name; "Services" alone says little, so add the site name.
  const own = plain(seo.title);
  const title = (own && own !== plain(page.name) ? own : [plain(page.name), plain(site.name)].filter((x, i, a) => x && a.indexOf(x) === i).join(" | ")) || "Welcome";
  const description = truncate(plain(seo.description) || text.find((t) => t.level === 0 && t.text.length > 40)?.text || "", 160);
  const image = seo.og_image || firstImage(page.sections);
  const robots = seo.noindex ? "noindex, nofollow" : "index, follow, max-image-preview:large";
  const lines = [`<title>${esc(title)}</title>`];
  const meta = (attr, key, content) => { if (content) lines.push(`<meta ${attr}="${key}" content="${esc(content)}" data-seo />`); };
  meta("name", "description", description);
  meta("name", "robots", robots);
  lines.push(`<link rel="canonical" href="${esc(url)}" data-seo />`);
  meta("property", "og:type", "website");
  meta("property", "og:site_name", plain(site.name));
  meta("property", "og:title", title);
  meta("property", "og:description", description);
  meta("property", "og:url", url);
  meta("property", "og:image", image);
  meta("name", "twitter:card", image ? "summary_large_image" : "summary");
  meta("name", "twitter:title", title);
  meta("name", "twitter:description", description);
  meta("name", "twitter:image", image);
  const home = homeUrl;
  const graph = [
    { "@type": "WebSite", "@id": `${home}#website`, name: plain(site.name) || title, url: home },
    {
      "@type": "WebPage",
      "@id": `${url}#webpage`,
      url,
      name: title,
      ...(description ? { description } : {}),
      ...(image ? { primaryImageOfPage: { "@type": "ImageObject", url: image } } : {}),
      isPartOf: { "@id": `${home}#website` },
      ...(page.published_at ? { dateModified: page.published_at } : {}),
    },
  ];
  const faq = faqPairs(page.sections);
  if (faq.length) {
    graph.push({ "@type": "FAQPage", "@id": `${url}#faq`, mainEntity: faq.map(({ q, a }) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })) });
  }
  lines.push(`<script type="application/ld+json" data-seo>${scriptJson({ "@context": "https://schema.org", "@graph": graph })}</script>`);
  return lines.join("\n    ");
}

/** The page's text as plain HTML inside <noscript> (shown only when scripts do not run). */
function noscriptHtml(data, links = []) {
  const items = sectionText(data?.page?.sections);
  if (!items.length && !links.length) return "";
  const body = items.map(({ level, text }) => (level ? `<h${level}>${esc(text)}</h${level}>` : `<p>${esc(text)}</p>`)).join("");
  const nav = links.length ? `<nav aria-label="Pages"><ul>${links.map((l) => `<li><a href="${esc(l.href)}">${esc(l.name)}</a></li>`).join("")}</ul></nav>` : "";
  return `<noscript><main>${body}</main>${nav}</noscript>`;
}

/**
 * The shell (dist/app.html) with this page's head tags, noscript text and data. Returns null when the shell is not
 * the one expected (no <title> or no empty #root), so the caller can fall back.
 */
function renderSiteHtml(shell, { data, url, homeUrl = url, links = [], notFound = false }) {
  if (!/<title>[\s\S]*?<\/title>/i.test(shell) || !shell.includes('<div id="root"></div>')) return null;
  let html = shell.replace(/<title>[\s\S]*?<\/title>/i, headTagsHtml({ data, url, homeUrl, notFound }));
  if (notFound) return html;
  const payload = `<script type="application/json" id="site-page-data">${scriptJson(data)}</script>`;
  html = html.replace('<div id="root"></div>', `<div id="root"></div>${noscriptHtml(data, links)}${payload}`);
  return html;
}

const xmlEsc = (v) => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

/** sitemap.xml for [{ loc, lastmod }]. */
function sitemapXml(entries = []) {
  const urls = entries.map((e) => `  <url>\n    <loc>${xmlEsc(e.loc)}</loc>${e.lastmod ? `\n    <lastmod>${xmlEsc(String(e.lastmod).slice(0, 10))}</lastmod>` : ""}\n  </url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`;
}

module.exports = { pageUrl, sectionText, faqPairs, firstImage, headTagsHtml, noscriptHtml, renderSiteHtml, sitemapXml };
