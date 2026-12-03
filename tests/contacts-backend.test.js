/** The contacts backend flag and the list spec -> VPS API query mapping (src/lib/contactsApiModel.js). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { contactsBackendFor, specToQuery, apiUrl, apiError } from "../src/lib/contactsApiModel.js";
import { importListKey } from "../src/lib/smartListFilter.js";

const PG = { VITE_CONTACTS_BACKEND: "postgres", VITE_CRM_API_URL: "https://api.example.test" };

test("Firestore stays the default", () => {
  assert.equal(contactsBackendFor("S1", {}), "firestore");
  assert.equal(contactsBackendFor("S1", { VITE_CONTACTS_BACKEND: "firestore", VITE_CRM_API_URL: "https://x" }), "firestore");
  assert.equal(contactsBackendFor("S1", { VITE_CONTACTS_BACKEND: "postgres" }), "firestore", "no API URL -> no switch");
});

test("postgres for every sub-account, or only the listed ones", () => {
  assert.equal(contactsBackendFor("S1", PG), "postgres");
  assert.equal(contactsBackendFor("S1", { ...PG, VITE_CONTACTS_BACKEND: " Postgres " }), "postgres");
  const only = { ...PG, VITE_CONTACTS_PG_ACCOUNTS: "S1, S9" };
  assert.equal(contactsBackendFor("S1", only), "postgres");
  assert.equal(contactsBackendFor("S9", only), "postgres");
  assert.equal(contactsBackendFor("S2", only), "firestore");
  assert.equal(contactsBackendFor(null, only), "firestore");
});

test("spec -> query: search, status, default list, tags, phone / email, sort", () => {
  const { query, unsupported, ids } = specToQuery({ search: "  asha ", status: "lead", tag: "VIP", hasPhone: true, sortField: "first_name", sortDirection: "asc" });
  assert.deepEqual(query, { q: "asha", status: "lead", tag: "VIP", has_phone: "1", sort: "first_name", direction: "asc" });
  assert.deepEqual(unsupported, []);
  assert.equal(ids, null);
  assert.equal(specToQuery({ listStatus: "customer" }).query.status, "customer");
  assert.equal(specToQuery({ status: "all", source: "all" }).query.status, undefined);
  assert.equal(specToQuery({ tag: "a", listTag: "b" }).query.tags_all, "a,b");
});

test("contradicting status and default list -> nothing can match", () => {
  assert.equal(specToQuery({ status: "lead", listStatus: "customer" }).none, true);
});

test("saved lists go by id; condition groups are sent to the server (no 'unsupported' path)", () => {
  // A saved list: the server reads its import list, chosen contacts and conditions itself.
  const saved = specToQuery({ list: { id: "L", import_list: "imp_1", contact_ids: ["a"] } }, { importListKey, tz: "Asia/Kolkata" });
  assert.equal(saved.query.list_id, "L");
  assert.equal(saved.query.tz, "Asia/Kolkata");
  assert.equal(saved.ids, null);
  assert.deepEqual(saved.unsupported, []);
  // A list without an id (older import lists known on the page only).
  assert.equal(specToQuery({ list: { import_list: "imp_1" } }, { importListKey }).query.import_list, "imp_1");
  assert.deepEqual(specToQuery({ list: { contact_ids: ["a", "", "b"] } }, { importListKey }).ids, ["a", "b"]);
  const groups = { match: "any", groups: [{ match: "all", conditions: [{ field: "city", operator: "is", value: "Pune" }] }] };
  const cond = specToQuery({ conditions: groups }, { tz: "UTC" });
  assert.deepEqual(cond.unsupported, []);
  assert.deepEqual(cond.query.conditions, groups);
  assert.equal(cond.query.tz, "UTC");
  const both = specToQuery({ conditions: groups, list: { filters: groups } });
  assert.deepEqual(both.query.list_conditions, groups);
  assert.equal(specToQuery({ conditions: { match: "all", groups: [{ conditions: [] }] } }).query.conditions, undefined);
  const sort = specToQuery({ sortField: "dnd" });
  assert.equal(sort.query.sort, "created_date");
  assert.deepEqual(sort.unsupported, ["sorting by dnd"]);
  assert.equal(specToQuery({ sortField: "phone" }).query.sort, "phone");
});

test("apiUrl leaves empty values out; apiError keeps the server's code", () => {
  assert.equal(apiUrl("https://api.example.test/", "/v1/x", { a: "1", b: "", c: null, d: "x y" }), "https://api.example.test/v1/x?a=1&d=x+y");
  const e = apiError(403, { error: { code: "permission-denied", message: "Viewers have read-only access." } });
  assert.equal(e.code, "permission-denied");
  assert.equal(e.message, "Viewers have read-only access.");
  assert.equal(apiError(404, {}).code, "not-found");
});
