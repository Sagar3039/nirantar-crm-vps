/* Vendored unchanged from functions/src/sites/blocks.js (only the require path). Re-copy when the Firebase file changes. */
/**
 * Funnels & websites: pure helpers for the page block tree (sanitising before publish, slugs, links).
 *
 * Site doc (collection "Site", written by the app):
 *   { sub_account_id, type: "funnel"|"website", name, slug, status: "draft"|"published",
 *     theme: { font, primary, background, text },
 *     pages: [{ id, name, slug, seo: { title, description, og_image, noindex }, sections: [Section] }],
 *     domain: { name, requested_at }, published_at, published_slug, created_at, updated_at }
 *   Section: { id, type, props: { ...per type }, style: { background, text, accent, padding, align, font, width } }
 * Legacy bookmark docs ({ name, url } with no `type`) are shown as "External link" entries and never published.
 */
const { cleanStr, isId, sanitizeColor } = require("./forms.cjs");

const SECTION_TYPES = [
  "hero", "text", "image", "video", "features", "testimonials", "pricing", "faq", "cta", "form", "calendar", "countdown", "footer",
];

const PADDINGS = ["none", "sm", "md", "lg", "xl"];
const ALIGNS = ["left", "center"];
const FONTS = ["sans", "serif", "mono", "display"];
const WIDTHS = ["narrow", "normal", "wide"];

const LIMITS = { pages: 30, sections: 60, items: 24, str: 4000, depth: 4 };

function slugify(v, fallback = "") {
  const s = String(v || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return s || fallback;
}

function isHttpUrl(value) {
  try {
    const u = new URL(String(value));
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/** Links a visitor can follow: web URLs, mailto/tel, on-page anchors, "next" (next funnel step) or "step:<slug>". */
function safeLink(v) {
  const s = String(v || "").trim().slice(0, 1000);
  if (!s) return "";
  if (s === "next") return s;
  if (/^step:[a-z0-9-]{1,60}$/.test(s)) return s;
  if (/^#[A-Za-z0-9_-]{1,60}$/.test(s)) return s;
  if (/^mailto:[^\s"'<>]+$/i.test(s) || /^tel:[+\d\s()-]+$/i.test(s)) return s;
  return isHttpUrl(s) ? s : "";
}

function safeImage(v) {
  const s = String(v || "").trim().slice(0, 2000);
  return isHttpUrl(s) ? s : "";
}

/** YouTube / Vimeo / Loom / Wistia watch URLs -> their embed URL. Anything else is refused. */
function videoEmbedUrl(v) {
  const s = String(v || "").trim();
  if (!isHttpUrl(s)) return "";
  const u = new URL(s);
  const host = u.hostname.replace(/^www\./, "");
  let m;
  if (host === "youtu.be" && (m = u.pathname.match(/^\/([A-Za-z0-9_-]{6,20})/))) return `https://www.youtube-nocookie.com/embed/${m[1]}`;
  if (host.endsWith("youtube.com") || host.endsWith("youtube-nocookie.com")) {
    const id = u.searchParams.get("v") || (u.pathname.match(/^\/(?:embed|shorts|live)\/([A-Za-z0-9_-]{6,20})/) || [])[1];
    if (id && /^[A-Za-z0-9_-]{6,20}$/.test(id)) return `https://www.youtube-nocookie.com/embed/${id}`;
  }
  if (host === "vimeo.com" && (m = u.pathname.match(/^\/(\d{5,12})/))) return `https://player.vimeo.com/video/${m[1]}`;
  if (host === "player.vimeo.com" && (m = u.pathname.match(/^\/video\/(\d{5,12})/))) return `https://player.vimeo.com/video/${m[1]}`;
  if (host === "loom.com" && (m = u.pathname.match(/^\/(?:share|embed)\/([a-f0-9]{16,40})/))) return `https://www.loom.com/embed/${m[1]}`;
  if (host.endsWith("wistia.com") && (m = u.pathname.match(/\/medias\/([a-z0-9]{6,20})/))) return `https://fast.wistia.net/embed/iframe/${m[1]}`;
  return "";
}

const LINK_KEYS = new Set(["button_link", "link", "url", "secondary_link"]);
const IMAGE_KEYS = new Set(["image_url", "avatar", "logo_url", "background_image"]);

/** Generic, depth-limited cleaner for a section's props: strings capped, URLs checked by key name. */
function cleanValue(key, v, depth) {
  if (depth > LIMITS.depth) return undefined;
  if (v === null || v === undefined) return undefined;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "string") {
    if (LINK_KEYS.has(key)) return safeLink(v);
    if (IMAGE_KEYS.has(key)) return safeImage(v);
    if (key === "video_url") return isHttpUrl(v) ? String(v).slice(0, 1000) : "";
    if (/_color$/.test(key)) return sanitizeColor(v, "");
    return cleanStr(v, LIMITS.str);
  }
  if (Array.isArray(v)) {
    return v.slice(0, LIMITS.items).map((x) => cleanValue("", x, depth + 1)).filter((x) => x !== undefined);
  }
  if (typeof v === "object") {
    const out = {};
    for (const [k, x] of Object.entries(v).slice(0, 40)) {
      if (!/^[a-z][a-z0-9_]{0,40}$/.test(k)) continue;
      const c = cleanValue(k, x, depth + 1);
      if (c !== undefined) out[k] = c;
    }
    return out;
  }
  return undefined;
}

function sanitizeStyle(s = {}) {
  return {
    background: sanitizeColor(s.background, ""),
    text: sanitizeColor(s.text, ""),
    accent: sanitizeColor(s.accent, ""),
    padding: PADDINGS.includes(s.padding) ? s.padding : "lg",
    align: ALIGNS.includes(s.align) ? s.align : "center",
    font: FONTS.includes(s.font) ? s.font : "",
    width: WIDTHS.includes(s.width) ? s.width : "normal",
    background_image: safeImage(s.background_image),
  };
}

function sanitizeSection(sec) {
  if (!sec || !SECTION_TYPES.includes(sec.type)) return null;
  const props = cleanValue("props", sec.props || {}, 0) || {};
  if (sec.type === "video") props.embed_url = videoEmbedUrl(sec.props?.video_url);
  if (sec.type === "form") props.form_id = isId(sec.props?.form_id) ? sec.props.form_id : "";
  if (sec.type === "calendar") props.calendar_slug = isId(sec.props?.calendar_slug) ? sec.props.calendar_slug : "";
  if (sec.type === "countdown") {
    const t = new Date(sec.props?.target || "");
    props.target = Number.isNaN(t.getTime()) ? "" : t.toISOString();
  }
  return {
    id: isId(sec.id) ? sec.id : `s${Math.random().toString(36).slice(2, 10)}`,
    type: sec.type,
    props,
    style: sanitizeStyle(sec.style || {}),
  };
}

function sanitizeSections(sections) {
  return (Array.isArray(sections) ? sections : []).slice(0, LIMITS.sections).map(sanitizeSection).filter(Boolean);
}

function sanitizeTheme(t = {}) {
  return {
    font: FONTS.includes(t.font) ? t.font : "sans",
    primary: sanitizeColor(t.primary, "#2563eb"),
    background: sanitizeColor(t.background, "#ffffff"),
    text: sanitizeColor(t.text, "#0f172a"),
  };
}

function sanitizeSeo(seo = {}, fallbackTitle = "") {
  return {
    title: cleanStr(seo.title, 120) || cleanStr(fallbackTitle, 120),
    description: cleanStr(seo.description, 300),
    og_image: safeImage(seo.og_image),
    // Settings > Page > "Hide from search engines": robots noindex on the page and left out of the sitemap.
    noindex: seo.noindex === true,
  };
}

/** Lowercase hostname without scheme/path; null when it is not a plausible public domain. */
function normalizeDomain(v) {
  let s = String(v || "").trim().toLowerCase();
  if (!s) return null;
  s = s.replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/:\d+$/, "").replace(/\.$/, "");
  if (s.length > 253) return null;
  if (!/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(s)) return null;
  if (/(^|\.)(web\.app|firebaseapp\.com|cloudfunctions\.net|localhost)$/.test(s)) return null;
  return s;
}

/**
 * Builds the published page snapshots of a site. Every page gets a unique slug, the index of the next funnel
 * step, and sanitised sections. Returns { pages, errors }.
 */
function buildPublishedPages(site) {
  const errors = [];
  const raw = (Array.isArray(site?.pages) ? site.pages : []).slice(0, LIMITS.pages);
  if (!raw.length) errors.push("Add at least one page before publishing.");
  const used = new Set();
  const pages = raw.map((p, i) => {
    let slug = slugify(p?.slug || p?.name, `page-${i + 1}`);
    if (used.has(slug)) {
      let n = 2;
      while (used.has(`${slug}-${n}`)) n++;
      slug = `${slug}-${n}`;
    }
    used.add(slug);
    if (!isId(p?.id)) errors.push(`Page ${i + 1} has no id.`);
    return {
      page_id: isId(p?.id) ? p.id : `p${i}`,
      name: cleanStr(p?.name, 120) || `Page ${i + 1}`,
      slug,
      order: i,
      seo: sanitizeSeo(p?.seo, p?.name || site?.name),
      sections: sanitizeSections(p?.sections),
    };
  });
  pages.forEach((p, i) => {
    p.next_page_slug = pages[i + 1]?.slug || "";
  });
  return { pages, errors };
}

module.exports = {
  SECTION_TYPES,
  LIMITS,
  slugify,
  safeLink,
  safeImage,
  videoEmbedUrl,
  sanitizeSection,
  sanitizeSections,
  sanitizeTheme,
  sanitizeSeo,
  normalizeDomain,
  buildPublishedPages,
};
