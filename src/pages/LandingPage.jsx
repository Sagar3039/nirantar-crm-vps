import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { BASE, STYLES, MODULES, preloadLandingAssets } from "./landing/assets";
import { pageBody } from "./landing/chrome";
import { MARKETING_PAGES } from "./landing/pages";
import { TOKENS, HTML_ATTRS, KIT_META } from "./landing/kit";
import { marketingHead } from "./landing/meta";
import { applyHead } from "@/lib/seo";
import { watchAccountNav } from "@/lib/signedInHint";
import { rightAddress } from "@/lib/brandAddress";
import { initCalculators } from "./landing/calculator";
import { initOffer, initPricing } from "./landing/pricing.js";
import { carryOnOpening, initMotion } from "./landing/motion.js";
import { initNav } from "./landing/nav.js";
import { initHoliday } from "./landing/holiday.js";
import { t as tr } from "@/i18n";

/**
 * Public marketing pages (home, product pages, pricing, FAQ, legal), built with the Taste Skill kit (public/taste/assets) in a Linear-style dark
 * system with the brand's Electric Blue. Each page is plain HTML (./landing/home.html, ./landing/pages/*)
 * between the shared navbar and footer (./landing/chrome.js); this component only mounts it:
 *   - sets the <html> attributes and head tags the kit expects, and puts them back on leave
 *   - loads the kit's CSS first (nothing shows unstyled), then injects the page and starts the kit's
 *     modules (system, motion, layout, diagrams) - they own every behaviour, add no React state to it
 *   - routes clicks on in-app links (other pages, /login, /signup) through the SPA router
 *   - keeps the head tags (title, description, canonical, social, JSON-LD) in step with the route
 *
 * The build prerenders each page with the same markup, styles and head tags (vite-plugin-seo.js). When
 * the browser opens such a page, the first render reuses what is already there (styles loaded, content
 * shown, no entrance animation), so React taking over changes nothing on screen.
 */

/** The route the server sent prerendered (read once: only the first page shown can use it). */
let prerenderedRoute = typeof document === "undefined" ? null : document.getElementById("root")?.getAttribute("data-prerendered") || null;
const takePrerendered = (path) => {
  const hit = prerenderedRoute !== null && prerenderedRoute === path && document.querySelector("style[data-taste-tokens]") !== null;
  prerenderedRoute = null;
  if (hit) carryOnOpening();
  return hit;
};

/** Loaded modules are cached by the browser; on a later visit we call their init() again. */
let modulesLoaded = false;
/* The kit lives in public/ as plain ES modules. Vite rewrites a literal import() of a public file
   (and refuses it in dev), so the URL is imported in a way the bundler does not touch. */
const importStatic = new Function("url", "return import(url)");

function addStyle(href) {
  const url = href.startsWith("http") ? href : BASE + href;
  // Already in the head (the prerendered page links every kit stylesheet): it has loaded before first paint.
  const existing = document.head.querySelector(`link[rel="stylesheet"][data-taste][href="${url}"]`);
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve) => {
    const el = document.createElement("link");
    el.rel = "stylesheet";
    el.href = url;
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
  const [fromPrerender] = useState(() => takePrerendered(path));
  const [ready, setReady] = useState(fromPrerender);
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    let cancelled = false;
    if (!fromPrerender) preloadLandingAssets(); // no-op when main.jsx already started them
    const root = document.documentElement;
    const prev = { attrs: {}, metas: [] };

    // <html> attributes and head tags the kit reads
    for (const [k, v] of Object.entries(HTML_ATTRS)) { prev.attrs[k] = root.getAttribute(k); root.setAttribute(k, v); }
    // A prerendered page is already on screen: replaying the hero entrance would hide and re-show it.
    root.classList.add(...(fromPrerender ? ["mo-js"] : ["m-enter", "mo-js"]));
    const enterDone = setTimeout(() => root.classList.add("m-enter-done"), fromPrerender ? 0 : 700);
    const moSafe = setTimeout(() => root.classList.add("mo-safe"), 2500);
    const restoreHead = applyHead(marketingHead(path, page.html));
    for (const [name, content] of KIT_META) {
      let el = document.head.querySelector(`meta[name="${name}"]`);
      const created = !el;
      if (!el) { el = document.createElement("meta"); el.name = name; document.head.appendChild(el); }
      prev.metas.push({ el, created, content: el.content });
      el.content = content;
    }
    let tokens = document.head.querySelector("style[data-taste-tokens]");
    if (!tokens) {
      tokens = document.createElement("style");
      tokens.dataset.taste = "1";
      tokens.dataset.tasteTokens = "1";
      tokens.textContent = TOKENS;
    }

    Promise.all(STYLES.map(addStyle)).then(async () => {
      if (cancelled) return;
      if (!tokens.isConnected) document.head.appendChild(tokens); // after the kit: layout.css resets --ly-scale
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
      restoreHead();
    };
  }, [page, path, fromPrerender]);

  // A new page starts at the top, or at the section named in the URL (/pricing#usage). A prerendered page
  // keeps wherever the visitor already scrolled to before the app took over.
  const keepScroll = useRef(fromPrerender);
  useEffect(() => {
    const host = hostRef.current;
    if (!ready || !host) return;
    markCurrent(host, path);
    const id = decodeURIComponent((location.hash || "").slice(1));
    const named = id && document.getElementById(id);
    const target = named && (named.closest("main > section") || named); // a heading is shown with the space above it, clear of the navbar
    const keep = keepScroll.current;
    keepScroll.current = false;
    if (keep && (!target || window.scrollY > 0)) return;
    if (target) requestAnimationFrame(() => target.scrollIntoView({ block: "start" }));
    else window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }, [ready, path, location.hash]);

  // Interactive bits written as plain markup (the /compare calculator).
  useEffect(() => {
    const host = hostRef.current;
    if (!ready || !host) return undefined;
    const offAccount = watchAccountNav(host);
    const offPricing = initPricing(host);
    const offCalc = initCalculators(host);
    initOffer(host);
    const offMotion = initMotion(host);
    const offNav = initNav(host);
    const offHoliday = initHoliday(host);
    return () => { offAccount(); offPricing(); offCalc(); offMotion(); offNav(); offHoliday(); };
  }, [ready, path]);

  // In-app links (other pages, /login, /signup) go through the router instead of reloading the app.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    const onClick = (e) => {
      const a = e.target.closest?.("a[href^='/']");
      if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      // The CRM has its own address: let the browser go there.
      const url = new URL(a.getAttribute("href"), window.location.origin);
      const elsewhere = rightAddress({ hostname: window.location.hostname, pathname: url.pathname, search: url.search, hash: url.hash });
      e.preventDefault();
      if (elsewhere) window.location.assign(elsewhere);
      else {
        document.documentElement.style.removeProperty("--hm-t0"); // the next page's opening plays from its start
        navigate(a.getAttribute("href"));
      }
    };
    host.addEventListener("click", onClick);
    return () => host.removeEventListener("click", onClick);
  }, [navigate, ready]);

  if (!ready) {
    return <div style={{ position: "fixed", inset: 0, background: "#08090a" }} aria-busy="true" aria-label={tr("common:status.loading_plain")} />;
  }
  return <div ref={hostRef} className="taste-page" dangerouslySetInnerHTML={{ __html: pageBody(path, page.html) }} />;
}

/** The home page ("/"). */
export default function LandingPage() {
  return <MarketingPage path="/" />;
}
