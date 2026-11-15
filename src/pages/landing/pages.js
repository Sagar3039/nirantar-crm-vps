/**
 * Every public marketing page: route -> its <main> content, <title> and meta description.
 * MarketingPage renders them inside the shared navbar and footer (./chrome.js).
 * The route list itself lives in src/lib/publicPaths.js (MARKETING_PATHS) so main.jsx can boot these
 * pages without loading this file; tests/landing-links.test.mjs keeps the two in sync.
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

export const MARKETING_PAGES = {
  "/": {
    html: home,
    title: "Nirantar: CRM for marketing agencies and their clients",
    description: "CRM for marketing agencies: a sub-account per client with contacts, pipelines, calendars and one inbox for SMS, WhatsApp, email and calls.",
  },
  "/product/inbox": {
    html: inbox,
    title: "Inbox: SMS, WhatsApp, email and calls | Nirantar",
    description: "One inbox per client sub-account for SMS, WhatsApp, email from your own mailbox, and browser calls with recording.",
  },
  "/product/bookings": {
    html: bookings,
    title: "Bookings: a public page per calendar | Nirantar",
    description: "Public booking pages with round robin and collective calendars, Google and Outlook sync, reminders and self-service rescheduling.",
  },
  "/product/payments": {
    html: payments,
    title: "Payments: invoices and payment links | Nirantar",
    description: "Invoices, estimates, payment links, subscriptions and coupons, paid by card through each client's own Stripe account.",
  },
  "/product/workflows": {
    html: workflows,
    title: "Workflows: automatic follow-ups | Nirantar",
    description: "Workflows started by forms, replies, missed calls, bookings and payments that text, email, tag, wait and branch.",
  },
  "/product/team-roles": {
    html: teamRoles,
    title: "Team roles and permissions | Nirantar",
    description: "Admin, user and viewer roles per sub-account, module-by-module permissions, email invites and invitation links.",
  },
  "/product/saas-mode": {
    html: saasMode,
    title: "SaaS mode: sell your own plans | Nirantar",
    description: "On Agency Pro, create your own plans, bill clients through your Stripe and resell usage with your markup.",
  },
  "/integrations": {
    html: integrations,
    title: "Integrations: Twilio, Stripe, Gmail, Outlook | Nirantar",
    description: "Connect Twilio, Stripe, Gmail, Outlook, SendGrid, Google Calendar, Calendly, Cal.com and webhooks per sub-account.",
  },
  "/pricing": {
    html: pricing,
    title: "Pricing | Nirantar",
    description: "Starter $97, Unlimited $297 and Agency Pro $497 a month, with a 14-day free trial, add-ons and usage prices.",
  },
  "/faq": {
    html: faq,
    title: "Questions | Nirantar",
    description: "Answers about the free trial, billing, failed payments, pausing, client access and your data.",
  },
  "/privacy": {
    html: privacy,
    title: "Privacy policy | Nirantar",
    description: "What personal data Nirantar handles, how it is used and protected, and how long it is kept.",
  },
  "/terms": {
    html: terms,
    title: "Terms of service | Nirantar",
    description: "The terms for using Nirantar: plans, trial, usage, payments, acceptable use and your data.",
  },
};
