/**
 * Build step for search engines and link previews (tags come from src/lib/seo.js and src/pages/landing/meta.js).
 *
 *  - dist/app.html: the plain SPA shell. firebase.json sends every app, visitor and custom-domain URL to it, so it
 *    carries no description, canonical or share tags of its own (a customer's site must never inherit the product's).
 *  - dist/index.html, dist/pricing.html, dist/product/inbox.html, ...: every marketing page prerendered with its
 *    head tags (title, description, canonical, Open Graph, Twitter, JSON-LD), the Taste kit styles and the page
 *    content inside #root, so crawlers and link previews get the page without running JavaScript.
 *    MarketingPage takes the page over without re-rendering anything visible.
 *  - dist/login.html, dist/signup.html: their own head tags (the screens themselves are rendered by the app).
 *  - dist/404.html: the real 404 page for URLs that look like files and do not exist (see firebase.json rewrites).
 *  - dist/robots.txt, dist/sitemap.xml, dist/llms.txt: copied from public/ by Vite, then rewritten to the build's
 *    website origin (siteOrigin, src/lib/appUrls.js). With the default origin they are left exactly as copied.
 *  - Every HTML file preloads Manrope (latin) and runs a tiny guard that hides prerendered content when the page is
 *    opened on a customer's own domain (that domain shows the customer's published site instead, see main.jsx).
 */
import fs from "node:fs";
import path from "node:path";
import { isAppHost } from "./src/lib/publicPaths.js";
import { headHtml, SITE_ORIGIN } from "./src/lib/seo.js";
import { BRAND } from "./src/lib/brand.js";
import { themeBootScript } from "./src/lib/themeModel.js";
import { ORIGIN_FILES, siteOrigin, withOrigin } from "./src/lib/appUrls.js";
import { MARKETING_META, AUTH_META, marketingHead, authHead } from "./src/pages/landing/meta.js";
import { pageBody } from "./src/pages/landing/chrome.js";
import { TOKENS, HTML_ATTRS, KIT_META } from "./src/pages/landing/kit.js";
import { BASE, STYLES } from "./src/pages/landing/assets.js";

const LANDING_DIR = path.resolve(process.cwd(), "src/pages/landing");

/** Inline script + style placed in <head>: marks <html data-site-host> on a host that is not one of the app's. */
export function hostGuard(extraHosts = "") {
  const fn = isAppHost.toString();
  return [
    `<script>(function(){var isAppHost=${fn};if(!isAppHost(location.hostname,${JSON.stringify(String(extraHosts || ""))}))document.documentElement.setAttribute("data-site-host","")})()</script>`,
    `<style>html[data-site-host] #root[data-prerendered]{display:none}</style>`,
  ].join("\n    ");
}

/**
 * The head scripts as one file, /boot.js (security round 2026-12-06): the staff app's Content-Security-Policy allows
 * no inline script, so the host guard and the theme boot (both above, kept as <script> tags for their tests) are
 * served from this file and loaded with a plain blocking <script src> at the same place, so they still run before the
 * first paint. The <style> of the host guard stays inline (style-src allows it).
 */
export const BOOT_SCRIPT_PATH = "/boot.js";
const scriptBody = (tag) => tag.match(/<script>([\s\S]*?)<\/script>/)[1];
export function bootScript(extraHosts = "") {
  return `${scriptBody(hostGuard(extraHosts))};\n${scriptBody(themeBootScript())};\n`;
}
export function bootHead(extraHosts = "") {
  const style = hostGuard(extraHosts).match(/<style>[\s\S]*?<\/style>/)[0];
  return [`<script src="${BOOT_SCRIPT_PATH}"></script>`, style].join("\n    ");
}

/** "/" -> "index.html", "/pricing" -> "pricing.html", "/product/inbox" -> "product/inbox.html" (served with cleanUrls). */
export function htmlFileFor(route) {
  return route === "/" ? "index.html" : `${route.replace(/^\/+/, "")}.html`;
}

function setHtmlAttrs(html, attrs) {
  return html.replace(/<html([^>]*)>/i, (_, existing) => {
    let out = existing;
    for (const [k, v] of Object.entries(attrs)) {
      const re = new RegExp(`\\s${k}="[^"]*"`, "i");
      out = re.test(out) ? out.replace(re, ` ${k}="${v}"`) : `${out} ${k}="${v}"`;
    }
    return `<html${out}>`;
  });
}

function replaceTitle(shell, head) {
  if (!/<title>[\s\S]*?<\/title>/i.test(shell)) throw new Error("vite-plugin-seo: the HTML shell has no <title>");
  return shell.replace(/[ \t]*<title>[\s\S]*?<\/title>/i, headHtml(head));
}

/** The prerendered HTML of one marketing page, built from the bundled shell. */
export function renderMarketingPage(shell, route, pageHtml, origin = SITE_ORIGIN) {
  let html = replaceTitle(setHtmlAttrs(shell, HTML_ATTRS), marketingHead(route, pageHtml, origin));
  const kit = [
    ...KIT_META.filter(([name]) => !new RegExp(`<meta name="${name}"`).test(shell)).map(([name, content]) => `<meta name="${name}" content="${content}" data-taste="1" />`),
    ...STYLES.map((s) => `<link rel="stylesheet" href="${BASE + s}" data-taste="1" />`),
    `<style data-taste="1" data-taste-tokens="1">${TOKENS}</style>`,
  ];
  // No modulepreload for the kit's scripts here: the page is readable without them, and on a slow connection
  // they would compete with the stylesheets for the first paint. MarketingPage loads them once React is up.
  html = html.replace(/\s*<\/head>/i, `\n    ${kit.join("\n    ")}\n  </head>`);
  if (!html.includes('<div id="root"></div>')) throw new Error("vite-plugin-seo: the HTML shell has no empty #root");
  return html.replace('<div id="root"></div>', `<div id="root" data-prerendered="${route}"><div class="taste-page">${pageBody(route, pageHtml)}</div></div>`);
}

/** The HTML of /login or /signup: the shell with that screen's head tags. */
export function renderAuthPage(shell, route, origin = SITE_ORIGIN) {
  return replaceTitle(shell, authHead(route, origin));
}

/** Rewrites the public files that carry the origin (robots.txt, sitemap.xml, llms.txt) in outDir to `origin`. */
export function rewriteOriginFiles(outDir, origin) {
  for (const rel of ORIGIN_FILES) {
    const file = path.join(outDir, rel);
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, "utf8");
    const next = withOrigin(text, origin);
    if (next !== text) fs.writeFileSync(file, next);
  }
}

/**
 * dist/404.html: what Hosting answers (with status 404) for a URL that matches no file and no rewrite, such as
 * /.well-known/x.json or a removed asset. Static and self-contained (no app, no scripts), kept out of search results.
 */
export function render404Page() {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Page not found | ${BRAND.name}</title>
    <meta name="robots" content="noindex, nofollow" />
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
    <style>
      html { color-scheme: dark; }
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #08090a; color: #f7f8f8; font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
      main { max-width: 28rem; padding: 2rem; text-align: center; }
      p { color: #8a8f98; margin: .5rem 0 0; }
      h1 { font-size: 1.5rem; margin: .25rem 0 0; letter-spacing: -.02em; }
      .eyebrow { font-size: .75rem; letter-spacing: .08em; text-transform: uppercase; }
      nav { margin-top: 1.5rem; display: flex; gap: .75rem; justify-content: center; flex-wrap: wrap; }
      a { color: #f7f8f8; border: 1px solid #23252a; border-radius: 8px; padding: .5rem .9rem; text-decoration: none; }
      a.primary { background: #2563eb; border-color: #2563eb; }
      a:focus-visible { outline: 2px solid #2563eb; outline-offset: 2px; }
    </style>
  </head>
  <body>
    <main>
      <p class="eyebrow">Error 404</p>
      <h1>Page not found</h1>
      <p>Nothing lives at this address. Check the link, or start from one of these pages.</p>
      <nav aria-label="Helpful pages">
        <a class="primary" href="/">Home page</a>
        <a href="/pricing">Pricing</a>
        <a href="/login">Sign in</a>
      </nav>
    </main>
  </body>
</html>
`;
}

/** Font files to preload (Manrope latin: the text on every screen). */
function fontPreloads(bundle) {
  return Object.values(bundle || {})
    .map((f) => f.fileName)
    .filter((name) => /manrope-latin-[\w-]+\.woff2$/.test(name) && !/latin-ext/.test(name))
    .map((name) => `<link rel="preload" href="/${name}" as="font" type="font/woff2" crossorigin />`);
}

export default function seoPlugin({ appHosts = "" } = {}) {
  let outDir = "dist";
  let origin = SITE_ORIGIN;
  return {
    name: "nirantar-seo",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
      // VITE_APP_ORIGIN from the shell or the .env files (config.env has both); an invalid value fails the build.
      origin = siteOrigin(config.env);
    },
    // dev server: /boot.js from memory (the build writes it to dist/ in writeBundle)
    configureServer(server) {
      server.middlewares.use(BOOT_SCRIPT_PATH, (req, res) => {
        res.setHeader("Content-Type", "text/javascript; charset=utf-8");
        res.end(bootScript(appHosts));
      });
    },
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        const extra = [bootHead(appHosts), ...fontPreloads(ctx.bundle)];
        return html.replace(/(<meta name="viewport"[^>]*>)/i, `$1\n    ${extra.join("\n    ")}`);
      },
    },
    writeBundle() {
      const shellPath = path.join(outDir, "index.html");
      const shell = fs.readFileSync(shellPath, "utf8");
      const write = (rel, html) => {
        const file = path.join(outDir, rel);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, html);
      };
      write(BOOT_SCRIPT_PATH.slice(1), bootScript(appHosts));
      write("app.html", shell);
      for (const [route, meta] of Object.entries(MARKETING_META)) {
        const pageHtml = fs.readFileSync(path.join(LANDING_DIR, meta.file), "utf8");
        write(htmlFileFor(route), renderMarketingPage(shell, route, pageHtml, origin));
      }
      for (const route of Object.keys(AUTH_META)) write(htmlFileFor(route), renderAuthPage(shell, route, origin));
      write("404.html", render404Page());
      rewriteOriginFiles(outDir, origin);
    },
  };
}
