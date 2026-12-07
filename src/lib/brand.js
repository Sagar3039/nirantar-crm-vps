/**
 * The product's name and look, in one place. Change the name here (and in server/src/lib/brand.cjs, which a test keeps
 * equal) and every screen, page title, manifest, e-mail and landing page follows.
 *
 *   BRAND.name        "Inasuitcase": the product name everywhere a user reads it
 *   BRAND.shortName   under a phone's home-screen icon (launchers cut at ~12 characters)
 *   BRAND.tagline     one line for login, landing and share cards
 *   BRAND.description one sentence for meta descriptions and the PWA manifest
 *   BRAND.domains     the public hosts (landing, app, support, docs, status)
 *   BRAND.urls        the same as https:// origins
 *   BRAND.colors      the brand accent: `mark` fills the suitcase icon (white "i" on it is 5.0:1), `textOnLight` /
 *                     `textOnDark` are AA (>= 4.5:1) for accent text on white / on the app canvas #08090a.
 *                     Only brand elements use it (logo, landing hero, login); the UI keeps its blue `--primary`.
 *
 * Internal identifiers keep the old name on purpose (package names, Firebase project "nirantarcrm", localStorage
 * keys "nirantar_*", DB "nirantar", /opt/nirantar paths, webhook header names): renaming them would lose data or
 * break integrations, and nobody reads them.
 *
 * No browser or Node APIs here: the app, the build plugins and tests all import it.
 */

export const BRAND = Object.freeze({
  name: "Inasuitcase",
  shortName: "Inasuitcase",
  tagline: "Your whole business, packed in one place.",
  // i18n-ignore: brand copy for the build (static meta tags, manifest), in English like the landing pages
  description: "Leads, conversations, bookings and payments for your business, packed in one place.",
  domains: Object.freeze({
    landing: "inasuitcase.com",
    app: "crm.inasuitcase.com",
    support: "support.inasuitcase.com",
    docs: "docs.inasuitcase.com",
    status: "status.inasuitcase.com",
  }),
  urls: Object.freeze({
    landing: "https://inasuitcase.com",
    app: "https://crm.inasuitcase.com",
    support: "https://support.inasuitcase.com",
    docs: "https://docs.inasuitcase.com", // the old static help site (docs-site/build.mjs SITE.url); people are sent to helpCenter
    helpCenter: "https://inasuitcase.com/help-desk", // the public Help Center (src/pages/public/helpdesk), linked as /help-desk
    status: "https://status.inasuitcase.com",
  }),
  colors: Object.freeze({
    mark: "#b45309",
    markInk: "#ffffff",
    textOnLight: "#b45309",
    textOnDark: "#f59e0b",
  }),
});

/** "Page not found | Inasuitcase". */
export const brandTitle = (title) => (title ? `${title} | ${BRAND.name}` : BRAND.name);

/**
 * The suitcase mark as SVG markup (32 x 32 units): a rounded case with a handle and a white "i". Same drawing as
 * public/favicon.svg and scripts/generate-pwa-icons.mjs. Pass a class or size; the colours are fixed so it reads the
 * same on light and dark grounds.
 */
export function brandMarkSvg({ size = 24, className = "", title = "" } = {}) {
  const t = title ? `<title>${title}</title>` : "";
  const aria = title ? `role="img" aria-label="${title}"` : 'aria-hidden="true"';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="${size}" height="${size}"${className ? ` class="${className}"` : ""} ${aria}>${t}${BRAND_MARK_PATHS}</svg>`;
}

/** The inner drawing of the mark, shared by brandMarkSvg, the React BrandMark and public/favicon.svg. */
export const BRAND_MARK_PATHS =
  `<path d="M11.5 10V7.5A3.5 3.5 0 0 1 15 4h2a3.5 3.5 0 0 1 3.5 3.5V10" fill="none" stroke="${BRAND.colors.mark}" stroke-width="3"/>` +
  `<rect x="3" y="9" width="26" height="20" rx="5.5" fill="${BRAND.colors.mark}"/>` +
  `<circle cx="16" cy="14.3" r="2.2" fill="${BRAND.colors.markInk}"/>` +
  `<rect x="14.2" y="18.6" width="3.6" height="6.8" rx="1.8" fill="${BRAND.colors.markInk}"/>`;
