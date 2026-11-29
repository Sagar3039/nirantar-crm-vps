/**
 * Rows <-> the Firestore document shapes the builder and the Enrollment history read (Automation, AutomationRun,
 * AutomationVersion), plus the run-log helpers of functions/src/automation/runner.js (same rules, same texts).
 * Pure: no database.
 */
export const MAX_STEP_LOG = 200;
export const RUN_TTL_DAYS = 180;
export const ACTIVE_STATUSES = new Set(["running", "waiting"]);
/** Firebase RETRY_BACKOFF_MS: transient failures wait this long after attempt 1, 2, 3, 4; the 5th failure is final. */
export const RETRY_BACKOFF_MS = Object.freeze([60000, 300000, 900000, 3600000]);
export const RETRY_BACKOFF_LABELS = ["1 minute", "5 minutes", "15 minutes", "1 hour"];
export const MAX_SEND_ATTEMPTS = 5;
export const MAX_STEPS_PER_PASS = 100;
export const MAX_GO_TO_JUMPS = 10;

const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);

/** Counter columns of `automations` (Automation document fields of the same names). */
export const COUNTERS = ["enrolled_total", "enrolled_active", "run_count", "completed_count", "failed_count", "stopped_count", "goal_count"];
/** Automation fields kept in columns (everything else lives in `doc`). */
export const AUTOMATION_COLUMNS = ["name", "status", "folder_id", "owner_uid", "trigger_types", ...COUNTERS, "last_run_at", "last_run_status",
  "published_at", "created_at", "updated_at", "created_by", "updated_by", "deleted_at", "version"];
/** Never taken from a browser write (server-kept, as in firestore.rules keepsOwner and the counters the engine keeps). */
export const AUTOMATION_SERVER_KEYS = new Set(["id", "sub_account_id", "owner_uid", "owner_name", "owner_email", "trigger_types", ...COUNTERS,
  "last_run_at", "last_run_status", "published_at", "created_at", "updated_at", "created_by", "updated_by", "deleted_at", "version", "status"]);

/** An automations row as the Automation document. */
export function automationDoc(row) {
  if (!row) return null;
  const doc = { ...(row.doc || {}), id: row.id, sub_account_id: row.sub_account_id };
  for (const c of AUTOMATION_COLUMNS) {
    const v = row[c];
    doc[c] = v instanceof Date ? v.toISOString() : v ?? null;
  }
  if (!doc.deleted_at) delete doc.deleted_at;
  return doc;
}

const RUN_TIMES = ["resume_at", "claimed_at", "created_at", "updated_at", "finished_at", "expires_at", "goal_reached_at", "lease_until"];

/** An automation_runs row as the AutomationRun document (lease fields are internal and left out). */
export function runDoc(row) {
  if (!row) return null;
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (k === "lease_owner" || k === "lease_until" || k === "lock_record" || k === "step_seq") continue;
    out[k] = RUN_TIMES.includes(k) ? iso(v) : v;
  }
  return out;
}

export function versionDoc(row) {
  if (!row) return null;
  return { ...row, created_at: iso(row.created_at) };
}

/** Append one entry to a run's step log (index keeps counting after old entries were trimmed). runner.logStep */
export function logStep(steps, entry, now = Date.now()) {
  const last = steps[steps.length - 1];
  const index = last && Number.isFinite(Number(last.index)) ? Number(last.index) + 1 : steps.length;
  const item = { index, at: new Date(now).toISOString(), ...entry };
  item.index = index;
  steps.push(item);
  return item;
}

export const trimSteps = (steps) => (steps.length > MAX_STEP_LOG ? steps.slice(-MAX_STEP_LOG) : steps);

/** success / partial / failed / skipped from the log. A failed step that a manual retry later fixed does not count. */
export function finalStatus(steps) {
  const real = steps.filter((s) => (s.status === "success" || s.status === "failed") && !s.superseded);
  if (!real.length) return "skipped";
  const ok = real.filter((s) => s.status === "success").length;
  return ok === real.length ? "success" : ok === 0 ? "failed" : "partial";
}

/** Counters a finished run adds to (sign = -1 undoes them, for a manual retry). runner.finishCounters */
export function finishCounters(status, sign = 1) {
  if (status === "stopped") return { stopped_count: sign };
  if (status === "failed") return { failed_count: sign };
  if (status === "partial") return { completed_count: sign, failed_count: sign };
  return { completed_count: sign };
}

export const stepLabel = (node, engine) => node.name || (node.kind === engine.STEP_KINDS.ACTION ? node.type : node.kind);

export const contactName = (contact) => `${contact?.first_name || ""} ${contact?.last_name || ""}`.trim() || contact?.email || contact?.phone || "Contact";

export function memberName(profile) {
  const full = `${profile?.first_name || ""} ${profile?.last_name || ""}`.trim();
  return profile?.display_name || full || profile?.full_name || profile?.name || profile?.email || "Team member";
}

export function displayName(profile) {
  const email = profile?.email || "";
  return profile?.display_name || profile?.name || profile?.full_name || (email ? email.split("@")[0] : "Automation");
}

/** A step failure shown in the run log. runner.failStep */
export function failStep(message, { retryable = false } = {}) {
  const err = new Error(message);
  err.isStepFailure = true;
  err.retryable = retryable;
  throw err;
}

/** The fields a run that ended keeps cleared (runner.endedPatch / finish), as SQL assignments. */
export const ENDED_SQL = `current_node_id = NULL, wait_node_id = NULL, resume_at = NULL, claimed_at = NULL, wait_for_reply = false,
  wait_for_link = NULL, retry = NULL, retry_mode = NULL, queued = false, wait_anchor = NULL, wait_anchor_appointment_id = NULL,
  wait_event = NULL, watch_events = '{}', goal_watch = false, goal_wake = NULL, lease_owner = NULL, lease_until = NULL,
  finished_at = now(), expires_at = now() + interval '${RUN_TTL_DAYS} days', updated_at = now()`;
