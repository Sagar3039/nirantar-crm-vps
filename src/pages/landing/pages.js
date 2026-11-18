/**
 * Every public marketing page: route -> its <main> content plus the search metadata in ./meta.js
 * (title, description, structured data). MarketingPage renders them inside the shared navbar and footer
 * (./chrome.js); the build prerenders the same HTML (vite-plugin-seo.js).
 * The route list itself lives in src/lib/publicPaths.js (MARKETING_PATHS) so main.jsx can boot these
 * pages without loading this file; tests/landing-links.test.js keeps the three in sync.
 */
import home from "./home.html?raw";
import inbox from "./pages/inbox.html?raw";
import bookings from "./pages/bookings.html?raw";
import payments from "./pages/payments.html?raw";
import workflows from "./pages/workflows.html?raw";
import teamRoles from "./pages/team-roles.html?raw";
import saasMode from "./pages/saas-mode.html?raw";
import integrations from "./pages/integrations.html?raw";
import pricing from "./pages/pricing.html?raw";
import faq from "./pages/faq.html?raw";
import privacy from "./pages/privacy.html?raw";
import terms from "./pages/terms.html?raw";
import { MARKETING_META } from "./meta.js";

const HTML_BY_FILE = {
  "home.html": home,
  "pages/inbox.html": inbox,
  "pages/bookings.html": bookings,
  "pages/payments.html": payments,
  "pages/workflows.html": workflows,
  "pages/team-roles.html": teamRoles,
  "pages/saas-mode.html": saasMode,
  "pages/integrations.html": integrations,
  "pages/pricing.html": pricing,
  "pages/faq.html": faq,
  "pages/privacy.html": privacy,
  "pages/terms.html": terms,
};

export const MARKETING_PAGES = Object.fromEntries(
  Object.entries(MARKETING_META).map(([route, meta]) => [route, { ...meta, html: HTML_BY_FILE[meta.file] }]),
);
