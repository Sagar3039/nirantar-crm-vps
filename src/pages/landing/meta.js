/**
 * Search metadata for every public marketing page: route -> content file, <title>, meta description,
 * breadcrumb label and structured data. pages.js pairs it with the page HTML for the browser; the build
 * (vite-plugin-seo.js) uses it to prerender each page with its head tags, and to check sitemap.xml.
 *
 * Plain data with no imports from the app, so Node (the Vite config, the tests) can load it.
 * Titles stay under ~60 characters and descriptions under ~160 (tests/seo.test.js checks both).
 */
import { LANDING_PRICES } from "../../lib/landingPlanPrices.js";
import { SITE_NAME, SITE_ORIGIN, absoluteUrl, breadcrumbLd, headTags, organizationLd, websiteLd } from "../../lib/seo.js";

export const MARKETING_META = {
  "/": {
    file: "home.html",
    title: "Nirantar: CRM for marketing agencies and their clients",
    description: "CRM for marketing agencies: a sub-account per client with contacts, pipelines, calendars and one inbox for SMS, WhatsApp, email and calls.",
    crumb: "Home",
  },
  "/product/inbox": {
    file: "pages/inbox.html",
    title: "Inbox: SMS, WhatsApp, email and calls | Nirantar",
    description: "One inbox per client sub-account for SMS, WhatsApp, email from your own mailbox, and browser calls with recording.",
    crumb: "Inbox",
  },
  "/product/bookings": {
    file: "pages/bookings.html",
    title: "Bookings: a public page per calendar | Nirantar",
    description: "Public booking pages with round robin and collective calendars, Google and Outlook sync, reminders and self-service rescheduling.",
    crumb: "Bookings",
  },
  "/product/payments": {
    file: "pages/payments.html",
    title: "Payments: invoices and payment links | Nirantar",
    description: "Invoices, estimates, payment links, subscriptions and coupons, paid by card through each client's own Stripe account.",
    crumb: "Payments",
  },
  "/product/workflows": {
    file: "pages/workflows.html",
    title: "Workflows: automatic follow-ups | Nirantar",
    description: "Workflows started by forms, replies, missed calls, bookings and payments that text, email, tag, wait and branch.",
    crumb: "Workflows",
  },
  "/product/team-roles": {
    file: "pages/team-roles.html",
    title: "Team roles and permissions | Nirantar",
    description: "Admin, user and viewer roles per sub-account, module-by-module permissions, email invites and invitation links.",
    crumb: "Team roles",
  },
  "/product/saas-mode": {
    file: "pages/saas-mode.html",
    title: "SaaS mode: sell your own plans | Nirantar",
    description: "On Agency Pro, create your own plans, bill clients through your Stripe and resell usage with your markup.",
    crumb: "SaaS mode",
  },
  "/integrations": {
    file: "pages/integrations.html",
    title: "Integrations: Twilio, Stripe, Gmail, Outlook | Nirantar",
    description: "Connect Twilio, Stripe, Gmail, Outlook, SendGrid, Google Calendar, Calendly, Cal.com and webhooks per sub-account.",
    crumb: "Integrations",
  },
  "/pricing": {
    file: "pages/pricing.html",
    title: "Pricing: plans from $97 a month | Nirantar",
    description: "Starter $97, Unlimited $297 and Agency Pro $497 a month, with a 14-day free trial, add-ons and usage prices.",
    crumb: "Pricing",
  },
  "/faq": {
    file: "pages/faq.html",
    title: "Questions about trials, billing and data | Nirantar",
    description: "Answers about the free trial, billing, failed payments, pausing, client access and your data.",
    crumb: "Questions",
  },
  "/privacy": {
    file: "pages/privacy.html",
    title: "Privacy policy: how Nirantar handles personal data",
    description: "What personal data Nirantar handles, how it is used and protected, and how long it is kept.",
    crumb: "Privacy policy",
  },
  "/terms": {
    file: "pages/terms.html",
    title: "Terms of service for Nirantar plans and accounts",
    description: "The terms for using Nirantar: plans, trial, usage, payments, acceptable use and your data.",
    crumb: "Terms of service",
  },
};

/** The sign-in screens are public too (prerendered with their own head tags, no page content). */
export const AUTH_META = {
  "/login": {
    title: "Sign in to Nirantar: CRM for marketing agencies",
    description: "Sign in to Nirantar, the CRM for marketing agencies and their clients.",
  },
  "/signup": {
    title: "Start a 14-day free trial | Nirantar",
    description: "Create your Nirantar agency account: a CRM sub-account per client, with a 14-day free trial on any plan.",
  },
};

const PLAN_NAMES = { starter: "Starter", unlimited: "Unlimited", agency_pro: "Agency Pro" };

/** schema.org SoftwareApplication with the three plans as offers (prices from landingPlanPrices.js). */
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
  return headTags({ title: m.title, description: m.description, path, origin });
}

/** Every URL that belongs in sitemap.xml. */
export const SITEMAP_PATHS = [...Object.keys(MARKETING_META), "/signup", "/login"];
