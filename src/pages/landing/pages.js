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
import holidayOffer from "./pages/holiday-offer.html?raw";
import faq from "./pages/faq.html?raw";
import privacy from "./pages/privacy.html?raw";
import terms from "./pages/terms.html?raw";
import sites from "./pages/sites.html?raw";
import marketing from "./pages/marketing.html?raw";
import crm from "./pages/crm.html?raw";
import documents from "./pages/documents.html?raw";
import reputation from "./pages/reputation.html?raw";
import memberships from "./pages/memberships.html?raw";
import aiAgents from "./pages/ai-agents.html?raw";
import reporting from "./pages/reporting.html?raw";
import features from "./pages/features.html?raw";
import compare from "./pages/compare.html?raw";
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
  "pages/holiday-offer.html": holidayOffer,
  "pages/faq.html": faq,
  "pages/privacy.html": privacy,
  "pages/terms.html": terms,
  "pages/sites.html": sites,
  "pages/marketing.html": marketing,
  "pages/crm.html": crm,
  "pages/documents.html": documents,
  "pages/reputation.html": reputation,
  "pages/memberships.html": memberships,
  "pages/ai-agents.html": aiAgents,
  "pages/reporting.html": reporting,
  "pages/features.html": features,
  "pages/compare.html": compare,
};

export const MARKETING_PAGES = Object.fromEntries(
  Object.entries(MARKETING_META).map(([route, meta]) => [route, { ...meta, html: HTML_BY_FILE[meta.file] }]),
);
