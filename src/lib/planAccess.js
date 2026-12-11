/**
 * Which plan feature / module guards which screen. The plan matrix itself lives
 * in functions/src/billing/core.js (PLANS) and reaches the browser through the
 * `access` callable - this file only says "this menu item needs that key".
 */
import { lt } from "./libText.js";

/** Agency pages gated by a plan FEATURE. Everything not listed is available on every plan. */
export const AGENCY_ROUTE_FEATURE = {
  "/snapshots": { feature: "snapshots", get label() { return lt("planAccess.agency_route_feature.snapshots", {}, "Account Snapshots"); } },
  "/reselling": { feature: "saas_mode", get label() { return lt("planAccess.agency_route_feature.reselling", {}, "SaaS Configurator"); } },
};

/** Agency Settings tabs gated by a plan feature or an add-on feature. */
export const SETTINGS_TAB_FEATURE = {
  "api-keys": { feature: "api_access", get label() { return lt("planAccess.settings_tab_feature.api_keys", {}, "API Keys"); } },
  "private-integrations": { feature: "api_access", get label() { return lt("planAccess.settings_tab_feature.private_integrations", {}, "Private Integrations"); } },
  "domain-purchase": { feature: "white_label", get label() { return lt("planAccess.settings_tab_feature.domain_purchase", {}, "Domain Purchase"); } },
  "custom-menu": { feature: "white_label", get label() { return lt("planAccess.settings_tab_feature.custom_menu", {}, "Custom Menu Links"); } },
  "system-emails": { feature: "white_label", get label() { return lt("planAccess.settings_tab_feature.system_emails", {}, "System Emails"); } },
  stripe: { feature: "rebilling", label: "Stripe" },
  "workflow-premium": { feature: "workflow_premium", get label() { return lt("planAccess.settings_tab_feature.workflow_premium", {}, "Workflow - Premium Features"); } },
  "workflow-ai": { feature: "conversation_ai", get label() { return lt("planAccess.settings_tab_feature.workflow_ai", {}, "Workflow - External AI Models"); } },
};

/** Sub-account sidebar path -> module key. Not listed (launchpad, dashboard, settings) = always on. */
export const SUB_PATH_MODULE = {
  conversations: "conversations", "power-dialer": "conversations", recordings: "recordings", calendars: "calendars", contacts: "contacts",
  opportunities: "opportunities", payments: "payments", documents: "payments", "ai-agents": "ai_agents", marketing: "marketing",
  automation: "automation", sites: "sites", memberships: "memberships", "media-storage": "media_storage",
  reputation: "reputation", reporting: "reporting", "app-marketplace": "app_marketplace", "phone-system": "phone_system",
};

/** Sub-account Settings tabs that belong to a module. */
export const SUB_SETTINGS_MODULE = {
  calendars: "calendars", phone: "phone_system", whatsapp: "conversations", "opportunities-pipelines": "opportunities",
};

export const MODULE_LABEL = {
  conversations: "Conversations", calendars: "Calendars", contacts: "Contacts", opportunities: "Opportunities", payments: "Payments",
  phone_system: "Phone System", recordings: "Call Recordings", marketing: "Marketing", automation: "Automation", sites: "Sites",
  reputation: "Reputation", reporting: "Reporting", media_storage: "Media Storage", memberships: "Memberships",
  app_marketplace: "App Marketplace", ai_agents: "AI Agents",
};

export const FEATURE_LABEL = {
  white_label: "White-label & custom domain", api_access: "API access", snapshots: "Snapshots & templates",
  rebilling: "SMS / call / email rebilling", saas_mode: "SaaS mode (resell plans to clients)", priority_support: "Priority support",
  conversation_ai: "Conversation AI", workflow_premium: "Workflow premium actions",
};

/** One plain sentence per module: the "What you get with ..." line on upgrade walls. */
export const MODULE_BLURB = {
  conversations: "One inbox for SMS, email, WhatsApp and website chat with your contacts.",
  calendars: "Booking calendars so people can schedule appointments themselves.",
  contacts: "Keep every lead and customer, with their history, in one place.",
  opportunities: "Track deals through your sales pipelines from first contact to won.",
  payments: "Send invoices, take payments, and send proposals and contracts for e-signature.",
  phone_system: "Business phone numbers for calling and texting from the CRM.",
  recordings: "Listen back to recorded calls.",
  marketing: "Email and SMS campaigns, social posts and reusable templates.",
  automation: "Workflows that follow up and do repetitive work for you.",
  sites: "Build websites, funnels and forms that capture leads.",
  reputation: "Ask customers for reviews and reply to them in one place.",
  reporting: "Dashboards and reports on leads, calls and revenue.",
  media_storage: "One library for your images, videos and files.",
  memberships: "Courses and members-only areas for your customers.",
  app_marketplace: "Connect third-party apps to this account.",
  ai_agents: "AI agents that answer SMS, WhatsApp and email for you.",
};

/** One plain sentence per plan feature: the "What you get with ..." line on upgrade walls. */
export const FEATURE_BLURB = {
  white_label: "Use your own brand, web address, menu links and email wording.",
  api_access: "Connect your own tools and code to your agency with API keys.",
  snapshots: "Save an account's setup as a template and reuse it for every new client.",
  rebilling: "Charge clients for the SMS, calls and email they use.",
  saas_mode: "Sell your own software plans to clients and bill them automatically.",
  priority_support: "Faster answers from the support team.",
  conversation_ai: "AI that replies to conversations and powers AI steps in workflows.",
  workflow_premium: "Webhooks, custom code and external AI actions inside workflows.",
};

/** Add-on that also unlocks a feature/module (shown in upgrade walls). */
export const ADDON_FOR = { conversation_ai: "Conversation AI", workflow_premium: "Workflow Premium Actions", ai_agents: "Conversation AI" };
