/**
 * Account records (migrations/998_account_records.sql, src/records/routes.js) on a real PostgreSQL: the per-sub-account
 * collections that had no VPS table (smart lists, SMS templates, snippets, workflow folders, tasks, ...), their
 * permissions (firestore.rules per collection), tenant stamping, filters, batches, outbox rows; plus the workflow
 * batch create of the Workflows list import.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth, USERS } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { upsertRecordDoc, RECORD_COLLECTIONS } from "../src/records/routes.js";

Object.assign(USERS, {
  recStaffNoMarketing: { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], permissions: { marketing: { enabled: false } } },
  recStaffNoPayments: { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], permissions: { payments: { enabled: false } } },
  recStaffDeleter: { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], permissions: { contacts: { delete_contacts: true }, conversations: { delete: true } } },
});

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
const R = (coll) => `/v1/accounts/S1/records/${coll}`;

describe("account records", () => {
  test("create, read, filter, patch (merge + remove), delete; the tenant comes from the route", async () => {
    const created = (await ok("POST", R("SmartList"), { record: { name: "Hot leads", filters: [{ field: "tags", op: "contains", value: "hot" }], sub_account_id: "S2", agency_id: "A2", owner: "u1" } }, "agencyOwner", 201)).record;
    assert.equal(created.sub_account_id, "S1");
    assert.equal(created.agency_id, "A1");
    assert.equal(created.name, "Hot leads");
    await ok("POST", R("SmartList"), { record: { name: "Cold", owner: "u2" } }, "agencyOwner", 201);
    assert.equal((await ok("GET", R("SmartList"))).records.length, 2);
    const mine = (await ok("GET", `${R("SmartList")}?where=${encodeURIComponent(JSON.stringify({ owner: "u1" }))}`)).records;
    assert.deepEqual(mine.map((r) => r.name), ["Hot leads"]);
    const patched = (await ok("PATCH", `${R("SmartList")}/${created.id}`, { patch: { name: "Hot", pinned: true }, remove: ["owner"] })).record;
    assert.equal(patched.name, "Hot");
    assert.equal(patched.pinned, true);
    assert.equal(patched.owner, undefined);
    assert.deepEqual(patched.filters, created.filters);
    // other sub-accounts never see it
    assert.equal((await ok("GET", "/v1/accounts/S2/records/SmartList", undefined, "otherOwner")).records.length, 0);
    assert.equal((await call("GET", `/v1/accounts/S2/records/SmartList/${created.id}`, "otherOwner")).statusCode, 404);
    assert.equal((await call("PATCH", `/v1/accounts/S2/records/SmartList/${created.id}`, "otherOwner", { patch: { name: "x" } })).statusCode, 404);
    await ok("DELETE", `${R("SmartList")}/${created.id}`);
    assert.equal((await call("GET", `${R("SmartList")}/${created.id}`)).statusCode, 404);
  });

  test("writes leave outbox rows (entity record, <collection>:<id>) for the live stream", async () => {
    const rec = (await ok("POST", R("Snippet"), { record: { name: "Hi", body: "Hello {{contact.first_name}}" } }, "agencyOwner", 201)).record;
    await ok("PATCH", `${R("Snippet")}/${rec.id}`, { patch: { body: "Hello!" } });
    await ok("PATCH", `${R("Snippet")}/${rec.id}`, { patch: { body: "Hello!" } }); // nothing changed: no event
    await ok("DELETE", `${R("Snippet")}/${rec.id}`);
    const { rows } = await db.pool.query("SELECT topic, entity_type, changed FROM outbox WHERE entity_id = $1 ORDER BY id", [`Snippet:${rec.id}`]);
    assert.deepEqual(rows.map((r) => r.topic), ["record.created", "record.updated", "record.deleted"]);
    assert.deepEqual(rows[1].changed, ["body"]);
    assert.ok(rows.every((r) => r.entity_type === "record"));
  });

  test("permissions per collection follow firestore.rules", async () => {
    // viewers read, never write
    assert.equal((await call("GET", R("SmsTemplate"), "viewer")).statusCode, 200);
    assert.equal((await call("POST", R("SmsTemplate"), "viewer", { record: { name: "x" } })).statusCode, 403);
    // module switched off
    assert.equal((await call("POST", R("SmsTemplate"), "recStaffNoMarketing", { record: { name: "x" } })).statusCode, 403);
    // staff create; delete needs the explicit grant
    const t = (await ok("POST", R("SmartList"), { record: { name: "Staff list" } }, "staff", 201)).record;
    assert.equal((await call("DELETE", `${R("SmartList")}/${t.id}`, "staff")).statusCode, 403);
    await ok("DELETE", `${R("SmartList")}/${t.id}`, undefined, "recStaffDeleter");
    // version snapshots: sub-account admins only (canFullyWriteTenantDoc)
    assert.equal((await call("POST", R("VersionSnapshot"), "staff", { record: { scope: "settings", payload: {} } })).statusCode, 403);
    await ok("POST", R("VersionSnapshot"), { record: { scope: "settings", payload: { a: 1 } } }, "subAdmin", 201);
    // strangers and unknown collections
    assert.equal((await call("GET", R("SmartList"), "outsider")).statusCode, 403);
    assert.equal((await call("GET", R("Contact"))).statusCode, 404);
    assert.equal((await call("GET", R("Users"))).statusCode, 404);
  });

  test("invoice templates: Payments permission, a kind, a name and items", async () => {
    const tpl = { kind: "invoice", name: "Monthly care", items: [{ name: "Care", qty: 1, unit_cents: 5000 }] };
    const rec = (await ok("POST", R("InvoiceTemplate"), { record: tpl }, "staff", 201)).record;
    assert.equal(rec.sub_account_id, "S1");
    for (const bad of [{ kind: "letter" }, { name: " " }, { items: "x" }]) assert.equal((await call("POST", R("InvoiceTemplate"), "staff", { record: { ...tpl, ...bad } })).statusCode, 400);
    assert.equal((await call("GET", R("InvoiceTemplate"), "otherOwner")).statusCode, 403);
    for (const uid of ["recStaffNoPayments", "viewer"]) assert.equal((await call("POST", R("InvoiceTemplate"), uid, { record: tpl })).statusCode, 403, uid);
    assert.equal((await call("DELETE", `${R("InvoiceTemplate")}/${rec.id}`, "staff")).statusCode, 403); // deleting needs the grant, as everywhere
    await ok("DELETE", `${R("InvoiceTemplate")}/${rec.id}`);
  });

  test("workflow folders only (custom field folders live in custom_field_folders)", async () => {
    assert.equal((await call("POST", R("Folder"), "agencyOwner", { record: { name: "Fields", object_type: "Contact" } })).statusCode, 400);
    const f = (await ok("POST", R("Folder"), { record: { name: "Onboarding", folder_type: "workflow", parent_id: null } }, "agencyOwner", 201)).record;
    assert.equal((await call("PATCH", `${R("Folder")}/${f.id}`, "agencyOwner", { patch: { folder_type: "contact" } })).statusCode, 400);
    await ok("PATCH", `${R("Folder")}/${f.id}`, { patch: { name: "Onboarding 2" } });
    // staff with automation edit can delete folders (the rule uses 'edit', not 'delete')
    await ok("DELETE", `${R("Folder")}/${f.id}`, undefined, "staff");
  });

  test("batch: all or nothing", async () => {
    const a = (await ok("POST", R("Task"), { record: { title: "A", status: "pending" } }, "agencyOwner", 201)).record;
    const r = await ok("POST", `${R("Task")}/batch`, { ops: [{ op: "update", id: a.id, data: { status: "completed" } }, { op: "set", id: "taskNew000000000001", data: { title: "B" } }] });
    assert.equal(r.records.length, 2);
    assert.equal((await ok("GET", `${R("Task")}/${a.id}`)).record.status, "completed");
    const bad = await call("POST", `${R("Task")}/batch`, "agencyOwner", { ops: [{ op: "update", id: a.id, data: { status: "pending" } }, { op: "update", id: "missing0000000000001", data: {} }] });
    assert.equal(bad.statusCode, 404);
    assert.equal((await ok("GET", `${R("Task")}/${a.id}`)).record.status, "completed"); // rolled back
    await ok("POST", `${R("Task")}/batch`, { ops: [{ op: "delete", id: a.id }, { op: "delete", id: "taskNew000000000001" }] }, "agencyOwner");
    assert.equal((await ok("GET", R("Task"))).records.length, 0);
  });

  test("importer upsert: idempotent, keeps ids", async () => {
    assert.equal(await upsertRecordDoc(db.pool, "SmsTemplate", "smsT00000000000000001", { sub_account_id: "S1", agency_id: "A1", name: "Welcome", body: "Hi" }), "inserted");
    assert.equal(await upsertRecordDoc(db.pool, "SmsTemplate", "smsT00000000000000001", { sub_account_id: "S1", agency_id: "A1", name: "Welcome", body: "Hi" }), "unchanged");
    assert.equal(await upsertRecordDoc(db.pool, "SmsTemplate", "smsT00000000000000001", { sub_account_id: "S1", agency_id: "A1", name: "Welcome", body: "Hello" }), "updated");
    const got = (await ok("GET", `${R("SmsTemplate")}/smsT00000000000000001`)).record;
    assert.equal(got.body, "Hello");
    assert.ok(RECORD_COLLECTIONS.includes("SmsTemplate"));
  });

  test("legacy Payment history is read-only (loaded by the importer; admins may delete)", async () => {
    await upsertRecordDoc(db.pool, "Payment", "payLegacy00000000001", { sub_account_id: "S1", agency_id: "A1", amount: 500, status: "paid" });
    assert.equal((await ok("GET", R("Payment"))).records[0].amount, 500);
    assert.equal((await call("POST", R("Payment"), "agencyOwner", { record: { amount: 1 } })).statusCode, 403);
    assert.equal((await call("PATCH", `${R("Payment")}/payLegacy00000000001`, "agencyOwner", { patch: { amount: 1 } })).statusCode, 403);
    assert.equal((await call("DELETE", `${R("Payment")}/payLegacy00000000001`, "staff")).statusCode, 403);
    // "only assigned data" staff: only the history of contacts assigned to them
    assert.equal((await ok("GET", R("Payment"), undefined, "staff")).records.length, 1);
    assert.equal((await ok("GET", R("Payment"), undefined, "restricted")).records.length, 0);
    assert.equal((await call("GET", `${R("Payment")}/payLegacy00000000001`, "restricted")).statusCode, 404);
    await db.pool.query("INSERT INTO contacts (id, sub_account_id, agency_id, first_name, assigned_to) VALUES ('c_rec_pay', 'S1', 'A1', 'P', 'restricted')");
    await upsertRecordDoc(db.pool, "Payment", "payLegacy00000000001", { sub_account_id: "S1", agency_id: "A1", amount: 500, status: "paid", contact_id: "c_rec_pay" });
    assert.equal((await ok("GET", R("Payment"), undefined, "restricted")).records.length, 1);
    assert.equal((await ok("GET", `${R("Payment")}/payLegacy00000000001`, undefined, "restricted")).record.amount, 500);
    await ok("DELETE", `${R("Payment")}/payLegacy00000000001`);
  });

  test("bad input", async () => {
    assert.equal((await call("POST", R("SmartList"), "agencyOwner", { record: "x" })).statusCode, 400);
    assert.equal((await call("POST", R("SmartList"), "agencyOwner", { record: { "a.b": 1 } })).statusCode, 400);
    assert.equal((await call("GET", `${R("SmartList")}?where=nope`)).statusCode, 400);
    assert.equal((await call("POST", R("SmartList"), "agencyOwner", { record: { big: "x".repeat(600 * 1024) } })).statusCode, 413);
  });
});

describe("workflow batch create (Workflows list import / copy)", () => {
  test("creates all workflows in one transaction with the given ids", async () => {
    const r = await ok("POST", "/v1/accounts/S1/workflows/batch", { workflows: [
      { id: "wfImport000000000001", name: "One", status: "draft", folder_id: null, nodes: [] },
      { id: "wfImport000000000002", name: "Two", status: "inactive", nodes: [] },
    ] }, "agencyOwner", 201);
    assert.deepEqual(r.workflows.map((w) => w.id), ["wfImport000000000001", "wfImport000000000002"]);
    const again = await call("POST", "/v1/accounts/S1/workflows/batch", "agencyOwner", { workflows: [{ id: "wfImport000000000003", name: "Three" }, { id: "wfImport000000000001", name: "Dup" }] });
    assert.notEqual(again.statusCode, 201);
    assert.equal((await call("GET", "/v1/accounts/S1/workflows/wfImport000000000003")).statusCode, 404);
    assert.equal((await call("POST", "/v1/accounts/S1/workflows/batch", "viewer", { workflows: [{ name: "x" }] })).statusCode, 403);
  });

  test("Delete Forever: only from the Deleted tab, needs the delete permission", async () => {
    const w = (await ok("POST", "/v1/accounts/S1/workflows", { workflow: { name: "Gone soon", nodes: [] } }, "agencyOwner", 201)).workflow;
    assert.equal((await call("POST", `/v1/accounts/S1/workflows/${w.id}/purge`, "agencyOwner", {})).statusCode, 400);
    await ok("DELETE", `/v1/accounts/S1/workflows/${w.id}`);
    assert.equal((await call("POST", `/v1/accounts/S1/workflows/${w.id}/purge`, "staff", {})).statusCode, 403);
    await ok("POST", `/v1/accounts/S1/workflows/${w.id}/purge`, {});
    assert.equal((await call("GET", `/v1/accounts/S1/workflows/${w.id}`)).statusCode, 404);
    assert.equal((await call("POST", `/v1/accounts/S2/workflows/${w.id}/purge`, "otherOwner", {})).statusCode, 404);
  });
});

describe("browser-written activities (tasks, notes, timeline entries)", () => {
  let contactId;
  before(async () => {
    contactId = (await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Tia", phone: "+15550123456" }, "agencyOwner", 201)).contact.id;
  });

  test("task: create, list by contact / status / document field, complete, delete", async () => {
    const t = (await ok("POST", "/v1/accounts/S1/activities", { activity: { type: "task", title: "Call back", description: "About the quote", contact_id: contactId, due_date: "2026-12-01", assigned_to: "staff", sub_account_id: "S2" } }, "agencyOwner", 201)).activity;
    assert.equal(t.sub_account_id, "S1");
    assert.equal(t.type, "task");
    assert.equal(t.status, "pending");
    assert.equal(t.direction, "internal");
    assert.equal(t.description, "About the quote");
    assert.equal(t.due_date, "2026-12-01");
    const byContact = (await ok("GET", `/v1/accounts/S1/activities?type=task&contact_id=${contactId}`)).activities;
    assert.deepEqual(byContact.map((a) => a.id), [t.id]);
    assert.equal((await ok("GET", `/v1/accounts/S1/activities?type=task&where=${encodeURIComponent(JSON.stringify({ assigned_to: "staff" }))}`)).activities.length, 1);
    const done = (await ok("PATCH", `/v1/accounts/S1/activities/${t.id}`, { patch: { status: "completed", completed: true }, remove: ["due_date"] })).activity;
    assert.equal(done.status, "completed");
    assert.equal(done.completed, true);
    assert.equal(done.due_date, undefined);
    assert.equal((await ok("GET", "/v1/accounts/S1/activities?type=task&status=pending")).activities.length, 0);
    // outbox: the workflow engine and open pages see it like any activity
    const { rows } = await db.pool.query("SELECT topic FROM outbox WHERE entity_id = $1 ORDER BY id", [t.id]);
    assert.ok(rows.length >= 2, JSON.stringify(rows));
    assert.equal((await call("DELETE", `/v1/accounts/S1/activities/${t.id}`, "staff")).statusCode, 403); // delete needs the explicit grant
    await ok("DELETE", `/v1/accounts/S1/activities/${t.id}`);
    assert.equal((await ok("GET", `/v1/accounts/S1/activities?type=task&contact_id=${contactId}`)).activities.length, 0);
  });

  test("messages, calls and call fields stay server-only; other tenants see nothing", async () => {
    assert.equal((await call("POST", "/v1/accounts/S1/activities", "agencyOwner", { activity: { type: "sms", description: "fake inbound", direction: "inbound" } })).statusCode, 400);
    assert.equal((await call("POST", "/v1/accounts/S1/activities", "agencyOwner", { activity: { type: "note", description: "x", recording_notice: "y" } })).statusCode, 403);
    const n = (await ok("POST", "/v1/accounts/S1/activities", { activity: { type: "note", description: "Hello", direction: "inbound", contact_id: contactId } }, "agencyOwner", 201)).activity;
    assert.equal(n.direction, "internal");
    assert.equal((await call("GET", `/v1/accounts/S1/activities?type=sms`)).statusCode, 400);
    assert.equal((await ok("GET", "/v1/accounts/S2/activities?type=note", undefined, "otherOwner")).activities.length, 0);
    assert.equal((await call("PATCH", `/v1/accounts/S2/activities/${n.id}`, "otherOwner", { patch: { status: "x" } })).statusCode, 404);
    assert.equal((await call("POST", "/v1/accounts/S1/activities", "viewer", { activity: { type: "task", title: "x" } })).statusCode, 403);
    // an SMS activity can't be patched through this route
    const sms = await db.pool.query("INSERT INTO activities (id, sub_account_id, type, direction, status, body, data, created_at) VALUES ('smsAct00000000000001', 'S1', 'sms', 'inbound', 'received', 'hi', '{}', now()) RETURNING id");
    assert.equal((await call("PATCH", `/v1/accounts/S1/activities/${sms.rows[0].id}`, "agencyOwner", { patch: { status: "read" } })).statusCode, 404);
  });
});

describe("running bulk actions across sub-accounts (header indicator)", () => {
  test("own running server jobs + browser trackers, only in sub-accounts the caller can open", async () => {
    await db.pool.query(`INSERT INTO jobs (id, sub_account_id, type, title, status, created_by_uid, created_at) VALUES
      ('job_run_s1', 'S1', 'contacts_delete', 'Delete 5', 'in_progress', 'agencyOwner', now() - interval '1 minute'),
      ('job_done_s1', 'S1', 'contacts_delete', 'Delete 2', 'completed', 'agencyOwner', now()),
      ('job_run_s2', 'S2', 'contacts_delete', 'Elsewhere', 'queued', 'agencyOwner', now()),
      ('job_other', 'S1', 'contacts_delete', 'Not mine', 'queued', 'staff', now())`);
    await upsertRecordDoc(db.pool, "BulkAction", "ba_run", { sub_account_id: "S1", agency_id: "A1", runner: "browser", status: "in_progress", title: "Import", created_by_uid: "agencyOwner" });
    await upsertRecordDoc(db.pool, "BulkAction", "ba_done", { sub_account_id: "S1", agency_id: "A1", runner: "browser", status: "completed", title: "Old import", created_by_uid: "agencyOwner" });
    try {
      const mine = (await ok("GET", "/v1/me/running-bulk-actions")).actions;
      assert.deepEqual(mine.map((a) => a.id).sort(), ["ba_run", "job_run_s1"]);
      assert.ok(mine.every((a) => a.sub_account_id === "S1"));
      assert.equal(mine.find((a) => a.id === "job_run_s1").runner, "server");
      assert.equal(mine.find((a) => a.id === "ba_run").runner, "browser");
      assert.deepEqual((await ok("GET", "/v1/me/running-bulk-actions", undefined, "staff")).actions.map((a) => a.id), ["job_other"]);
      assert.deepEqual((await ok("GET", "/v1/me/running-bulk-actions", undefined, "outsider")).actions, []);
      assert.equal((await app.inject({ method: "GET", url: "/v1/me/running-bulk-actions" })).statusCode, 401);
    } finally {
      await db.pool.query("DELETE FROM jobs WHERE id IN ('job_run_s1', 'job_done_s1', 'job_run_s2', 'job_other')");
      await db.pool.query("DELETE FROM account_records WHERE collection = 'BulkAction' AND id IN ('ba_run', 'ba_done')");
    }
  });
});
