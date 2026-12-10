/** Contact / company writes the front end routes to the API, and the server jobs, against a real PostgreSQL. */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { buildApp } from "../src/app.js";
import { createJobRunner, finalStatus } from "../src/jobs/runner.js";
import { closeStaleUploads } from "../src/repo/jobs.js";
import { importBody, companyFillPatch } from "../src/jobs/handlers.js";
import { buildMergedContact } from "../src/lib/mergeModel.js";
import { planContactImport, buildImportUpdate, createIdFor } from "../src/lib/importModel.js";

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
const make = (body, account = "S1") => ok("POST", `/v1/accounts/${account}/contacts`, body, "agencyOwner", 201).then((r) => r.contact);
const get = (id, account = "S1") => db.pool.query("SELECT * FROM contacts WHERE sub_account_id = $1 AND id = $2", [account, id]).then((r) => r.rows[0]);
const job = (id) => ok("GET", `/v1/accounts/S1/jobs/${id}`).then((r) => r.job);
const drain = async () => { while ((await runner.runOnce()) > 0); };

describe("pure models", () => {
  test("merge: chosen values win, else primary, else the first duplicate; tags / emails / phones are unions", () => {
    const p = { id: "p", first_name: "Asha", email: "", phone: "+91 98765 43210", tags: ["Lead"], custom_fields: { a: "1" } };
    const d = { id: "d", first_name: "A.", email: "asha@x.test", phone: "9876543210", tags: ["lead", "VIP"], additional_emails: ["o@x.test"], custom_fields: { a: "2", b: "3" } };
    const m = buildMergedContact(p, [d], { first_name: "d", "custom_fields.a": "d" });
    assert.equal(m.first_name, "A.");
    assert.equal(m.email, "asha@x.test");
    assert.deepEqual(m.tags, ["Lead", "VIP"]);
    assert.deepEqual(m.custom_fields, { a: "2", b: "3" });
    assert.deepEqual(m.additional_emails, ["o@x.test"]);
    assert.deepEqual(m.additional_phones, ["9876543210"], "a different number is kept as an extra phone");
    assert.deepEqual(m.merged_contact_ids, ["d"]);
  });
  test("import model: plan matches on contact id, email, phone; update fills, never demotes, unions tags", () => {
    const existing = [{ id: "c1", email: "a@x.test", phone: "111", status: "customer", tags: ["VIP"] }];
    const plan = planContactImport([{ email: "A@x.test" }, { phone: "+1 222 333 4444" }, { phone: "2223334444" }], existing, { mode: "create_update" });
    assert.deepEqual(plan.map((s) => s.action), ["update", "create", "skip"]);
    assert.equal(plan[2].target, plan[1], "a later row of the file matches the pending create");
    assert.equal(plan[2].reason, "phone_match", "matched by phone only: left as it is (duplicate rule)");
    const patch = buildImportUpdate({ email: "a@x.test", status: "lead", city: "Pune", tags: ["vip", "New"], "custom_fields.f": "x" }, existing[0]);
    assert.deepEqual(patch, { city: "Pune", "custom_fields.f": "x", tags: ["New"] });
    assert.equal(createIdFor("job_1", { _row: 5 }), createIdFor("job_1", { _row: 5 }));
    assert.equal(createIdFor("job_1", { _import_id: "abc" }), "abc");
  });
  test("importBody keeps dotted custom fields and makes odd keys plain names", () => {
    assert.deepEqual(importBody({ "custom_fields.f1": "x", "Lead Score": 5, _row: 3, first_name: "A" }), { "custom_fields.f1": "x", Lead_Score: 5, first_name: "A" });
    assert.deepEqual(companyFillPatch({ website: "w", phone: "p" }, { website: "old" }), { phone: "p" });
  });
  test("final status", () => {
    assert.equal(finalStatus({ succeeded: 3 }), "completed");
    assert.equal(finalStatus({ succeeded: 3, failed: 1 }), "completed_with_errors");
    assert.equal(finalStatus({ succeeded: 0, failed: 2 }), "failed");
    assert.equal(finalStatus({ succeeded: 3 }, { cancelled: true }), "cancelled");
  });
});

describe("one-contact writes", () => {
  test("tags add / remove keeps tags added elsewhere and is case-insensitive", async () => {
    const c = await make({ first_name: "Tag", tags: ["Lead", "Hot"] });
    await db.pool.query("UPDATE contacts SET tags = tags || '{Other}' WHERE id = $1", [c.id]); // someone else meanwhile
    const r = await ok("POST", `/v1/accounts/S1/contacts/${c.id}/tags`, { add: ["VIP", "lead"], remove: ["hot"] });
    assert.deepEqual(r.contact.tags, ["Lead", "Other", "VIP"]);
    const tags = (await db.pool.query("SELECT name FROM account_tags WHERE sub_account_id = 'S1' AND tag_key = 'vip'")).rows;
    assert.equal(tags.length, 1, "new tag joins the tag list");
    assert.equal((await call("POST", `/v1/accounts/S1/contacts/${c.id}/tags`, "agencyOwner", {})).statusCode, 400);
    assert.equal((await call("POST", `/v1/accounts/S1/contacts/${c.id}/tags`, "viewer", { add: ["x"] })).statusCode, 403);
    assert.equal((await call("POST", `/v1/accounts/S2/contacts/${c.id}/tags`, "otherOwner", { add: ["x"] })).statusCode, 404, "another sub-account's contact");
  });

  test("notes: create, edit, delete; only notes; staff without edit cannot", async () => {
    const c = await make({ first_name: "Notes" });
    const n = (await ok("POST", `/v1/accounts/S1/contacts/${c.id}/notes`, { body: "first" }, "agencyOwner", 201)).activity;
    const e = await ok("PATCH", `/v1/accounts/S1/contacts/${c.id}/notes/${n.id}`, { body: " changed " });
    assert.equal(e.activity.body, "changed");
    assert.ok(e.activity.edited_at);
    assert.equal((await call("PATCH", `/v1/accounts/S1/contacts/${c.id}/notes/${n.id}`, "staffNoEdit", { body: "x" })).statusCode, 403);
    assert.equal((await call("PATCH", `/v1/accounts/S1/contacts/${c.id}/notes/${n.id}`, "agencyOwner", { body: "" })).statusCode, 400);
    await db.pool.query("INSERT INTO contact_activities (id, sub_account_id, contact_id, type, body) VALUES ('call1', 'S1', $1, 'call', 'x')", [c.id]);
    assert.equal((await call("DELETE", `/v1/accounts/S1/contacts/${c.id}/notes/call1`)).statusCode, 404, "not a note");
    await ok("DELETE", `/v1/accounts/S1/contacts/${c.id}/notes/${n.id}`);
    assert.equal((await call("DELETE", `/v1/accounts/S1/contacts/${c.id}/notes/${n.id}`)).statusCode, 404);
  });

  test("merge: fields, activities moved, duplicates out of the list and the bin, outbox events", async () => {
    const p = await make({ first_name: "Prim", email: "", phone: "+91 90000 00001", tags: ["A"], "custom_fields.f": "p" });
    const d = await make({ first_name: "Dup", email: "dup@x.test", tags: ["B"], "custom_fields.f": "d", city: "Pune" });
    await ok("POST", `/v1/accounts/S1/contacts/${d.id}/notes`, { body: "dup note" }, "agencyOwner", 201);
    assert.equal((await call("POST", "/v1/accounts/S1/contacts/merge", "staff", { primaryId: p.id, duplicateIds: [d.id] })).statusCode, 403, "staff without delete");
    const r = await ok("POST", "/v1/accounts/S1/contacts/merge", { primaryId: p.id, duplicateIds: [d.id], fieldChoices: { "custom_fields.f": d.id } });
    assert.equal(r.mergedCount, 1);
    assert.equal(r.moved.contact_activities, 1);
    assert.equal(r.contact.email, "dup@x.test");
    assert.equal(r.contact.city, "Pune");
    assert.deepEqual(r.contact.tags, ["A", "B"]);
    assert.equal(r.contact.custom_fields.f, "d");
    assert.deepEqual(r.contact.merged_contact_ids, [d.id]);
    const gone = await get(d.id);
    assert.equal(gone.deleted_via, "merge");
    assert.equal(gone.extra.merged_into, p.id);
    assert.equal((await call("GET", `/v1/accounts/S1/contacts/${d.id}`)).statusCode, 404);
    const bin = await ok("GET", "/v1/accounts/S1/recycle-bin/contacts");
    assert.ok(!bin.contacts.some((c) => c.id === d.id), "merged duplicates are not in the Recycle Bin");
    const acts = await ok("GET", `/v1/accounts/S1/contacts/${p.id}/activities`);
    assert.ok(acts.activities.some((a) => a.body === "dup note"));
    assert.ok(acts.activities.some((a) => a.title === "Merged 1 duplicate contact"));
    assert.equal((await call("POST", "/v1/accounts/S1/contacts/merge", "agencyOwner", { primaryId: p.id, duplicateIds: [d.id] })).statusCode, 404, "already merged");
    assert.equal((await call("POST", "/v1/accounts/S1/contacts/merge", "agencyOwner", { primaryId: p.id, duplicateIds: [p.id] })).statusCode, 400);
  });
});

describe("bulk jobs", () => {
  test("delete by ids: queued, run in chunks, soft-deleted with the job id, restorable as one bulk delete", async () => {
    const ids = [];
    for (let i = 0; i < 7; i++) ids.push((await make({ first_name: `Bulk${i}`, tags: ["bulkdel"] })).id);
    assert.equal((await call("POST", "/v1/accounts/S1/jobs/contacts", "staffNoBulk", { op: "delete", ids })).statusCode, 403);
    assert.equal((await call("POST", "/v1/accounts/S1/jobs/contacts", "staff", { op: "delete", ids })).statusCode, 403, "delete needs an explicit grant");
    const started = await ok("POST", "/v1/accounts/S1/jobs/contacts", { op: "delete", ids: [...ids, "missing1"] }, "agencyOwner", 201);
    assert.equal(started.total, 8);
    assert.equal(started.job.status, "queued");
    assert.equal(started.job.type, "contacts_delete");
    await drain();
    const j = await job(started.actionId);
    assert.equal(j.status, "completed");
    assert.equal(j.stats.processed, 8);
    assert.equal(j.stats.succeeded, 7);
    assert.equal(j.stats.deleted, 7);
    assert.equal(j.stats.skipped, 1);
    assert.equal(j.errors[0].contact_id, "missing1");
    const row = await get(ids[0]);
    assert.ok(row.deleted_at);
    assert.equal(row.delete_action_id, started.actionId);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM job_items WHERE job_id = $1", [started.actionId])).rows[0].n, 0, "items dropped when done");

    const inBin = await ok("GET", `/v1/accounts/S1/recycle-bin/contacts?bulk_action_id=${started.actionId}&limit=200`);
    assert.equal(inBin.contacts.length, 7, "the Recycle Bin can show one bulk delete");
    assert.ok(inBin.contacts.every((c) => c.delete_action_id === started.actionId && c.deleted_via === "bulk"));
    // "Deleted by" carries the person's name, not the uid (C-B5).
    await db.pool.query(
      `INSERT INTO users (id, email, full_name, role, status) VALUES ('agencyOwner', 'owner@example.test', 'Olivia Owner', 'agency_owner', 'active')
       ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name`);
    const named = await ok("GET", `/v1/accounts/S1/recycle-bin/contacts?bulk_action_id=${started.actionId}&limit=200`);
    assert.ok(named.contacts.every((c) => c.deleted_by === "agencyOwner" && c.deleted_by_name === "Olivia Owner"), JSON.stringify(named.contacts[0]));
    const back = await ok("POST", "/v1/accounts/S1/jobs/recycle-bin", { op: "restore_bulk_action", bulkActionId: started.actionId }, "agencyOwner", 201);
    assert.equal(back.total, 7);
    await drain();
    assert.equal((await job(back.actionId)).stats.restored, 7);
    assert.equal((await get(ids[0])).deleted_at, null);
  });

  test("tags and set_field by filters; only live contacts; tag list kept", async () => {
    for (let i = 0; i < 4; i++) await make({ first_name: `Fil${i}`, status: "fjob" });
    const add = await ok("POST", "/v1/accounts/S1/jobs/contacts", { op: "add_tags", filters: { status: "fjob" }, params: { tags: ["FJ", "fj "] } }, "agencyOwner", 201);
    assert.equal(add.total, 4);
    assert.match(add.title, /Add tags: FJ/);
    await drain();
    assert.equal((await job(add.actionId)).stats.changed, 4);
    const { rows } = await db.pool.query("SELECT tags FROM contacts WHERE sub_account_id = 'S1' AND status = 'fjob'");
    assert.ok(rows.every((r) => r.tags.includes("FJ") && r.tags.length === 1));
    const set = await ok("POST", "/v1/accounts/S1/jobs/contacts", { op: "set_field", filters: { status: "fjob" }, params: { field: "dnd", value: true } }, "agencyOwner", 201);
    const own = await ok("POST", "/v1/accounts/S1/jobs/contacts", { op: "set_field", filters: { status: "fjob" }, params: { field: "assigned_to", value: "staff", value_label: "Sam" } }, "agencyOwner", 201);
    assert.match(own.title, /Assign to Sam/);
    const rm = await ok("POST", "/v1/accounts/S1/jobs/contacts", { op: "remove_tags", filters: { status: "fjob" }, params: { tags: ["fj"] } }, "agencyOwner", 201);
    await drain();
    for (const id of [set.actionId, own.actionId, rm.actionId]) assert.equal((await job(id)).status, "completed");
    const after2 = (await db.pool.query("SELECT tags, dnd_settings, assigned_to FROM contacts WHERE sub_account_id = 'S1' AND status = 'fjob'")).rows;
    assert.ok(after2.every((r) => r.tags.length === 0 && r.dnd_settings.all === true && r.assigned_to === "staff"));
    assert.equal((await call("POST", "/v1/accounts/S1/jobs/contacts", "agencyOwner", { op: "set_field", ids: ["x"], params: { field: "email", value: "x" } })).statusCode, 400);
    assert.equal((await call("POST", "/v1/accounts/S1/jobs/contacts", "agencyOwner", { op: "add_tags", ids: ["x"], params: { tags: [] } })).statusCode, 400);
    assert.equal((await call("POST", "/v1/accounts/S1/jobs/contacts", "agencyOwner", { op: "add_tags", ids: ["x"], params: { tags: ["a"] }, schedule: { mode: "drip" } })).statusCode, 400);
  });

  test("bulk Set Company: replace links the company of that name; remove clears name and link", async () => {
    const ids = [];
    for (let i = 0; i < 2; i++) ids.push((await make({ first_name: `Co${i}`, status: "cojob" })).id);
    await db.pool.query("INSERT INTO companies (sub_account_id, id, name) VALUES ('S1', 'coAcme', 'Acme Ltd') ON CONFLICT DO NOTHING");
    await db.pool.query("UPDATE contacts SET company_id = 'coAcme', company_name = 'Acme Ltd' WHERE id = $1", [ids[1]]);
    const rep = await ok("POST", "/v1/accounts/S1/jobs/contacts", { op: "set_field", ids, params: { field: "company", value: "acme ltd" } }, "agencyOwner", 201);
    await drain();
    assert.equal((await job(rep.actionId)).status, "completed");
    let rows = (await db.pool.query("SELECT company_name, company_id FROM contacts WHERE id = ANY ($1) ORDER BY first_name", [ids])).rows;
    assert.deepEqual(rows.map((r) => r.company_id), ["coAcme", "coAcme"]);
    const other = await ok("POST", "/v1/accounts/S1/jobs/contacts", { op: "set_field", ids: [ids[0]], params: { field: "company", value: "Nowhere Inc" } }, "agencyOwner", 201);
    await drain();
    assert.equal((await job(other.actionId)).status, "completed");
    assert.deepEqual((await db.pool.query("SELECT company_name, company_id FROM contacts WHERE id = $1", [ids[0]])).rows[0], { company_name: "Nowhere Inc", company_id: null }, "replacing never keeps the old company link");
    const rm = await ok("POST", "/v1/accounts/S1/jobs/contacts", { op: "set_field", ids, params: { field: "company_remove" } }, "agencyOwner", 201);
    assert.equal(rm.title, "Remove company (2 contacts)");
    await drain();
    rows = (await db.pool.query("SELECT company_name, company_id FROM contacts WHERE id = ANY ($1)", [ids])).rows;
    assert.ok(rows.every((r) => r.company_name === null && r.company_id === null));
  });

  test("scheduled job waits for its time", async () => {
    const c = await make({ first_name: "Later" });
    const at = new Date(Date.now() + 3600e3).toISOString();
    const s = await ok("POST", "/v1/accounts/S1/jobs/contacts", { op: "add_tags", ids: [c.id], params: { tags: ["later"] }, schedule: { mode: "scheduled", start_at: at } }, "agencyOwner", 201);
    assert.equal(s.status, "scheduled");
    await drain();
    assert.equal((await job(s.actionId)).status, "scheduled");
    await db.pool.query("UPDATE jobs SET run_after = now() WHERE id = $1", [s.actionId]);
    await drain();
    assert.equal((await job(s.actionId)).status, "completed");
  });

  test("recycle bin: restore / purge ids, empty (admins only), merged duplicates untouched", async () => {
    const a = await make({ first_name: "BinA" });
    const b = await make({ first_name: "BinB" });
    await ok("DELETE", `/v1/accounts/S1/contacts/${a.id}`);
    await ok("DELETE", `/v1/accounts/S1/contacts/${b.id}`);
    assert.equal((await call("POST", "/v1/accounts/S1/jobs/recycle-bin", "staffDelete", { op: "purge", ids: [a.id] })).statusCode, 403);
    const r = await ok("POST", "/v1/accounts/S1/jobs/recycle-bin", { op: "restore", ids: [a.id] }, "staffDelete", 201);
    await drain();
    assert.equal((await job(r.actionId)).stats.restored, 1);
    const mergedBefore = (await db.pool.query("SELECT count(*)::int AS n FROM contacts WHERE deleted_via = 'merge'")).rows[0].n;
    const e = await ok("POST", "/v1/accounts/S1/jobs/recycle-bin", { op: "empty" }, "agencyOwner", 201);
    await drain();
    assert.ok((await job(e.actionId)).stats.deleted >= 1);
    assert.equal(await get(b.id), undefined);
    assert.ok(await get(a.id));
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM contacts WHERE deleted_via = 'merge'")).rows[0].n, mergedBefore);
  });

  test("tag jobs: rename (kept once) and delete, tag list follows", async () => {
    const x = await make({ first_name: "TagJob1", tags: ["Old", "New"] });
    const y = await make({ first_name: "TagJob2", tags: ["old", "Keep"] });
    const r = await ok("POST", "/v1/accounts/S1/jobs/tags", { op: "rename", tag: "OLD", to: "New" }, "agencyOwner", 201);
    assert.equal(r.total, 2);
    await drain();
    assert.deepEqual((await get(x.id)).tags, ["New"]);
    assert.deepEqual((await get(y.id)).tags, ["Keep", "New"]);
    const names = (await db.pool.query("SELECT tag_key FROM account_tags WHERE sub_account_id = 'S1' AND tag_key IN ('old', 'new')")).rows.map((t) => t.tag_key);
    assert.deepEqual(names, ["new"]);
    const d = await ok("POST", "/v1/accounts/S1/jobs/tags", { op: "delete", tags: ["keep"] }, "agencyOwner", 201);
    await drain();
    assert.equal((await job(d.actionId)).status, "completed");
    assert.deepEqual((await get(y.id)).tags, ["New"]);
    const none = await ok("POST", "/v1/accounts/S1/jobs/tags", { op: "delete", tags: ["nobody-has-this"] }, "agencyOwner", 201);
    assert.equal(none.actionId, null);
  });

  test("cancel: a queued job stops at once; a running one after its chunk; only the starter or an admin", async () => {
    const ids = [];
    for (let i = 0; i < 5; i++) ids.push((await make({ first_name: `Can${i}` })).id);
    const q = await ok("POST", "/v1/accounts/S1/jobs/contacts", { op: "add_tags", ids, params: { tags: ["c"] } }, "agencyOwner", 201);
    assert.equal((await call("POST", `/v1/accounts/S1/jobs/${q.actionId}/cancel`, "staff")).statusCode, 403);
    assert.equal((await ok("POST", `/v1/accounts/S1/jobs/${q.actionId}/cancel`)).status, "cancelled");
    const r = await ok("POST", "/v1/accounts/S1/jobs/contacts", { op: "add_tags", ids, params: { tags: ["c2"] } }, "agencyOwner", 201);
    // Claim it and run one chunk by hand, then cancel, then let the runner see the request.
    const other = createJobRunner({ pool: db.pool, chunkSize: 2 });
    await db.pool.query("UPDATE jobs SET status = 'in_progress', lease_owner = $2, lease_until = now() + interval '1 minute' WHERE id = $1", [r.actionId, runner.owner]);
    assert.equal(await other.runOnce(), 0, "a leased job is not taken by another worker");
    await db.pool.query("UPDATE jobs SET lease_until = now() - interval '1 second' WHERE id = $1", [r.actionId]);
    await ok("POST", `/v1/accounts/S1/jobs/${r.actionId}/cancel`);
    await other.runOnce();
    const j = await job(r.actionId);
    assert.equal(j.status, "cancelled");
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM contacts WHERE 'c2' = ANY (tags)")).rows[0].n, 0);
  });

  test("a chunk that fails is retried, then the job fails; progress is kept per chunk", async () => {
    const ids = [];
    for (let i = 0; i < 4; i++) ids.push((await make({ first_name: `Fail${i}` })).id);
    const r = await ok("POST", "/v1/accounts/S1/jobs/contacts", { op: "add_tags", ids, params: { tags: ["ff"] } }, "agencyOwner", 201);
    let calls = 0;
    const flaky = createJobRunner({
      pool: db.pool, chunkSize: 2, maxAttempts: 2,
      handlers: { contacts_add_tags: { run: async (tx, j, items) => { calls++; if (calls >= 2) throw new Error("boom"); await tx.query("UPDATE contacts SET tags = '{ff}' WHERE id = ANY ($1::text[])", [items]); return { counts: { processed: items.length, succeeded: items.length } }; } } },
    });
    await flaky.runOnce();
    let j = await job(r.actionId);
    assert.equal(j.stats.processed, 2, "first chunk committed");
    assert.equal(j.status, "in_progress");
    assert.match(j.last_error, /boom/);
    await db.pool.query("UPDATE jobs SET run_after = now() WHERE id = $1", [r.actionId]);
    await flaky.runOnce();
    j = await job(r.actionId);
    assert.equal(j.status, "failed");
    assert.equal(j.stats.processed, 2, "the failed chunk changed nothing");
  });

  test("lists, job by id, other sub-accounts cannot read", async () => {
    const list = await ok("GET", "/v1/accounts/S1/jobs?limit=5");
    assert.ok(list.jobs.length > 0 && list.jobs[0].schema_version === 2 && list.jobs[0].runner === "server");
    const running = await ok("GET", "/v1/accounts/S1/jobs?running=1");
    assert.ok(running.jobs.every((j) => ["preparing", "queued", "scheduled", "in_progress"].includes(j.status)));
    const one = await ok("GET", `/v1/jobs/${list.jobs[0].id}`);
    assert.equal(one.job.id, list.jobs[0].id);
    assert.equal((await call("GET", `/v1/jobs/${list.jobs[0].id}`, "outsider")).statusCode, 403);
    assert.equal((await call("GET", "/v1/jobs/job_nope")).statusCode, 404);
    // Import history: only the asked types, paged by time; junk type names are ignored, not sent to SQL.
    const adds = await ok("GET", "/v1/accounts/S1/jobs?types=contacts_add_tags,contacts_update_field&limit=200");
    assert.ok(adds.jobs.length > 0 && adds.jobs.every((j) => ["contacts_add_tags", "contacts_update_field"].includes(j.type)));
    const none = await ok("GET", "/v1/accounts/S1/jobs?types=contacts_import");
    assert.equal(none.jobs.length, 0);
    const oldest = adds.jobs[adds.jobs.length - 1].created_at;
    const older = await ok("GET", `/v1/accounts/S1/jobs?types=contacts_add_tags,contacts_update_field&before=${encodeURIComponent(adds.jobs[0].created_at)}`);
    assert.ok(older.jobs.every((j) => j.created_at < adds.jobs[0].created_at) && older.jobs.some((j) => j.created_at === oldest || adds.jobs.length === 1));
    assert.ok((await ok("GET", "/v1/accounts/S1/jobs?types=x';drop table jobs;--")).jobs.length > 0, "a bad type name is dropped");
  });

  test("job changes are outbox events (ids only) for the live tray", async () => {
    const c = await make({ first_name: "Ev" });
    const r = await ok("POST", "/v1/accounts/S1/jobs/contacts", { op: "add_tags", ids: [c.id], params: { tags: ["ev"] } }, "agencyOwner", 201);
    await drain();
    const { rows } = await db.pool.query("SELECT topic, changed, after FROM outbox WHERE entity_type = 'job' AND entity_id = $1 ORDER BY id", [r.actionId]);
    assert.equal(rows[0].topic, "job.created");
    assert.ok(rows.some((e) => e.topic === "job.updated" && e.changed.includes("status") && e.after.status === "completed"));
    assert.ok(rows.every((e) => !("stats" in (e.after || {}))));
  });
});

describe("imports", () => {
  const start = (body, uid = "agencyOwner") => ok("POST", "/v1/accounts/S1/jobs/imports", body, uid, 201);
  const send = (id, part, rows, uid = "agencyOwner") => ok("POST", `/v1/accounts/S1/jobs/${id}/rows`, { part, rows }, uid);

  test("contacts: create, duplicates skipped, invalid rows counted, rows only go live on commit", async () => {
    await make({ first_name: "Existing", email: "exist@imp.test", phone: "+91 91111 11111" });
    const s = await start({ kind: "contacts", fileName: "a.csv", invalid: [{ row: 9, label: "bad", reason: "No email or phone" }], invalidCount: 1, params: { mode: "create", tags: ["Imported"] } });
    assert.equal(s.status, "preparing");
    assert.equal(s.total, 1);
    await send(s.actionId, 0, [
      { first_name: "New1", email: "n1@imp.test", tags: ["Imported"], _row: 2, "custom_fields.f1": "v", created_date: "2020-01-02T00:00:00Z" },
      { first_name: "Dup", email: "EXIST@imp.test", _row: 3 },
      { first_name: "New2", phone: "91111 22222", _row: 4, _warnings: ["Birthday left out"], id: "hack", sub_account_id: "S2" },
    ]);
    await send(s.actionId, 0, [{ first_name: "again" }]); // a retried part changes nothing
    await drain();
    assert.equal((await job(s.actionId)).status, "preparing", "nothing runs before commit");
    assert.equal((await call("POST", `/v1/accounts/S1/jobs/${s.actionId}/commit`, "agencyOwner", { parts: 2 })).statusCode, 400, "a part is missing");
    const c = await ok("POST", `/v1/accounts/S1/jobs/${s.actionId}/commit`, { parts: 1 });
    assert.equal(c.total, 4);
    await drain();
    const j = await job(s.actionId);
    assert.equal(j.status, "completed_with_errors");
    assert.deepEqual([j.stats.processed, j.stats.created, j.stats.duplicates, j.stats.failed, j.stats.warnings], [4, 2, 1, 1, 1]);
    assert.ok(j.errors.some((e) => e.outcome === "skipped" && e.row === 3));
    assert.ok(j.errors.some((e) => e.outcome === "warning" && e.row === 4));
    const { rows } = await db.pool.query("SELECT * FROM contacts WHERE sub_account_id = 'S1' AND extra ->> 'created_bulk_action_id' = $1 ORDER BY first_name", [s.actionId]);
    assert.deepEqual(rows.map((r) => r.first_name), ["New1", "New2"]);
    assert.equal(rows[0].custom_fields.f1, "v");
    assert.equal(rows[0].created_source, "import");
    assert.equal(rows[0].source, "import");
    assert.equal(rows[0].created_at.toISOString(), "2020-01-02T00:00:00.000Z");
    assert.equal(rows[0].extra.import_file, "a.csv");
    assert.notEqual(rows[1].id, "hack");
  });

  test("contacts: create_update updates matches (fills, never demotes, tags union) and folds repeated rows", async () => {
    const e = await make({ first_name: "Upd", email: "upd@imp.test", status: "customer", tags: ["VIP"] });
    const s = await start({ kind: "contacts", fileName: "b.csv", params: { mode: "create_update" } });
    await send(s.actionId, 0, [
      { email: "upd@imp.test", status: "lead", city: "Pune", tags: ["vip", "Again"], _row: 2 },
      { first_name: "Fold", email: "fold@imp.test", _row: 3 },
      { email: "FOLD@imp.test", job_title: "CEO", _row: 4 },
    ]);
    await ok("POST", `/v1/accounts/S1/jobs/${s.actionId}/commit`, { parts: 1 });
    await drain();
    const j = await job(s.actionId);
    assert.equal(j.status, "completed");
    assert.deepEqual([j.stats.created, j.stats.updated], [1, 1]);
    const u = await get(e.id);
    assert.equal(u.status, "customer");
    assert.equal(u.address.city, "Pune");
    assert.deepEqual(u.tags, ["VIP", "Again"]);
    assert.equal(u.extra.last_import_file, "b.csv");
    const f = (await db.pool.query("SELECT * FROM contacts WHERE sub_account_id = 'S1' AND email_key = 'fold@imp.test'")).rows;
    assert.equal(f.length, 1);
    assert.equal(f[0].job_title, "CEO");
  });

  test("every row's result is kept; Show imported lists them; Revert moves what it created to the Recycle Bin", async () => {
    const old = await make({ first_name: "Old", email: "old@rev.test" });
    const s = await start({ kind: "contacts", fileName: "rev.csv", invalid: [{ row: 9, label: "bad", reason: "No email or phone" }], params: { mode: "create_update" } });
    await send(s.actionId, 0, [
      { first_name: "Rev1", email: "r1@rev.test", _row: 2, _warnings: ["Birthday left out"] },
      { first_name: "Older", email: "old@rev.test", _row: 3 },
      { first_name: "Rev2", email: "r2@rev.test", _row: 4 },
    ]);
    const url = `/v1/accounts/S1/jobs/${s.actionId}`;
    assert.equal((await call("POST", `${url}/revert`)).statusCode, 400, "not while it waits");
    await ok("POST", `${url}/commit`, { parts: 1 });
    await drain();
    const r = await ok("GET", `${url}/rows`);
    assert.deepEqual(r.counts, { total: 4, success: 3, created: 2, updated: 1, skipped: 0, error: 1, warning: 1 });
    assert.deepEqual(r.rows.map((x) => [x.line, x.identifier, x.outcome]), [[9, "bad", "failed"], [2, "r1@rev.test", "created"], [3, "old@rev.test", "updated"], [4, "r2@rev.test", "created"]]);
    assert.deepEqual((await ok("GET", `${url}/rows?status=warning`)).rows.map((x) => x.warning), ["Birthday left out"]);
    const p1 = await ok("GET", `${url}/rows?limit=2`);
    assert.equal(p1.rows.length, 2);
    assert.equal((await ok("GET", `${url}/rows?limit=2&after=${p1.next}`)).next, null);
    assert.equal((await call("GET", `${url}/rows?status=nope`)).statusCode, 400);
    assert.equal((await call("GET", `/v1/accounts/S2/jobs/${s.actionId}/rows`)).statusCode, 403, "another sub-account's import");
    const conditions = { match: "all", groups: [{ match: "all", conditions: [{ field: "import_job", operator: "is", value: s.actionId }] }] };
    const list = await ok("POST", "/v1/accounts/S1/contacts/query", { action: "full", spec: { conditions } });
    assert.deepEqual(list.contacts.map((c) => c.email).sort(), ["old@rev.test", "r1@rev.test", "r2@rev.test"]);

    assert.equal((await call("POST", `${url}/revert`, "viewer")).statusCode, 403);
    const del = await ok("POST", `${url}/revert`, {}, "agencyOwner", 201);
    await drain();
    assert.equal((await job(del.actionId)).stats.deleted, 2);
    assert.equal((await get(old.id)).deleted_at, null, "an updated contact stays");
    assert.equal((await job(s.actionId)).params.reverted_by_job, del.actionId);
    assert.ok((await ok("GET", `${url}/rows?status=created`)).rows.every((x) => x.deleted));
    assert.equal((await call("POST", `${url}/revert`)).statusCode, 400, "nothing left");
    const undo = await ok("POST", "/v1/accounts/S1/jobs/recycle-bin", { op: "restore_bulk_action", bulkActionId: del.actionId }, "agencyOwner", 201);
    await drain();
    assert.equal((await job(undo.actionId)).stats.restored, 2);
  });

  test("contacts: permissions, other people's imports, cancel while sending, stale uploads", async () => {
    assert.equal((await call("POST", "/v1/accounts/S1/jobs/imports", "staffNoImport", { kind: "contacts" })).statusCode, 403);
    assert.equal((await call("POST", "/v1/accounts/S1/jobs/imports", "agencyOwner", { kind: "deals" })).statusCode, 400);
    const s = await start({ kind: "contacts", fileName: "c.csv" });
    assert.equal((await call("POST", `/v1/accounts/S1/jobs/${s.actionId}/rows`, "subAdmin", { part: 0, rows: [{ first_name: "x" }] })).statusCode, 404, "only the starter sends rows");
    assert.equal((await call("POST", `/v1/accounts/S1/jobs/${s.actionId}/rows`, "agencyOwner", { part: 0, rows: Array.from({ length: 1001 }, () => ({})) })).statusCode, 400);
    await send(s.actionId, 0, [{ first_name: "Never" }]);
    assert.equal((await ok("POST", `/v1/accounts/S1/jobs/${s.actionId}/cancel`)).status, "cancelled");
    await drain();
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM contacts WHERE first_name = 'Never'")).rows[0].n, 0);
    const t = await start({ kind: "contacts", fileName: "d.csv" });
    await db.pool.query("UPDATE jobs SET updated_at = now() - interval '2 hours' WHERE id = $1", [t.actionId]);
    assert.equal(await closeStaleUploads(db.pool), 1);
    assert.equal((await job(t.actionId)).status, "failed");
  });

  test("companies: skip / update (fills empty fields) / create_all", async () => {
    await ok("POST", "/v1/accounts/S1/companies", { name: "Acme Imp", website: "acme.test" }, "agencyOwner", 201);
    const run = async (strategy, rows) => {
      const s = await start({ kind: "companies", fileName: "co.csv", params: { duplicate_strategy: strategy } });
      await send(s.actionId, 0, rows);
      await ok("POST", `/v1/accounts/S1/jobs/${s.actionId}/commit`, { parts: 1 });
      await drain();
      return job(s.actionId);
    };
    const a = await run("skip", [{ name: "acme imp", _row: 2 }, { name: "Beta Imp", city: "Goa", _row: 3 }, { name: "", _row: 4 }]);
    assert.deepEqual([a.stats.created, a.stats.skipped, a.stats.failed], [1, 1, 1]);
    const b = await run("update", [{ name: "ACME IMP", website: "other.test", phone: "123", _row: 2 }]);
    assert.equal(b.stats.updated, 1);
    const { rows } = await db.pool.query("SELECT * FROM companies WHERE sub_account_id = 'S1' AND name_key = 'acme imp'");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].website, "acme.test", "filled only where empty");
    assert.equal(rows[0].phone, "123");
    const beta = (await db.pool.query("SELECT address FROM companies WHERE name_key = 'beta imp'")).rows[0];
    assert.equal(beta.address.city, "Goa");
    const c = await run("create_all", [{ name: "Acme Imp", _row: 2 }]);
    assert.equal(c.stats.created, 1);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM companies WHERE name_key = 'acme imp'")).rows[0].n, 2);
    assert.equal((await call("POST", "/v1/accounts/S1/jobs/imports", "viewer", { kind: "companies" })).statusCode, 403);
  });
});
