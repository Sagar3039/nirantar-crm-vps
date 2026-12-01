#!/usr/bin/env node
/**
 * Builds the public help site (https://docs.inasuitcase.com) from docs-site/content/*.md into static HTML.
 *
 *   node docs-site/build.mjs [--out <dir>]        default out: docs-site/dist
 *
 * Plain Node, no dependencies (the VPS builds it in a node container without npm install: deploy/vps/rollout.sh docs).
 * Pages: content/<section>/<page>.md -> /<section>/<page>/index.html; content/index.md -> /index.html.
 * The sidebar order comes from content/nav.json; every page must be listed there.
 * Also writes 404.html, /search/ (client-side search over assets/search-index.<hash>.json), sitemap.xml, robots.txt.
 * The build fails (exit 1) on a broken internal link or anchor, a page missing from nav.json, or missing metadata.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { renderMarkdown, frontMatter, escapeHtml } from "./lib/markdown.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The help site ships alone (rollout.sh tars only docs-site/), so the brand is repeated here; tests/brand.test.js keeps
 * it equal to src/lib/brand.js. assets/favicon.svg is a copy of public/favicon.svg (the suitcase mark). */
export const SITE = {
  url: "https://docs.inasuitcase.com",
  name: "Inasuitcase Help Center",
  brand: "Inasuitcase",
  home: "https://inasuitcase.com",
  app: "https://crm.inasuitcase.com/login",
  status: "https://status.inasuitcase.com",
};

const hash = (buf) => crypto.createHash("sha256").update(buf).digest("hex").slice(0, 10);

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

/** "/contacts/tags/" for content/contacts/tags.md, "/" for content/index.md. */
const routeOf = (slug) => (slug === "index" ? "/" : `/${slug}/`);
const fileOf = (route) => (route === "/" ? "index.html" : `${route.slice(1)}index.html`);

/** Read every page and the nav. */
export function loadContent(contentDir = path.join(HERE, "content")) {
  const nav = JSON.parse(fs.readFileSync(path.join(contentDir, "nav.json"), "utf8"));
  const pages = new Map();
  for (const file of walk(contentDir).filter((f) => f.endsWith(".md"))) {
    const slug = path.relative(contentDir, file).replace(/\\/g, "/").replace(/\.md$/, "");
    const { data, body } = frontMatter(fs.readFileSync(file, "utf8"));
    const { html, headings } = renderMarkdown(body);
    pages.set(slug, { slug, route: routeOf(slug), title: data.title, description: data.description, nav: data.nav || data.title, body, html, headings });
  }
  return { nav, pages };
}

function plainText(html) {
  return html.replace(/<a class="anchor"[^>]*>#<\/a>/g, "").replace(/<pre>[\s\S]*?<\/pre>/g, " ").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
}

function sidebar(nav, pages, current) {
  const sections = nav.map((sec) => {
    const open = sec.pages.includes(current);
    const items = sec.pages.map((slug) => {
      const p = pages.get(slug);
      const cur = slug === current ? ' aria-current="page"' : "";
      return `<li><a href="${p.route}"${cur}>${escapeHtml(p.nav)}</a></li>`;
    }).join("");
    return `<li class="nav-sec${open ? " is-open" : ""}"><p class="nav-sec__title">${escapeHtml(sec.title)}</p><ul>${items}</ul></li>`;
  }).join("");
  const homeCur = current === "index" ? ' aria-current="page"' : "";
  return `<nav class="sidebar" id="nav" aria-label="Help topics">
      <a class="sidebar__close" href="#top">Close menu</a>
      <ul class="nav-root"><li><a class="nav-home" href="/"${homeCur}>Home</a></li>${sections}</ul>
    </nav>`;
}

function layout({ title, description, route, body, nav, pages, current, assets, noindex = false, breadcrumbs = [] }) {
  const fullTitle = current === "index" ? SITE.name : `${title} · ${SITE.name}`;
  const canonical = SITE.url + route;
  const ld = breadcrumbs.length
    ? `<script type="application/ld+json">${JSON.stringify({
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        itemListElement: breadcrumbs.map((b, i) => ({ "@type": "ListItem", position: i + 1, name: b.name, ...(b.url ? { item: b.url } : {}) })),
      }).replace(/</g, "\\u003c")}</script>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(fullTitle)}</title>
<meta name="description" content="${escapeHtml(description)}">
${noindex ? '<meta name="robots" content="noindex, follow">' : `<link rel="canonical" href="${canonical}">`}
<meta property="og:type" content="article">
<meta property="og:site_name" content="${SITE.name}">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:url" content="${canonical}">
<meta name="twitter:card" content="summary">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#08090a" media="(prefers-color-scheme: dark)">
<link rel="icon" href="/assets/${assets.favicon}" type="image/svg+xml">
<link rel="stylesheet" href="/assets/${assets.css}">
<script>try{var t=localStorage.getItem("docs-theme");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch(e){}document.documentElement.classList.add("js")</script>
<script src="/assets/${assets.js}" defer></script>
${ld}
</head>
<body id="top">
<a class="skip-link" href="#content">Skip to content</a>
<header class="topbar">
  <div class="topbar__in">
    <a class="menu-btn" href="#nav" aria-label="Open the topics menu"><svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M2 4.5h14M2 9h14M2 13.5h14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></a>
    <a class="logo" href="/"><img class="logo__mark" src="/assets/${assets.favicon}" alt="" width="26" height="26"><span>${SITE.brand} <span class="logo__sub">Help</span></span></a>
    <form class="search" role="search" action="/search/" method="get">
      <label class="sr-only" for="q">Search the help center</label>
      <input id="q" name="q" type="search" placeholder="Search help…" autocomplete="off" data-index="/assets/${assets.index}" aria-controls="search-pop" aria-expanded="false">
      <div class="search__pop" id="search-pop" role="listbox" hidden></div>
    </form>
    <div class="topbar__actions">
      <button class="theme-btn" type="button" aria-label="Switch between light and dark" title="Light / dark">
        <svg class="i-sun" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="3" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 1v2M8 13v2M1 8h2M13 8h2M3 3l1.4 1.4M11.6 11.6 13 13M3 13l1.4-1.4M11.6 4.4 13 3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
        <svg class="i-moon" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M13.5 9.5A5.5 5.5 0 0 1 6.5 2.5a5.5 5.5 0 1 0 7 7Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>
      </button>
      <a class="btn" href="${SITE.app}">Open the app</a>
    </div>
  </div>
</header>
<div class="shell">
  ${sidebar(nav, pages, current)}
  <main id="content" class="main" tabindex="-1">
${body}
  </main>
</div>
<footer class="footer">
  <div class="footer__in">
    <span>&copy; ${new Date().getUTCFullYear()} ${SITE.brand}</span>
    <a href="${SITE.home}">${SITE.brand} home</a>
    <a href="${SITE.app}">Sign in</a>
    <a href="${SITE.status}">System status</a>
    <a href="/help/troubleshooting/#contact-support">Contact support</a>
  </div>
</footer>
</body>
</html>
`;
}

function articleBody(page, nav, pages, flat) {
  const idx = flat.indexOf(page.slug);
  const prev = idx > 0 ? pages.get(flat[idx - 1]) : null;
  const next = idx >= 0 && idx < flat.length - 1 ? pages.get(flat[idx + 1]) : null;
  const sec = nav.find((s) => s.pages.includes(page.slug));
  const toc = page.headings.filter((h) => h.level === 2);
  const crumbs = sec ? `<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="/">Help</a></li><li><a href="${pages.get(sec.pages[0]).route}">${escapeHtml(sec.title)}</a></li><li aria-current="page">${escapeHtml(page.nav)}</li></ol></nav>` : "";
  const tocHtml = toc.length >= 2
    ? `<aside class="toc" aria-label="On this page"><p class="toc__title">On this page</p><ul>${toc.map((h) => `<li><a href="#${h.id}">${escapeHtml(h.text)}</a></li>`).join("")}</ul></aside>`
    : "";
  const pager = page.slug === "index" ? "" : `<nav class="pager" aria-label="Previous and next">${prev ? `<a class="pager__prev" href="${prev.route}"><span>Previous</span>${escapeHtml(prev.nav)}</a>` : "<span></span>"}${next ? `<a class="pager__next" href="${next.route}"><span>Next</span>${escapeHtml(next.nav)}</a>` : ""}</nav>`;
  return `<div class="page">
    <article class="doc">
      ${crumbs}
      ${page.html}
      ${pager}
    </article>
    ${tocHtml}
  </div>`;
}

/** Build into outDir. Returns { pages, problems, files }. Throws when anything is wrong. */
export function build({ outDir = path.join(HERE, "dist"), contentDir, today = new Date().toISOString().slice(0, 10) } = {}) {
  const { nav, pages } = loadContent(contentDir);
  const problems = [];

  // Metadata and nav consistency.
  const flat = nav.flatMap((s) => s.pages);
  for (const slug of flat) if (!pages.has(slug)) problems.push(`nav.json lists "${slug}" but content/${slug}.md does not exist`);
  for (const [slug, p] of pages) {
    if (slug !== "index" && !flat.includes(slug)) problems.push(`content/${slug}.md is not in nav.json`);
    if (!p.title) problems.push(`${slug}: missing title`);
    if (!p.description) problems.push(`${slug}: missing description`);
    else if (p.description.length > 170) problems.push(`${slug}: description longer than 170 characters`);
    if (!p.headings.some((h) => h.level === 1)) problems.push(`${slug}: no # heading`);
    if (p.headings.filter((h) => h.level === 1).length > 1) problems.push(`${slug}: more than one # heading`);
  }
  if (new Set(flat).size !== flat.length) problems.push("nav.json lists a page twice");
  if (problems.length) throw Object.assign(new Error(`docs build failed:\n  ${problems.join("\n  ")}`), { problems });

  // Empty the folder (not remove it: a server may be serving from it).
  if (fs.existsSync(outDir)) for (const e of fs.readdirSync(outDir)) fs.rmSync(path.join(outDir, e), { recursive: true, force: true });
  fs.mkdirSync(path.join(outDir, "assets"), { recursive: true });
  const files = new Map(); // relative path -> content

  // Search index (titles, section, headings, text).
  const sectionOf = (slug) => nav.find((s) => s.pages.includes(slug))?.title || "";
  const index = [...pages.values()].map((p) => ({
    t: p.title, u: p.route, s: sectionOf(p.slug), d: p.description,
    h: p.headings.filter((h) => h.level > 1).map((h) => h.text),
    x: plainText(p.html).slice(0, 6000),
  }));
  const indexJson = JSON.stringify(index);

  // Hashed assets.
  const assets = {};
  for (const [key, name, ext] of [["css", "style", "css"], ["js", "app", "js"], ["favicon", "favicon", "svg"]]) {
    const src = fs.readFileSync(path.join(HERE, "assets", `${name}.${ext}`));
    assets[key] = `${name}.${hash(src)}.${ext}`;
    files.set(`assets/${assets[key]}`, src);
  }
  assets.index = `search-index.${hash(indexJson)}.json`;
  files.set(`assets/${assets.index}`, indexJson);

  // Pages.
  for (const p of pages.values()) {
    const sec = nav.find((s) => s.pages.includes(p.slug));
    const breadcrumbs = p.slug === "index" ? [] : [
      { name: "Help", url: `${SITE.url}/` },
      ...(sec ? [{ name: sec.title, url: SITE.url + pages.get(sec.pages[0]).route }] : []),
      { name: p.nav },
    ];
    files.set(fileOf(p.route), layout({ title: p.title, description: p.description, route: p.route, body: articleBody(p, nav, pages, flat), nav, pages, current: p.slug, assets, breadcrumbs }));
  }

  // Search page: results need JavaScript; without it the page lists every topic.
  const allTopics = nav.map((s) => `<h2>${escapeHtml(s.title)}</h2><ul>${s.pages.map((slug) => `<li><a href="${pages.get(slug).route}">${escapeHtml(pages.get(slug).title)}</a></li>`).join("")}</ul>`).join("");
  files.set("search/index.html", layout({
    title: "Search", description: `Search the ${SITE.brand} help center.`, route: "/search/", nav, pages, current: "", assets, noindex: true,
    body: `<div class="page"><article class="doc"><h1 id="search">Search</h1>
      <form class="search-page" role="search" action="/search/" method="get"><label class="sr-only" for="q2">Search</label><input id="q2" name="q" type="search" placeholder="Search help…"><button class="btn" type="submit">Search</button></form>
      <div id="results" aria-live="polite"></div>
      <noscript><p>Search needs JavaScript. Every topic is listed below.</p></noscript>
      <div id="all-topics">${allTopics}</div></article></div>`,
  }));

  files.set("404.html", layout({
    title: "Page not found", description: "This help page does not exist.", route: "/404.html", nav, pages, current: "", assets, noindex: true,
    body: `<div class="page"><article class="doc"><h1 id="not-found">Page not found</h1><p>This help page does not exist or has moved. Try the search box above, or start from the <a href="/">help center home</a>.</p>${allTopics}</article></div>`,
  }));

  const urls = [...pages.values()].map((p) => p.route).sort((a, b) => (a === "/" ? -1 : b === "/" ? 1 : a.localeCompare(b)));
  files.set("sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${SITE.url}${u}</loc><lastmod>${today}</lastmod></url>`).join("\n")}\n</urlset>\n`);
  files.set("robots.txt", `User-agent: *\nAllow: /\nDisallow: /search/\n\nSitemap: ${SITE.url}/sitemap.xml\n`);

  // Internal links and anchors.
  const idsByFile = new Map();
  for (const [f, c] of files) if (f.endsWith(".html")) idsByFile.set(f, new Set([...String(c).matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])));
  for (const [f, c] of files) {
    if (!f.endsWith(".html")) continue;
    for (const [, href] of String(c).matchAll(/\shref="([^"]+)"/g)) {
      if (/^(https?:|mailto:|tel:)/.test(href)) continue;
      const [p, anchor] = href.split("#");
      if (!p) { if (anchor && !idsByFile.get(f).has(anchor)) problems.push(`${f}: #${anchor} has no matching id`); continue; }
      if (!p.startsWith("/")) { problems.push(`${f}: relative link "${href}" (use /section/page/)`); continue; }
      const target = p.startsWith("/assets/") ? p.slice(1) : p.endsWith("/") ? fileOf(p) : null;
      if (!target) { problems.push(`${f}: "${href}" should end with "/"`); continue; }
      if (!files.has(target)) { problems.push(`${f}: broken link ${href}`); continue; }
      if (anchor && target.endsWith(".html") && !idsByFile.get(target).has(anchor)) problems.push(`${f}: ${href} - no #${anchor} on that page`);
    }
  }
  if (problems.length) throw Object.assign(new Error(`docs build failed:\n  ${problems.join("\n  ")}`), { problems });

  for (const [f, c] of files) {
    const dest = path.join(outDir, f);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, c);
  }
  return { pages: [...pages.values()], nav, files: [...files.keys()], urls, assets };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const i = process.argv.indexOf("--out");
  const outDir = i > 0 ? path.resolve(process.argv[i + 1]) : undefined;
  try {
    const r = build({ outDir });
    console.log(`docs: ${r.pages.length} pages, ${r.files.length} files -> ${outDir || path.join(HERE, "dist")}`);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
