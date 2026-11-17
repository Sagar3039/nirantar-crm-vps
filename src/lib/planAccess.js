/**
 * Which plan feature / module guards which screen. The plan matrix itself lives
 * in functions/src/billing/core.js (PLANS) and reaches the browser through the
 * `access` callable - this file only says "this menu item needs that key".
 */

/** Agency pages gated by a plan FEATURE. Everything not listed is available on every plan. */
export const AGENCY_ROUTE_FEATURE = {
  "/snapshots": { feature: "snapshots", label: "Account Snapshots" },
  "/reselling": { feature: "saas_mode", label: "SaaS Configurator" },
};

/** Agency Settings tabs gated by a plan feature or an add-on feature. */
export const SETTINGS_TAB_FEATURE = {
  "api-keys": { feature: "api_access", label: "API Keys" },
  "private-integrations": { feature: "api_access", label: "Private Integrations" },
  "domain-purchase": { feature: "white_label", label: "Domain Purchase" },
  "custom-menu": { feature: "white_label", label: "Custom Menu Links" },
  "system-emails": { feature: "white_label", label: "System Emails" },
  stripe: { feature: "rebilling", label: "Stripe" },
  "workflow-premium": { feature: "workflow_premium", label: "Workflow - Premium Features" },
  "workflow-ai": { feature: "conversation_ai", label: "Workflow - External AI Models" },
};

/** Sub-account sidebar path -> module key. Not listed (launchpad, dashboard, settings) = always on. */
export const SUB_PATH_MODULE = {
  conversations: "conversations", recordings: "recordings", calendars: "calendars", contacts: "contacts",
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

/** Add-on that also unlocks a feature/module (shown in upgrade walls). */
export const ADDON_FOR = { conversation_ai: "Conversation AI", workflow_premium: "Workflow Premium Actions", ai_agents: "Conversation AI" };
