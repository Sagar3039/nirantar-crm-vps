/**
 * The VPS API for workflows (server/src/workflows/routes.js), used only for sub-accounts the feature flag moves
 * (workflowsApiModel.workflowsBackendFor; default Firestore, so nothing changes until it is set). Same Firebase
 * sign-in: every call sends the user's Firebase ID token. Errors carry err.code like the Firebase SDK
 * ("permission-denied", "not-found", "failed-precondition", "conflict" with err.remote = the stored workflow).
 *
 * Pages switch per call site: `if (workflowsOnPostgres(accountId)) ... else <the Firestore code they have today>`.
 * callWorkflowFunction() replaces httpsCallable(functions, name)(data) for the workflow callables.
 */
import { auth } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";
import { apiError, apiUrl } from "@/lib/contactsApiModel";
import { callableRequest, runsQuery, toApiPatch, workflowsBackendFor } from "@/lib/workflowsApiModel";
import { backendEnv } from "./backendEnv.js";

// One backend switch for every module (src/lib/backendEnv.js): the runtime list served by the API.
const env = backendEnv;
const BASE = env.VITE_CRM_API_URL || "";

export const workflowsOnPostgres = (accountId) => workflowsBackendFor(accountId, env) === "postgres";

async function request(method, path, { query, body } = {}) {
  const user = auth.currentUser;
  if (!user) throw apiError(401, { error: { message: "You must be signed in." } });
  const token = await user.getIdToken();
  const res = await fetch(apiUrl(BASE, path, query), {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = apiError(res.status, data);
    if (data?.remote) { e.conflict = true; e.remote = data.remote; }
    throw e;
  }
  return data;
}

const acc = (accountId) => `/v1/accounts/${encodeURIComponent(accountId)}`;
const wf = (accountId, id) => `${acc(accountId)}/workflows/${encodeURIComponent(id)}`;

export const listWorkflows = async (accountId, { deleted = false } = {}) => (await request("GET", `${acc(accountId)}/workflows`, { query: { deleted: deleted ? "1" : "" } })).workflows;
export const getWorkflow = async (accountId, id) => (await request("GET", wf(accountId, id))).workflow;
export const createWorkflow = async (accountId, doc) => (await request("POST", `${acc(accountId)}/workflows`, { body: { workflow: doc } })).workflow;

/** Autosave / rename / move: `update` as the page would give updateDoc (deleteField() sentinels allowed). */
export async function saveWorkflow(accountId, id, update, { expectedUpdatedAt = null, force = false, isDelete } = {}) {
  return (await request("PATCH", wf(accountId, id), { body: { patch: toApiPatch(update, isDelete), expected_updated_at: expectedUpdatedAt, force } })).workflow;
}
export const publishWorkflow = async (accountId, id, { content = null, expectedUpdatedAt = null, force = false } = {}) =>
  (await request("POST", `${wf(accountId, id)}/publish`, { body: { content, expected_updated_at: expectedUpdatedAt, force } })).workflow;
export const unpublishWorkflow = async (accountId, id, { content = null, expectedUpdatedAt = null, force = false } = {}) =>
  (await request("POST", `${wf(accountId, id)}/unpublish`, { body: { content, expected_updated_at: expectedUpdatedAt, force } })).workflow;
export const deleteWorkflow = async (accountId, id) => (await request("DELETE", wf(accountId, id))).workflow;
export const restoreWorkflow = async (accountId, id) => (await request("POST", `${wf(accountId, id)}/restore`, { body: {} })).workflow;
/** "Delete Forever" of a workflow in the Deleted tab. */
export const purgeWorkflow = (accountId, id) => request("POST", `${wf(accountId, id)}/purge`, { body: {} });
/** Imported / copied workflows created together, all or none (ids chosen by the page so they can point at each other). */
export const createWorkflowsBatch = async (accountId, docs) => (await request("POST", `${acc(accountId)}/workflows/batch`, { body: { workflows: docs } })).workflows;

export const listVersions = async (accountId, id) => (await request("GET", `${wf(accountId, id)}/versions`)).versions;
export const saveVersion = async (accountId, id, label) => (await request("POST", `${wf(accountId, id)}/versions`, { body: { label } })).version;
export const deleteVersion = async (accountId, id, versionId) => request("DELETE", `${wf(accountId, id)}/versions/${encodeURIComponent(versionId)}`);

/** Enrollment history (newest first). -> runs */
export async function listRuns(accountId, opts = {}) {
  return (await request("GET", `${acc(accountId)}/workflow-runs`, { query: runsQuery(opts) })).runs;
}
/** One page of a workflow's enrollments (newest first, test runs included like the builder's history). -> { runs, nextCursor } */
export async function listRunsPage(accountId, { automationId = null, contactId = null, status = null, from = "", to = "", cursor = null, limit = 50, includeTest = true } = {}) {
  const r = await request("GET", `${acc(accountId)}/workflow-runs`, { query: { automation_id: automationId, contact_id: contactId, status, since: from, until: to, cursor, limit, include_test: includeTest ? "1" : "" } });
  return { runs: r.runs || [], nextCursor: r.nextCursor || null };
}
/** The builder's stats header: { enrolled, active, completed, failed } (test runs left out). */
export const runStats = (accountId, automationId) => request("GET", `${acc(accountId)}/workflow-runs/stats`, { query: { automation_id: automationId } });
export const getRun = async (accountId, runId) => (await request("GET", `${acc(accountId)}/workflow-runs/${encodeURIComponent(runId)}`)).run;

/** httpsCallable(functions, name)(data) for the workflow callables -> { data } (same shape as the SDK's result). */
export async function callWorkflowFunction(name, data) {
  const r = callableRequest(name, data);
  if (!r) throw apiError(400, { error: { code: "invalid-argument", message: `${name} is not available on the VPS.` } });
  return { data: await request(r.method, r.path, { body: r.body }) };
}

/** Drop-in for httpsCallable(functions, name): the VPS for flagged sub-accounts (data.accountId), else the Cloud Function. */
export const workflowCallable = (functions, name) => (data) => (workflowsOnPostgres(data?.accountId) ? callWorkflowFunction(name, data) : httpsCallable(functions, name)(data));
