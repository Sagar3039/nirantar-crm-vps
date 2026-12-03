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
  q.stage_id = list(f.stages);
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

/**
 * startDealsJob's Firebase call (bulkJobs "start": deals_update with params.operation, deals_delete,
 * create_opportunities) -> the body of POST /v1/accounts/:a/jobs/opportunities (server/src/routes/opportunities.js).
 */
export function dealsJobBody({ op, ids = [], params = null }) {
  const p = params && typeof params === "object" ? params : {};
  if (op === "create_opportunities") return { op: "create_from_contacts", contactIds: ids, params: p };
  if (op === "deals_delete") return { op: "delete", ids };
  if (op === "deals_update") {
    const { operation, ...rest } = p;
    return { op: "update", ids, params: { ...rest, kind: operation } };
  }
  throw new Error(`Unknown opportunity operation: ${op}`);
}

/** startPipelineJob's move_pipeline call -> the body of POST .../jobs/pipelines. (stage_changes go through PATCH moves.) */
export function pipelineJobBody({ op, pipelineId, toPipelineId, toStageId = null, toStage = null, deletePipeline = false }) {
  if (op !== "move_pipeline") throw new Error("Stage changes are saved with the pipeline (PATCH moves) on this server.");
  return { op, pipelineId, toPipelineId, toStageId, toStage, deletePipeline: deletePipeline === true };
}

/** Server-kept deal times the board's Undo puts back (PipelineBoard EXACT_ON_UNDO); the API takes them as restore_times. */
export const RESTORE_TIME_KEYS = ["last_stage_change", "last_status_change", "won_at", "lost_at"];
const UNDO_FIELDS = new Set(["probability", "lost_reason", "lost_note", "status", "stage_id", "stage", "pipeline_id"]);

/** The PATCH body of an undo: the reverted fields, plus restore_times for the times they had. */
export function undoPatchBody(patch = {}, exact = null) {
  const body = { ...patch };
  const times = {};
  for (const [k, v] of Object.entries(exact || {})) {
    if (RESTORE_TIME_KEYS.includes(k)) times[k] = v ?? null;
    else if (UNDO_FIELDS.has(k)) body[k] = v;
  }
  for (const k of RESTORE_TIME_KEYS) delete body[k];
  if (Object.keys(times).length) body.restore_times = times;
  return body;
}

/**
 * The per-row report of an opportunity import run on PostgreSQL. The job keeps the failed rows (errors: { row, reason,
 * outcome }); every other row it was sent was written: "created" / "updated" by its kind, rows folded into it
 * "updated" (as functions/src/opportunities/importJob.js reports them). -> [{ line, outcome, reason }]
 */
export function importResultsFromJob(job, items = []) {
  if (!job) return [];
  const failed = new Map();
  for (const e of Array.isArray(job.errors) ? job.errors : []) {
    if (e && e.outcome !== "warning" && e.row !== undefined && e.row !== null) failed.set(Number(e.row), e.reason || "Not saved");
  }
  const finished = ["completed", "completed_with_errors"].includes(job.status);
  const out = [];
  for (const item of items) {
    const lines = [item._row, ...(item.merged || [])];
    const fail = failed.get(Number(item._row));
    if (fail) {
      for (const line of lines) out.push({ line, outcome: "failed", reason: line === item._row ? fail : `${fail} (merged into the opportunity from row ${item._row})` });
      continue;
    }
    if (!finished) continue; // cancelled / failed: the caller reports the rows it has no answer for
    out.push({ line: item._row, outcome: item.kind === "create" ? "created" : "updated", reason: (item.warnings || []).join("; ") || null });
    for (const line of item.merged || []) out.push({ line, outcome: "updated", reason: `Merged into the opportunity from row ${item._row}` });
  }
  return out;
}
