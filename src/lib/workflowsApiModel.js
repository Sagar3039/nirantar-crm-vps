/**
 * Which backend serves a sub-account's workflows (Automation, AutomationVersion, AutomationRun and the workflow
 * callables), and how the builder's Firestore-style writes become VPS API requests. Pure: no Firebase, no "@/"
 * imports (Node tests load it). The HTTP client is src/lib/workflowsApi.js.
 *
 * Feature flag (build-time, Vite env), like contacts (contactsApiModel.js):
 *   VITE_WORKFLOWS_BACKEND      "firestore" (default) | "postgres"
 *   VITE_WORKFLOWS_PG_ACCOUNTS  optional comma list of sub-account ids moved to PostgreSQL; empty = every sub-account
 *   VITE_CRM_API_URL            the VPS API
 * A sub-account's workflows may only move after its contacts did (the engine reads contacts from PostgreSQL):
 * workflowsBackendFor() answers "firestore" while contactsBackendFor() does.
 */
import { contactsBackendFor } from "./contactsApiModel.js";

export function workflowsBackendFor(accountId, env = {}) {
  const mode = String(env.VITE_WORKFLOWS_BACKEND || "firestore").trim().toLowerCase();
  if (mode !== "postgres" || !env.VITE_CRM_API_URL) return "firestore";
  if (contactsBackendFor(accountId, env) !== "postgres") return "firestore";
  const only = String(env.VITE_WORKFLOWS_PG_ACCOUNTS || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!only.length) return "postgres";
  return accountId && only.includes(accountId) ? "postgres" : "firestore";
}

/**
 * A Firestore-style update of an Automation document -> the API patch body. `isDelete(v)` recognises the SDK's
 * deleteField() sentinel; those keys are sent as null (the API removes them). Server-kept fields are dropped here
 * too (the API ignores them anyway): owner, counters, trigger_types, timestamps.
 */
const SERVER_KEYS = new Set(["id", "sub_account_id", "owner_uid", "owner_name", "owner_email", "trigger_types", "enrolled_total", "enrolled_active", "run_count",
  "completed_count", "failed_count", "stopped_count", "goal_count", "last_run_at", "last_run_status", "published_at", "created_at", "updated_at", "updated_by",
  "created_by", "deleted_at", "version"]);

export function toApiPatch(update = {}, isDelete = () => false) {
  const patch = {};
  for (const [k, v] of Object.entries(update || {})) {
    if (SERVER_KEYS.has(k)) continue;
    patch[k] = isDelete(v) ? null : v;
  }
  return patch;
}

/** The workflow callables and the VPS route each maps to: [method, path(accountId, data), body(data)]. */
export const CALLABLE_ROUTES = Object.freeze({
  testWorkflow: (d) => ["POST", `/workflows/${encodeURIComponent(d.automationId)}/test`, { contactId: d.contactId, dry_run: d.dry_run === true || d.dryRun === true }],
  retryWorkflowRun: (d) => ["POST", `/workflow-runs/${encodeURIComponent(d.runId)}/retry`, {}],
  stopWorkflowEnrollment: (d) => ["POST", `/workflow-runs/${encodeURIComponent(d.runId)}/stop`, {}],
  enrollContactsInWorkflow: (d) => ["POST", `/workflows/${encodeURIComponent(d.automationId)}/enroll`, { contactIds: d.contactIds || [], source: d.source || "" }],
  transferWorkflowOwner: (d) => ["POST", `/workflows/${encodeURIComponent(d.automationId)}/owner`, { newOwnerUid: d.newOwnerUid }],
  getWorkflowWebhookUrl: (d) => ["POST", `/workflows/${encodeURIComponent(d.automationId)}/webhook-url`, { rotate: d.rotate === true }],
});

/** -> { method, path, body } for a callable, or null when the VPS has no such route. */
export function callableRequest(name, data = {}) {
  const route = CALLABLE_ROUTES[name];
  if (!route || !data?.accountId) return null;
  const [method, rest, body] = route(data);
  return { method, path: `/v1/accounts/${encodeURIComponent(data.accountId)}${rest}`, body };
}

/** Enrollment history query (useRecentRuns): the last `days` days, newest first, test runs left out. */
export function runsQuery({ automationId = null, contactId = null, days = 30, max = 1500, now = Date.now() } = {}) {
  const q = { since: new Date(now - days * 86400000).toISOString(), limit: Math.min(max, 2000) };
  if (automationId) q.automation_id = automationId;
  if (contactId) q.contact_id = contactId;
  return q;
}

/** Content fields a publish / unpublish carries (server/src/workflows/repo.js DRAFT_FIELDS). */
export const CONTENT_FIELDS = Object.freeze(["triggers", "steps", "settings", "notes"]);
const STATUS_NOISE = new Set(["updated_at", "published_at", "updated_by"]);

/**
 * A Firestore-style patch of an Automation document -> the VPS operations that make the same change:
 *   { remove }            deleted_at set: soft delete (the VPS also sets status draft)
 *   { restore, rest }     deleted_at cleared: restore, then the rest (folder_id ...)
 *   { publish, content, rest }    status "active": PATCH the rest (legacy clean-up fields), then publish with content
 *   { unpublish, content, rest }  status "draft" / "inactive" on a published workflow (wasActive !== false)
 *   { rest }              everything else: one PATCH (autosave, rename, move, draft)
 * `isDelete(v)` recognises deleteField(); timestamps the server keeps are dropped.
 */
export function splitWorkflowPatch(patch = {}, { isDelete = () => false, wasActive = null } = {}) {
  const p = { ...(patch || {}) };
  for (const k of STATUS_NOISE) delete p[k];
  const out = { remove: false, restore: false, publish: false, unpublish: false, content: null, rest: {} };
  if ("deleted_at" in p) {
    const v = p.deleted_at;
    delete p.deleted_at;
    if (v && !isDelete(v)) return { ...out, remove: true };
    out.restore = true;
    delete p.status; // a restored workflow is a draft
  }
  if ("status" in p) {
    const s = p.status;
    delete p.status;
    if (s === "active") out.publish = true;
    else if ((s === "draft" || s === "inactive") && wasActive !== false && !out.restore) out.unpublish = true;
    else if (s === "draft" || s === "inactive") out.rest.status = s;
  }
  if (out.publish || out.unpublish) {
    const content = {};
    for (const f of CONTENT_FIELDS) if (f in p) { content[f] = p[f]; delete p[f]; }
    out.content = Object.keys(content).length ? content : null;
  }
  Object.assign(out.rest, p);
  return out;
}
