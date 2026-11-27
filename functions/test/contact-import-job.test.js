/**
 * Contact imports on the server (contacts/importJob.js through bulkJobs.js): the browser only sends rows; the job
 * batches them, dedupes like the browser import did, survives a crash mid-batch without adding anyone twice, can be
 * cancelled, respects permissions / locks / size limits, closes uploads a closed tab never finished, and puts an
 * entry in the bell of the person who started it.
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
const enrolled = [];
stub("../src/automation/runner.js", {
  manualEnroll: async (automation, contact) => { enrolled.push(contact.id); return "queued"; },
  bumpStats: async () => {},
});

const jobs = require("../src/bulkJobs");
const importJob = require("../src/contacts/importJob");
const M = require("../src/contacts/importModel");
importJob.setPace(0);

const all = (coll) => [...store.entries()].filter(([k]) => k.startsWith(`${coll}/`)).map(([k, v]) => ({ id: k.slice(coll.length + 1), ...v }));
const action = (id) => store.get(`BulkAction/${id}`);
const contactsOf = (acc = "s1") => all("Contact").filter((c) => c.sub_account_id === acc);
const chunks = (id) => all("BulkActionChunk").filter((c) => c.bulk_action_id === id);

const PROFILES = {
  owner: { email: "owner@x.com", display_name: "Olivia Owner", status: "active", agency_id: "ag1", role: "agency_owner" },
  staff: { email: "staff@x.com", full_name: "Sam Staff", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"] },
  noImport: { email: "ni@x.com", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"], permissions: { contacts: { import: false } } },
  viewer: { email: "v@x.com", status: "active", agency_id: "ag1", role: "viewer", assigned_subaccounts: ["s1"] },
};

function seed(existing = []) {
  store.clear(); batchLog.length = 0; enrolled.length = 0; locked = null;
  store.set("SubAccount/s1", { agency_id: "ag1", name: "One" });
  store.set("SubAccount/s2", { agency_id: "ag1", name: "Two" });
  for (const [uid, p] of Object.entries(PROFILES)) store.set(`Users/${uid}`, p);
  for (const c of existing) store.set(`Contact/${c.id}`, { sub_account_id: "s1", tags: [], ...c, id: undefined });
}
const req = (uid, data) => ({ auth: { uid, token: { email: PROFILES[uid]?.email } }, data: { accountId: "s1", ...data } });
const call = (uid, data) => jobs.handleBulkJobs(req(uid, data));
const rowsOf = (list) => list.map((r, i) => ({ status: "lead", tags: [], sub_account_id: "s1", ...r, _row: i + 2 }));

/** What the browser does: start, send the rows in parts, commit. */
async function upload(rows, { uid = "owner", fileName = "leads.csv", params = {}, invalid = [], partRows = 1000 } = {}) {
  const { actionId } = await call(uid, { action: "import_start", fileName, rows: rows.length, invalid, invalidCount: invalid.length, params: { mode: "create", ...params } });
  let part = 0;
  for (let i = 0; i < rows.length; i += partRows) await call(uid, { action: "import_rows", actionId, part: part++, rows: rows.slice(i, i + partRows) });
  await call(uid, { action: "import_commit", actionId, parts: part, rows: rows.length });
  return actionId;
}

/** The scheduler: runs the job until it is final (each run may stop early; the next carries on). */
async function runToEnd(actionId, { budgetMs } = {}) {
  for (let i = 0; i < 100; i++) {
    const a = action(actionId);
    if (!["queued", "in_progress", "scheduled"].includes(a.status)) return a;
    store.set(`BulkAction/${actionId}`, { ...a, next_run_at: null, lease_until: null });
    await jobs.processJob(actionId, budgetMs !== undefined ? { budgetMs } : {});
  }
  throw new Error("job never finished");
}

test("start / rows / commit: nothing is imported until every part arrived; then batches of 200 build the contacts", async () => {
  seed();
  const rows = rowsOf(Array.from({ length: 450 }, (_, i) => ({ first_name: `N${i}`, email: `n${i}@x.com` })));
  const { actionId } = await call("owner", { action: "import_start", fileName: "leads.csv", rows: 450, params: { mode: "create" } });
  let a = action(actionId);
  assert.strictEqual(a.status, "preparing");
  assert.strictEqual(a.runner, "server");
  assert.strictEqual(a.type, "contacts_import");
  assert.strictEqual(a.created_by_uid, "owner");
  await call("owner", { action: "import_rows", actionId, part: 0, rows: rows.slice(0, 300) });
  await assert.rejects(call("owner", { action: "import_commit", actionId, parts: 2, rows: 450 }), /Not every part/);
  await call("owner", { action: "import_rows", actionId, part: 1, rows: rows.slice(300) });
  assert.strictEqual(contactsOf().length, 0, "rows are stored, not imported, while they arrive");
  assert.ok(chunks(actionId).every((c) => c.status === "uploading" && typeof c.rows_json === "string"), "rows are a string: never indexed");
  await call("owner", { action: "import_commit", actionId, parts: 2, rows: 450 });
  a = action(actionId);
  assert.strictEqual(a.status, "queued");
  assert.strictEqual(a.total, 450);
  assert.strictEqual(a.chunk_count, 3, "300 rows -> 200 + 100, 150 rows -> 150");
  batchLog.length = 0;
  a = await runToEnd(actionId);
  assert.strictEqual(a.status, "completed");
  assert.strictEqual(contactsOf().length, 450);
  assert.deepStrictEqual({ ...a.stats }, { processed: 450, succeeded: 450, failed: 0, skipped: 0, created: 450, updated: 0, duplicates: 0, no_match: 0 });
  assert.ok(batchLog.every((n) => n <= 500), `batch too big: ${batchLog}`);
  assert.ok(chunks(actionId).every((c) => c.status === "done" && c.rows_json === undefined), "the rows are dropped once saved");
  const c = contactsOf().find((x) => x.email === "n7@x.com");
  assert.strictEqual(c.created_source, "import");
  assert.strictEqual(c.import_file, "leads.csv");
  assert.strictEqual(c.created_bulk_action_id, actionId);
  assert.ok(!Object.keys(c).some((k) => k.startsWith("_")), "no bookkeeping on a contact");
  assert.strictEqual(store.get(`AuditLog/${actionId}_finished`).action, "bulk_action.completed");
  const bell = store.get(`Notification/bulk_${actionId}_done`);
  assert.strictEqual(bell.user_id, "owner");
  assert.strictEqual(bell.type, "bulk_action");
  assert.match(bell.title, /Import leads\.csv finished/);
  assert.match(bell.body, /450 created/);
  assert.strictEqual(bell.link, `/account/s1/contacts?tab=bulk-actions&bulkAction=${actionId}`);
  assert.strictEqual(store.get(`Activity/import_${actionId}`).records, 450);
});

test("dedupe: same rules as the browser import (email in any case, phone on its last 10 digits, Contact ID, rows of the same file)", async () => {
  seed([
    { id: "e1", first_name: "Old", email: "Asha@X.com", phone: "+91 98765 43210" },
    { id: "e2", first_name: "Byid", email: "byid@x.com" },
  ]);
  const rows = rowsOf([
    { first_name: "A", email: "asha@x.com" }, // existing by email (stored with capitals: learned from the sample)
    { first_name: "B", phone: "9876543210" }, // existing by phone, other format
    { first_name: "C", email: "new@x.com" },
    ...Array.from({ length: 250 }, (_, i) => ({ first_name: `F${i}`, email: `f${i}@x.com` })),
    { first_name: "Again", email: "NEW@x.com" }, // a later chunk: duplicate of row 4 of the same file
    { first_name: "Id", email: "other@x.com", _contact_id: "e2" },
  ]);
  const created = await runToEnd(await upload(rows));
  assert.strictEqual(created.stats.created, 251);
  assert.strictEqual(created.stats.duplicates, 4);
  assert.strictEqual(contactsOf().filter((c) => c.email?.toLowerCase() === "new@x.com").length, 1, "the same file never adds a person twice");
  assert.ok(created.errors.filter((e) => e.outcome === "skipped").length === 4);
  // create_update: the matches are updated instead, one field at a time, tags added never removed
  const upd = await runToEnd(await upload(rowsOf([{ first_name: "Asha", email: "ASHA@x.com", city: "Pune", tags: ["vip"] }]), { params: { mode: "create_update" }, fileName: "u.csv" }));
  assert.strictEqual(upd.stats.updated, 1);
  assert.strictEqual(store.get("Contact/e1").city, "Pune");
  assert.deepStrictEqual(store.get("Contact/e1").tags, ["vip"]);
  // "update" mode: no match -> skipped, nothing created
  const only = await runToEnd(await upload(rowsOf([{ first_name: "Nobody", email: "nobody@x.com" }]), { params: { mode: "update" }, fileName: "x.csv" }));
  assert.strictEqual(only.stats.no_match, 1);
  assert.strictEqual(contactsOf().some((c) => c.email === "nobody@x.com"), false);
  // the same file again: nothing is added twice (also a row with only a name, by its row id)
  seed();
  const named = rowsOf([{ first_name: "Only a name", _import_id: "imp00000000000000001" }, { first_name: "M", email: "m@x.com" }]);
  await runToEnd(await upload(named));
  const again = await runToEnd(await upload(named));
  assert.strictEqual(again.stats.created, 0);
  assert.strictEqual(again.stats.duplicates, 2);
  assert.strictEqual(contactsOf().length, 2);
});

test("a large sub-account is never read whole: only a sample and the rows' own matches", async () => {
  seed();
  for (let i = 0; i < 2100; i++) store.set(`Contact/big${i}`, { sub_account_id: "s1", email: `b${i}@x.com`, phone: `+9198${String(i).padStart(8, "0")}` });
  const origCollection = fakeDb.collection;
  let largest = 0;
  fakeDb.collection = (name) => {
    const c = origCollection(name);
    if (name !== "Contact") return c;
    const wrap = (q) => ({ ...q, where: (...a) => wrap(q.where(...a)), limit: (n) => wrap(q.limit(n)), count: q.count, async get() { const s = await q.get(); largest = Math.max(largest, s.size); return s; } });
    return { ...c, where: (...a) => wrap(c.where(...a)) };
  };
  try {
    const a = await runToEnd(await upload(rowsOf([{ first_name: "x", email: "b5@x.com" }, { first_name: "y", email: "fresh@x.com" }])));
    assert.strictEqual(a.stats.created, 1);
    assert.strictEqual(a.stats.duplicates, 1);
    assert.ok(largest <= 300, `read ${largest} contacts at once`);
  } finally {
    fakeDb.collection = origCollection;
  }
});

test("a crash mid-batch: the chunk is done again, nobody is added twice, the counts stay right", async () => {
  seed();
  const rows = rowsOf(Array.from({ length: 450 }, (_, i) => ({ first_name: `N${i}`, email: `n${i}@x.com` })));
  const actionId = await upload(rows);
  // The second chunk's write batch fails with a lost connection: nothing of it is saved, the job retries.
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
    const first = await jobs.processJob(actionId);
    assert.strictEqual(first.retrying, true);
  } finally {
    fakeDb.batch = origBatch;
  }
  assert.strictEqual(contactsOf().length, 200);
  const a = await runToEnd(actionId);
  assert.strictEqual(a.status, "completed");
  assert.strictEqual(contactsOf().length, 450);
  assert.strictEqual(a.stats.created, 450);
  assert.strictEqual(a.stats.processed, 450);
  assert.strictEqual(a.stats.duplicates, 0);
});

test("a row the database refuses fails alone; a crash while saving one at a time is redone with the same ids", async () => {
  seed();
  const rows = rowsOf([{ first_name: "Ok1", email: "ok1@x.com" }, { first_name: "Bad", email: "bad@x.com" }, { first_name: "Ok2", email: "ok2@x.com" }, { first_name: "Ok3", email: "ok3@x.com" }]);
  const actionId = await upload(rows);
  const origBatch = fakeDb.batch;
  const origCollection = fakeDb.collection;
  let crashOnce = true;
  fakeDb.batch = () => {
    const b = origBatch.call(fakeDb);
    let contactWrites = 0;
    const set = b.set;
    b.set = (ref, d, o) => { contactWrites++; return set(ref, d, o); };
    const commit = b.commit;
    b.commit = async () => { if (contactWrites) throw Object.assign(new Error("Property name invalid"), { code: 3 }); return commit(); };
    return b;
  };
  fakeDb.collection = (name) => {
    const c = origCollection(name);
    if (name !== "Contact") return c;
    return { ...c, doc: (id) => {
      const r = c.doc(id);
      return { ...r, async set(d, o) {
        if (d.email === "bad@x.com") throw Object.assign(new Error("Property name invalid"), { code: 3 });
        if (d.email === "ok3@x.com" && crashOnce) { crashOnce = false; throw Object.assign(new Error("unavailable"), { code: 14 }); }
        return r.set(d, o);
      } };
    } };
  };
  try {
    const first = await jobs.processJob(actionId);
    assert.strictEqual(first.retrying, true, "the lost connection is retried");
    const a = await runToEnd(actionId);
    assert.strictEqual(a.status, "completed_with_errors");
    assert.strictEqual(a.stats.created, 3, "the contacts saved before the crash are not counted as duplicates of themselves");
    assert.strictEqual(a.stats.failed, 1);
    assert.strictEqual(a.stats.duplicates, 0);
    const bad = a.errors.find((e) => e.outcome === "failed");
    assert.strictEqual(bad.row, 3);
    assert.match(bad.reason, /can't be saved/);
  } finally {
    fakeDb.batch = origBatch;
    fakeDb.collection = origCollection;
  }
  assert.strictEqual(contactsOf().length, 3);
});

test("cancel: while the rows are sent nothing is imported; while it runs it stops after the current chunk", async () => {
  seed();
  const { actionId } = await call("owner", { action: "import_start", fileName: "c.csv", rows: 10, params: {} });
  await call("owner", { action: "import_rows", actionId, part: 0, rows: rowsOf(Array.from({ length: 10 }, (_, i) => ({ first_name: `C${i}`, email: `c${i}@x.com` }))) });
  await jobs.cancelJob(actionId);
  assert.strictEqual(action(actionId).status, "cancelled");
  assert.ok(chunks(actionId).every((c) => c.status === "cancelled" && c.rows_json === undefined), "the rows are dropped");
  await assert.rejects(call("owner", { action: "import_rows", actionId, part: 1, rows: rowsOf([{ first_name: "late" }]) }), /cancelled/);
  assert.strictEqual(contactsOf().length, 0);

  const running = await upload(rowsOf(Array.from({ length: 600 }, (_, i) => ({ first_name: `R${i}`, email: `r${i}@x.com` }))));
  await jobs.processJob(running, { budgetMs: 0 }); // one chunk, then out of time
  await jobs.cancelJob(running);
  const a = await runToEnd(running);
  assert.strictEqual(a.status, "cancelled");
  assert.strictEqual(contactsOf().length, 200);
  assert.strictEqual(a.stats.created, 200);
  assert.ok(chunks(running).filter((c) => c.status === "cancelled").every((c) => c.rows_json === undefined));
  assert.match(store.get(`Notification/bulk_${running}_done`).title, /was cancelled/);
});

test("permissions, locks and limits: the same the browser import met", async () => {
  seed();
  const start = (uid, extra = {}) => call(uid, { action: "import_start", fileName: "p.csv", rows: 1, params: { mode: "create" }, ...extra });
  await assert.rejects(start("viewer"), /read-only|permission/i);
  await assert.rejects(start("noImport"), /import contacts/);
  assert.ok((await start("staff")).actionId, "staff may import by default");
  await assert.rejects(call("owner", { action: "import_start", fileName: "p.csv", rows: importJob.MAX_IMPORT_ROWS + 1, params: {} }), /at most/);
  locked = "This account is paused";
  await assert.rejects(start("owner"), /paused/);
  locked = null;
  const { actionId } = await start("staff");
  await assert.rejects(call("owner", { action: "import_rows", actionId, part: 0, rows: rowsOf([{ first_name: "x" }]) }), /Only the person who started/);
  await assert.rejects(call("staff", { action: "import_rows", actionId, part: 0, rows: Array.from({ length: 1001 }, () => ({ first_name: "x" })) }), /1 to 1000/);
  // locked while it runs: the job stops with the reason, the bell says so
  const later = await upload(rowsOf([{ first_name: "L", email: "l@x.com" }]));
  locked = "Billing locked";
  const a = await runToEnd(later);
  assert.strictEqual(a.status, "failed");
  assert.match(a.last_error, /locked or paused/);
  assert.strictEqual(contactsOf().length, 0);
});

test("an upload a closed tab never finished is closed: nothing imported, what to do", async () => {
  seed();
  const { actionId } = await call("owner", { action: "import_start", fileName: "gone.csv", rows: 2000, params: {} });
  await call("owner", { action: "import_rows", actionId, part: 0, rows: rowsOf(Array.from({ length: 1000 }, (_, i) => ({ first_name: `G${i}` }))) });
  assert.strictEqual(await importJob.closeStaleUploads({ now: Date.now() + 5 * 60 * 1000 }), 0, "a recent upload is left alone");
  assert.strictEqual(await importJob.closeStaleUploads({ now: Date.now() + importJob.STALE_UPLOAD_MS + 1000 }), 1);
  const a = action(actionId);
  assert.strictEqual(a.status, "failed");
  assert.match(a.last_error, /1,000 of 2,000 rows sent\). Nothing was imported\. Import the file again\./);
  assert.ok(chunks(actionId).every((c) => c.rows_json === undefined));
  assert.strictEqual(contactsOf().length, 0);
});

test("invalid rows, values left out, smart list, tags and workflow: as the browser import reported them", async () => {
  seed();
  store.set("Automation/wf1", { sub_account_id: "s1", status: "active", name: "Welcome", steps: [{ id: "st1", type: "wait", config: { amount: 1, unit: "minutes" } }] });
  const rows = rowsOf([
    { first_name: "W", email: "w@x.com", tags: ["Expo"], import_lists: ["import_expo"], _warnings: ["Anniversary: \"soon\" is not a date - left out"] },
    { first_name: "V", email: "v@x.com", tags: ["Expo"], import_lists: ["import_expo"] },
  ]);
  const actionId = await upload(rows, { params: { mode: "create", workflow_id: "wf1", smart_list: "Expo", tags: ["Expo"] }, invalid: [{ row: 9, label: "Broken", reason: "Invalid email" }] });
  const a = await runToEnd(actionId);
  assert.strictEqual(a.status, "completed_with_errors");
  assert.strictEqual(a.total, 3);
  assert.strictEqual(a.stats.failed, 1, "the invalid row counts as failed");
  assert.strictEqual(a.stats.created, 2);
  assert.strictEqual(a.stats.warnings, 1);
  assert.strictEqual(a.stats.enrolled, 2, JSON.stringify(a.errors));
  assert.strictEqual(enrolled.length, 2);
  assert.ok(a.errors.some((e) => e.row === 9 && e.outcome === "failed"));
  assert.ok(a.errors.some((e) => e.row === 2 && e.outcome === "warning" && /Anniversary/.test(e.reason)));
  const list = store.get(`SmartList/import_${actionId}`);
  assert.strictEqual(list.import_list, "import_expo");
  assert.ok(contactsOf().every((c) => c.import_lists[0] === "import_expo" && c.tags.includes("Expo")));
  await assert.rejects(call("owner", { action: "import_start", fileName: "p.csv", rows: 1, params: { workflow_id: "nope" } }), /Workflow not found/);
});

test("the server copy of the import rules plans like the browser's (spot check; tests/contact-import-server-parity.test.js compares both)", () => {
  const plan = M.planContactImport(
    [{ email: "A@x.com" }, { email: "a@x.com" }, { phone: "+91 98765-43210" }],
    [{ id: "e", phone: "9876543210" }],
    { mode: "create_update" },
  );
  assert.deepStrictEqual(plan.map((p) => p.action), ["create", "update", "update"]);
  assert.deepStrictEqual(M.storedPhoneForms("98765 43210", { phones: ["+91 #####-#####"] }).slice(-1), ["+91 98765-43210"]);
});
