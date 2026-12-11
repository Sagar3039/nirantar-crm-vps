/**
 * Search and social metadata (title, description, canonical, robots, Open Graph, Twitter, JSON-LD).
 *
 * headTags() builds a plain list of tags. The build (vite-plugin-seo.js) writes that list into the
 * prerendered HTML of the public pages; applyHead() puts the same list into document.head when the SPA
 * changes route, and gives back a function that restores what was there before.
 *
 * Kept DOM-free at module level and free of app imports: the Vite config imports it in Node.
 */
import { BRAND } from "./brand.js";
import { SITE_ORIGIN } from "./appUrls.js";

export const SITE_NAME = BRAND.name;
/** The website's canonical origin (default https://inasuitcase.com; see appUrls.js). */
export { SITE_ORIGIN };
export const DEFAULT_OG_IMAGE = "/og/nirantar-og.png";
export const DEFAULT_OG_IMAGE_ALT = `${BRAND.name}: CRM for marketing agencies and their clients`;
export const OG_IMAGE_SIZE = { width: 1200, height: 630 };
export const NOINDEX = "noindex, nofollow";
export const INDEX = "index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1";

/** Marks every head element this module manages (the custom-domain guard in main.jsx strips them). */
const MARK = "data-seo";

/** "/pricing" -> "https://inasuitcase.com/pricing" (with the default origin). Absolute URLs pass through. */
export function absoluteUrl(pathOrUrl = "/", origin = SITE_ORIGIN) {
  const value = String(pathOrUrl || "/");
  if (/^https?:\/\//i.test(value)) return value;
  const base = String(origin || SITE_ORIGIN).replace(/\/+$/, "");
  return base + (value.startsWith("/") ? value : `/${value}`);
}

/** Canonical form of a path: no query, no hash, no trailing slash (except the root). */
export function canonicalPath(pathname = "/") {
  const p = String(pathname || "/").split(/[?#]/)[0] || "/";
  return p.length > 1 ? p.replace(/\/+$/, "") || "/" : "/";
}

/**
 * The tags for one page. Every field is optional except title.
 *   path / url     the page address (canonical, og:url); url wins when both are given
 *   robots         content of <meta name="robots"> (default: indexable)
 *   image          share image (path or absolute URL); imageAlt, imageWidth, imageHeight describe it
 *   type           og:type (website, article, ...)
 *   jsonLd         one object or a list, each written as its own application/ld+json script
 */
export function headTags({
  title,
  description = "",
  path = "/",
  url = "",
  origin = SITE_ORIGIN,
  robots = INDEX,
  image = DEFAULT_OG_IMAGE,
  imageAlt = DEFAULT_OG_IMAGE_ALT,
  imageWidth = OG_IMAGE_SIZE.width,
  imageHeight = OG_IMAGE_SIZE.height,
  type = "website",
  siteName = SITE_NAME,
  locale = "en_US",
  twitterCard = "",
  jsonLd = [],
  canonical = true,
} = {}) {
  const pageUrl = url || absoluteUrl(canonicalPath(path), origin);
  const imageUrl = image ? absoluteUrl(image, origin) : "";
  const tags = [];
  const meta = (key, content, attr = "name") => {
    if (content !== undefined && content !== null && String(content) !== "") tags.push({ tag: "meta", attrs: { [attr]: key, content: String(content) } });
  };
  meta("description", description);
  meta("robots", robots);
  if (canonical) tags.push({ tag: "link", attrs: { rel: "canonical", href: pageUrl } });
  meta("og:type", type, "property");
  meta("og:site_name", siteName, "property");
  meta("og:locale", locale, "property");
  meta("og:title", title, "property");
  meta("og:description", description, "property");
  meta("og:url", pageUrl, "property");
  if (imageUrl) {
    meta("og:image", imageUrl, "property");
    if (imageWidth && imageHeight && image === DEFAULT_OG_IMAGE) {
      meta("og:image:width", imageWidth, "property");
      meta("og:image:height", imageHeight, "property");
    }
    meta("og:image:alt", imageAlt, "property");
  }
  meta("twitter:card", twitterCard || (imageUrl ? "summary_large_image" : "summary"));
  meta("twitter:title", title);
  meta("twitter:description", description);
  if (imageUrl) {
    meta("twitter:image", imageUrl);
    meta("twitter:image:alt", imageAlt);
  }
  for (const data of [].concat(jsonLd || []).filter(Boolean)) {
    tags.push({ tag: "script", attrs: { type: "application/ld+json" }, text: jsonLdText(data) });
  }
  return { title: String(title || SITE_NAME), tags };
}

/** JSON for a <script type="application/ld+json">, safe to place inside HTML. */
export function jsonLdText(data) {
  return JSON.stringify(data).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
}

const escapeAttr = (v) => String(v).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeText = (v) => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The tags as an HTML string (for the build and for server rendering). */
export function headHtml({ title, tags }, { indent = "    " } = {}) {
  const lines = [`<title>${escapeText(title)}</title>`];
  for (const t of tags) {
    const attrs = Object.entries(t.attrs).map(([k, v]) => ` ${k}="${escapeAttr(v)}"`).join("");
    lines.push(t.tag === "script" ? `<script${attrs} ${MARK}>${t.text}</script>` : `<${t.tag}${attrs} ${MARK} />`);
  }
  return lines.map((l) => indent + l).join("\n");
}

/** CSS selector of the element a tag replaces (one per name / property; JSON-LD is handled as a group). */
function selectorFor(t) {
  if (t.tag === "link") return `link[rel="${t.attrs.rel}"]`;
  if (t.attrs.property) return `meta[property="${t.attrs.property}"]`;
  return `meta[name="${t.attrs.name}"]`;
}

/**
 * Puts a page's tags into document.head (browser only). Returns a function that restores the head as it was.
 * Tags the previous page had but this one does not (an og:image, say) are taken out while this page shows.
 */
export function applyHead({ title, tags }) {
  if (typeof document === "undefined") return () => {};
  const head = document.head;
  const undo = [];
  const prevTitle = document.title;
  document.title = title;

  const wanted = new Set(tags.filter((t) => t.tag !== "script").map(selectorFor));
  // Managed tags from an earlier page that this page does not set.
  head.querySelectorAll(`[${MARK}]`).forEach((el) => {
    if (el.tagName === "SCRIPT") return;
    const key = el.tagName === "LINK" ? `link[rel="${el.getAttribute("rel")}"]` : el.hasAttribute("property") ? `meta[property="${el.getAttribute("property")}"]` : `meta[name="${el.getAttribute("name")}"]`;
    if (!wanted.has(key)) {
      const next = el.nextSibling;
      el.remove();
      undo.push(() => head.insertBefore(el, next && next.parentNode === head ? next : null));
    }
  });

  for (const t of tags) {
    if (t.tag === "script") continue;
    const sel = selectorFor(t);
    const valueAttr = t.tag === "link" ? "href" : "content";
    let el = head.querySelector(sel);
    if (el) {
      const prev = el.getAttribute(valueAttr);
      const hadMark = el.hasAttribute(MARK);
      el.setAttribute(valueAttr, t.attrs[valueAttr]);
      el.setAttribute(MARK, "");
      const node = el;
      undo.push(() => { node.setAttribute(valueAttr, prev); if (!hadMark) node.removeAttribute(MARK); });
    } else {
      el = document.createElement(t.tag);
      for (const [k, v] of Object.entries(t.attrs)) el.setAttribute(k, v);
      el.setAttribute(MARK, "");
      head.appendChild(el);
      const node = el;
      undo.push(() => node.remove());
    }
  }

  // JSON-LD: this page's blocks replace the managed ones.
  const oldLd = [...head.querySelectorAll(`script[type="application/ld+json"][${MARK}]`)];
  oldLd.forEach((el) => el.remove());
  const newLd = tags.filter((t) => t.tag === "script").map((t) => {
    const el = document.createElement("script");
    el.type = "application/ld+json";
    el.setAttribute(MARK, "");
    el.textContent = t.text;
    head.appendChild(el);
    return el;
  });
  undo.push(() => { newLd.forEach((el) => el.remove()); oldLd.forEach((el) => head.appendChild(el)); });

  return () => {
    for (let i = undo.length - 1; i >= 0; i -= 1) undo[i]();
    // A page that was prerendered with this very title (the sign-in page) must not leave it on the app behind it.
    document.title = prevTitle === title ? BRAND.name : prevTitle;
  };
}

/** Sets <meta name="robots"> while a page is mounted (browser only). Returns the restore function. */
export function setRobots(content = NOINDEX) {
  if (typeof document === "undefined") return () => {};
  let el = document.head.querySelector('meta[name="robots"]');
  const created = !el;
  const prev = el ? el.getAttribute("content") : null;
  if (!el) {
    el = document.createElement("meta");
    el.setAttribute("name", "robots");
    el.setAttribute(MARK, "");
    document.head.appendChild(el);
  }
  el.setAttribute("content", content);
  const node = el;
  return () => { if (created) node.remove(); else node.setAttribute("content", prev); };
}

/** Removes every managed tag (used when a page turns out to belong to a customer's domain). */
export function clearManagedHead() {
  if (typeof document === "undefined") return;
  document.head.querySelectorAll(`[${MARK}]`).forEach((el) => el.remove());
}

/** schema.org Organization for Inasuitcase (publisher of every marketing page). */
export function organizationLd(origin = SITE_ORIGIN) {
  return {
    "@type": "Organization",
    "@id": `${absoluteUrl("/", origin)}#organization`,
    name: SITE_NAME,
    url: absoluteUrl("/", origin),
    logo: { "@type": "ImageObject", url: absoluteUrl("/og/nirantar-logo.png", origin), width: 512, height: 512 },
  };
}

/** schema.org WebSite for the marketing site. */
export function websiteLd(origin = SITE_ORIGIN) {
  return {
    "@type": "WebSite",
    "@id": `${absoluteUrl("/", origin)}#website`,
    name: SITE_NAME,
    url: absoluteUrl("/", origin),
    inLanguage: "en",
    publisher: { "@id": `${absoluteUrl("/", origin)}#organization` },
  };
}

/** BreadcrumbList from [name, path] pairs (Home first). */
export function breadcrumbLd(items, origin = SITE_ORIGIN) {
  return {
    "@type": "BreadcrumbList",
    itemListElement: items.map(([name, path], i) => ({ "@type": "ListItem", position: i + 1, name, item: absoluteUrl(path, origin) })),
  };
}
