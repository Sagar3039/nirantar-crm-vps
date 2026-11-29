/**
 * List reads of the apps pages on the VPS (docs/vps/APPS.md, ADMIN.md): AI agents, reputation, website chat and the
 * dashboard totals. Pure: no Firebase, no "@/" imports (tests/apps-lists.test.js). The HTTP side is src/lib/appsLists.js.
 *
 * Which backend: the module flags of src/lib/appsApiModel.js (VITE_AI_BACKEND, VITE_REPUTATION_BACKEND,
 * VITE_LIVECHAT_BACKEND, per sub-account, after its contacts); the dashboard follows the sub-account's contacts: once
 * they are on PostgreSQL, GET /v1/accounts/:a/dashboard counts contacts, tasks and deals in SQL (the admin module
 * serves it whatever VITE_TENANCY_BACKEND says: it reads the tenancy rows the API always has).
 * Default everywhere: Firestore, exactly as before.
 */
import { appsBackendFor } from "./appsApiModel.js";
import { contactsBackendFor } from "./contactsApiModel.js";

/** "postgres" | "firestore" for a page's lists. kind: ai | reputation | livechat | dashboard. */
export function listsBackendFor(kind, accountId, env = {}) {
  if (kind === "dashboard") {
    if (!accountId) return "firestore";
    return contactsBackendFor(accountId, env) === "postgres" ? "postgres" : "firestore";
  }
  return appsBackendFor(kind, accountId, env);
}

const enc = encodeURIComponent;
const accPath = (accountId, tail) => `/v1/accounts/${enc(accountId)}/${tail}`;

/** The VPS route of one list. */
export const LIST_PATHS = Object.freeze({
  aiAgents: (a) => accPath(a, "ai-agents"),
  aiSuggestions: (a) => accPath(a, "ai-suggestions"),
  aiUsage: (a) => accPath(a, "ai-usage"),
  reviews: (a) => accPath(a, "reviews"),
  reviewRequests: (a) => accPath(a, "review-requests"),
  reputationSettings: (a) => accPath(a, "reputation-settings"),
  chatWidgets: (a) => accPath(a, "chat-widgets"),
  chatSession: (a, id) => accPath(a, `chat-sessions/${enc(id)}`),
  dashboard: (a) => accPath(a, "dashboard"),
});

const arr = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object" && x.id) : []);
const newestFirst = (...fields) => (a, b) => {
  const k = (x) => String(fields.map((f) => x[f]).find(Boolean) || "");
  return k(b).localeCompare(k(a));
};

/* ---- AI agents ---------------------------------------------------------------------------------------------- */

/** { items } of /ai-agents -> the page's agent list (deleted ones hidden, by name). */
export const aiAgentsFrom = (res) => arr(res?.items).filter((x) => !x.deleted_at).sort((x, y) => String(x.name || "").localeCompare(String(y.name || "")));
/** { items } of /ai-suggestions or /ai-usage -> newest first. */
export const newestItemsFrom = (res) => arr(res?.items).sort(newestFirst("created_at"));
/** Pending drafts of one contact, oldest first (the conversation thread's AiSuggestions). */
export const pendingSuggestionsFor = (res, contactId) =>
  arr(res?.items).filter((s) => s.contact_id === contactId && (s.status || "pending") === "pending").sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")));
/** How often the thread re-reads its drafts on the VPS (Firestore pushes them live). */
/** @deprecated the drafts follow the live-update stream now (src/lib/liveUpdates.js); kept for older callers. */
export const SUGGESTION_POLL_MS = 10000;

/* ---- reputation --------------------------------------------------------------------------------------------- */

export const reviewsFrom = (res) => arr(res?.reviews).sort(newestFirst("review_date", "created_at"));
export const reviewRequestsFrom = (res) => arr(res?.requests).sort(newestFirst("created_at"));
export const reputationSettingsFrom = (res) => (res?.settings && typeof res.settings === "object" ? res.settings : {});
/** The browser's review fields (the server stamps sub_account_id / agency_id / created_by itself). */
const REVIEW_SERVER_KEYS = ["id", "sub_account_id", "agency_id", "created_by"];
export function reviewBody(payload = {}) {
  const out = {};
  for (const [k, v] of Object.entries(payload || {})) if (!REVIEW_SERVER_KEYS.includes(k) && v !== undefined) out[k] = v;
  return out;
}

/* ---- website chat ------------------------------------------------------------------------------------------- */

export const chatWidgetsFrom = (res) => arr(res?.widgets).sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")));
const WIDGET_SERVER_KEYS = ["id", "sub_account_id", "agency_id", "created_by"];
/** A widget document for POST / PATCH (the server sets the tenant stamp). */
export function chatWidgetBody(doc = {}) {
  const out = {};
  for (const [k, v] of Object.entries(doc || {})) if (!WIDGET_SERVER_KEYS.includes(k) && v !== undefined) out[k] = v;
  return out;
}
/** { session } of /chat-sessions/:id -> the session document (null when missing). */
export const chatSessionFrom = (res) => (res?.session && typeof res.session === "object" ? res.session : null);

/* ---- dashboard ---------------------------------------------------------------------------------------------- */

/**
 * GET /dashboard -> the page's loadServerTotals shape { contactCount, deals | null }. Deal totals only for people who
 * see every deal (`withDeals`), like the Firestore aggregation; the server already limits "only assigned data" staff.
 */
export function dashboardTotalsFrom(res, { withDeals = true } = {}) {
  const contactCount = Number(res?.contacts?.total) || 0;
  if (!withDeals) return { contactCount, deals: null };
  const d = res?.deals && typeof res.deals === "object" ? res.deals : {};
  const of = (s) => ({ n: Number(d[s]?.count) || 0, v: Number(d[s]?.value) || 0 });
  let dealCount = 0;
  let dealValue = 0;
  for (const s of Object.keys(d)) { dealCount += of(s).n; dealValue += of(s).v; }
  return {
    contactCount,
    deals: {
      dealCount, dealValue,
      wonCount: of("won").n, wonValue: of("won").v,
      lostCount: of("lost").n, lostValue: of("lost").v,
      abandonedCount: of("abandoned").n, abandonedValue: of("abandoned").v,
    },
  };
}

/**
 * GET /dashboard -> the numbers AccountDashboard otherwise counts in Firestore: contacts by status (accountStatsModel
 * STATUS_KEYS), new contacts in the last 30 days vs the 30 before ({ current, previous }, reportData.periodTotals
 * shape), the open tasks and the contact total.
 */
export function dashboardNumbersFrom(res) {
  const c = res?.contacts || {};
  const by = c.byStatus && typeof c.byStatus === "object" ? c.byStatus : {};
  const total = Number(c.total) || 0;
  const status = { lead: 0, prospect: 0, customer: 0, churned: 0, unqualified: 0 };
  for (const k of Object.keys(status)) status[k] = Number(by[k]) || 0;
  return {
    total,
    status,
    created: { current: Number(c.new30) || 0, previous: Number(c.prev30) || 0 },
    pendingTasks: res?.tasks && Number.isFinite(Number(res.tasks.pending)) ? Number(res.tasks.pending) : null,
  };
}
