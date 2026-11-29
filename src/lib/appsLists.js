/**
 * VPS reads (and the matching writes) of the apps pages' lists: AI agents, reputation, website chat, dashboard
 * totals. Routing and response shapes: src/lib/appsListsModel.js. Signed in with the Firebase ID token (appsRequest).
 */
import { appsRequest } from "@/lib/appsApi";
import {
  LIST_PATHS as P, listsBackendFor, aiAgentsFrom, newestItemsFrom, pendingSuggestionsFor, reviewsFrom, reviewRequestsFrom,
  reputationSettingsFrom, reviewBody, chatWidgetsFrom, chatWidgetBody, chatSessionFrom, dashboardTotalsFrom, dashboardNumbersFrom,
} from "@/lib/appsListsModel";
import { backendEnv } from "./backendEnv.js";

// One backend switch for every module (src/lib/backendEnv.js).
const env = backendEnv;
const enc = encodeURIComponent;

/** True when this page's lists come from the VPS for this sub-account. */
export const listsOnVps = (kind, accountId) => listsBackendFor(kind, accountId, env) === "postgres";

// AI agents
export const loadAiAgents = async (a) => aiAgentsFrom(await appsRequest("GET", P.aiAgents(a)));
export const loadAiSuggestions = async (a, status) => newestItemsFrom(await appsRequest("GET", P.aiSuggestions(a), undefined, status ? { status } : undefined));
export const loadAiUsage = async (a) => newestItemsFrom(await appsRequest("GET", P.aiUsage(a)));
export const loadPendingSuggestions = async (a, contactId) => pendingSuggestionsFor(await appsRequest("GET", P.aiSuggestions(a), undefined, { status: "pending" }), contactId);

// reputation
export const loadReviews = async (a) => reviewsFrom(await appsRequest("GET", P.reviews(a)));
export const loadReviewRequests = async (a) => reviewRequestsFrom(await appsRequest("GET", P.reviewRequests(a)));
export const loadReputationSettings = async (a) => reputationSettingsFrom(await appsRequest("GET", P.reputationSettings(a)));
export const createReview = (a, payload) => appsRequest("POST", P.reviews(a), reviewBody(payload));
export const updateReview = (a, id, patch) => appsRequest("PATCH", `${P.reviews(a)}/${enc(id)}`, reviewBody(patch));
export const deleteReview = (a, id) => appsRequest("DELETE", `${P.reviews(a)}/${enc(id)}`);

// website chat
export const loadChatWidgets = async (a) => chatWidgetsFrom(await appsRequest("GET", P.chatWidgets(a)));
export const createChatWidget = (a, doc) => appsRequest("POST", P.chatWidgets(a), chatWidgetBody(doc));
export const updateChatWidget = (a, id, patch) => appsRequest("PATCH", `${P.chatWidgets(a)}/${enc(id)}`, chatWidgetBody(patch));
export const deleteChatWidget = (a, id) => appsRequest("DELETE", `${P.chatWidgets(a)}/${enc(id)}`);
export const loadChatSession = async (a, id) => chatSessionFrom(await appsRequest("GET", P.chatSession(a, id)));

// dashboard
export const loadDashboardTotals = async (a, opts) => dashboardTotalsFrom(await appsRequest("GET", P.dashboard(a)), opts);
/** One GET /dashboard -> { totals (loadServerTotals shape), numbers (dashboardNumbersFrom) }. */
export async function loadDashboard(a, opts) {
  const res = await appsRequest("GET", P.dashboard(a));
  return { totals: dashboardTotalsFrom(res, opts), numbers: dashboardNumbersFrom(res) };
}
