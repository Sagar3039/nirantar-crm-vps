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

test("saved lists: import list key, given contacts, conditions not supported yet", () => {
  assert.equal(specToQuery({ list: { id: "L", import_list: "imp_1" } }, { importListKey }).query.import_list, "imp_1");
  assert.deepEqual(specToQuery({ list: { id: "L", contact_ids: ["a", "", "b"] } }, { importListKey }).ids, ["a", "b"]);
  const cond = specToQuery({ conditions: { groups: [{ conditions: [{ field: "city", operator: "is", value: "Pune" }] }] } });
  assert.deepEqual(cond.unsupported, ["smart-list conditions"]);
  const sort = specToQuery({ sortField: "dnd" });
  assert.equal(sort.query.sort, "created_date");
  assert.deepEqual(sort.unsupported, ["sorting by dnd"]);
});

test("apiUrl leaves empty values out; apiError keeps the server's code", () => {
  assert.equal(apiUrl("https://api.example.test/", "/v1/x", { a: "1", b: "", c: null, d: "x y" }), "https://api.example.test/v1/x?a=1&d=x+y");
  const e = apiError(403, { error: { code: "permission-denied", message: "Viewers have read-only access." } });
  assert.equal(e.code, "permission-denied");
  assert.equal(e.message, "Viewers have read-only access.");
  assert.equal(apiError(404, {}).code, "not-found");
});
