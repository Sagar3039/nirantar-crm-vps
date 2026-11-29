/** The workflows backend flag and the Firestore-style writes / callables -> VPS API mapping (src/lib/workflowsApiModel.js). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { workflowsBackendFor, toApiPatch, callableRequest, runsQuery, CALLABLE_ROUTES } from "../src/lib/workflowsApiModel.js";

const PG = { VITE_CONTACTS_BACKEND: "postgres", VITE_WORKFLOWS_BACKEND: "postgres", VITE_CRM_API_URL: "https://api.example.test" };

test("Firestore stays the default, and workflows never move before the sub-account's contacts", () => {
  assert.equal(workflowsBackendFor("S1", {}), "firestore");
  assert.equal(workflowsBackendFor("S1", { ...PG, VITE_WORKFLOWS_BACKEND: "firestore" }), "firestore");
  assert.equal(workflowsBackendFor("S1", { ...PG, VITE_CRM_API_URL: "" }), "firestore", "no API URL");
  assert.equal(workflowsBackendFor("S1", { ...PG, VITE_CONTACTS_BACKEND: "firestore" }), "firestore", "contacts still on Firestore");
  assert.equal(workflowsBackendFor("S1", PG), "postgres");
  const only = { ...PG, VITE_WORKFLOWS_PG_ACCOUNTS: "S1" };
  assert.equal(workflowsBackendFor("S1", only), "postgres");
  assert.equal(workflowsBackendFor("S2", only), "firestore");
  assert.equal(workflowsBackendFor("S2", { ...only, VITE_CONTACTS_PG_ACCOUNTS: "S1" }), "firestore");
});

test("Firestore updates become API patches: deleteField() -> null, server-kept fields dropped", () => {
  const DEL = Symbol("delete");
  const patch = toApiPatch({ steps: [{ id: "a" }], draft: DEL, owner_uid: "x", enrolled_total: 5, updated_at: "now", name: "N" }, (v) => v === DEL);
  assert.deepEqual(patch, { steps: [{ id: "a" }], draft: null, name: "N" });
});

test("workflow callables map to the VPS routes of the same sub-account", () => {
  assert.deepEqual(callableRequest("testWorkflow", { accountId: "S1", automationId: "w/1", contactId: "c1", dryRun: true }),
    { method: "POST", path: "/v1/accounts/S1/workflows/w%2F1/test", body: { contactId: "c1", dry_run: true } });
  assert.deepEqual(callableRequest("retryWorkflowRun", { accountId: "S1", runId: "r1" }), { method: "POST", path: "/v1/accounts/S1/workflow-runs/r1/retry", body: {} });
  assert.equal(callableRequest("enrollContactsInWorkflow", { accountId: "S1", automationId: "w", contactIds: ["a"], source: "contacts" }).body.source, "contacts");
  assert.equal(callableRequest("getWorkflowWebhookUrl", { accountId: "S1", automationId: "w", rotate: true }).body.rotate, true);
  assert.equal(callableRequest("unknown", { accountId: "S1" }), null);
  assert.equal(callableRequest("testWorkflow", {}), null, "no account -> no route");
  assert.equal(Object.keys(CALLABLE_ROUTES).length, 6);
});

test("enrollment history query: last N days, capped", () => {
  const q = runsQuery({ automationId: "w", days: 30, max: 5000, now: Date.parse("2026-11-30T00:00:00Z") });
  assert.deepEqual(q, { since: "2026-10-31T00:00:00.000Z", limit: 2000, automation_id: "w" });
});
