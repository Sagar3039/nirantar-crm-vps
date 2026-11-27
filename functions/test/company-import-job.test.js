/**
 * Company CSV imports on the server (contacts/companyImport.js through bulkJobs.js): same decisions as the browser's
 * batchImportCompanies (skip / update empty fields / create every row, names compared in any case, repeats in the file),
 * batches, a crash mid-batch, cancel and the Contacts permissions firestore.rules applied to Company writes.
 */
const test = require("node:test");
const assert = require("node:assert");
const { store, fakeDb, stub, stubFirestoreSdk, batchLog } = require("./helpers/fakeFirestore");

stubFirestoreSdk();
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });
const hooks = require("../src/billing/hooks.js");
let locked = null;
hooks.checkNotLocked = async () => { if (locked) throw Object.assign(new Error(locked), { code: "permission-denied" }); };
hooks.checkCanSend = async () => {};
stub("../src/lib/rateLimit.js", { enforceRateLimit: async () => {} });

const jobs = require("../src/bulkJobs");
const companyImport = require("../src/contacts/companyImport");
companyImport.setPace(0);

const all = (coll) => [...store.entries()].filter(([k]) => k.startsWith(`${coll}/`)).map(([k, v]) => ({ id: k.slice(coll.length + 1), ...v }));
const action = (id) => store.get(`BulkAction/${id}`);
const companies = () => all("Company").filter((c) => c.sub_account_id === "s1");

const PROFILES = {
  owner: { email: "owner@x.com", display_name: "Olivia Owner", status: "active", agency_id: "ag1", role: "agency_owner" },
  noEdit: { email: "ne@x.com", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"], permissions: { contacts: { create: true, edit: false } } },
  noCreate: { email: "nc@x.com", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"], permissions: { contacts: { create: false } } },
  viewer: { email: "v@x.com", status: "active", agency_id: "ag1", role: "viewer", assigned_subaccounts: ["s1"] },
};
function seed() {
  store.clear(); batchLog.length = 0; locked = null;
  store.set("SubAccount/s1", { agency_id: "ag1", name: "One" });
  for (const [uid, p] of Object.entries(PROFILES)) store.set(`Users/${uid}`, p);
  store.set("Company/acme", { sub_account_id: "s1", name: "Acme Corp", website: "", phone: "111", industry: "" });
  store.set("Company/other", { sub_account_id: "s2", name: "Globex" });
}
const req = (uid, data) => ({ auth: { uid, token: { email: PROFILES[uid]?.email } }, data: { accountId: "s1", ...data } });
const call = (uid, data) => jobs.handleBulkJobs(req(uid, data));
const row = (i, extra = {}) => ({ _row: i + 2, name: `Co ${i}`, company: `Co ${i}`, business_name: `Co ${i}`, website: `co${i}.com`, phone: "", email: "", ...extra });

async function upload(rows, { uid = "owner", strategy = "skip", decided = {} } = {}) {
  const { actionId } = await call(uid, { action: "company_import_start", fileName: "companies.csv", rows: rows.length, decided, params: { duplicate_strategy: strategy } });
  let part = 0;
  for (let i = 0; i < rows.length; i += 1000) await call(uid, { action: "company_import_rows", actionId, part: part++, rows: rows.slice(i, i + 1000) });
  await call(uid, { action: "company_import_commit", actionId, parts: part });
  return actionId;
}
async function runToEnd(actionId) {
  for (let i = 0; i < 100; i++) {
    const a = action(actionId);
    if (!["queued", "in_progress", "scheduled"].includes(a.status)) return a;
    store.set(`BulkAction/${actionId}`, { ...a, next_run_at: null, lease_until: null });
    await jobs.processJob(actionId);
  }
  throw new Error("job never finished");
}

test("skip: existing names (any case) and repeats in the file are skipped; 450 rows in chunks of 200", async () => {
  seed();
  const rows = Array.from({ length: 450 }, (_, i) => row(i));
  rows.push(row(900, { name: "ACME corp" }), row(901, { name: "Co 5" }));
  const id = await upload(rows, { decided: { skipped: 1, sample: [{ row: 999, reason: "A company with this name already exists", outcome: "skipped" }] } });
  let a = action(id);
  assert.strictEqual(a.type, "companies_import");
  assert.strictEqual(a.module, "contacts");
  assert.strictEqual(a.total, 453);
  a = await runToEnd(id);
  assert.strictEqual(a.status, "completed");
  assert.deepStrictEqual({ ...a.stats }, { processed: 453, succeeded: 450, failed: 0, skipped: 3, created: 450, updated: 0, duplicates: 2 });
  assert.strictEqual(companies().length, 451);
  const c = companies().find((x) => x.name === "Co 7");
  assert.deepStrictEqual([c.website, c.created_bulk_action_id, c.updated_by_source], ["co7.com", id, "bulk_action"]);
  assert.ok(batchLog.every((n) => n <= 500));
  assert.strictEqual(store.get(`AuditLog/${id}_finished`).action, "bulk_action.completed");
});

test("update fills only empty fields (a company repeated in the file is written once); create_all adds every row", async () => {
  seed();
  let id = await upload([row(0, { name: "acme corp", website: "acme.com", phone: "999", industry: "Tools" }), row(1), row(2, { name: "Co 1", email: "c1@x.com" })], { strategy: "update" });
  let a = await runToEnd(id);
  const acme = store.get("Company/acme");
  assert.deepStrictEqual([acme.website, acme.phone, acme.industry], ["acme.com", "111", "Tools"]);
  const co1 = companies().filter((x) => x.name === "Co 1");
  assert.strictEqual(co1.length, 1);
  assert.strictEqual(co1[0].email, "c1@x.com", "the repeat filled the company the first row made");
  assert.deepStrictEqual([a.stats.created, a.stats.updated], [1, 2]);

  seed();
  id = await upload([row(0, { name: "Acme Corp" }), row(1), row(2, { name: "Co 1" })], { strategy: "create_all" });
  a = await runToEnd(id);
  assert.strictEqual(a.stats.created, 3);
  assert.strictEqual(companies().filter((x) => /acme/i.test(x.name)).length, 2);
});

test("permissions: Contacts create (edit for update), viewers, locked sub-accounts; only the starter sends rows", async () => {
  seed();
  const start = (uid, strategy = "skip") => call(uid, { action: "company_import_start", fileName: "c.csv", rows: 1, params: { duplicate_strategy: strategy } });
  await assert.rejects(start("viewer"), /read-only/);
  await assert.rejects(start("noCreate"), /permission to create contacts/);
  await assert.rejects(start("noEdit", "update"), /permission to edit contacts/);
  const ok = await start("noEdit", "skip");
  await assert.rejects(call("owner", { action: "company_import_rows", actionId: ok.actionId, part: 0, rows: [row(1)] }), /Only the person who started/);
  locked = "Sub-account paused";
  await assert.rejects(start("owner"), /paused/);
  locked = null;
  await assert.rejects(call("owner", { action: "company_import_start", fileName: "c.csv", rows: 0, params: {} }), /No valid records/);
});

test("a crash mid-batch is redone without duplicates; cancel stops between chunks", async () => {
  seed();
  const rows = Array.from({ length: 450 }, (_, i) => row(i));
  const id = await upload(rows);
  const origBatch = fakeDb.batch;
  let commits = 0;
  fakeDb.batch = () => {
    const b = origBatch.call(fakeDb);
    const commit = b.commit;
    b.commit = async () => {
      commits++;
      if (commits === 2) throw Object.assign(new Error("unavailable"), { code: 14 });
      return commit();
    };
    return b;
  };
  try {
    assert.strictEqual((await jobs.processJob(id)).retrying, true);
  } finally {
    fakeDb.batch = origBatch;
  }
  assert.strictEqual(companies().length, 201);
  const a = await runToEnd(id);
  assert.strictEqual(companies().length, 451);
  assert.deepStrictEqual([a.stats.created, a.stats.duplicates, a.stats.processed], [450, 0, 450]);

  seed();
  const id2 = await upload(rows);
  await jobs.processJob(id2, { budgetMs: 0 });
  await jobs.cancelJob(id2);
  assert.strictEqual(action(id2).status, "cancelled");
  assert.strictEqual(companies().length, 201);
});

test("cleanRow keeps company fields only", () => {
  assert.deepStrictEqual(companyImport.cleanRow({ _row: 3, name: " A ", sub_account_id: "s2", id: "x", custom_fields: { size: "10", "a/b": 1, deep: {} } }), { _row: 3, name: "A", custom_fields: { size: "10" } });
  assert.strictEqual(companyImport.cleanRow({ _row: 4, industry: "x" }), null);
});
