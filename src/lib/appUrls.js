/**
 * The app's canonical public origin: canonical / Open Graph URLs and JSON-LD of the marketing pages, sitemap.xml,
 * robots.txt and llms.txt (rewritten by vite-plugin-seo.js at build time), canonical links of published /s/ sites and
 * the chat window's origin on customers' own domains.
 *
 *   VITE_APP_ORIGIN  e.g. https://app.example.com (shell or .env.production.local). Default: the VPS production origin (crm.inasuitcase.com; Firebase Hosting is retired).
 *                    The functions counterpart is APP_ORIGIN (functions/src/lib/appUrls.js); set both to the same value.
 *
 * Links to the page the user is already on use window.location.origin instead (preview channels, the firebaseapp.com
 * domain and localhost then keep working); this origin is for addresses that must be the same wherever they are built.
 *
 * Kept free of app imports and of the DOM: the Vite config loads it in Node (through seo.js), where import.meta.env does
 * not exist, so the default env is process.env there.
 */

export const DEFAULT_APP_ORIGIN = "https://crm.inasuitcase.com";

/** "app.example.com" / "https://app.example.com/" -> "https://app.example.com"; "" when the value is not a web origin. */
export function normalizeOrigin(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (u.username || u.password) return ""; // "mailto:x@y.com" would otherwise read as https://y.com
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : "";
  } catch {
    return "";
  }
}

const buildEnv = () => import.meta.env || globalThis.process?.env || {};

/** VITE_APP_ORIGIN as an origin, else the default. Throws when it is set but is not an http(s) origin. */
export function appOrigin(env = buildEnv()) {
  const raw = String(env?.VITE_APP_ORIGIN ?? "").trim();
  if (!raw) return DEFAULT_APP_ORIGIN;
  const origin = normalizeOrigin(raw);
  if (!origin) throw new Error(`VITE_APP_ORIGIN is not a web origin: "${raw}"`);
  return origin;
}

/** The app origin for this build (the default when VITE_APP_ORIGIN is invalid: vite-plugin-seo.js fails the build then). */
export const APP_ORIGIN = (() => {
  try {
    return appOrigin();
  } catch {
    return DEFAULT_APP_ORIGIN;
  }
})();

/**
 * The public files that carry the origin (copied from public/ as they are), with every DEFAULT_APP_ORIGIN replaced by
 * `origin`. Used by the build; the source files keep the default so `vite dev` and the tests read real URLs.
 */
export const ORIGIN_FILES = ["robots.txt", "sitemap.xml", "llms.txt"];

export function withOrigin(text, origin = APP_ORIGIN) {
  const target = String(origin || DEFAULT_APP_ORIGIN).replace(/\/+$/, "");
  return target === DEFAULT_APP_ORIGIN ? String(text) : String(text).split(DEFAULT_APP_ORIGIN).join(target);
}
