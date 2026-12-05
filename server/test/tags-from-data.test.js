/**
 * Tags from data, against a real PostgreSQL: a CSV "Tags" column (GoHighLevel re-upload), "Also add value as a tag" on
 * State, tags added (never removed) on update, "Tag by field value" (dry run + job, scoped by a filter, idempotent) and
 * bulk "Add Tag" on every contact of a filtered list (spec, not ids).
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { buildApp } from "../src/app.js";
import { createJobRunner } from "../src/jobs/runner.js";
import { buildContactImportRecords, autoMapContactColumns, contactImportFields } from "../../src/lib/contactImportModel.js";
import { parseRFC4180Csv } from "../../src/utils/csvHelper.js";

let db;
let app;
let runner;
const config = { logger: false, streamSecret: "test-secret", corsOrigins: [] };

before(async () => {
  db = await startPg();
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
  await app.ready();
  runner = createJobRunner({ pool: db.pool, chunkSize: 3, leaseMs: 30000 });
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
const make = (body) => ok("POST", "/v1/accounts/S1/contacts", body, "agencyOwner", 201).then((r) => r.contact);
const tagsOf = (email) => db.pool.query("SELECT tags FROM contacts WHERE sub_account_id = 'S1' AND email_key = $1 AND deleted_at IS NULL", [email]).then((r) => r.rows[0]?.tags);
const job = (id) => ok("GET", `/v1/accounts/S1/jobs/${id}`).then((r) => r.job);
const drain = async () => { while ((await runner.runOnce()) > 0); };
const accountTags = () => db.pool.query("SELECT name FROM account_tags WHERE sub_account_id = 'S1' ORDER BY tag_key").then((r) => r.rows.map((x) => x.name));

async function importCsv(csv, { mode = "create_update", tagColumns = {}, tags = [] } = {}) {
  const fields = contactImportFields();
  const [headers, ...rows] = parseRFC4180Csv(csv);
  const mapping = autoMapContactColumns(headers, fields);
  const { records } = buildContactImportRecords({ rows, mapping, fields, tagColumns, fileName: "ghl.csv" });
  const s = await ok("POST", "/v1/accounts/S1/jobs/imports", { kind: "contacts", fileName: "ghl.csv", params: { mode, tags } }, "agencyOwner", 201);
  await ok("POST", `/v1/accounts/S1/jobs/${s.actionId}/rows`, { part: 0, rows: records });
  await ok("POST", `/v1/accounts/S1/jobs/${s.actionId}/commit`, { parts: 1 });
  await drain();
  return job(s.actionId);
}

describe("CSV import: Tags column", () => {
  test("GoHighLevel export: each contact gets its own tags, spelled like the sub-account's tag list, added on update", async () => {
    await make({ first_name: "Old", email: "old@tags.test", tags: ["Lead", "Keep Me"] });
    const csv = [
      "Contact Id,First Name,Email,Phone,Tags",
      ',Asha,asha@tags.test,,"lead, VIP,  New   York  List "',
      ',Ben,ben@tags.test,,"""Hot""; Cold | vip"',
      ",Cy,cy@tags.test,,",
      ',Old,OLD@tags.test,,"keep me, Extra"',
    ].join("\n");
    const j = await importCsv(csv);
    assert.equal(j.status, "completed", JSON.stringify(j.errors));
    assert.deepEqual([j.stats.created, j.stats.updated], [3, 1]);
    assert.deepEqual(await tagsOf("asha@tags.test"), ["Lead", "VIP", "New York List"], '"lead" joins the existing "Lead"');
    assert.deepEqual(await tagsOf("ben@tags.test"), ["Hot", "Cold", "VIP"], "quotes dropped; vip spelled like the first VIP of the file");
    assert.deepEqual(await tagsOf("cy@tags.test"), []);
    assert.deepEqual(await tagsOf("old@tags.test"), ["Lead", "Keep Me", "Extra"], "update: tags added, none removed, no case duplicate");
    const list = await accountTags();
    for (const t of ["Lead", "VIP", "New York List", "Hot", "Cold", "Extra"]) assert.ok(list.includes(t), `${t} in the tag list`);
    assert.equal(list.filter((t) => t.toLowerCase() === "vip").length, 1);
    // Filterable at once: the list filter by tag finds them.
    const r = await ok("GET", "/v1/accounts/S1/contacts?tag=new%20york%20list");
    assert.deepEqual(r.contacts.map((c) => c.email), ["asha@tags.test"]);
  });

  test('"Also add value as a tag" on State, with and without a prefix', async () => {
    const csv = ["First Name,Email,State,Industry", "Di,di@tags.test,Florida,Food", "Ed,ed@tags.test,florida ,", "Fa,fa@tags.test,,Retail"].join("\n");
    const j = await importCsv(csv, { tagColumns: { 2: { on: true } }, tags: ["GHL Import"] });
    assert.equal(j.status, "completed");
    assert.deepEqual(await tagsOf("di@tags.test"), ["Florida"]);
    assert.deepEqual(await tagsOf("ed@tags.test"), ["Florida"], "one tag for florida / Florida");
    assert.deepEqual(await tagsOf("fa@tags.test"), [], "an empty cell adds nothing");
    const k = await importCsv(["Email,Industry", "di@tags.test,Food", "fa@tags.test,Retail"].join("\n"), { tagColumns: { 1: { on: true, prefix: "Industry:" } } });
    assert.equal(k.stats.updated, 2);
    assert.deepEqual(await tagsOf("di@tags.test"), ["Florida", "Industry: Food"]);
    assert.deepEqual(await tagsOf("fa@tags.test"), ["Industry: Retail"]);
  });
});

describe("CSV import: a large GoHighLevel file", () => {
  test("1,200 rows over five chunks: every row its own tags, one spelling per tag across chunks, re-upload adds only", async () => {
    const n = 1200;
    const line = (i, extra = "") => `Big${i},big${i}@bulk.test,"${i % 2 ? "gold" : "Gold"}, Tier ${i % 5}${extra}"`;
    const csv = ["First Name,Email,Tags", ...Array.from({ length: n }, (_, i) => line(i))].join("\n");
    const fields = contactImportFields();
    const [headers, ...rows] = parseRFC4180Csv(csv);
    const { records } = buildContactImportRecords({ rows, mapping: autoMapContactColumns(headers, fields), fields });
    const upload = async (recs) => {
      const s = await ok("POST", "/v1/accounts/S1/jobs/imports", { kind: "contacts", fileName: "big.csv", params: { mode: "create_update" } }, "agencyOwner", 201);
      for (let part = 0; part * 1000 < recs.length; part++) await ok("POST", `/v1/accounts/S1/jobs/${s.actionId}/rows`, { part, rows: recs.slice(part * 1000, part * 1000 + 1000) });
      await ok("POST", `/v1/accounts/S1/jobs/${s.actionId}/commit`, { parts: Math.ceil(recs.length / 1000) });
      await drain();
      return job(s.actionId);
    };
    const j = await upload(records);
    assert.equal(j.stats.created, n);
    const q = (sql) => db.pool.query(sql).then((r) => r.rows);
    assert.deepEqual(await q("SELECT DISTINCT t FROM contacts, unnest(tags) t WHERE sub_account_id = 'S1' AND email_key LIKE '%@bulk.test' AND lower(t) = 'gold'"), [{ t: "Gold" }], "one spelling in every chunk");
    assert.equal((await q("SELECT count(*)::int AS n FROM contacts WHERE sub_account_id = 'S1' AND email_key LIKE '%@bulk.test' AND tag_keys @> '{gold}'"))[0].n, n);
    assert.deepEqual(await tagsOf("big7@bulk.test"), ["Gold", "Tier 2"]);
    // The same file again with one more tag per row: added, nothing removed, no duplicates.
    const [h2, ...rows2] = parseRFC4180Csv(["First Name,Email,Tags", ...Array.from({ length: n }, (_, i) => line(i, ", Reupload"))].join("\n"));
    const again = buildContactImportRecords({ rows: rows2, mapping: autoMapContactColumns(h2, fields), fields }).records;
    const k = await upload(again);
    assert.equal(k.stats.updated, n);
    assert.deepEqual(await tagsOf("big7@bulk.test"), ["Gold", "Tier 2", "Reupload"]);
  });
});

describe("Tag by field value and bulk tags on a whole list", () => {
  test("dry run, then the job on a filtered list only; idempotent; filterable at once", async () => {
    const mk = (email, state, tags = ["Batch"]) => make({ first_name: email.split("@")[0], email, state, tags });
    await mk("s1@field.test", "Texas");
    await mk("s2@field.test", " texas ");
    await mk("s3@field.test", "Ohio");
    await mk("s4@field.test", "");
    await mk("s5@field.test", "Utah", []); // not in the filtered list
    const s6 = await mk("s6@field.test", "Texas", ["Batch", "texas"]); // has the tag already
    const spec = { tag: "Batch" };
    const before6 = (await db.pool.query("SELECT version FROM contacts WHERE id = $1", [s6.id])).rows[0].version;

    const p = await ok("POST", "/v1/accounts/S1/contacts/tag-from-field/preview", { field: "state", spec });
    assert.equal(p.total, 5);
    assert.equal(p.with_value, 4);
    assert.deepEqual(p.tags.map((t) => [t.name, t.count, t.existing]), [["texas", 3, true], ["Ohio", 1, false]], "s6's tag is in the tag list already: its spelling wins");
    const pre = await ok("POST", "/v1/accounts/S1/contacts/tag-from-field/preview", { field: "state", prefix: "State:", spec });
    assert.deepEqual(pre.tags.map((t) => t.name), ["State: Texas", "State: Ohio"], "new tags: the most common spelling");
    assert.equal((await tagsOf("s1@field.test")).length, 1, "a dry run writes nothing");

    const started = await ok("POST", "/v1/accounts/S1/jobs/contacts", { op: "tag_from_field", spec, params: { field: "state" } }, "agencyOwner", 201);
    assert.equal(started.total, 5);
    assert.match(started.title, /^Tag by State: texas, Ohio/);
    await drain();
    const j = await job(started.actionId);
    assert.equal(j.status, "completed");
    assert.equal(j.stats.changed, 3);
    assert.deepEqual(await tagsOf("s1@field.test"), ["Batch", "texas"], "the spelling the contact s6 gave the sub-account first");
    assert.deepEqual(await tagsOf("s2@field.test"), ["Batch", "texas"]);
    assert.deepEqual(await tagsOf("s3@field.test"), ["Batch", "Ohio"]);
    assert.deepEqual(await tagsOf("s4@field.test"), ["Batch"]);
    assert.deepEqual(await tagsOf("s5@field.test"), [], "outside the filter: untouched");
    assert.equal((await db.pool.query("SELECT version FROM contacts WHERE id = $1", [s6.id])).rows[0].version, before6, "already tagged: not written");
    assert.ok((await accountTags()).includes("Ohio"));
    assert.equal((await ok("GET", "/v1/accounts/S1/contacts?tag=ohio")).contacts.length, 1);

    const again = await ok("POST", "/v1/accounts/S1/jobs/contacts", { op: "tag_from_field", spec, params: { field: "state" } }, "agencyOwner", 201);
    await drain();
    assert.equal((await job(again.actionId)).stats.changed ?? 0, 0, "running it again changes nothing");

    assert.equal((await call("POST", "/v1/accounts/S1/jobs/contacts", "agencyOwner", { op: "tag_from_field", spec, params: { field: "email" } })).statusCode, 400);
    assert.equal((await call("POST", "/v1/accounts/S1/contacts/tag-from-field/preview", "staffNoBulk", { field: "state", spec })).statusCode, 403);
  });

  test("custom fields (lists split per item) and split cells", async () => {
    const c = await make({ first_name: "Cf", email: "cf@field.test", tags: ["CfBatch"], custom_fields: { cfInd: ["Food", "retail"], cfMulti: "A, b" } });
    const spec = { tag: "CfBatch" };
    await db.pool.query("INSERT INTO custom_field_defs (id, sub_account_id, name, object_type, data) VALUES ('cfInd', 'S1', 'Industry', 'contact', '{}'), ('cfMulti', 'S1', 'Segments', 'contact', '{}')");
    const p = await ok("POST", "/v1/accounts/S1/contacts/tag-from-field/preview", { field: "cf:cfMulti", split: true, prefix: "Seg", spec });
    assert.deepEqual(p.tags.map((t) => t.name).sort(), ["Seg A", "Seg b"]);
    const p2 = await ok("POST", "/v1/accounts/S1/contacts/tag-from-field/preview", { field: "cf:cfMulti", spec });
    assert.deepEqual(p2.tags.map((t) => t.name), ["A, b"], "not split unless asked");
    const s = await ok("POST", "/v1/accounts/S1/jobs/contacts", { op: "tag_from_field", ids: [c.id], params: { field: "cf:cfInd" } }, "agencyOwner", 201);
    assert.match(s.title, /^Tag by Industry/);
    await drain();
    assert.deepEqual(await tagsOf("cf@field.test"), ["CfBatch", "Food", "retail"]);
    assert.equal((await call("POST", "/v1/accounts/S1/jobs/contacts", "agencyOwner", { op: "tag_from_field", ids: [c.id], params: { field: "cf:nope" } })).statusCode, 404);
  });

  test("bulk Add Tag on a whole filtered list goes by the list's spec (every match), not by ids", async () => {
    for (let i = 0; i < 7; i++) await make({ first_name: `L${i}`, email: `l${i}@list.test`, tags: ["Whole List"] });
    const r = await ok("POST", "/v1/accounts/S1/jobs/contacts", { op: "add_tags", spec: { tag: "whole list" }, params: { tags: ["Everyone"] } }, "agencyOwner", 201);
    assert.equal(r.total, 7);
    await drain();
    const { rows } = await db.pool.query("SELECT count(*)::int AS n FROM contacts WHERE sub_account_id = 'S1' AND 'everyone' = ANY (tag_keys)");
    assert.equal(rows[0].n, 7);
    assert.equal((await call("POST", "/v1/accounts/S1/jobs/contacts", "agencyOwner", { op: "add_tags", params: { tags: ["x"] } })).statusCode, 400);
  });

  test('"Tag everyone in this list": a saved smart list by its id, every match', async () => {
    for (let i = 0; i < 4; i++) await make({ first_name: `Sl${i}`, email: `sl${i}@list.test`, tags: ["SL Batch"] });
    await make({ first_name: "Out", email: "out@list.test", tags: ["Other"] });
    const list = (await ok("POST", "/v1/accounts/S1/records/SmartList", { record: { name: "SL people", tag: "SL Batch" } }, "agencyOwner", 201)).record;
    const r = await ok("POST", "/v1/accounts/S1/jobs/contacts", { op: "add_tags", spec: { listId: list.id }, params: { tags: ["In The List"] } }, "agencyOwner", 201);
    assert.equal(r.total, 4);
    await drain();
    assert.deepEqual(await tagsOf("sl0@list.test"), ["SL Batch", "In The List"]);
    assert.deepEqual(await tagsOf("out@list.test"), ["Other"]);
    assert.ok((await accountTags()).includes("In The List"), "in the tag list for filters at once");
    const gone = await call("POST", "/v1/accounts/S1/jobs/contacts", "agencyOwner", { op: "add_tags", spec: { listId: "nope" }, params: { tags: ["x"] } });
    assert.equal(gone.statusCode, 404);
  });
});
