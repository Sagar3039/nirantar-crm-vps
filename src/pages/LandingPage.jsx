import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { BASE, STYLES, MODULES, preloadLandingAssets } from "./landing/assets";
import { NAV_HTML, FOOTER_HTML } from "./landing/chrome";
import { MARKETING_PAGES } from "./landing/pages";

/**
 * Public marketing pages (home, product pages, pricing, FAQ, legal), built with the Taste Skill kit (public/taste/assets) in a Linear-style dark
 * system with the brand's Electric Blue. Each page is plain HTML (./landing/home.html, ./landing/pages/*)
 * between the shared navbar and footer (./landing/chrome.js); this component only mounts it:
 *   - sets the <html> attributes and head tags the kit expects, and puts them back on leave
 *   - loads the kit's CSS first (nothing shows unstyled), then injects the page and starts the kit's
 *     modules (system, motion, layout, diagrams) - they own every behaviour, add no React state to it
 *   - routes clicks on in-app links (other pages, /login, /signup) through the SPA router
 */

/* The palette start.mjs printed for the client's colours (keep as printed). */
const TOKENS = `:root {
  --p-bg: #08090a; --p-surface: #0f1011; --p-ink: #f7f8f8; --p-muted: #8a8f98;
  --p-accent: #2563eb; --p-accent-ink: #ffffff; --p-action: #2563eb; --p-action-ink: #ffffff;
  --p-inv-bg: #f7f8f8; --p-inv-surface: #e3e4e5; --p-inv-ink: #08090a; --p-inv-muted: #565858;
  --p-inv-accent: #2563eb; --p-inv-accent-ink: #ffffff; --p-inv-action: #2563eb; --p-inv-action-ink: #ffffff;
  --font-display: "Manrope", system-ui, sans-serif;
  --font-text: "Manrope", system-ui, sans-serif;
  --font-mono: "JetBrains Mono", ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
  --display-weight: 500;
  --display-tracking: -0.035em;
  --display-tracking-xl: -0.045em;
  --ly-scale: 0.97;
}
/* page CSS: the app-frame recipe (sections-library.md) and one panel height for the 2x2 */
.app.ui { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); margin-top: var(--s-7); background: var(--u-bg); border: 1px solid var(--u-border); border-radius: var(--u-r); box-shadow: var(--u-shadow); }
.app > .app__pane { position: relative; min-width: 0; min-height: 0; overflow: hidden; }
.app > .app__pane + .app__pane { border-left: 1px solid var(--u-line); }
.app > .app__pane > .ui-panel { width: 100%; border: 0; border-radius: 0; box-shadow: none; }
.app > .app__pane::after { content: ""; position: absolute; inset: auto 0 0 0; height: 64px; background: linear-gradient(transparent, var(--u-bg)); pointer-events: none; }
@media (min-width: 1024px) and (max-width: 1279px) { .app.ui { grid-template-columns: minmax(0, 4fr) minmax(0, 8fr); } }
@media (max-width: 1023px) {
  .app.ui { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); }
  .app > .app__pane--list { max-height: 252px; }
  .app > .app__pane--list::after { display: none; }
  .app .ui-win__side { display: none; }
  .app .ui-win__body { grid-template-columns: minmax(0, 1fr); }
  .app > .app__pane + .app__pane { border-left: 0; border-top: 1px solid var(--u-line); }
}
@media (max-width: 639px) {
  .app.ui { grid-template-rows: minmax(0, 1fr); }
  .app > .app__pane--list { display: none; }
  .app > .app__pane + .app__pane { border-top: 0; }
}
#features .panel { --p-h: 336px; }
@media (max-width: 639px) { #features .panel { --p-h: 150px; } }
/* the close word keeps its whole glyphs (0.86 cut the cap tops); the statement close keeps the one action look */
.close__word { line-height: 1.08; }
/* UI windows on a lit frame keep the page's dark product palette (ink and surface together) */
.frame--lit .ui { --fx-bg: var(--p-surface); --fx-surface: #141516; --fx-ink: var(--p-ink); --fx-muted: var(--p-muted); --fx-accent: var(--p-accent); --fx-accent-ink: var(--p-accent-ink); }
.card--plan > .badge { justify-self: start; align-self: flex-start; width: max-content; }
.footer--statement { --action: var(--p-action); --action-ink: var(--p-action-ink); }
/* the integrations diagram fills its screen at desktop, so the section ends on its picture */
@media (min-width: 1024px) { #integrations .frame { aspect-ratio: auto; height: calc(100svh - var(--padt) - var(--padb) - 8px); } }
/* on a phone the hero window shows only the rows that sit above its fade */
@media (max-width: 639px) { .hero__media .ui-win__row:nth-child(n+5) { display: none; } #features .panel { --p-h: 140px; } }
/* inner pages: sections take their natural height (the kit's one-section-per-screen rhythm is for the
   home page's showcase), a text hero under the fixed nav, and alternate sections on the surface tone */
main.page > :is(section, .section) { height: auto; min-height: 0; padding: clamp(56px, 6vw, 88px) 0; }
main.page > :is(section, .section) > .wrap { height: auto; }
main.page > .section:nth-of-type(even) { background: var(--p-surface); }
main.page > .page-hero { padding-top: calc(var(--nav, 64px) + clamp(48px, 7vw, 104px)); padding-bottom: clamp(40px, 5vw, 72px); }
.page-hero h1 { max-width: 20ch; }
.page-hero .btn-row { margin-top: var(--s-3, 12px); }
.card > .link { align-self: flex-start; }
.nav a[aria-current="page"] { color: var(--p-ink); }
.footer a[aria-current="page"] { color: inherit; font-weight: 600; text-decoration: underline; text-underline-offset: 3px; }
.footer__legal a { color: inherit; text-decoration: underline; text-underline-offset: 3px; }
/* plan comparison table */
.cmp { overflow-x: auto; border: 1px solid var(--line, rgba(255,255,255,.08)); border-radius: 12px; }
.cmp:focus-visible { outline: 2px solid var(--p-accent); outline-offset: 2px; }
.cmp__table { width: 100%; min-width: 560px; border-collapse: collapse; font-size: 15px; }
.cmp__table th, .cmp__table td { padding: 14px 18px; text-align: left; border-bottom: 1px solid var(--line, rgba(255,255,255,.08)); vertical-align: top; }
.cmp__table thead th { font-weight: 600; color: var(--p-ink); }
.cmp__table tbody th { font-weight: 400; color: var(--p-muted); width: 46%; }
.cmp__table tbody tr:last-child > * { border-bottom: 0; }
@media (max-width: 639px) { .cmp__table { min-width: 0; font-size: 13px; } .cmp__table th, .cmp__table td { padding: 10px 8px; } .cmp__table tbody th { width: 40%; } }
/* legal text */
.legal { display: grid; gap: var(--s-4, 16px); }
.legal h2 { font-size: clamp(20px, 1vw + 16px, 24px); margin-top: var(--s-6, 32px); }
.legal ul { display: grid; gap: var(--s-2, 8px); padding-left: 1.2em; margin: 0; list-style: disc; }
.legal p, .legal li { color: var(--p-muted); line-height: 1.65; }
.legal strong { color: var(--p-ink); font-weight: 600; }
.legal a { color: var(--p-ink); text-decoration: underline; text-underline-offset: 3px; }`;

const HTML_ATTRS = { lang: "en", "data-type": "software", "data-radius": "soft", "data-buttons": "solid", "data-ground": "sky", "data-motion": "" };
const META = [
  ["theme-color", "#08090a"],
  ["site-kind", "software"],
  ["page-type", "software"],
];

/** Loaded modules are cached by the browser; on a later visit we call their init() again. */
let modulesLoaded = false;
/* The kit lives in public/ as plain ES modules. Vite rewrites a literal import() of a public file
   (and refuses it in dev), so the URL is imported in a way the bundler does not touch. */
const importStatic = new Function("url", "return import(url)");

function addStyle(href) {
  return new Promise((resolve) => {
    const el = document.createElement("link");
    el.rel = "stylesheet";
    el.href = href.startsWith("http") ? href : BASE + href;
    el.dataset.taste = "1";
    el.onload = el.onerror = () => resolve(el);
    document.head.appendChild(el);
  });
}

/** Marks links to the page being shown, so the navbar and footer show where you are. */
function markCurrent(host, pathname) {
  host.querySelectorAll("a[href^='/']").forEach((a) => {
    const href = a.getAttribute("href").split("#")[0];
    if (href === pathname && pathname !== "/") a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
}

export function MarketingPage({ path = "/" }) {
  const page = MARKETING_PAGES[path] || MARKETING_PAGES["/"];
  const hostRef = useRef(null);
  const [ready, setReady] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    let cancelled = false;
    preloadLandingAssets(); // no-op when main.jsx already started them
    const root = document.documentElement;
    const prev = { title: document.title, attrs: {}, metas: [] };

    // <html> attributes and head tags the kit reads
    for (const [k, v] of Object.entries(HTML_ATTRS)) { prev.attrs[k] = root.getAttribute(k); root.setAttribute(k, v); }
    root.classList.add("m-enter", "mo-js");
    const enterDone = setTimeout(() => root.classList.add("m-enter-done"), 700);
    const moSafe = setTimeout(() => root.classList.add("mo-safe"), 2500);
    document.title = page.title;
    for (const [name, content] of [["description", page.description], ...META]) {
      let el = document.head.querySelector(`meta[name="${name}"]`);
      const created = !el;
      if (!el) { el = document.createElement("meta"); el.name = name; document.head.appendChild(el); }
      prev.metas.push({ el, created, content: el.content });
      el.content = content;
    }
    const tokens = document.createElement("style");
    tokens.dataset.taste = "1";
    tokens.textContent = TOKENS;

    Promise.all(STYLES.map(addStyle)).then(async () => {
      if (cancelled) return;
      document.head.appendChild(tokens); // after the kit: layout.css resets --ly-scale
      setReady(true);
      // the page is in the DOM now (next frame); start the kit's modules
      await new Promise((r) => requestAnimationFrame(() => r()));
      if (cancelled) return;
      const mods = await Promise.all(MODULES.map((m) => importStatic(new URL(BASE + m, window.location.origin).href).catch((e) => { console.warn("taste kit:", m, e); return null; })));
      if (modulesLoaded) mods.forEach((m) => { try { m?.default?.init?.(); } catch (e) { console.warn("taste kit init:", e); } });
      modulesLoaded = true;
      // Tell main.jsx the page is fully up, so it can warm the rest of the app in the background.
      window.dispatchEvent(new Event("landing:ready"));
    });

    return () => {
      cancelled = true;
      clearTimeout(enterDone); clearTimeout(moSafe);
      document.querySelectorAll("[data-taste]").forEach((el) => el.remove());
      root.classList.remove("m-enter", "m-enter-done", "mo-js", "mo-safe");
      for (const [k, v] of Object.entries(prev.attrs)) { if (v === null) root.removeAttribute(k); else root.setAttribute(k, v); }
      for (const k of ["data-tone", "data-ready"]) root.removeAttribute(k);
      for (const m of prev.metas) { if (m.created) m.el.remove(); else m.el.content = m.content; }
      document.title = prev.title;
    };
  }, [page]);

  // A new page starts at the top, or at the section named in the URL (/pricing#usage).
  useEffect(() => {
    const host = hostRef.current;
    if (!ready || !host) return;
    markCurrent(host, path);
    const id = decodeURIComponent((location.hash || "").slice(1));
    const target = id && document.getElementById(id);
    if (target) requestAnimationFrame(() => target.scrollIntoView({ block: "start" }));
    else window.scrollTo(0, 0);
  }, [ready, path, location.hash]);

  // In-app links (other pages, /login, /signup) go through the router instead of reloading the app.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    const onClick = (e) => {
      const a = e.target.closest?.("a[href^='/']");
      if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      navigate(a.getAttribute("href"));
    };
    host.addEventListener("click", onClick);
    return () => host.removeEventListener("click", onClick);
  }, [navigate, ready]);

  if (!ready) {
    return <div style={{ position: "fixed", inset: 0, background: "#08090a" }} aria-busy="true" aria-label="Loading" />;
  }
  const html = `${NAV_HTML}<main id="top"${path === "/" ? "" : ' class="page"'}>${page.html}</main>${FOOTER_HTML}`;
  return <div ref={hostRef} className="taste-page" dangerouslySetInnerHTML={{ __html: html }} />;
}

/** The home page ("/"). */
export default function LandingPage() {
  return <MarketingPage path="/" />;
}
