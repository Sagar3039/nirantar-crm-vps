/**
 * Search metadata for every public marketing page: route -> content file, <title>, meta description,
 * breadcrumb label and structured data. pages.js pairs it with the page HTML for the browser; the build
 * (vite-plugin-seo.js) uses it to prerender each page with its head tags, and to check sitemap.xml.
 *
 * Plain data with no imports from the app, so Node (the Vite config, the tests) can load it.
 * Titles stay under ~60 characters and descriptions under ~160 (tests/seo.test.js checks both).
 *
 * i18n: deliberately English (// i18n-ignore below): SEO head tags of the public marketing site and /login, /signup (prerendered at build, inLanguage "en"), not signed-in app text.
 */
import { LANDING_PRICES } from "../../lib/landingPlanPrices.js";
import { DEFAULT_APP_ORIGIN, DEFAULT_SITE_ORIGIN } from "../../lib/appUrls.js";
import { SITE_NAME, SITE_ORIGIN, absoluteUrl, breadcrumbLd, headTags, organizationLd, websiteLd } from "../../lib/seo.js";

export const MARKETING_META = {
  "/": {
    file: "home.html",
    title: `${SITE_NAME}: the agency CRM, packed in one place`, // i18n-ignore
    description: "CRM for marketing agencies: a sub-account per client with contacts, pipelines, calendars and one inbox for SMS, WhatsApp, email and calls.", // i18n-ignore
    crumb: "Home",
  },
  "/product/inbox": {
    file: "pages/inbox.html",
    title: `Inbox: SMS, WhatsApp, email and calls | ${SITE_NAME}`, // i18n-ignore
    description: "One inbox per client sub-account for SMS, WhatsApp, email from your own mailbox, and browser calls with recording.", // i18n-ignore
    crumb: "Inbox",
  },
  "/product/bookings": {
    file: "pages/bookings.html",
    title: `Bookings: a public page per calendar | ${SITE_NAME}`, // i18n-ignore
    description: "Public booking pages with round robin and collective calendars, Google and Outlook sync, reminders and self-service rescheduling.", // i18n-ignore
    crumb: "Bookings",
  },
  "/product/payments": {
    file: "pages/payments.html",
    title: `Payments: invoices and payment links | ${SITE_NAME}`, // i18n-ignore
    description: "Invoices, estimates, payment links, subscriptions and coupons, paid by card through each client's own Stripe account.", // i18n-ignore
    crumb: "Payments",
  },
  "/product/workflows": {
    file: "pages/workflows.html",
    title: `Workflows: automatic follow-ups | ${SITE_NAME}`, // i18n-ignore
    description: "Workflows started by forms, replies, missed calls, bookings and payments that text, email, tag, wait and branch.", // i18n-ignore
    crumb: "Workflows",
  },
  "/product/team-roles": {
    file: "pages/team-roles.html",
    title: `Team roles and permissions | ${SITE_NAME}`, // i18n-ignore
    description: "Admin, user and viewer roles per sub-account, module-by-module permissions, email invites and invitation links.", // i18n-ignore
    crumb: "Team roles",
  },
  "/product/saas-mode": {
    file: "pages/saas-mode.html",
    title: `SaaS mode: sell your own plans | ${SITE_NAME}`, // i18n-ignore
    description: "On Agency and Enterprise, create your own plans, bill clients through your Stripe and resell usage with your markup.", // i18n-ignore
    crumb: "SaaS mode",
  },
  "/product/sites": {
    file: "pages/sites.html",
    title: `Websites, funnels and forms that fill the CRM | ${SITE_NAME}`, // i18n-ignore
    description: "Build client websites and funnels from ready sections, publish on their domain, and send every form lead into the CRM.", // i18n-ignore
    crumb: "Sites and funnels",
  },
  "/product/marketing": {
    file: "pages/marketing.html",
    title: `Email and SMS campaigns for every client | ${SITE_NAME}`, // i18n-ignore
    description: "Email and SMS campaigns per client: audiences by tag, scheduling, drip sends, A/B subject tests and open and click stats.", // i18n-ignore
    crumb: "Marketing",
  },
  "/product/crm": {
    file: "pages/crm.html",
    title: `CRM, contacts and sales pipelines per client | ${SITE_NAME}`, // i18n-ignore
    description: "Contacts, smart lists, custom fields, CSV import and drag-and-drop pipelines in a separate sub-account for each client.", // i18n-ignore
    crumb: "CRM and pipelines",
  },
  "/product/documents": {
    file: "pages/documents.html",
    title: `Proposals, contracts and e-signature | ${SITE_NAME}`, // i18n-ignore
    description: "Build proposals and contracts from templates, collect e-signatures by email or text, and invoice the agreed price on signing.", // i18n-ignore
    crumb: "Documents",
  },
  "/product/reputation": {
    file: "pages/reputation.html",
    title: `Review requests and a review widget | ${SITE_NAME}`, // i18n-ignore
    description: "Ask customers for reviews by SMS or email, keep every review in one list, and show approved ones on any website.", // i18n-ignore
    crumb: "Reputation",
  },
  "/product/memberships": {
    file: "pages/memberships.html",
    title: `Courses, memberships and a member portal | ${SITE_NAME}`, // i18n-ignore
    description: "Sell courses with drip lessons, paid access through payment links and a passwordless member portal for each client.", // i18n-ignore
    crumb: "Memberships",
  },
  "/product/ai-agents": {
    file: "pages/ai-agents.html",
    title: `AI agents for SMS, WhatsApp and email | ${SITE_NAME}`, // i18n-ignore
    description: "AI agents that answer or draft replies to SMS, WhatsApp and email from each client's business info, with hand-off to your team.", // i18n-ignore
    crumb: "AI agents",
  },
  "/product/reporting": {
    file: "pages/reporting.html",
    title: `Client reporting: leads, calls and sales | ${SITE_NAME}`, // i18n-ignore
    description: "Attribution, appointments, calls, email and SMS, and sales reports per client and across the agency, with CSV export.", // i18n-ignore
    crumb: "Reporting",
  },
  "/features": {
    file: "pages/features.html",
    title: `All features of the ${SITE_NAME} CRM in one list`, // i18n-ignore
    description: `Every ${SITE_NAME} feature in one list: sites, forms, inbox, campaigns, pipelines, e-signature, reviews, courses, AI and agency tools.`, // i18n-ignore
    crumb: "All features",
  },
  "/compare": {
    file: "pages/compare.html",
    title: `${SITE_NAME} vs separate tools: cost calculator`, // i18n-ignore
    description: `Add up what a CRM, site builder, email tool, scheduler and e-signature app cost per client, and compare it with one ${SITE_NAME} plan.`, // i18n-ignore
    crumb: "Compare",
  },
  "/integrations": {
    file: "pages/integrations.html",
    title: `Integrations: Twilio, Stripe, Gmail, Outlook | ${SITE_NAME}`, // i18n-ignore
    description: "Connect Twilio, Stripe, Gmail, Outlook, SendGrid, Google Calendar, Calendly, Cal.com and webhooks per sub-account.", // i18n-ignore
    crumb: "Integrations",
  },
  "/pricing": {
    file: "pages/pricing.html",
    title: `Pricing: packages from $49 a month | ${SITE_NAME}`, // i18n-ignore
    description: "Solo, Team, Agency and Enterprise packages from $49 a month. Pay yearly and pay the least. 14-day free trial.", // i18n-ignore
    crumb: "Pricing",
  },
  "/holiday-offer": {
    file: "pages/holiday-offer.html",
    title: `Holiday offer: 2 months free | ${SITE_NAME}`, // i18n-ignore
    description: "Use the whole Inasuitcase CRM free for 60 days, then $49 a month on the yearly Solo package. Start by December 31, 2026.", // i18n-ignore
    crumb: "Holiday offer",
  },
  "/faq": {
    file: "pages/faq.html",
    title: `Questions about trials, billing and data | ${SITE_NAME}`, // i18n-ignore
    description: "Answers about the free trial, billing, failed payments, pausing, client access and your data.", // i18n-ignore
    crumb: "Questions",
  },
  "/privacy": {
    file: "pages/privacy.html",
    title: `Privacy policy: how ${SITE_NAME} handles personal data`, // i18n-ignore
    description: `What personal data ${SITE_NAME} handles, how it is used and protected, and how long it is kept.`, // i18n-ignore
    crumb: "Privacy policy",
  },
  "/terms": {
    file: "pages/terms.html",
    title: `Terms of service for ${SITE_NAME} plans and accounts`, // i18n-ignore
    description: `The terms for using ${SITE_NAME}: plans, trial, usage, payments, acceptable use and your data.`, // i18n-ignore
    crumb: "Terms of service",
  },
};

/** The sign-in screens are public too (prerendered with their own head tags, no page content). */
export const AUTH_META = {
  "/login": {
    title: `Sign in to ${SITE_NAME}: CRM for marketing agencies`, // i18n-ignore
    description: `Sign in to ${SITE_NAME}, the CRM for marketing agencies and their clients.`, // i18n-ignore
  },
  "/signup": {
    title: `Create your account | ${SITE_NAME}`, // i18n-ignore
    description: `Create your ${SITE_NAME} account and try any package free. No card needed.`, // i18n-ignore
  },
};

const PLAN_NAMES = { solo: "Solo", team: "Team", agency: "Agency", enterprise: "Enterprise" };

/** schema.org SoftwareApplication with the packages as offers (prices from landingPlanPrices.js). */
export function softwareLd(origin = SITE_ORIGIN) {
  const offers = Object.entries(LANDING_PRICES).map(([id, p]) => ({
    "@type": "Offer",
    name: PLAN_NAMES[id] || id,
    price: String(p.monthly),
    priceCurrency: "USD",
    url: absoluteUrl("/pricing", origin),
    category: "subscription",
    priceSpecification: { "@type": "UnitPriceSpecification", price: String(p.monthly), priceCurrency: "USD", unitText: "MONTH", referenceQuantity: { "@type": "QuantitativeValue", value: 1, unitCode: "MON" } },
  }));
  return {
    "@type": "SoftwareApplication",
    "@id": `${absoluteUrl("/", origin)}#software`,
    name: SITE_NAME,
    applicationCategory: "BusinessApplication",
    applicationSubCategory: "CRM",
    operatingSystem: "Web",
    url: absoluteUrl("/", origin),
    description: MARKETING_META["/"].description,
    publisher: { "@id": `${absoluteUrl("/", origin)}#organization` },
    offers,
  };
}

const stripTags = (html) => String(html).replace(/<[^>]+>/g, "").replace(/&rsquo;/g, "’").replace(/&lsquo;/g, "‘").replace(/&ldquo;/g, "“").replace(/&rdquo;/g, "”").replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/&middot;/g, "·").replace(/&mdash;/g, "—").replace(/&ndash;/g, "–").replace(/\s+/g, " ").trim();

/** Question / answer pairs from the page's FAQ markup (<div class="faq__item"><h3>Q</h3><p>A</p></div>). */
export function faqPairs(html) {
  return [...String(html).matchAll(/<div class="faq__item"><h3>([\s\S]*?)<\/h3>([\s\S]*?)<\/div>/g)]
    .map((m) => ({ q: stripTags(m[1]), a: stripTags(m[2]) }))
    .filter((p) => p.q && p.a);
}

/** schema.org FAQPage from the page's own questions (so it always matches what the page shows). */
export function faqLd(html, path, origin = SITE_ORIGIN) {
  const pairs = faqPairs(html);
  if (!pairs.length) return null;
  return {
    "@type": "FAQPage",
    "@id": `${absoluteUrl(path, origin)}#faq`,
    mainEntity: pairs.map(({ q, a }) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
  };
}

/** Head tags (title, description, canonical, social, JSON-LD) for a marketing page. html = the page body. */
export function marketingHead(path, html = "", origin = SITE_ORIGIN) {
  const m = MARKETING_META[path] || MARKETING_META["/"];
  const url = absoluteUrl(path, origin);
  const webPage = {
    "@type": path === "/faq" ? ["WebPage", "FAQPage"] : "WebPage",
    "@id": `${url}#webpage`,
    url,
    name: m.title,
    description: m.description,
    inLanguage: "en",
    isPartOf: { "@id": `${absoluteUrl("/", origin)}#website` },
    publisher: { "@id": `${absoluteUrl("/", origin)}#organization` },
  };
  const graph = [organizationLd(origin), websiteLd(origin)];
  if (path === "/" || path === "/pricing") graph.push(softwareLd(origin));
  if (path !== "/") webPage.breadcrumb = breadcrumbLd([["Home", "/"], [m.crumb, path]], origin);
  if (path === "/faq") {
    const faq = faqLd(html, path, origin);
    if (faq) webPage.mainEntity = faq.mainEntity;
    else webPage["@type"] = "WebPage";
  } else if (path === "/") {
    webPage.about = { "@id": `${absoluteUrl("/", origin)}#software` };
  }
  graph.push(webPage);
  return headTags({ title: m.title, description: m.description, path, origin, jsonLd: { "@context": "https://schema.org", "@graph": graph } });
}

/** Head tags for /login and /signup. */
export function authHead(path, origin = SITE_ORIGIN) {
  const m = AUTH_META[path];
  // Sign-in is on the CRM's own address (src/lib/brandAddress.js).
  return headTags({ title: m.title, description: m.description, path, origin: origin === DEFAULT_SITE_ORIGIN ? DEFAULT_APP_ORIGIN : origin });
}

/** Every URL that belongs in sitemap.xml (sign-in and sign-up are on the CRM's address). */
export const SITEMAP_PATHS = Object.keys(MARKETING_META);
