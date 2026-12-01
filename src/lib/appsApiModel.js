/**
 * Which backend serves the apps modules (docs/vps/APPS.md), and the VPS routes of their callables. Pure: no Firebase,
 * no "@/" imports (Node tests load it). The HTTP side is src/lib/appsApi.js; src/lib/callable.js routes the callables.
 *
 * Feature flags (build-time, Vite env), each "firestore" (default) | "postgres", plus VITE_CRM_API_URL:
 *   VITE_DOCUMENTS_BACKEND    documents & contracts (records, callables, the public signing page)
 *   VITE_REPUTATION_BACKEND   review requests + reputation settings
 *   VITE_LIVECHAT_BACKEND     the website chat (widget loader with backend=vps, inbox replies)
 *   VITE_AI_BACKEND           Conversation AI agents and suggestions
 *   VITE_WHATSAPP_BACKEND     WhatsApp Business Platform (Meta Cloud API): connection, templates, template sends
 *   VITE_META_BACKEND         Facebook / Instagram: Meta app, Page connect flow, Messenger / Instagram / chat replies
 *   VITE_SOCIAL_BACKEND       Social Planner (posts, accounts, categories, feeds, connect invites)
 *   VITE_APPS_PG_ACCOUNTS     optional comma list of sub-account ids that moved; empty = every sub-account
 * A module moves per sub-account and only after that sub-account's contacts did (they read and write contacts).
 */
import { contactsBackendFor } from "./contactsApiModel.js";

export const MODULE_FLAGS = Object.freeze({
  documents: "VITE_DOCUMENTS_BACKEND", reputation: "VITE_REPUTATION_BACKEND", livechat: "VITE_LIVECHAT_BACKEND", ai: "VITE_AI_BACKEND",
  whatsapp: "VITE_WHATSAPP_BACKEND", meta: "VITE_META_BACKEND", social: "VITE_SOCIAL_BACKEND",
});

/** Callable name -> module (the VPS route is POST /v1/callables/<name> with the same payload). */
export const CALLABLE_MODULES = Object.freeze({
  documentSend: "documents", documentVoid: "documents", documentRemind: "documents", documentSigningLink: "documents",
  sendReviewRequest: "reputation", saveReputationSettings: "reputation",
  aiAgentStatus: "ai", aiAgentSave: "ai", aiAgentDelete: "ai", aiAgentRefreshKnowledge: "ai", aiAgentTest: "ai", aiSuggestionSend: "ai", aiSuggestionDismiss: "ai",
  whatsapp: "whatsapp",
  metaSaveAppConfig: "meta", metaAppStatus: "meta", metaConnectUrl: "meta", metaPendingPages: "meta", metaConnectPages: "meta", metaConnections: "meta", metaDisconnect: "meta",
  sendChannelMessage: "meta",
  leadAds: "meta", // Facebook Lead Ads settings: form -> field mapping, import, retry (server/src/leadAds/api.js)
  socialPlanner: "social",
});

/** Social Planner lists the browser reads (GET /v1/accounts/:a/social/<kind>) by Firestore collection. */
export const SOCIAL_LISTS = Object.freeze({ SocialAccount: "accounts", SocialPost: "posts", SocialCategory: "categories", SocialRssFeed: "feeds" });
export const socialListPath = (collection, accountId) => (SOCIAL_LISTS[collection] && accountId ? `/v1/accounts/${encodeURIComponent(accountId)}/social/${SOCIAL_LISTS[collection]}` : null);
/** SSE change events (contactsApi.subscribeAccount) that mean "reload the Social Planner lists". */
export const SOCIAL_ENTITY_TYPES = new Set(["social_account", "social_post", "social_category", "social_feed"]);
/** The client's invite link (no sign-in): POST <api>/v1/public/social/invite when the Social Planner is on the VPS. */
export function socialInviteUrl(env = {}) {
  return on(env, "social") ? `${String(env.VITE_CRM_API_URL).replace(/\/+$/, "")}/v1/public/social/invite` : null;
}

const on = (env, module) => String(env[MODULE_FLAGS[module]] || "firestore").trim().toLowerCase() === "postgres" && Boolean(env.VITE_CRM_API_URL);

/** "postgres" | "firestore" for one module and sub-account (no sub-account: the module flag alone, e.g. the signing page). */
export function appsBackendFor(module, accountId, env = {}) {
  if (!MODULE_FLAGS[module] || !on(env, module)) return "firestore";
  if (!accountId) return "postgres";
  if (contactsBackendFor(accountId, env) !== "postgres") return "firestore";
  const only = String(env.VITE_APPS_PG_ACCOUNTS || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!only.length) return "postgres";
  return only.includes(accountId) ? "postgres" : "firestore";
}

/** -> "/v1/callables/<name>" when this call goes to the VPS, else null (Firebase). */
export function appsCallableRoute(name, data = {}, env = {}) {
  const module = CALLABLE_MODULES[name];
  if (!module) return null;
  return appsBackendFor(module, data?.accountId || null, env) === "postgres" ? `/v1/callables/${name}` : null;
}

/** Base URL of the public signing endpoint on the VPS, or null (the documentsPublic function). */
export function documentsPublicBase(env = {}) {
  return on(env, "documents") ? `${String(env.VITE_CRM_API_URL).replace(/\/+$/, "")}/v1/public/documents` : null;
}

/** The website chat loader URL for a widget (backend=vps loads the VPS chat window). */
export function chatWidgetScript(origin, widgetId, env = {}) {
  const base = `${String(origin || "").replace(/\/+$/, "")}/widget/chat.js?w=${encodeURIComponent(widgetId || "")}`;
  return on(env, "livechat") ? `${base}&backend=vps` : base;
}

/** SSE change events (contactsApi.subscribeAccount) that mean "reload the documents lists". */
export const DOCUMENT_ENTITY_TYPES = new Set(["document", "document_template", "document_event"]);

/** Fields the browser may not set on a document (firestore.rules signServerKeys + the tenant stamp). */
export const DOCUMENT_SERVER_KEYS = ["token_hashes", "signing_origin", "payment_pending", "automation_key", "automation_id", "id", "sub_account_id", "agency_id"];
export function documentPatch(patch = {}) {
  const out = {};
  for (const [k, v] of Object.entries(patch || {})) if (!DOCUMENT_SERVER_KEYS.includes(k) && v !== undefined) out[k] = v;
  return out;
}
