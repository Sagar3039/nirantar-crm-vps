/**
 * Which backend serves a sub-account's contacts and companies, and how a Contacts list spec becomes an API query.
 * Pure: no Firebase, no "@/" imports (Node tests load it). The HTTP client is src/lib/contactsApi.js.
 *
 * Feature flag (build-time, Vite env):
 *   VITE_CONTACTS_BACKEND      "firestore" (default) | "postgres"
 *   VITE_CONTACTS_PG_ACCOUNTS  optional comma list of sub-account ids moved to PostgreSQL; empty = every sub-account
 *   VITE_CRM_API_URL           the VPS API, e.g. https://api.example.com (no trailing slash)
 * Until a sub-account is cut over (docs/vps/DESIGN.md "Migration plan") nothing changes for it.
 */

/** "postgres" or "firestore" for this sub-account. */
export function contactsBackendFor(accountId, env = {}) {
  const mode = String(env.VITE_CONTACTS_BACKEND || "firestore").trim().toLowerCase();
  if (mode !== "postgres" || !env.VITE_CRM_API_URL) return "firestore";
  const only = String(env.VITE_CONTACTS_PG_ACCOUNTS || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!only.length) return "postgres";
  return accountId && only.includes(accountId) ? "postgres" : "firestore";
}

/** Sorts the API can do (others fall back to newest first). */
export const API_SORTS = new Set(["created_date", "updated_at", "last_activity_at", "first_name", "last_name", "email", "company"]);

const has = (v) => v !== undefined && v !== null && v !== "" && v !== "all";

/**
 * A Contacts list spec (contactListQuery.serverSpec shape, or the raw page spec) -> { query, ids, unsupported }.
 *   query        URLSearchParams entries for GET /v1/accounts/:id/contacts
 *   ids          a saved list of given contacts (read with POST .../contacts/lookup)
 *   unsupported  reasons the API cannot answer exactly yet (smart-list conditions, unknown sort): the page says so
 */
export function specToQuery(spec = {}, { importListKey = null } = {}) {
  const query = {};
  const unsupported = [];
  const search = String(spec.search || "").trim();
  if (search) query.q = search.slice(0, 200);
  const status = has(spec.status) ? spec.status : spec.listStatus || null;
  if (has(spec.status) && spec.listStatus && spec.status !== spec.listStatus) return { query: null, ids: null, unsupported, none: true };
  if (status) query.status = String(status);
  if (has(spec.source)) query.source = String(spec.source);
  const tags = [spec.tag, spec.listTag].filter(has).map(String);
  if (tags.length === 2) {
    query.tags_all = tags.join(",");
  } else if (tags.length === 1) {
    query.tag = tags[0];
  }
  if (spec.hasPhone) query.has_phone = "1";
  if (spec.hasEmail) query.has_email = "1";
  const list = spec.list || null;
  const key = list && importListKey ? importListKey(list) : null;
  if (key) query.import_list = String(key);
  const conditions = spec.conditions || list?.filters || null;
  if (conditions && Array.isArray(conditions.groups) && conditions.groups.some((g) => (g?.conditions || []).some((c) => c?.field))) {
    unsupported.push("smart-list conditions");
  }
  const sort = spec.sortField || "created_date";
  if (API_SORTS.has(sort)) query.sort = sort;
  else {
    query.sort = "created_date";
    unsupported.push(`sorting by ${sort}`);
  }
  query.direction = spec.sortDirection === "asc" ? "asc" : "desc";
  const ids = !key && Array.isArray(list?.contact_ids) && list.contact_ids.length ? list.contact_ids.filter(Boolean) : null;
  return { query, ids, unsupported };
}

/**
 * The list's filters (a page spec) as the `filters` body of a server job (export, bulk actions over "all matching"):
 * the GET .../contacts query without its sort. { none: true } when the list is empty by definition; null when the
 * server cannot say the list exactly (smart-list conditions, a hand-picked list): the caller sends ids instead.
 */
export function jobFilters(spec = {}, { importListKey = null } = {}) {
  const plan = specToQuery(spec || {}, { importListKey });
  if (plan.none) return { none: true };
  if (plan.ids || plan.unsupported.some((u) => !u.startsWith("sorting"))) return null;
  const { sort: _s, direction: _d, ...filters } = plan.query;
  return filters;
}

/** Joins a base URL and a path with query parameters (empty values left out). */
export function apiUrl(base, path, query = {}) {
  // `base` may be relative ("/api": the app and the API share the host, e.g. crm.<brand> and srv...) or absolute.
  const origin = typeof globalThis.location?.origin === "string" && globalThis.location.origin !== "null" ? globalThis.location.origin : "http://localhost";
  const u = new URL(String(base).replace(/\/+$/, "") + path, origin);
  for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null && v !== "") u.searchParams.set(k, String(v));
  return u.toString();
}

/**
 * Turns the API's error body into an Error the pages already understand (err.code like the Firebase SDK's
 * "permission-denied", err.message for the toast).
 */
export function apiError(status, body) {
  const e = new Error(body?.error?.message || `The server answered ${status}.`);
  e.code = body?.error?.code || (status === 401 ? "unauthenticated" : status === 403 ? "permission-denied" : status === 404 ? "not-found" : "internal");
  e.status = status;
  if (body?.error?.details !== undefined) e.details = body.error.details; // callables answered by the VPS (support, ideas)
  return e;
}
