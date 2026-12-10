/**
 * The contact filter engine (src/lib/contactFilterSql.js) and the routes that use it, on a real PostgreSQL:
 * every operator per type, AND within a group / OR between groups, custom fields of every type, saved smart lists,
 * injection safety, contactsQuery actions, bulk jobs on a filtered set, and keyset paging over a large account.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { filtersSql, conditionSql, optionPath, cleanTimeZone, OPERATORS, FIELDS, customFieldFilterType, customTokens } from "../src/lib/contactFilterSql.js";
import { whereFor, listContacts, loadFilterContext } from "../src/repo/contacts.js";

/* ---- the SQL builder alone ------------------------------------------------------------------------------------ */

function params() {
  const values = [];
  return { values, add: (v) => { values.push(v); return `$${values.length}`; } };
}
const one = (field, operator, value, ctx = {}) => {
  const p = params();
  const sql = conditionSql({ field, operator, value }, p, { now: "2026-06-15T12:00:00Z", ...ctx });
  return { sql, values: p.values };
};

describe("SQL builder", () => {
  test("values are always bind parameters, never SQL text", () => {
    const evil = "x'); DROP TABLE contacts; --";
    for (const [field, op] of [["first_name", "is"], ["first_name", "contains"], ["email", "is"], ["source", "is_any_of"], ["tags", "has_any"], ["custom.f1", "is"], ["status", "is"]]) {
      const { sql, values } = one(field, op, evil);
      assert.ok(!sql.includes("DROP"), `${field} ${op}: ${sql}`);
      assert.ok(JSON.stringify(values).toUpperCase().includes("DROP"), `${field} ${op} keeps the value as a parameter`);
    }
    // A custom field id is a parameter too.
    const { sql, values } = one(`custom.${"a'; DROP TABLE x; --"}`, "contains", "v");
    assert.ok(!sql.includes("DROP"));
    assert.ok(values.some((v) => String(v).includes("DROP")));
    // jsonpath literals are JSON-quoted: a quote in a value can't end the string.
    const path = optionPath('k"ey', ['a" || true || "b']);
    assert.ok(path.startsWith('$."k\\"ey" ? (@ == "a\\" || true || \\"b" || '), path);
    assert.equal(path.split("@ ==").length - 1, 4); // the value and its other spellings, nothing else
  });

  test("unknown fields and operators are refused, not run", () => {
    assert.throws(() => one("password; --", "is", "x"), /can't be filtered/);
    assert.throws(() => one("first_name", "regex", "x"), /Unknown filter operator/);
    assert.throws(() => one("tags", "contains", "x"), /can't be used/);
    assert.throws(() => one("created", "gt", "2026-01-01"), /can't be used/);
    assert.throws(() => one("lead_score", "gt", "abc"), /not a number/);
    assert.throws(() => one("created", "before", "01/02/2026"), /not a date/);
    assert.throws(() => one("created", "within_last", "-3"), /whole number/);
    assert.throws(() => one("first_name", "is", "x".repeat(501)), /at most 500/);
    const p = params();
    assert.throws(() => filtersSql({ match: "any", groups: Array.from({ length: 21 }, () => ({ conditions: [{ field: "email", operator: "is_empty" }] })) }, p), /At most 20/);
  });

  test("incomplete conditions match everything; empty filters give no SQL", () => {
    assert.equal(one("first_name", "is", "").sql, null);
    assert.equal(one("tags", "has_any", []).sql, null);
    assert.equal(one("first_name", "", "x").sql, null);
    assert.equal(filtersSql({ match: "all", groups: [{ match: "all", conditions: [] }] }, params()), null);
    assert.equal(filtersSql(null, params()), null);
  });

  test("every operator of every type builds SQL", () => {
    const sample = { text: "x", select: "lead", multi: ["a"], tags: ["vip"], number: "5", date: "2026-01-01", boolean: "", presence: "" };
    const fieldOf = { text: "first_name", select: "status", multi: "import_list", tags: "tags", number: "lead_score", date: "created", boolean: "dnd" };
    for (const [type, ops] of Object.entries(OPERATORS)) {
      if (!fieldOf[type]) continue;
      for (const op of ops) {
        let value = sample[type];
        if (op === "between") value = type === "number" ? { from: "1", to: "9" } : { from: "2026-01-01", to: "2026-02-01" };
        if (["within_last", "more_than_days_ago", "within_next"].includes(op)) value = "7";
        if (op === "is_any_of" || op === "is_none_of") value = "a, b";
        const { sql } = one(fieldOf[type], op, value);
        assert.ok(sql, `${type} ${op}`);
      }
    }
    // Every standard field has a type the operator table knows.
    for (const [k, f] of Object.entries(FIELDS)) assert.ok(OPERATORS[f.type], k);
  });

  test("custom field types map like the browser", () => {
    assert.equal(customFieldFilterType({ field_type: "monetary" }), "number");
    assert.equal(customFieldFilterType({ field_type: "date" }), "date");
    assert.equal(customFieldFilterType({ field_type: "datetime" }), "date");
    assert.equal(customFieldFilterType({ field_type: "dropdown" }), "select");
    assert.equal(customFieldFilterType({ field_type: "radio" }), "select");
    assert.equal(customFieldFilterType({ field_type: "multiselect" }), "multi");
    assert.equal(customFieldFilterType({ field_type: "checkbox", options: ["a"] }), "multi");
    assert.equal(customFieldFilterType({ field_type: "checkbox" }), "boolean");
    assert.equal(customFieldFilterType({ field_type: "file" }), "presence");
    assert.equal(customFieldFilterType({ field_type: "signature" }), "presence");
    assert.equal(customFieldFilterType({ field_type: "textbox_list" }), "text");
    assert.equal(customFieldFilterType({ field_type: "phone" }), "text");
  });

  test("text custom fields: 'is' / 'is any of' narrow with the token index, the comparison still decides", () => {
    const ctx = { customFields: { f1: { field_type: "text", alt: "Old name" } } };
    const is = one("custom.f1", "is", "  Pune ", ctx);
    assert.match(is.sql, /^\(crm_cf_tokens\(c\.custom_fields\) && \$\d+::text\[\] AND coalesce\(lower\(btrim/);
    assert.ok(is.values.some((v) => Array.isArray(v) && v.includes("f1\u001fpune") && v.includes("Old name\u001fpune")), JSON.stringify(is.values));
    const any = one("custom.f1", "is_any_of", ["A", "b"], ctx);
    assert.ok(any.values.some((v) => Array.isArray(v) && v.length === 4), "2 keys x 2 values");
    for (const op of ["is_not", "is_none_of", "contains", "is_empty"]) assert.ok(!one("custom.f1", op, "x", ctx).sql.includes("crm_cf_tokens"), op);
    assert.ok(!one("first_name", "is", "ann").sql.includes("crm_cf_tokens"), "standard fields unchanged");
    // 64 code points, like PostgreSQL's left(): an emoji counts as one.
    const long = "\u{1F600}".repeat(70);
    assert.equal(customTokens(["k"], [long])[0], `k\u001f${"\u{1F600}".repeat(64)}`);
  });

  test("time zones are checked", () => {
    assert.equal(cleanTimeZone("Asia/Kolkata"), "Asia/Kolkata");
    assert.equal(cleanTimeZone("Mars/Olympus"), "UTC");
    assert.equal(cleanTimeZone("UTC'; --"), "UTC");
  });
});

/* ---- on PostgreSQL -------------------------------------------------------------------------------------------- */

let db;
let app;
before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: "s", corsOrigins: [] } });
  await app.ready();
});
after(async () => {
  await app?.close();
  await db?.stop();
});

const call = (method, url, uid = "agencyOwner", body) => app.inject({ method, url, headers: auth(uid), ...(body !== undefined ? { payload: body } : {}) });
const ok = async (method, url, body, uid = "agencyOwner", code = 200) => {
  const r = await call(method, url, uid, body);
  assert.equal(r.statusCode, code, r.body);
  return r.json();
};

const NOW = "2026-06-15T12:00:00Z";
const C = [
  // id, first, last, email, phone, status, source, tags, created, custom, extra, address, dnd, dnd_settings, assigned
  ["k1", "Ann", "Lee", "ann@x.test", "+91 98000 11111", "lead", "Facebook", ["VIP", "Hot"], "2026-06-15T05:00:00Z", { tier: "Gold", colours: ["Red", "Blue"], score: 42, joined: "2026-06-01", agree: true, cv: "https://f/cv.pdf", notes: "likes tea" }, { lead_score: 10, website: "ann.test", date_of_birth: "1990-06-20" }, { city: "Pune", country: "IN" }, false, {}, "u1"],
  ["k2", "Bob", "Stone", "bob@y.test", "+1 555 000 2222", "customer", "Google", ["vip"], "2026-06-14T05:00:00Z", { tier: "silver", colours: ["Blue"], score: "7.5", joined: "2026-01-10", agree: "false" }, { lead_score: 3 }, { city: "Austin", country: "US" }, false, { sms: true }, "u2"],
  ["k3", "Cara", null, null, null, "lead", null, [], "2026-05-01T05:00:00Z", {}, {}, {}, true, {}, null],
  ["k4", "dan", "O'Neil", "dan@x.test", "9800044444", "prospect", "facebook", ["Cold"], "2025-12-31T20:00:00Z", { tier: "Bronze", colours: [], score: 100, joined: "bad date" }, { score: 55 }, { city: "pune" }, false, { email: true }, "u1"],
];

async function seed() {
  for (const [id, fn, ln, em, ph, st, src, tags, created, cf, extra, address, dnd, dndS, asg] of C) {
    await db.pool.query(
      `INSERT INTO contacts (id, sub_account_id, first_name, last_name, email, phone, status, source, tags, created_at, updated_at, custom_fields, extra, address, dnd, dnd_settings, assigned_to, import_lists)
       VALUES ($1, 'S1', $2, $3, $4, $5, $6, $7, $8, $9, $9, $10, $11, $12, $13, $14, $15, $16)`,
      [id, fn, ln, em, ph, st, src, tags, created, cf, extra, address, dnd, dndS, asg, id === "k2" ? ["imp1"] : []],
    );
  }
  // Another sub-account's contact never shows.
  await db.pool.query("INSERT INTO contacts (id, sub_account_id, first_name, status, tags) VALUES ('o1', 'S2', 'Ann', 'lead', '{vip}')");
  const defs = [["tier", "dropdown", ["Gold", "Silver", "Bronze"]], ["colours", "multiselect", ["Red", "Blue"]], ["score", "monetary", []], ["joined", "date", []], ["agree", "checkbox", []], ["cv", "file", []], ["notes", "textarea", []]];
  for (const [id, type, options] of defs) {
    await db.pool.query("INSERT INTO custom_field_defs (id, sub_account_id, object_type, name, field_type, data) VALUES ($1, 'S1', 'Contact', $1, $2, $3)", [id, type, { field_name: id, field_type: type, options }]);
  }
}

/** Ids matching filters, through the repo (the same code the routes run). */
async function match(filters, extra = {}) {
  const ctx = await loadFilterContext(db.pool, "S1", { tz: extra.tz || "UTC", now: new Date(NOW) });
  const r = await listContacts(db.pool, "S1", { filters: { conditions: filters, filterCtx: ctx }, sort: "first_name", direction: "asc", limit: 200 });
  return r.rows.map((x) => x.id);
}
const where1 = (field, operator, value, tz) => match({ match: "all", groups: [{ match: "all", conditions: [{ field, operator, value }] }] }, { tz });

describe("filters on PostgreSQL", () => {
  before(seed);

  test("text operators (case-insensitive, empty counts as not equal)", async () => {
    assert.deepEqual(await where1("first_name", "is", "ANN"), ["k1"]);
    assert.deepEqual(await where1("first_name", "is_not", "ann"), ["k2", "k3", "k4"]);
    assert.deepEqual(await where1("last_name", "contains", "on"), ["k2"]);
    assert.deepEqual(await where1("last_name", "not_contains", "on"), ["k1", "k3", "k4"]);
    assert.deepEqual(await where1("last_name", "starts_with", "o'"), ["k4"]);
    assert.deepEqual(await where1("email", "ends_with", "x.test"), ["k1", "k4"]);
    assert.deepEqual(await where1("source", "is_any_of", "facebook, google"), ["k1", "k2", "k4"]);
    assert.deepEqual(await where1("source", "is_none_of", ["Facebook"]), ["k2", "k3"]);
    assert.deepEqual(await where1("email", "is_empty"), ["k3"]);
    assert.deepEqual(await where1("email", "is_not_empty"), ["k1", "k2", "k4"]);
    assert.deepEqual(await where1("email", "is", "BOB@Y.TEST"), ["k2"]);
    assert.deepEqual(await where1("full_name", "is", "ann lee"), ["k1"]);
    assert.deepEqual(await where1("city", "is", "PUNE"), ["k1", "k4"]);
    assert.deepEqual(await where1("website", "contains", "ann"), ["k1"]);
    // LIKE wildcards in a value are plain characters.
    assert.deepEqual(await where1("first_name", "contains", "%"), []);
    assert.deepEqual(await where1("first_name", "contains", "_"), []);
  });

  test("phone compares digits however the number was typed", async () => {
    assert.deepEqual(await where1("phone", "is", "9800011111"), ["k1"]);
    assert.deepEqual(await where1("phone", "is", "+91-98000-11111"), ["k1"]);
    assert.deepEqual(await where1("phone", "contains", "0002"), ["k2"]);
    assert.deepEqual(await where1("phone", "is_empty"), ["k3"]);
  });

  test("status (select), owner and boolean DND", async () => {
    assert.deepEqual(await where1("status", "is", "Lead"), ["k1", "k3"]);
    assert.deepEqual(await where1("status", "is_not", "lead"), ["k2", "k4"]);
    assert.deepEqual(await where1("status", "is_any_of", ["customer", "prospect"]), ["k2", "k4"]);
    assert.deepEqual(await where1("assigned_to", "is", "u1"), ["k1", "k4"]);
    assert.deepEqual(await where1("assigned_to", "is_empty"), ["k3"]);
    assert.deepEqual(await match({ match: "all", groups: [{ match: "all", conditions: [{ field: "assigned_to", operator: "is", value: "Ann Owner", aliases: ["u2", "ann@team.test"] }] }] }), ["k2"]);
    assert.deepEqual(await where1("dnd", "is_true"), ["k3"]);
    assert.deepEqual(await where1("dnd", "is_false"), ["k1", "k2", "k4"]);
    assert.deepEqual(await where1("dnd_sms", "is_true"), ["k2"]);
    assert.deepEqual(await where1("dnd_email", "is_true"), ["k4"]);
  });

  test("tags: any / all / none / empty, ignoring case", async () => {
    assert.deepEqual(await where1("tags", "has_any", ["vip", "cold"]), ["k1", "k2", "k4"]);
    assert.deepEqual(await where1("tags", "has_all", "vip, HOT"), ["k1"]);
    assert.deepEqual(await where1("tags", "has_none", ["vip"]), ["k3", "k4"]);
    assert.deepEqual(await where1("tags", "is_empty"), ["k3"]);
    assert.deepEqual(await where1("tags", "is_not_empty"), ["k1", "k2", "k4"]);
    assert.deepEqual(await where1("import_list", "has_any", ["imp1"]), ["k2"]);
  });

  test("numbers (standard and custom monetary)", async () => {
    assert.deepEqual(await where1("lead_score", "gt", "5"), ["k1", "k4"]);
    assert.deepEqual(await where1("lead_score", "gte", "10"), ["k1", "k4"]);
    assert.deepEqual(await where1("lead_score", "lt", "10"), ["k2"]);
    assert.deepEqual(await where1("lead_score", "lte", "10"), ["k1", "k2"]);
    assert.deepEqual(await where1("lead_score", "eq", "55"), ["k4"]);
    assert.deepEqual(await where1("lead_score", "neq", "55"), ["k1", "k2", "k3"]);
    assert.deepEqual(await where1("lead_score", "between", { from: "3", to: "10" }), ["k1", "k2"]);
    assert.deepEqual(await where1("lead_score", "between", ["10", "3"]), ["k1", "k2"]);
    assert.deepEqual(await where1("lead_score", "is_empty"), ["k3"]);
    assert.deepEqual(await where1("custom.score", "gt", "7"), ["k1", "k2", "k4"]);
    assert.deepEqual(await where1("custom.score", "between", { from: "1,000", to: "" }), []);
    assert.deepEqual(await where1("custom.score", "lte", "42"), ["k1", "k2"]);
  });

  test("dates: exact days, ranges, relative days, calendar periods, in the viewer's time zone", async () => {
    assert.deepEqual(await where1("created", "is", "2026-06-15"), ["k1"]);
    assert.deepEqual(await where1("created", "is_not", "2026-06-15"), ["k2", "k3", "k4"]);
    assert.deepEqual(await where1("created", "before", "2026-06-14"), ["k3", "k4"]);
    assert.deepEqual(await where1("created", "after", "2026-06-14"), ["k1"]);
    assert.deepEqual(await where1("created", "between", { from: "2026-05-01", to: "2026-06-14" }), ["k2", "k3"]);
    assert.deepEqual(await where1("created", "today"), ["k1"]);
    assert.deepEqual(await where1("created", "yesterday"), ["k2"]);
    assert.deepEqual(await where1("created", "within_last", "1"), ["k1", "k2"]);
    assert.deepEqual(await where1("created", "within_last", "60"), ["k1", "k2", "k3"]);
    assert.deepEqual(await where1("created", "more_than_days_ago", "30"), ["k3", "k4"]);
    assert.deepEqual(await where1("created", "this_week"), ["k1"]); // 2026-06-15 is a Monday
    assert.deepEqual(await where1("created", "this_month"), ["k1", "k2"]);
    assert.deepEqual(await where1("created", "last_month"), ["k3"]);
    assert.deepEqual(await where1("created", "this_quarter"), ["k1", "k2", "k3"]);
    assert.deepEqual(await where1("created", "this_year"), ["k1", "k2", "k3"]);
    assert.deepEqual(await where1("created", "last_year"), ["k4"]);
    // 2025-12-31 20:00 UTC is already 2026-01-01 in Kolkata (+05:30).
    assert.deepEqual(await where1("created", "last_year", undefined, "Asia/Kolkata"), []);
    assert.deepEqual(await where1("created", "is", "2026-01-01", "Asia/Kolkata"), ["k4"]);
    assert.deepEqual(await where1("last_activity", "is_empty"), ["k1", "k2", "k3", "k4"]);
    // Text dates (date of birth, custom date fields); a value that is not a date is empty.
    assert.deepEqual(await where1("date_of_birth", "within_next", "10"), []);
    assert.deepEqual(await where1("date_of_birth", "before", "2000-01-01"), ["k1"]);
    assert.deepEqual(await where1("custom.joined", "after", "2026-05-31"), ["k1"]);
    assert.deepEqual(await where1("custom.joined", "this_year"), ["k1", "k2"]);
    assert.deepEqual(await where1("custom.joined", "is_empty"), ["k3"]); // "bad date" is a value, just not a date
  });

  test("custom option fields: dropdown, multi-select, checkbox, file, text", async () => {
    assert.deepEqual(await where1("custom.tier", "is", "Gold"), ["k1"]);
    assert.deepEqual(await where1("custom.tier", "is", "silver"), ["k2"]);
    assert.deepEqual(await where1("custom.tier", "is_not", "Gold"), ["k2", "k3", "k4"]);
    assert.deepEqual(await where1("custom.tier", "is_any_of", ["Gold", "Bronze"]), ["k1", "k4"]);
    assert.deepEqual(await where1("custom.tier", "is_none_of", ["Gold", "Bronze"]), ["k2", "k3"]);
    assert.deepEqual(await where1("custom.colours", "has_any", ["red"]), ["k1"]);
    assert.deepEqual(await where1("custom.colours", "has_all", ["Red", "Blue"]), ["k1"]);
    assert.deepEqual(await where1("custom.colours", "has_none", ["Blue"]), ["k3", "k4"]);
    assert.deepEqual(await where1("custom.colours", "is_empty"), ["k3", "k4"]);
    assert.deepEqual(await where1("custom.agree", "is_true"), ["k1"]);
    assert.deepEqual(await where1("custom.agree", "is_false"), ["k2", "k3", "k4"]);
    assert.deepEqual(await where1("custom.cv", "is_not_empty"), ["k1"]);
    await assert.rejects(where1("custom.cv", "contains", "pdf"), /can't be used/);
    assert.deepEqual(await where1("custom.notes", "contains", "TEA"), ["k1"]);
    // A field that is not defined (deleted) still filters its stored values as text.
    assert.deepEqual(await where1("custom.gone", "is_empty"), ["k1", "k2", "k3", "k4"]);
  });

  test("groups: AND inside a group, OR between groups (GoHighLevel), and the older all/any", async () => {
    const ghl = {
      match: "any",
      groups: [
        { match: "all", conditions: [{ field: "status", operator: "is", value: "lead" }, { field: "tags", operator: "has_any", value: ["vip"] }] },
        { match: "all", conditions: [{ field: "city", operator: "is", value: "austin" }] },
      ],
    };
    assert.deepEqual(await match(ghl), ["k1", "k2"]);
    assert.deepEqual(await match({ ...ghl, match: "all" }), []);
    assert.deepEqual(await match({ match: "all", groups: [{ match: "any", conditions: [{ field: "first_name", operator: "is", value: "cara" }, { field: "first_name", operator: "is", value: "dan" }] }] }), ["k3", "k4"]);
    // A group of incomplete conditions matches everyone (like the browser).
    assert.deepEqual(await match({ match: "any", groups: [{ match: "all", conditions: [{ field: "first_name", operator: "is", value: "" }] }, ghl.groups[1]] }), ["k1", "k2", "k3", "k4"]);
  });

  test("the list route: conditions, saved smart lists, other sub-accounts, sorts and paging", async () => {
    const conditions = { match: "any", groups: [{ match: "all", conditions: [{ field: "tags", operator: "has_any", value: ["vip"] }] }] };
    const get = await ok("GET", `/v1/accounts/S1/contacts?conditions=${encodeURIComponent(JSON.stringify(conditions))}&total=1`);
    assert.deepEqual(get.contacts.map((c) => c.id).sort(), ["k1", "k2"]);
    assert.equal(get.total, 2);
    const post = await ok("POST", "/v1/accounts/S1/contacts/list", { filters: { conditions, q: "bob", tz: "Asia/Kolkata" }, total: true });
    assert.deepEqual(post.contacts.map((c) => c.id), ["k2"]);
    // A saved smart list by id: its import list OR its conditions.
    const list = (await ok("POST", "/v1/accounts/S1/records/SmartList", { record: { name: "Pune or import", import_list: "imp1", filters: { match: "all", groups: [{ match: "all", conditions: [{ field: "city", operator: "is", value: "pune" }] }] } } }, "agencyOwner", 201)).record;
    const byList = await ok("GET", `/v1/accounts/S1/contacts?list_id=${list.id}&total=1&sort=first_name&direction=asc`);
    assert.deepEqual(byList.contacts.map((c) => c.id), ["k1", "k2", "k4"]);
    const legacy = (await ok("POST", "/v1/accounts/S1/records/SmartList", { record: { name: "Old", status: "lead", hasPhone: true } }, "agencyOwner", 201)).record;
    assert.deepEqual((await ok("GET", `/v1/accounts/S1/contacts/count?list_id=${legacy.id}`)).total, 1);
    assert.equal((await call("GET", "/v1/accounts/S1/contacts?list_id=nope")).statusCode, 404);
    // Bad input is a 400, not a 500.
    assert.equal((await call("GET", `/v1/accounts/S1/contacts?conditions=${encodeURIComponent("{nope")}`)).statusCode, 400);
    assert.equal((await call("GET", `/v1/accounts/S1/contacts?conditions=${encodeURIComponent(JSON.stringify({ groups: [{ conditions: [{ field: "x;drop", operator: "is", value: "1" }] }] }))}`)).statusCode, 400);
    // New sorts.
    const bySource = await ok("GET", "/v1/accounts/S1/contacts?sort=source&direction=asc");
    assert.equal(bySource.contacts[0].id, "k3");
    // S2 sees only its own.
    const other = await ok("GET", `/v1/accounts/S2/contacts?conditions=${encodeURIComponent(JSON.stringify(conditions))}`, undefined, "otherOwner");
    assert.deepEqual(other.contacts.map((c) => c.id), ["o1"]);
  });

  test("contactsQuery actions: ids, rows, full, page, counts, facets", async () => {
    const spec = { conditions: { match: "any", groups: [{ match: "all", conditions: [{ field: "status", operator: "is", value: "lead" }] }] }, sortField: "first_name", sortDirection: "asc" };
    const q = (body) => ok("POST", "/v1/accounts/S1/contacts/query", body);
    assert.deepEqual(await q({ action: "ids", spec }), { total: 2, ids: ["k1", "k3"] });
    const rows = await q({ action: "rows", spec, offset: 1, limit: 1 });
    assert.deepEqual([rows.total, rows.rows.map((r) => r.id), rows.next], [2, ["k3"], null]);
    const firstRows = await q({ action: "rows", spec, offset: 0, limit: 1 });
    assert.equal(firstRows.next, 1);
    const full = await q({ action: "full", ids: ["k4", "k1", "o1"] });
    assert.deepEqual(full.contacts.map((c) => c.id), ["k4", "k1"]);
    assert.equal(full.contacts[0].custom_fields.tier, "Bronze");
    const page = await q({ action: "page", spec, page: 2, pageSize: 1 });
    assert.deepEqual([page.total, page.page, page.contacts.map((c) => c.id)], [2, 2, ["k3"]]);
    const counts = await q({ action: "counts", specs: [spec, { tag: "vip" }, { status: "lead", listStatus: "customer" }], lists: ["missing"] });
    assert.deepEqual(counts.specs, [2, 2, 0]);
    assert.equal(counts.total, 4);
    assert.deepEqual(counts.lists, {});
    const facets = await q({ action: "facets" });
    assert.deepEqual(facets.tags.find((t) => t.name.toLowerCase() === "vip").count, 2);
    assert.deepEqual(facets.sources.find((s) => s.name.toLowerCase() === "facebook").count, 2);
    assert.equal((await call("POST", "/v1/accounts/S1/contacts/query", "agencyOwner", { action: "nope" })).statusCode, 400);
    assert.equal((await call("POST", "/v1/accounts/S1/contacts/query", "outsider", { action: "ids", spec })).statusCode, 403);
  });

  test("duplicates: same email or same phone, joined into groups", async () => {
    await db.pool.query("INSERT INTO contacts (id, sub_account_id, first_name, email, phone, created_at) VALUES ('d1', 'S1', 'Ann2', 'ANN@x.test', null, '2026-06-16'), ('d2', 'S1', 'Bob2', null, '5550002222', '2026-06-16'), ('d3', 'S1', 'Zed', 'z@x.test', '+91 9800011111', '2026-06-17')");
    const r = await ok("POST", "/v1/accounts/S1/contacts/query", { action: "duplicates", limit: 10 });
    const sets = r.groups.map((g) => g.contacts.map((c) => c.id).sort().join(","));
    assert.ok(sets.includes("d1,d3,k1"), JSON.stringify(sets)); // k1-d1 by email, k1-d3 by phone
    assert.ok(sets.includes("d2,k2"), JSON.stringify(sets));
    assert.equal(r.groups.find((g) => g.contacts.some((c) => c.id === "d3")).reason, "Same email and phone");
    // one rule only: email, phone or name
    await db.pool.query("INSERT INTO contacts (id, sub_account_id, first_name, last_name, email, created_at) VALUES ('d4', 'S1', 'Quinn', 'Doe', 'q1@x.test', '2026-06-18'), ('d5', 'S1', ' quinn', 'DOE ', 'q2@x.test', '2026-06-19')");
    const by = async (rule) => (await ok("POST", "/v1/accounts/S1/contacts/query", { action: "duplicates", limit: 10, by: rule })).groups.map((g) => g.contacts.map((c) => c.id).sort().join(","));
    assert.ok((await by("email")).includes("d1,k1"));
    assert.ok((await by("phone")).includes("d3,k1"));
    assert.ok((await by("name")).includes("d4,d5"));
    await db.pool.query("UPDATE contacts SET deleted_at = now() WHERE id IN ('d1', 'd2', 'd3', 'd4', 'd5')");
  });

  test("bulk jobs take a filtered selection (conditions, smart list)", async () => {
    const conditions = { match: "any", groups: [{ match: "all", conditions: [{ field: "custom.tier", operator: "is_any_of", value: ["Gold", "Bronze"] }] }] };
    const job = await ok("POST", "/v1/accounts/S1/jobs/contacts", { op: "add_tags", filters: { conditions }, params: { tags: ["picked"] } }, "agencyOwner", 201);
    assert.equal(job.total, 2);
    const items = (await db.pool.query("SELECT data FROM job_items WHERE job_id = $1 ORDER BY seq", [job.actionId])).rows.map((x) => JSON.stringify(x.data));
    assert.equal(items.length, 2);
    assert.ok(items.some((x) => x.includes("k1")) && items.some((x) => x.includes("k4")));
  });
});

describe("text custom-field token index (contacts_cf_tokens)", () => {
  // Own sub-account S9, so the other suites' counts do not change.
  const rows = [
    ["t1", { city: "Pune" }], ["t2", { city: "  pune  " }], ["t3", { city: "PUNE" }], ["t4", { city: "Pune East" }],
    ["t5", { "City (old)": "Pune" }], ["t6", { city: "", "City (old)": "Pune" }], ["t7", { city: null }],
    ["t8", { city: ["Pune", "Mumbai"] }], ["t9", { city: 411001 }], ["t10", { city: `${"x".repeat(70)}tail` }],
    ["t11", { city: `${"x".repeat(70)}other` }], ["t12", { city: "ünïcödé " }], ["t13", {}],
  ];
  before(async () => {
    for (const [id, cf] of rows) await db.pool.query("INSERT INTO contacts (id, sub_account_id, first_name, custom_fields) VALUES ($1, 'S9', $1, $2)", [id, cf]);
    await db.pool.query("INSERT INTO custom_field_defs (id, sub_account_id, object_type, name, field_type, data) VALUES ('city', 'S9', 'Contact', 'City (old)', 'text', $1)", [{ field_name: "City (old)", field_type: "text" }]);
  });
  async function both(operator, value) {
    const ctx = await loadFilterContext(db.pool, "S9");
    const filters = { conditions: { match: "all", groups: [{ match: "all", conditions: [{ field: "custom.city", operator, value }] }] }, filterCtx: ctx };
    const { sql, p } = whereFor("S9", filters);
    assert.match(sql, /crm_cf_tokens/);
    const plain = sql.replace(/\(crm_cf_tokens\(c\.custom_fields\) && (\$\d+)::text\[\] AND /g, "($1::text[] IS NOT NULL AND ");
    const ids = async (q) => (await db.pool.query(`SELECT c.id FROM contacts c WHERE ${q} ORDER BY c.id`, p.values)).rows.map((r) => r.id);
    const [fast, slow] = [await ids(sql), await ids(plain)];
    assert.deepEqual(fast, slow, `${operator} ${JSON.stringify(value)}: same rows with and without the token pre-filter`);
    return fast;
  }
  test("same answer as the plain comparison: case, spaces, old field name, lists, numbers, long and accented values", async () => {
    assert.deepEqual(await both("is", "pune"), ["t1", "t2", "t3", "t5"]); // t6: an empty value under the id wins over the old name
    assert.deepEqual(await both("is", "Pune, Mumbai"), ["t8"]);
    assert.deepEqual(await both("is", "411001"), ["t9"]);
    assert.deepEqual(await both("is", `${"x".repeat(70)}tail`), ["t10"]); // same first 64 characters as t11
    assert.deepEqual(await both("is", "ünïcödé"), ["t12"]);
    assert.deepEqual(await both("is_any_of", ["Pune East", "411001"]), ["t4", "t9"]);
    assert.deepEqual(await both("is", "nowhere"), []);
  });
  test("the planner reads contacts_cf_tokens for a rare value and knows a common one is common (contacts_cf_tokens_stx)", async () => {
    const ctx = await loadFilterContext(db.pool, "S9");
    const where = (value) => whereFor("S9", { conditions: { match: "all", groups: [{ match: "all", conditions: [{ field: "custom.city", operator: "is", value }] }] }, filterCtx: ctx });
    const c = await db.pool.connect();
    try {
      // 6000 more rows, half of them in one city; rolled back afterwards.
      await c.query("BEGIN");
      await c.query(`INSERT INTO contacts (id, sub_account_id, first_name, custom_fields)
                     SELECT 'f' || g, 'S9', 'F', jsonb_build_object('city', CASE WHEN g % 2 = 0 THEN 'Delhi' ELSE 'Town ' || g END) FROM generate_series(1, 6000) g`);
      await c.query("ANALYZE contacts");
      const plan = async ({ sql, p }) => (await c.query(`EXPLAIN SELECT c.id FROM contacts c WHERE ${sql}`, p.values)).rows.map((r) => r["QUERY PLAN"]).join("\n");
      assert.match(await plan(where("Pune")), /Bitmap Index Scan on contacts_cf_tokens/);
      // Without the expression statistics every token was guessed at 0.5% of the table (about 30 rows here).
      const common = await plan(where("Delhi"));
      const est = Math.max(...[...common.matchAll(/rows=(\d+)/g)].map((m) => Number(m[1])));
      assert.ok(est > 1000, `estimate for a value in half the rows: ${est}\n${common}`);
      // Page 1 of a common value walks the list order and stops at 51 rows; it must not read every match and sort.
      const { sql, p } = where("Delhi");
      const page = (await c.query(`EXPLAIN SELECT c.id FROM contacts c WHERE ${sql} ORDER BY c.created_at DESC, c.id DESC LIMIT 51`, p.values)).rows.map((r) => r["QUERY PLAN"]).join("\n");
      assert.doesNotMatch(page, /contacts_cf_tokens/, page);
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });
});

describe("large account", () => {
  const N = 20000;
  before(async () => {
    await db.pool.query(
      `INSERT INTO contacts (id, sub_account_id, first_name, status, tags, created_at, custom_fields)
       SELECT 'big' || lpad(i::text, 6, '0'), 'S1', 'Name ' || i, CASE WHEN i % 4 = 0 THEN 'customer' ELSE 'lead' END,
              CASE WHEN i % 10 = 0 THEN ARRAY['Ten'] ELSE '{}'::text[] END,
              timestamptz '2026-01-01' + (i || ' minutes')::interval,
              jsonb_build_object('tier', CASE WHEN i % 5 = 0 THEN 'Gold' ELSE 'Silver' END, 'score', i)
         FROM generate_series(1, ${N}) AS i`,
    );
    await db.pool.query("ANALYZE contacts");
  });

  test("keyset pages walk a filtered set of 20,000 contacts exactly once", async () => {
    const conditions = { match: "all", groups: [{ match: "all", conditions: [{ field: "custom.tier", operator: "is", value: "Gold" }, { field: "status", operator: "is", value: "lead" }] }] };
    const want = Array.from({ length: N }, (_, k) => k + 1).filter((i) => i % 5 === 0 && i % 4 !== 0).length;
    const seen = new Set();
    let cursor = null;
    let pages = 0;
    let first;
    do {
      const r = await ok("POST", "/v1/accounts/S1/contacts/list", { filters: { conditions }, limit: 200, cursor, total: !cursor });
      if (!cursor) first = r;
      for (const c of r.contacts) {
        assert.ok(!seen.has(c.id), "no row twice");
        seen.add(c.id);
      }
      cursor = r.nextCursor;
      pages++;
    } while (cursor);
    // + k1 of the first suite (Gold, lead)
    assert.equal(first.total, want + 1);
    assert.equal(seen.size, want + 1);
    assert.equal(pages, Math.ceil((want + 1) / 200));
  });

  test("select all of a large filtered set, and a range on a custom number", async () => {
    const spec = { conditions: { match: "any", groups: [{ match: "all", conditions: [{ field: "custom.score", operator: "between", value: { from: "100", to: "5099" } }] }, { match: "all", conditions: [{ field: "tags", operator: "has_any", value: ["ten"] }] }] } };
    const r = await ok("POST", "/v1/accounts/S1/contacts/query", { action: "ids", spec });
    const want = Array.from({ length: N }, (_, k) => k + 1).filter((i) => (i >= 100 && i <= 5099) || i % 10 === 0).length;
    // + k4 (score 100) and k1, k2 (tag vip? no: "Ten") of the first suite: only k4
    assert.equal(r.total, want + 1);
    assert.equal(new Set(r.ids).size, want + 1);
  });

  test("the option filter can use the custom-field GIN index", async () => {
    const ctx = await loadFilterContext(db.pool, "S1", { now: new Date(NOW) });
    const { sql, p } = whereFor("S1", { conditions: { match: "all", groups: [{ match: "all", conditions: [{ field: "custom.tier", operator: "is", value: "Gold" }] }] }, filterCtx: ctx });
    const c = await db.pool.connect();
    try {
      await c.query("SET enable_seqscan = off");
      const plan = (await c.query(`EXPLAIN SELECT c.id FROM contacts c WHERE ${sql}`, p.values)).rows.map((r) => r["QUERY PLAN"]).join("\n");
      assert.match(plan, /contacts_custom_fields/);
    } finally {
      await c.query("RESET enable_seqscan");
      c.release();
    }
  });
});
