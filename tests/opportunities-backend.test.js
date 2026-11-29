/** The opportunities backend flag and the board -> VPS API query mapping (src/lib/opportunitiesApiModel.js). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { opportunitiesBackendFor, condsToQuery, filtersToQuery, dealWriteBody } from "../src/lib/opportunitiesApiModel.js";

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
