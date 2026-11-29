/**
 * Which backend serves a sub-account's opportunities (Deal, Pipeline), and how the board's reads become API queries.
 * Pure: no Firebase, no "@/" imports (Node tests load it). The HTTP client is src/lib/opportunitiesApi.js.
 *
 * Feature flag (build-time, Vite env), like the contacts one (src/lib/contactsApiModel.js):
 *   VITE_OPPORTUNITIES_BACKEND      "firestore" (default) | "postgres"
 *   VITE_OPPORTUNITIES_PG_ACCOUNTS  optional comma list of sub-account ids moved to PostgreSQL; empty = every one
 *   VITE_CRM_API_URL                the VPS API
 * A sub-account's opportunities move together with its contacts (deals copy contact fields; the API checks contact ids).
 */

export function opportunitiesBackendFor(accountId, env = {}) {
  const mode = String(env.VITE_OPPORTUNITIES_BACKEND || "firestore").trim().toLowerCase();
  if (mode !== "postgres" || !env.VITE_CRM_API_URL) return "firestore";
  const only = String(env.VITE_OPPORTUNITIES_PG_ACCOUNTS || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!only.length) return "postgres";
  return accountId && only.includes(accountId) ? "postgres" : "firestore";
}

/** Equality conditions fetchDeals takes ([["contact_id", id], ["pipeline_id", id], ["status", "won"]]) -> query. */
const COND_PARAMS = { contact_id: "contact_id", pipeline_id: "pipeline_id", stage_id: "stage_id", status: "status", owner_id: "owner" };
export function condsToQuery(conds = []) {
  const query = { status: "all" };
  const unsupported = [];
  for (const [field, value] of conds) {
    const param = COND_PARAMS[field];
    if (!param) unsupported.push(field);
    else if (field === "pipeline_id" && (value === "" || value === null)) query.orphans = "1";
    else query[param] = String(value);
  }
  return { query, unsupported };
}

/** The board's filter state (boardModel DEFAULT_FILTERS) -> GET .../board / .../deals query parameters. */
export function filtersToQuery(f = {}) {
  const q = {};
  const list = (v) => (Array.isArray(v) && v.length ? v.join(",") : "");
  if (f.status) q.status = f.status;
  if (f.search || f.q) q.q = String(f.search || f.q).slice(0, 200);
  q.owner = list(f.owners);
  q.follower = list(f.followers);
  q.tag = list(f.tags);
  q.source = list(f.sources);
  q.lost_reason = list(f.lostReasons);
  for (const [from, to] of [["valueMin", "value_min"], ["valueMax", "value_max"], ["createdFrom", "created_from"], ["createdTo", "created_to"],
    ["stageChangedFrom", "stage_changed_from"], ["stageChangedTo", "stage_changed_to"], ["expectedCloseFrom", "close_from"], ["expectedCloseTo", "close_to"]]) {
    if (f[from] !== undefined && f[from] !== null && f[from] !== "") q[to] = String(f[from]);
  }
  if (f.staleOnly) q.stale = "1";
  if (f.custom && typeof f.custom === "object") {
    const simple = Object.fromEntries(Object.entries(f.custom).filter(([, v]) => v !== "" && v !== null && v !== undefined && typeof v !== "object"));
    if (Object.keys(simple).length) q.custom = JSON.stringify(simple);
  }
  return Object.fromEntries(Object.entries(q).filter(([, v]) => v !== ""));
}

/** Board sort keys the API orders by (boardModel SORT keys; others are sorted in the browser). */
export const API_DEAL_SORTS = new Set(["created", "updated", "value", "name", "contact", "owner", "source", "status", "days_in_stage", "close_date"]);

/** Fields a browser deal write may send (the API ignores the server-kept ones anyway). */
const SERVER_KEYS = new Set(["id", "sub_account_id", "agency_id", "created_by", "created_at", "created_date", "updated_at", "version", "_legacy",
  "migrated_from", "created_by_automation_id", "automation_meta", "skip_automation", "import_batch_id", "last_stage_change", "last_status_change", "won_at", "lost_at"]);
export function dealWriteBody(fields = {}) {
  return Object.fromEntries(Object.entries(fields).filter(([k, v]) => !SERVER_KEYS.has(k) && v !== undefined));
}
