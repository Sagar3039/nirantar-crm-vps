import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import pageHtml from "./landing/home.html?raw";

/**
 * Public home page, built with the Taste Skill kit (public/taste/assets) in a Linear-style dark
 * system with the brand's Electric Blue. The page itself is plain HTML (./landing/home.html) so the
 * kit's own checks can read it; this component only mounts it:
 *   - sets the <html> attributes and head tags the kit expects, and puts them back on leave
 *   - loads the kit's CSS first (nothing shows unstyled), then injects the page and starts the kit's
 *     modules (system, motion, layout, diagrams) - they own every behaviour, add no React state to it
 *   - routes clicks on /login and /signup through the SPA router
 */
const BASE = "/taste/assets/";
const STYLES = [
  "https://fonts.googleapis.com/css2?family=Manrope:wght@400..700&family=JetBrains+Mono:wght@400..500&display=swap",
  "system.css",
  "ui/base.css",
  "ui/cards.css",
  "motion/motion.css",
  "layout/layout.css",
  "icons/icon.css",
  "diagrams/diagram.css",
  "ui/window/fragment.css",
  "ui/chat/fragment.css",
  "ui/notify/fragment.css",
  "ui/stat/fragment.css",
  "ui/toggles/fragment.css",
  "ui/checklist/fragment.css",
];
const MODULES = ["system.js", "motion/motion.js", "layout/layout.js", "diagrams/mount.js"];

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
@media (max-width: 639px) { .hero__media .ui-win__row:nth-child(n+5) { display: none; } #features .panel { --p-h: 140px; } }`;

const HTML_ATTRS = { lang: "en", "data-type": "software", "data-radius": "soft", "data-buttons": "solid", "data-ground": "sky", "data-motion": "" };
const META = [
  ["description", "CRM for marketing agencies: a sub-account per client with contacts, pipelines, calendars and one inbox for SMS, WhatsApp, email and calls."],
  ["theme-color", "#08090a"],
  ["site-kind", "software"],
  ["page-type", "software"],
];
const TITLE = "Nirantar: CRM for marketing agencies and their clients";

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

export default function LandingPage() {
  const hostRef = useRef(null);
  const [ready, setReady] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    let cancelled = false;
    const root = document.documentElement;
    const prev = { title: document.title, attrs: {}, metas: [] };

    // <html> attributes and head tags the kit reads
    for (const [k, v] of Object.entries(HTML_ATTRS)) { prev.attrs[k] = root.getAttribute(k); root.setAttribute(k, v); }
    root.classList.add("m-enter", "mo-js");
    const enterDone = setTimeout(() => root.classList.add("m-enter-done"), 700);
    const moSafe = setTimeout(() => root.classList.add("mo-safe"), 2500);
    document.title = TITLE;
    for (const [name, content] of META) {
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
  }, []);

  // In-app links (/login, /signup) go through the router instead of reloading the app.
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
  return <div ref={hostRef} className="taste-page" dangerouslySetInnerHTML={{ __html: pageHtml }} />;
}
