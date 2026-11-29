/** The opportunities backend flag and the board -> VPS API query mapping (src/lib/opportunitiesApiModel.js). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { opportunitiesBackendFor, condsToQuery, filtersToQuery, dealWriteBody, dealsJobBody, pipelineJobBody, undoPatchBody, importResultsFromJob } from "../src/lib/opportunitiesApiModel.js";

const PG = { VITE_OPPORTUNITIES_BACKEND: "postgres", VITE_CRM_API_URL: "https://api.example.test" };

test("Firestore stays the default; postgres for all or the listed sub-accounts", () => {
  assert.equal(opportunitiesBackendFor("S1", {}), "firestore");
  assert.equal(opportunitiesBackendFor("S1", { VITE_OPPORTUNITIES_BACKEND: "postgres" }), "firestore", "no API URL -> no switch");
  assert.equal(opportunitiesBackendFor("S1", { VITE_CONTACTS_BACKEND: "postgres", VITE_CRM_API_URL: "https://x" }), "firestore", "the contacts flag alone does not move opportunities");
  assert.equal(opportunitiesBackendFor("S1", PG), "postgres");
  const only = { ...PG, VITE_OPPORTUNITIES_PG_ACCOUNTS: "S1, S9" };
  assert.equal(opportunitiesBackendFor("S9", only), "postgres");
  assert.equal(opportunitiesBackendFor("S2", only), "firestore");
});

test("fetchDeals conditions -> query (every status unless asked, orphans)", () => {
  assert.deepEqual(condsToQuery([["contact_id", "c1"]]).query, { status: "all", contact_id: "c1" });
  assert.deepEqual(condsToQuery([["status", "won"], ["pipeline_id", "p1"]]).query, { status: "won", pipeline_id: "p1" });
  assert.deepEqual(condsToQuery([["pipeline_id", ""]]).query, { status: "all", orphans: "1" });
  assert.deepEqual(condsToQuery([["weird", 1]]).unsupported, ["weird"]);
});

test("board filters -> query", () => {
  const q = filtersToQuery({ status: "open", owners: ["__me", "u2"], tags: ["VIP"], valueMin: 10, expectedCloseTo: "2026-12-31", staleOnly: true, custom: { f1: "x", f2: { min: 1 } }, followers: [] });
  assert.deepEqual(q, { status: "open", owner: "__me,u2", tag: "VIP", value_min: "10", close_to: "2026-12-31", stale: "1", custom: '{"f1":"x"}' });
});

test("deal writes never send server-kept fields", () => {
  assert.deepEqual(dealWriteBody({ title: "T", id: "x", created_by: "u", won_at: "t", stage_id: "s", undef: undefined }), { title: "T", stage_id: "s" });
});

test("bulk jobs: the Firebase bulkJobs ops -> the VPS job bodies", () => {
  assert.deepEqual(dealsJobBody({ op: "deals_update", ids: ["a"], params: { operation: "status", label: "Marked won", status: "won" } }),
    { op: "update", ids: ["a"], params: { kind: "status", label: "Marked won", status: "won" } });
  assert.deepEqual(dealsJobBody({ op: "deals_delete", ids: ["a", "b"] }), { op: "delete", ids: ["a", "b"] });
  assert.deepEqual(dealsJobBody({ op: "create_opportunities", ids: ["c1"], params: { pipeline_id: "P", stage_id: "s", value: 5 } }),
    { op: "create_from_contacts", contactIds: ["c1"], params: { pipeline_id: "P", stage_id: "s", value: 5 } });
  assert.throws(() => dealsJobBody({ op: "nope" }));
  assert.deepEqual(pipelineJobBody({ op: "move_pipeline", pipelineId: "P", toPipelineId: "Q", toStageId: "s", toStage: "S", deletePipeline: true }),
    { op: "move_pipeline", pipelineId: "P", toPipelineId: "Q", toStageId: "s", toStage: "S", deletePipeline: true });
  assert.throws(() => pipelineJobBody({ op: "stage_changes" }), /PATCH moves/);
});

test("undo: reverted fields plus restore_times for the server-kept dates", () => {
  const body = undoPatchBody({ stage_id: "a", stage: "A", last_stage_change: "x" }, { last_stage_change: "2026-01-01T00:00:00.000Z", won_at: undefined, probability: null });
  assert.deepEqual(body, { stage_id: "a", stage: "A", probability: null, restore_times: { last_stage_change: "2026-01-01T00:00:00.000Z", won_at: null } });
  assert.deepEqual(undoPatchBody({ status: "open" }, {}), { status: "open" });
});

test("import report on PostgreSQL: failed rows from the job, the rest by kind, folded rows updated", () => {
  const items = [{ _row: 2, kind: "create", merged: [5], warnings: ["owner unknown"] }, { _row: 3, kind: "update", merged: [] }, { _row: 4, kind: "create", merged: [6] }];
  const job = { status: "completed_with_errors", errors: [{ row: 4, reason: "Bad value", outcome: "failed" }, { row: 2, reason: "w", outcome: "warning" }] };
  assert.deepEqual(importResultsFromJob(job, items), [
    { line: 2, outcome: "created", reason: "owner unknown" },
    { line: 5, outcome: "updated", reason: "Merged into the opportunity from row 2" },
    { line: 3, outcome: "updated", reason: null },
    { line: 4, outcome: "failed", reason: "Bad value" },
    { line: 6, outcome: "failed", reason: "Bad value (merged into the opportunity from row 4)" },
  ]);
  assert.deepEqual(importResultsFromJob({ status: "cancelled", errors: [] }, items), [], "no answer for rows of a cancelled job");
});
