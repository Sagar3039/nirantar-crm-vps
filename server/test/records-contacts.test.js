/**
 * Contact-area routes for VPS sub-accounts (src/records/contactExtras.js + the ContactFile / BulkAction record
 * collections) on a real PostgreSQL: the contact page Payments tab, the activity feed, contact lookup by email /
 * phone, the contact timeline limit, contact files and browser-run bulk action records.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";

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

describe("contact extras", () => {
  let c1;
  let c2;
  before(async () => {
    c1 = (await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Ann", email: "Ann@Example.test", phone: "+919800011111" }, "agencyOwner", 201)).contact;
    c2 = (await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Bob", phone: "+15550002222" }, "agencyOwner", 201)).contact;
  });

  test("Payments tab: the contact's invoices (by id or e-mail) and their payments; admins only", async () => {
    const q = (sql, p) => db.pool.query(sql, p);
    await q("INSERT INTO pay_invoices (id, sub_account_id, status, number, contact_id, total_cents, doc) VALUES ('inv1', 'S1', 'paid', 'INV-1', $1, 5000, $2)", [c1.id, { title: "Setup", currency: "inr", paid_at: "2026-11-01T00:00:00Z" }]);
    await q("INSERT INTO pay_invoices (id, sub_account_id, status, total_cents, doc) VALUES ('inv2', 'S1', 'draft', 100, $1)", [{ customer_email: "ann@example.test", public_token: "tok" }]);
    await q("INSERT INTO pay_invoices (id, sub_account_id, status, total_cents, contact_id, doc) VALUES ('inv3', 'S1', 'sent', 100, $1, '{}')", [c2.id]);
    await q("INSERT INTO pay_transactions (id, sub_account_id, status, amount_cents, doc) VALUES ('tx1', 'S1', 'succeeded', 5000, $1)", [{ source: "invoice", source_id: "inv1", currency: "inr" }]);
    await q("INSERT INTO pay_transactions (id, sub_account_id, status, amount_cents, contact_id, doc) VALUES ('tx2', 'S1', 'succeeded', 10, $1, '{}')", [c2.id]);
    const r = await ok("GET", `/v1/accounts/S1/contacts/${c1.id}/payments`);
    assert.deepEqual(r.invoices.map((i) => i.id).sort(), ["inv1", "inv2"]);
    const inv1 = r.invoices.find((i) => i.id === "inv1");
    assert.equal(inv1.currency, "INR");
    assert.equal(inv1.total_cents, 5000);
    assert.equal(r.invoices.find((i) => i.id === "inv2").public_token, null); // a draft never exposes its link
    assert.deepEqual(r.transactions.map((t) => t.id), ["tx1"]);
    assert.equal((await call("GET", `/v1/accounts/S1/contacts/${c1.id}/payments`, "staff")).statusCode, 403);
    assert.equal((await call("GET", `/v1/accounts/S2/contacts/${c1.id}/payments`, "otherOwner")).statusCode, 404);
  });

  test("activity feed: newest first, any type, type filter, tenant scoped", async () => {
    await ok("POST", "/v1/accounts/S1/activities", { activity: { type: "task", title: "Call", contact_id: c1.id } }, "agencyOwner", 201);
    await db.pool.query("INSERT INTO activities (id, sub_account_id, contact_id, type, direction, status, body, data, created_at) VALUES ('feedSms0000000000001', 'S1', $1, 'sms', 'inbound', 'received', 'hi', '{}', now() + interval '1 second')", [c1.id]);
    const all = (await ok("GET", "/v1/accounts/S1/activity-feed?limit=10")).activities;
    assert.equal(all[0].id, "feedSms0000000000001");
    assert.ok(all.some((a) => a.type === "task"));
    const sms = (await ok("GET", "/v1/accounts/S1/activity-feed?types=sms")).activities;
    assert.ok(sms.length >= 1 && sms.every((a) => a.type === "sms"));
    assert.equal((await ok("GET", "/v1/accounts/S2/activity-feed", undefined, "otherOwner")).activities.length, 0);
    assert.equal((await call("GET", "/v1/accounts/S1/activity-feed", "outsider")).statusCode, 403);
  });

  test("contact timeline honours ?limit=", async () => {
    const r = (await ok("GET", `/v1/accounts/S1/contacts/${c1.id}/activities?limit=1`)).activities;
    assert.equal(r.length, 1);
  });

  test("lookup by keys: e-mail any case, phone by its last 10 digits", async () => {
    const r = (await ok("POST", "/v1/accounts/S1/contacts/by-keys", { emails: ["ANN@example.test"], phones: ["(555) 000-2222"] })).contacts;
    assert.deepEqual(r.map((c) => c.id).sort(), [c1.id, c2.id].sort());
    assert.deepEqual((await ok("POST", "/v1/accounts/S1/contacts/by-keys", { emails: [], phones: [] })).contacts, []);
    assert.equal((await ok("POST", "/v1/accounts/S2/contacts/by-keys", { emails: ["ann@example.test"] }, "otherOwner")).contacts.length, 0);
  });

  test("contact files and browser-run bulk action records", async () => {
    assert.equal((await call("POST", "/v1/accounts/S1/records/ContactFile", "agencyOwner", { record: { title: "No contact" } })).statusCode, 400);
    const f = (await ok("POST", "/v1/accounts/S1/records/ContactFile", { record: { title: "Quote", url: "https://x.test/q.pdf", contact_id: c1.id } }, "agencyOwner", 201)).record;
    const list = (await ok("GET", `/v1/accounts/S1/records/ContactFile?where=${encodeURIComponent(JSON.stringify({ contact_id: c1.id }))}`)).records;
    assert.deepEqual(list.map((x) => x.id), [f.id]);
    assert.equal((await call("POST", "/v1/accounts/S1/records/BulkAction", "agencyOwner", { record: { runner: "server", status: "running" } })).statusCode, 400);
    const a = (await ok("POST", "/v1/accounts/S1/records/BulkAction", { record: { runner: "browser", status: "in_progress", type: "contacts_import", total: 3 } }, "agencyOwner", 201)).record;
    const done = (await ok("PATCH", `/v1/accounts/S1/records/BulkAction/${a.id}`, { patch: { status: "completed", stats: { processed: 3 } } })).record;
    assert.equal(done.status, "completed");
  });
});
