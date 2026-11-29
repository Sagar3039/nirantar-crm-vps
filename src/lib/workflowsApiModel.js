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
