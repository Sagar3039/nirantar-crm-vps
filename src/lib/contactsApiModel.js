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
import { serverErrorText, withServerKey } from "./serverErrorText.js";

/** "postgres" or "firestore" for this sub-account. */
export function contactsBackendFor(accountId, env = {}) {
  const mode = String(env.VITE_CONTACTS_BACKEND || "firestore").trim().toLowerCase();
  if (mode !== "postgres" || !env.VITE_CRM_API_URL) return "firestore";
  const only = String(env.VITE_CONTACTS_PG_ACCOUNTS || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!only.length) return "postgres";
  return accountId && only.includes(accountId) ? "postgres" : "firestore";
}

/** Sorts the API can do (others fall back to newest first). */
export const API_SORTS = new Set(["created_date", "updated_at", "last_activity_at", "first_name", "last_name", "email", "company", "phone", "status", "source", "job_title",
  // server/src/repo/contacts.js SORTS: any column of the list (GoHighLevel "sort by any field").
  "name", "city", "state", "country", "postal_code", "address", "timezone", "website", "assigned_to", "created_source", "last_activity_type", "date_of_birth", "lead_score", "tags",
  "middle_name", "suffix", "prefix", "nickname", "industry", "company_size", "annual_revenue", "linkedin_url", "twitter", "facebook", "secondary_phone",
  "secondary_email", "fax", "contact_method", "follow_up_date"]);
/** A sort the server knows: a column above, or a custom field ("custom.<id>"). */
export const isApiSort = (sort) => API_SORTS.has(sort) || /^custom\.[A-Za-z0-9_-]{1,128}$/.test(String(sort || ""));

const has = (v) => v !== undefined && v !== null && v !== "" && v !== "all";
const hasConditions = (f) => Boolean(f) && Array.isArray(f.groups) && f.groups.some((g) => (g?.conditions || []).some((c) => c?.field));

/** The browser's IANA time zone (date filters are calendar days here), or "UTC". */
export function browserTimeZoneName() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/**
 * A Contacts list spec (contactListQuery.serverSpec shape, or the raw page spec) -> { query, ids, unsupported }.
 *   query        the filters for POST /v1/accounts/:id/contacts/list (GET /contacts takes the same names; `conditions`
 *                is then JSON text). A saved smart list is sent by id (`list_id`): the server reads its import list,
 *                chosen contacts and condition groups itself (server/src/repo/contactQuery.js).
 *   ids          a saved list of given contacts that has no id (read with POST .../contacts/lookup)
 *   unsupported  what the API cannot answer exactly (an unknown sort): the page says so
 */
export function specToQuery(spec = {}, { importListKey = null, tz = null } = {}) {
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
  let ids = null;
  if (list?.id) query.list_id = String(list.id);
  else if (list) {
    const key = importListKey ? importListKey(list) : null;
    if (key) query.import_list = String(key);
    else if (Array.isArray(list.contact_ids) && list.contact_ids.length) ids = list.contact_ids.filter(Boolean);
  }
  // An unsaved list's own conditions and the drawer's: the server applies both (AND).
  if (!list?.id && hasConditions(list?.filters)) {
    query.list_conditions = list.filters;
    if (ids) unsupported.push("conditions on a list of chosen contacts");
  }
  if (hasConditions(spec.conditions)) query.conditions = spec.conditions;
  if (query.conditions || query.list_conditions || query.list_id) query.tz = tz || browserTimeZoneName();
  const sort = spec.sortField || "created_date";
  if (isApiSort(sort)) query.sort = sort;
  else {
    query.sort = "created_date";
    unsupported.push(`sorting by ${sort}`);
  }
  query.direction = spec.sortDirection === "asc" ? "asc" : "desc";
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
  const e = withServerKey(new Error(serverErrorText(body?.error, `The server answered ${status}.`)), body?.error);
  e.code = body?.error?.code || (status === 401 ? "unauthenticated" : status === 403 ? "permission-denied" : status === 404 ? "not-found" : "internal");
  e.status = status;
  if (body?.error?.details !== undefined) e.details = body.error.details; // callables answered by the VPS (support, ideas)
  return e;
}
