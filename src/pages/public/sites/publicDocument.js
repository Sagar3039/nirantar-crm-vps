/**
 * Small helpers for public site/form pages: page title + search and share tags, and a light page ground
 * (the app's index.css paints html/body dark for the signed-in UI).
 */
import { applyHead, headTags, NOINDEX, SITE_ORIGIN } from "@/lib/seo";

/**
 * Applies title, description, canonical, robots, Open Graph / Twitter tags and JSON-LD (src/lib/seo.js). These pages
 * belong to the business: no Nirantar share image or site name is ever added. The title is set again shortly after,
 * because main.jsx re-brands the tab once on boot. Returns the cleanup.
 */
export function applySeo({ title, description = "", image = "", url = "", siteName = "", noindex = false, jsonLd = [] }) {
  const pageUrl = url || window.location.href.split("#")[0];
  const restore = applyHead(headTags({
    title: title || "",
    description,
    url: pageUrl,
    image,
    imageAlt: image ? title || "" : "",
    siteName,
    locale: "",
    robots: noindex ? NOINDEX : "index, follow, max-image-preview:large",
    jsonLd,
  }));
  const t = setTimeout(() => { if (title && document.title !== title) document.title = title; }, 700);
  return () => { clearTimeout(t); restore(); };
}

/** The app's public origin: canonical links of /s/ pages point there (never at a preview or localhost URL). */
const APP_ORIGIN = String((import.meta.env || {}).VITE_APP_ORIGIN || SITE_ORIGIN).replace(/\/+$/, "");

/**
 * A published page's one address (same rule as functions/src/sites/seo.js pageUrl): the site's verified custom
 * domain when it has one, else its /s/ link; the first page is the site root.
 */
export function sitePageUrl(data, slug = data?.page?.slug, isHome = data?.page?.is_home) {
  const domain = data?.site?.domain || "";
  if (domain) return `https://${domain}/${isHome ? "" : encodeURIComponent(slug)}`;
  const base = `${APP_ORIGIN}/s/${encodeURIComponent(data.account_id)}/${encodeURIComponent(data.site.slug)}`;
  return isHome ? base : `${base}/${encodeURIComponent(slug)}`;
}

/** schema.org WebSite + WebPage for a published page. */
export function sitePageJsonLd(data, { title, description, image }) {
  const url = sitePageUrl(data);
  const home = sitePageUrl(data, "", true);
  return {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "WebSite", "@id": `${home}#website`, name: data.site.name || title, url: home },
      {
        "@type": "WebPage",
        "@id": `${url}#webpage`,
        url,
        name: title,
        ...(description ? { description } : {}),
        ...(image ? { primaryImageOfPage: { "@type": "ImageObject", url: image } } : {}),
        isPartOf: { "@id": `${home}#website` },
        ...(data.page.published_at ? { dateModified: data.page.published_at } : {}),
      },
    ],
  };
}

/**
 * The page data the server embedded in the HTML (functions/src/sites/api.js sitePageHtml), when it is for this
 * page. Read once: later navigations fetch as usual.
 */
export function takeEmbeddedPage({ accountId, siteSlug, pageSlug }) {
  if (typeof document === "undefined") return null;
  const el = document.getElementById("site-page-data");
  if (!el) return null;
  el.remove();
  try {
    const data = JSON.parse(el.textContent || "null");
    if (!data || data.account_id !== accountId || data.site?.slug !== siteSlug) return null;
    if (pageSlug ? data.page?.slug !== pageSlug : !data.page?.is_home) return null;
    return data;
  } catch {
    return null;
  }
}

/** Paints html/body with the page's own background while a public page is mounted. */
export function paintPageGround(color) {
  const html = document.documentElement;
  const prev = { html: html.style.background, body: document.body.style.background, scheme: html.style.colorScheme };
  html.style.background = color;
  document.body.style.background = color;
  html.style.colorScheme = "light";
  return () => {
    html.style.background = prev.html;
    document.body.style.background = prev.body;
    html.style.colorScheme = prev.scheme;
  };
}
