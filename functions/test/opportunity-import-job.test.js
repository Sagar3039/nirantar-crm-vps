/**
 * Opportunity CSV imports on the server (opportunities/importJob.js through bulkJobs.js): the browser sends the planned
 * rows; the job batches them, makes each new contact once (even when rows in other chunks share it), survives a crash
 * mid-batch without duplicates, can be cancelled, checks the permissions firestore.rules applied to the browser's
 * writes, closes uploads a closed tab never finished, and keeps a per-row report.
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
const oppImport = require("../src/opportunities/importJob");
oppImport.setPace(0);

const all = (coll) => [...store.entries()].filter(([k]) => k.startsWith(`${coll}/`)).map(([k, v]) => ({ id: k.slice(coll.length + 1), ...v }));
const action = (id) => store.get(`BulkAction/${id}`);
const chunks = (id) => all("BulkActionChunk").filter((c) => c.bulk_action_id === id);

const PROFILES = {
  owner: { email: "owner@x.com", display_name: "Olivia Owner", status: "active", agency_id: "ag1", role: "agency_owner" },
  staff: { email: "staff@x.com", full_name: "Sam Staff", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"] },
  noCreate: { email: "nc@x.com", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"], permissions: { opportunities: { create: false } } },
  noEdit: { email: "ne@x.com", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"], permissions: { opportunities: { create: true, edit: false } } },
  noImport: { email: "ni@x.com", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"], permissions: { contacts: { import: false } } },
  limited: { email: "l@x.com", full_name: "Lee Limited", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"], restrict_assigned_data: true },
};

function seed() {
  store.clear(); batchLog.length = 0; locked = null;
  store.set("SubAccount/s1", { agency_id: "ag1", name: "One", timezone: "Asia/Kolkata" });
  for (const [uid, p] of Object.entries(PROFILES)) store.set(`Users/${uid}`, p);
  store.set("Pipeline/p1", { sub_account_id: "s1", name: "Sales", stages: [{ id: "st1", name: "New" }, { id: "st2", name: "Won stage" }] });
  store.set("Pipeline/px", { sub_account_id: "s2", name: "Theirs", stages: [{ id: "x1", name: "X" }] });
  store.set("Contact/known", { sub_account_id: "s1", first_name: "Known", email: "known@x.com" });
  store.set("Deal/old", { sub_account_id: "s1", title: "Old deal", pipeline_id: "p1", stage_id: "st1", stage: "New", status: "open", value: 5, tags: ["a"], created_by: "someone", contact_id: null });
}
const req = (uid, data) => ({ auth: { uid, token: { email: PROFILES[uid]?.email } }, data: { accountId: "s1", ...data } });
const call = (uid, data) => jobs.handleBulkJobs(req(uid, data));

const createItem = (line, extra = {}) => ({
  _row: line, title: `Deal ${line}`, kind: "create",
  patch: { title: `Deal ${line}`, value: line, pipeline_id: "p1", stage_id: "st1", stage: "New", status: "open", tags: [], custom_fields: {}, contact_name: `Person ${line}` },
  contact: { key: `new:${line}`, data: { name: `Person ${line}`, email: `p${line}@x.com` } }, merged: [], warnings: [], ...extra,
});

async function upload(items, { uid = "owner", params = {}, decided = {}, partRows = 1000 } = {}) {
  const lines = items.reduce((n, i) => n + 1 + (i.merged?.length || 0), 0);
  const { actionId } = await call(uid, { action: "opp_import_start", fileName: "deals.csv", rows: lines, decided, params: { duplicate_mode: "skip", create_contacts: true, ...params } });
  let part = 0;
  for (let i = 0; i < items.length; i += partRows) await call(uid, { action: "opp_import_rows", actionId, part: part++, rows: items.slice(i, i + partRows) });
  await call(uid, { action: "opp_import_commit", actionId, parts: part });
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

test("start / rows / commit: nothing is written until every part arrived; chunks of 200; shared new contacts made once; the report has every line", async () => {
  seed();
  const items = Array.from({ length: 450 }, (_, i) => createItem(i + 2));
  // Rows 2 and 440 share one new contact (different chunks); row 3 links an existing contact; row 4 has two rows folded in.
  items[438].contact = { key: "new:2", data: { name: "Person 2", email: "p2@x.com" } };
  items[1].contact = { id: "known" };
  items[2].merged = [500, 501];
  items.push({ _row: 600, title: "Old deal", kind: "update", deal_id: "old", patch: { value: 99, tags: ["a", "b"], contact_email: "u@x.com" }, contact: { key: "new:600", data: { name: "Upd Person" } }, merged: [], warnings: ["Owner “Zed” isn't a team member here"] });
  const { actionId } = await call("owner", { action: "opp_import_start", fileName: "deals.csv", rows: 453, decided: { skipped: 3, failed: 2, sample: [{ row: 700, reason: "Pipeline “X” doesn't exist", outcome: "failed" }, { row: 701, reason: "Same contact", outcome: "skipped" }] }, params: { duplicate_mode: "update", create_contacts: true, skip_automation: true, import_batch_id: "imp_t1" } });
  let a = action(actionId);
  assert.strictEqual(a.status, "preparing");
  assert.strictEqual(a.type, "opportunities_import");
  assert.strictEqual(a.module, "opportunities");
  assert.strictEqual(a.total, 458);
  await call("owner", { action: "opp_import_rows", actionId, part: 0, rows: items.slice(0, 300) });
  await assert.rejects(call("owner", { action: "opp_import_commit", actionId, parts: 2 }), /Not every part/);
  await assert.rejects(call("staff", { action: "opp_import_rows", actionId, part: 1, rows: items.slice(300) }), /Only the person who started/);
  await call("owner", { action: "opp_import_rows", actionId, part: 1, rows: items.slice(300) });
  assert.strictEqual(all("Deal").length, 1, "nothing written while the rows arrive");
  await call("owner", { action: "opp_import_commit", actionId, parts: 2 });
  a = action(actionId);
  assert.strictEqual(a.status, "queued");
  assert.strictEqual(a.chunk_count, 3);
  a = await runToEnd(actionId);
  assert.strictEqual(a.status, "completed_with_errors");
  assert.deepStrictEqual(
    { ...a.stats },
    { processed: 458, succeeded: 453, failed: 2, skipped: 3, created: 450, updated: 3, contacts_created: 449, warnings: 1 },
  );
  assert.ok(batchLog.every((n) => n <= 500), `batch too big: ${batchLog}`);
  const made = all("Deal").filter((d) => d.import_batch_id === "imp_t1");
  assert.strictEqual(made.length, 450);
  const d2 = made.find((d) => d.title === "Deal 2");
  const d440 = made.find((d) => d.title === "Deal 440");
  assert.strictEqual(d2.contact_id, d440.contact_id, "one contact for both rows");
  assert.strictEqual(d2.id, oppImport.dealIdFor(actionId, 2));
  assert.deepStrictEqual([d2.created_by, d2.skip_automation, d2.sub_account_id, d2.stage_id, d2.currency, d2.status], ["owner", true, "s1", "st1", "INR", "open"]);
  assert.strictEqual(made.find((d) => d.title === "Deal 3").contact_id, "known");
  const contacts = all("Contact").filter((c) => c.created_bulk_action_id === actionId);
  assert.strictEqual(contacts.length, 449);
  const c = store.get(`Contact/${d2.contact_id}`);
  assert.deepStrictEqual([c.first_name, c.last_name, c.email, c.created_source, c.source, c.skip_automation, c.import_batch_id], ["Person", "2", "p2@x.com", "import", "Opportunity import", true, "imp_t1"]);
  const old = store.get("Deal/old");
  assert.deepStrictEqual([old.value, old.tags, old.contact_email, old.created_by, old.import_batch_id], [99, ["a", "b"], "u@x.com", "someone", undefined]);
  assert.ok(old.contact_id, "an update links the new contact when the deal had none");
  assert.strictEqual(old.updated_by_source, "bulk_action");
  assert.ok(chunks(actionId).every((x) => x.status === "done" && x.rows_json === undefined));

  const report = await call("owner", { action: "opp_import_results", actionId });
  assert.strictEqual(report.results.length, 453);
  assert.deepStrictEqual(report.results.find((r) => r.line === 500), { line: 500, outcome: "updated", reason: "Merged into the opportunity from row 4" });
  assert.strictEqual(report.results.find((r) => r.line === 600).reason, "Owner “Zed” isn't a team member here");
  assert.ok(a.errors.some((e) => e.row === 700) && a.errors.some((e) => e.row === 600 && e.outcome === "warning"));
  assert.match(store.get(`Notification/bulk_${actionId}_done`).link, /\/opportunities\?tab=bulk-actions/);
});

test("permissions: Opportunities create (edit for updates), Contacts import when rows make contacts, locked sub-accounts", async () => {
  seed();
  const start = (uid, params) => call(uid, { action: "opp_import_start", fileName: "f.csv", rows: 1, params });
  await assert.rejects(start("noCreate", { create_contacts: false }), /permission to create opportunities/);
  await assert.rejects(start("noEdit", { duplicate_mode: "update" }), /permission to edit opportunities/);
  assert.ok(await start("noEdit", { duplicate_mode: "skip" }));
  await assert.rejects(start("noImport", { create_contacts: true }), /import contacts/);
  assert.ok(await start("noImport", { create_contacts: false }), "no new contacts: the contacts import box does not matter");
  locked = "Sub-account paused";
  await assert.rejects(start("owner", {}), /paused/);
  locked = null;
  // Rows naming another tenant's pipeline or a deal of another sub-account fail alone.
  store.set("Deal/foreign", { sub_account_id: "s2", title: "Theirs", pipeline_id: "px", status: "open" });
  const id = await upload([
    createItem(2, { patch: { ...createItem(2).patch, pipeline_id: "px" } }),
    { _row: 3, title: "x", kind: "update", deal_id: "foreign", patch: { value: 1 }, contact: null, merged: [], warnings: [] },
    createItem(4, { patch: { ...createItem(4).patch, created_by: "evil", sub_account_id: "s2", skip_automation: "yes", migrated_from: "Opportunity" } }),
  ]);
  const a = await runToEnd(id);
  assert.deepStrictEqual([a.stats.created, a.stats.failed], [1, 2]);
  const d = store.get(`Deal/${oppImport.dealIdFor(id, 4)}`);
  assert.deepStrictEqual([d.created_by, d.sub_account_id, d.skip_automation, d.migrated_from], ["owner", "s1", false, undefined], "server fields are the server's");
  assert.strictEqual(store.get("Deal/foreign").value, undefined);
});

test("only assigned data: what they create is theirs, they update only deals they own or follow", async () => {
  seed();
  store.set("Deal/mine", { sub_account_id: "s1", title: "Mine", pipeline_id: "p1", stage_id: "st1", status: "open", owner_id: "limited" });
  const id = await upload([
    createItem(2, { patch: { ...createItem(2).patch, owner_id: "owner", owner_name: "Olivia" } }),
    { _row: 3, title: "Old", kind: "update", deal_id: "old", patch: { value: 1 }, contact: null, merged: [], warnings: [] },
    { _row: 4, title: "Mine", kind: "update", deal_id: "mine", patch: { value: 7 }, contact: null, merged: [], warnings: [] },
  ], { uid: "limited", params: { duplicate_mode: "update" } });
  const a = await runToEnd(id);
  const d = store.get(`Deal/${oppImport.dealIdFor(id, 2)}`);
  assert.deepStrictEqual([d.owner_id, d.owner_name], ["limited", "Lee Limited"]);
  assert.strictEqual(store.get("Deal/old").value, 5);
  assert.strictEqual(store.get("Deal/mine").value, 7);
  assert.deepStrictEqual([a.stats.created, a.stats.updated, a.stats.failed], [1, 1, 1]);
  assert.ok(a.errors.some((e) => /own or follow/.test(e.reason)));
});

test("a crash mid-batch: the chunk is redone, no contact or opportunity twice, the counts stay right", async () => {
  seed();
  const items = Array.from({ length: 450 }, (_, i) => createItem(i + 2));
  items[420].contact = { key: "new:2", data: { name: "Person 2" } };
  const id = await upload(items);
  const origBatch = fakeDb.batch;
  let commits = 0;
  fakeDb.batch = () => {
    const b = origBatch.call(fakeDb);
    const commit = b.commit;
    b.commit = async () => {
      commits++;
      if (commits === 2) throw Object.assign(new Error("deadline exceeded"), { code: 4 });
      return commit();
    };
    return b;
  };
  try {
    assert.strictEqual((await jobs.processJob(id)).retrying, true);
  } finally {
    fakeDb.batch = origBatch;
  }
  assert.strictEqual(all("Deal").length, 201);
  const a = await runToEnd(id);
  assert.strictEqual(a.status, "completed");
  assert.strictEqual(all("Deal").length, 451);
  assert.strictEqual(all("Contact").filter((c) => c.created_bulk_action_id === id).length, 449);
  assert.deepStrictEqual([a.stats.processed, a.stats.created, a.stats.contacts_created, a.stats.failed], [450, 450, 449, 0]);
});

test("a row the database refuses fails alone (the chunk is saved one row at a time)", async () => {
  seed();
  const id = await upload([createItem(2), createItem(3), createItem(4)]);
  const bad = `Deal/${oppImport.dealIdFor(id, 3)}`;
  const origBatch = fakeDb.batch;
  fakeDb.batch = () => {
    const b = origBatch.call(fakeDb);
    const set = b.set;
    let refused = false;
    b.set = (ref, data, opts) => { if (`Deal/${ref.id}` === bad) refused = true; return set(ref, data, opts); };
    const commit = b.commit;
    b.commit = async () => { if (refused) throw Object.assign(new Error("invalid data"), { code: 3 }); return commit(); };
    return b;
  };
  const origCol = fakeDb.collection;
  fakeDb.collection = (coll) => {
    const c = origCol(coll);
    if (coll !== "Deal") return c;
    return { ...c, doc: (docId) => { const r = c.doc(docId); if (`Deal/${docId}` !== bad) return r; return { ...r, id: docId, set: async () => { throw Object.assign(new Error("invalid data"), { code: 3 }); } }; } };
  };
  try {
    const a = await runToEnd(id);
    assert.deepStrictEqual([a.stats.created, a.stats.failed], [2, 1]);
    const report = await call("owner", { action: "opp_import_results", actionId: id });
    assert.deepStrictEqual(report.results.find((r) => r.line === 3), { line: 3, outcome: "failed", reason: "A value in this row can't be saved" });
  } finally {
    fakeDb.batch = origBatch;
    fakeDb.collection = origCol;
  }
});

test("cancel: while the rows are sent nothing is imported; mid-run the rest is dropped; an abandoned upload is failed after 30 minutes", async () => {
  seed();
  const items = Array.from({ length: 450 }, (_, i) => createItem(i + 2));
  const { actionId } = await call("owner", { action: "opp_import_start", fileName: "a.csv", rows: 450, params: { create_contacts: true } });
  await call("owner", { action: "opp_import_rows", actionId, part: 0, rows: items.slice(0, 200) });
  await jobs.cancelJob(actionId);
  assert.strictEqual(action(actionId).status, "cancelled");
  assert.strictEqual(all("Deal").length, 1);
  assert.ok(chunks(actionId).every((c) => c.rows_json === undefined));
  await assert.rejects(call("owner", { action: "opp_import_rows", actionId, part: 1, rows: items.slice(200) }), /cancelled/);

  const id2 = await upload(items);
  await jobs.processJob(id2, { budgetMs: 0 });
  await jobs.cancelJob(id2);
  const a = action(id2);
  assert.strictEqual(a.status, "cancelled");
  assert.strictEqual(a.stats.created, 200);
  assert.ok(chunks(id2).filter((c) => c.status === "cancelled").every((c) => c.rows_json === undefined));

  const { actionId: id3 } = await call("owner", { action: "opp_import_start", fileName: "b.csv", rows: 450, params: {} });
  await call("owner", { action: "opp_import_rows", actionId: id3, part: 0, rows: items.slice(0, 100) });
  await jobs.schedulerTick({ records: [], now: Date.now() + 31 * 60 * 1000 });
  const a3 = action(id3);
  assert.strictEqual(a3.status, "failed");
  assert.match(a3.last_error, /Nothing was imported/);
  assert.ok(chunks(id3).every((c) => c.status === "cancelled" && c.rows_json === undefined));
});

test("cleanItem keeps only the fields a row may set", () => {
  const item = oppImport.cleanItem({
    _row: "7", kind: "create", title: "T", patch: { title: "T", value: 3, sub_account_id: "s2", created_by: "x", import_batch_id: "y", custom_fields: { a: 1, "b/c": 2, d: { deep: 1 } }, tags: ["x", { no: 1 }] },
    contact: { key: "new:1", data: { name: "N", email: "e@x.com", evil: 1 } }, merged: ["8", "x"], warnings: ["w"],
  });
  assert.deepStrictEqual(item.patch, { title: "T", value: 3, custom_fields: { a: 1, d: null }, tags: ["x"] });
  assert.deepStrictEqual(item.contact, { key: "new:1", data: { name: "N", email: "e@x.com", phone: "", company: "" } });
  assert.deepStrictEqual(item.merged, [8]);
  assert.strictEqual(oppImport.cleanItem({ _row: 1, kind: "delete" }), null);
  assert.strictEqual(oppImport.cleanItem({ _row: 1, kind: "update", deal_id: "a/b" }), null);
});
