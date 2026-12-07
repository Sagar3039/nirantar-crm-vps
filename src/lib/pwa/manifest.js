import { BRAND } from "../brand.js";
/**
 * The web app manifest: what a phone or computer uses when someone installs Inasuitcase from the browser (name under the
 * icon, launcher icons, splash and title-bar colours, which page opens first).
 *
 *   buildManifest()                 the default manifest, written to dist/manifest.webmanifest by vite-plugin-pwa.js
 *   brandedManifest(agency, origin) the same with an agency's white label (Company > White Label: app name, accent
 *                                   colour; Company > White Label > Mobile app: app icon). Null when the agency has no
 *                                   branding. The browser turns it into a blob: URL after sign-in (src/lib/pwa/manifestLink.js),
 *                                   so every URL in it is absolute.
 *   manifestProblems(m)             what would stop browsers from offering to install it (tests and the build use it)
 *
 * No browser or Node APIs here: the build (Node) and the app (browser) both import it.
 */

export const PWA_DEFAULTS = Object.freeze({
  name: BRAND.name,
  shortName: BRAND.name,
  // i18n-ignore: the install manifest is English (the static one is built at build time)
  description: "Leads, conversations, bookings and payments for your business, in one place.",
  // Design tokens (src/index.css): canvas #08090a is the app's background; the title bar matches it.
  themeColor: "#08090a",
  backgroundColor: "#08090a",
  startUrl: "/dashboard",
  scope: "/",
  id: "/",
});

/** Icons drawn by scripts/generate-pwa-icons.mjs from public/favicon.svg. */
export const PWA_ICONS = Object.freeze([
  { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
  { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
  { src: "/icons/maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
  { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
]);

export const MANIFEST_PATH = "/manifest.webmanifest";

const HEX = /^#[0-9a-f]{6}$/i;

export function buildManifest(overrides = {}) {
  const o = { ...PWA_DEFAULTS, ...overrides };
  return {
    id: o.id,
    name: o.name,
    short_name: o.shortName,
    description: o.description,
    lang: "en",
    dir: "ltr",
    start_url: o.startUrl,
    scope: o.scope,
    display: "standalone",
    background_color: o.backgroundColor,
    theme_color: o.themeColor,
    categories: ["business", "productivity"],
    prefer_related_applications: false,
    icons: (o.icons || PWA_ICONS).map((i) => ({ ...i })),
  };
}

/** Launchers cut names longer than about 12 characters: keep whole words when we can. */
export function shortAppName(name, max = 12) {
  const s = String(name || "").replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  const words = s.split(" ");
  let out = "";
  for (const w of words) {
    const next = out ? `${out} ${w}` : w;
    if (next.length > max) break;
    out = next;
  }
  return out || s.slice(0, max).trim();
}

const httpsUrl = (v) => {
  try {
    const u = new URL(String(v || ""));
    return u.protocol === "https:" ? u.toString() : "";
  } catch {
    return "";
  }
};

/** Agency.mobile_app_icon = { url, size }: a square image of at least 512 px, checked when it was saved. */
export function agencyAppIcon(agency) {
  const icon = agency?.mobile_app_icon;
  const url = httpsUrl(icon?.url);
  const size = Number(icon?.size);
  if (!url || !Number.isInteger(size) || size < 512 || size > 4096) return null;
  return { url, size };
}

/**
 * The agency's branded manifest (absolute URLs, for a blob: URL), or null when the agency has no white label for
 * the installed app (no app name, accent colour or app icon).
 */
export function brandedManifest(agency, origin) {
  const wl = agency?.company_settings?.white_label || {};
  const name = String(wl.app_name || wl.portal_title || "").replace(/\s+/g, " ").trim().slice(0, 40);
  const color = HEX.test(String(wl.primary_color || "").trim()) ? String(wl.primary_color).trim().toLowerCase() : "";
  const icon = agencyAppIcon(agency);
  if (!name && !color && !icon) return null;
  let base;
  try {
    base = new URL(String(origin || "")).origin;
  } catch {
    return null;
  }
  const abs = (p) => new URL(p, base).toString();
  const icons = icon
    ? [{ src: icon.url, sizes: `${icon.size}x${icon.size}`, purpose: "any" }]
    : PWA_ICONS.map((i) => ({ ...i, src: abs(i.src) }));
  return buildManifest({
    name: name || PWA_DEFAULTS.name,
    shortName: shortAppName(name || PWA_DEFAULTS.shortName),
    // i18n-ignore: same text as the static manifest, for a branded install
    description: name ? `${name}: leads, conversations, bookings and payments in one place.` : PWA_DEFAULTS.description,
    themeColor: color || PWA_DEFAULTS.themeColor,
    id: abs(PWA_DEFAULTS.id),
    startUrl: abs(PWA_DEFAULTS.startUrl),
    scope: abs(PWA_DEFAULTS.scope),
    icons,
  });
}

/**
 * Problems that keep Chrome / Edge / Safari from installing the app (empty when installable). Relative URLs are
 * read against `origin`.
 */
export function manifestProblems(m, origin = "https://app.example") {
  const out = [];
  if (!m || typeof m !== "object") return ["not an object"];
  if (!String(m.name || "").trim()) out.push("name is missing");
  if (!String(m.short_name || "").trim()) out.push("short_name is missing");
  else if (m.short_name.length > 12) out.push("short_name is longer than 12 characters");
  if (!["standalone", "fullscreen", "minimal-ui"].includes(m.display)) out.push("display must be standalone, fullscreen or minimal-ui");
  for (const key of ["theme_color", "background_color"]) if (!HEX.test(String(m[key] || ""))) out.push(`${key} must be a #rrggbb colour`);
  let start;
  let scope;
  try {
    start = new URL(m.start_url, origin);
    scope = new URL(m.scope || "/", origin);
  } catch {
    out.push("start_url or scope is not a URL");
  }
  if (start && scope) {
    if (start.origin !== new URL(origin).origin) out.push("start_url is on another site");
    if (!start.href.startsWith(scope.href)) out.push("start_url is outside the scope");
  }
  if (!m.id) out.push("id is missing");
  const icons = Array.isArray(m.icons) ? m.icons : [];
  const sizesOf = (i) => String(i.sizes || "").split(/\s+/).map((s) => Number(s.split("x")[0]) || 0);
  const purposes = (i) => String(i.purpose || "any").split(/\s+/);
  const anyIcons = icons.filter((i) => purposes(i).includes("any"));
  if (!anyIcons.some((i) => sizesOf(i).some((s) => s >= 192))) out.push("no icon of at least 192x192");
  if (!anyIcons.some((i) => sizesOf(i).some((s) => s >= 512))) out.push("no icon of at least 512x512 (needed for the splash screen)");
  for (const i of icons) {
    if (!i.src) out.push("an icon has no src");
    for (const s of String(i.sizes || "").split(/\s+/)) {
      const [w, h] = s.split("x");
      if (w !== h) out.push(`icon ${i.src} is not square (${s})`);
    }
  }
  return out;
}
