/**
 * Light / dark mode of the CRM: the pure part (no React, no DOM), also read by vite-plugin-seo.js for the start-up script.
 *
 * The CRM's own pages follow the theme the person picked. Everything a customer or visitor sees (landing, sign-in,
 * booking pages, forms, published sites, the member portal, hosted checkout) keeps its own look whatever is picked.
 */
export const THEMES = ["dark", "light"];
export const DEFAULT_THEME = "dark";
export const THEME_KEY = "nirantar:theme";
/** The field on the person's profile (Users/{uid}), so the choice follows them to their other devices. */
export const THEME_PROFILE_FIELD = "ui_theme";
/** Browser bar color per theme (--canvas in index.css). */
export const THEME_BAR_COLOR = { dark: "#08090a", light: "#f6f7f9" };

export const isTheme = (v) => THEMES.includes(v);
export const otherTheme = (t) => (t === "light" ? "dark" : "light");

/** First path segments of the signed-in app (src/App.jsx: the three layouts and what sits beside them). */
export const THEMED_SECTIONS = [
  "account", "platform", "launchpad", "dashboard", "contacts", "pipelines", "campaigns", "automations", "reports",
  "sub-accounts", "team", "snapshots", "reselling", "add-ons", "affiliate", "templates", "ideas", "suggestions",
  "support", "notifications", "settings", "custom", "no-access", "v2",
];
const THEMED_PATH = new RegExp(`^/(${THEMED_SECTIONS.join("|")})(/|$)`);

export function isThemedPath(pathname) {
  return THEMED_PATH.test(String(pathname || ""));
}

/** What <html data-theme> should be on this path; null = the page's own look. */
export function themeForPath(theme, pathname) {
  return isThemedPath(pathname) ? (isTheme(theme) ? theme : DEFAULT_THEME) : null;
}

/** Inline script for <head>: light mode is on before the first paint, so the page never flashes dark. */
export function themeBootScript() {
  return `<script>(function(){try{if(localStorage.getItem(${JSON.stringify(THEME_KEY)})==="light"&&${String(THEMED_PATH)}.test(location.pathname))document.documentElement.setAttribute("data-theme","light")}catch(e){}})()</script>`;
}
