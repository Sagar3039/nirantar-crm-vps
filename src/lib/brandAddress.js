/**
 * The website and the CRM have an address each: inasuitcase.com shows the public pages, crm.inasuitcase.com is the CRM
 * (sign-in included). One build serves both, so a page opened on the wrong one moves to the right one. The server does
 * the same for a page that is loaded (deploy/vps/caddy/Caddyfile @appElsewhere / @siteOnCrm, kept in step by
 * tests/brand-address.test.js); this is for moving around inside the app. What customers' customers open (booking
 * pages, forms, payment links, published sites, the help center) works on both, and nothing moves on any other address.
 */
import { APP_ORIGIN, SITE_ORIGIN } from "./appUrls.js";
import { isMarketingPath } from "./publicPaths.js";

/** First part of every CRM address (src/App.jsx), sign-in and invitations included. */
export const APP_PATHS = [
  "login", "signup", "join", "invite", "no-access", "account", "platform", "dashboard", "launchpad", "sub-accounts", "contacts",
  "pipelines", "campaigns", "automations", "reports", "team", "snapshots", "reselling", "add-ons", "affiliate", "templates",
  "ideas", "suggestions", "support", "notifications", "settings", "custom", "prospecting", "partners", "university",
  "mobile-app", "desktop-app", "marketplace",
];

export const isAppPath = (pathname = "") => APP_PATHS.includes(String(pathname).split("/")[1] || "");

const hostOf = (origin) => { try { return new URL(origin).hostname; } catch { return ""; } };

/** Where this page belongs when it is on the wrong address -> its full URL there, or null to stay. */
export function rightAddress({ hostname, pathname, search = "", hash = "" }, { app = APP_ORIGIN, site = SITE_ORIGIN } = {}) {
  const appHost = hostOf(app);
  const siteHost = hostOf(site);
  if (!appHost || !siteHost || appHost === siteHost) return null;
  const onApp = hostname === appHost;
  const onSite = ["", "www.", "support.", "status."].some((sub) => hostname === `${sub}${siteHost}`);
  if (onSite && isAppPath(pathname)) return `${app}${pathname}${search}${hash}`;
  if (onApp && pathname === "/") return `${app}/login`;
  if (onApp && isMarketingPath(pathname)) return `${site}${pathname}${search}${hash}`;
  return null;
}
