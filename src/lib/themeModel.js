/**
 * Theme of the CRM: the pure part (no React, no DOM), also read by vite-plugin-seo.js for the start-up script.
 *
 * Four themes. Each paints two regions, each dark or light:
 *   - nav: the sidebar(s) and the top bar of the three layouts (data-theme on those elements),
 *   - content: everything else, the page itself (data-theme on <html>), so dialogs, popovers, dropdowns and toasts,
 *     which render at body level, follow the content.
 *
 * The CRM's own pages follow the theme the person picked. Everything a customer or visitor sees (landing, sign-in,
 * booking pages, forms, published sites, the member portal, hosted checkout) keeps its own look whatever is picked.
 */
export const THEMES = ["dark", "light", "dark-nav", "light-nav"];
export const DEFAULT_THEME = "dark";
export const THEME_KEY = "nirantar:theme";
/** The field on the person's profile (Users/{uid}), so the choice follows them to their other devices. */
export const THEME_PROFILE_FIELD = "ui_theme";
/** Browser bar color per look (--canvas in index.css); the bar sits next to the top bar, so it takes the nav's look. */
export const THEME_BAR_COLOR = { dark: "#08090a", light: "#f6f7f9" };

/** Which look each region takes in each theme. */
export const THEME_PARTS = {
  dark: { nav: "dark", content: "dark" },
  light: { nav: "light", content: "light" },
  "dark-nav": { nav: "dark", content: "light" },
  "light-nav": { nav: "light", content: "dark" },
};

/** The choices in the theme menu, in order. */
export const THEME_LABELS = {
  dark: "Dark",
  light: "Light",
  "dark-nav": "Dark navigation, light content",
  "light-nav": "Light navigation, dark content",
};

export const isTheme = (v) => THEMES.includes(v);
const parts = (t) => THEME_PARTS[isTheme(t) ? t : DEFAULT_THEME];
/** "dark" | "light": the look of the sidebars and top bar. */
export const navTheme = (t) => parts(t).nav;
/** "dark" | "light": the look of the page content (and of everything that floats over it). */
export const contentTheme = (t) => parts(t).content;
/** The themes whose content is light: <html data-theme="light"> before the first paint. */
export const LIGHT_CONTENT_THEMES = THEMES.filter((t) => THEME_PARTS[t].content === "light");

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

/** What <html data-theme> (the content's look) should be on this path; null = the page's own look. */
export function themeForPath(theme, pathname) {
  return isThemedPath(pathname) ? contentTheme(theme) : null;
}

/** Inline script for <head>: light content is on before the first paint, so the page never flashes dark. */
export function themeBootScript() {
  return `<script>(function(){try{if(${JSON.stringify(LIGHT_CONTENT_THEMES)}.indexOf(localStorage.getItem(${JSON.stringify(THEME_KEY)}))>=0&&${String(THEMED_PATH)}.test(location.pathname))document.documentElement.setAttribute("data-theme","light")}catch(e){}})()</script>`;
}
