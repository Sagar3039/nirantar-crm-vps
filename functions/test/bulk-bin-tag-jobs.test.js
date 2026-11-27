/**
 * Recycle Bin bulk operations (recycleBin/binJob.js) and tag rename / delete across contacts (contacts/tagJob.js) as
 * server jobs run by bulkJobs.processJob: who may start them, batching (a selection in chunks, a sweep that never reads
 * more than one page), resuming after a crash without double counting, cancel, a sweep page that keeps failing, and the
 * record / audit entries they leave.
 */
const test = require("node:test");
const assert = require("node:assert");
const { store, fakeDb, stub, stubFirestoreSdk, batchLog, hooks } = require("./helpers/fakeFirestore");

stubFirestoreSdk();
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });
stub("../src/lib/rateLimit.js", { enforceRateLimit: async () => {} });
{ const h = require("../src/billing/hooks.js"); h.checkCanSend = async () => {}; h.checkNotLocked = async () => {}; }

const jobs = require("../src/bulkJobs");
const bulk = require("../src/bulkMessaging");
const model = require("../src/recycleBin/model");
const tagJob = require("../src/contacts/tagJob");
const { SWEEP_SIZE } = require("../src/recycleBin/binJob");

const DAY = 24 * 60 * 60 * 1000;
const PROFILES = {
  owner: { email: "owner@x.com", display_name: "Olivia Owner", status: "active", agency_id: "ag1", role: "agency_owner" },
  admin: { email: "admin@x.com", full_name: "Adam Admin", status: "active", agency_id: "ag1", role: "sub_account_admin", assigned_subaccounts: ["s1"] },
  staff: { email: "staff@x.com", full_name: "Sam Staff", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"] },
  staffDel: { email: "del@x.com", full_name: "Dee Deleter", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"], permissions: { contacts: { delete: true } } },
  viewer: { email: "v@x.com", status: "active", agency_id: "ag1", role: "viewer", assigned_subaccounts: ["s1"] },
  outsider: { email: "o@y.com", status: "active", agency_id: "ag2", role: "agency_owner" },
};

const all = (coll) => [...store.entries()].filter(([k]) => k.startsWith(`${coll}/`)).map(([k, v]) => ({ id: k.slice(coll.length + 1), ...v }));
const action = (id) => store.get(`BulkAction/${id}`);
const chunks = (id) => all("BulkActionChunk").filter((c) => c.bulk_action_id === id).sort((a, b) => a.seq - b.seq);
const ids = (n, from = 1) => Array.from({ length: n }, (_, i) => `c${i + from}`);
const contact = (i, extra = {}) => ({ sub_account_id: "s1", agency_id: "ag1", first_name: `Name${i}`, last_name: "Kumar", email: `c${i}@x.com`, tags: ["Lead"], ...extra });

function seed() {
  store.clear();
  batchLog.length = 0;
  store.set("SubAccount/s1", { agency_id: "ag1", name: "One" });
  store.set("SubAccount/s2", { agency_id: "ag1", name: "Two" });
  for (const [uid, p] of Object.entries(PROFILES)) store.set(`Users/${uid}`, p);
}
/** n contacts sitting in the bin (deleted a day ago), optionally from one bulk delete. */
function seedBin(n, { from = 1, bulk: bulkAction = null, at = Date.now() - DAY, account = "s1" } = {}) {
  for (const id of ids(n, from)) {
    store.set(`RecycleBin/Contact_${id}`, model.buildEntry(id, contact(id.slice(1), { sub_account_id: account }), {
      actor: { type: "user", id: "staffDel", name: "Dee Deleter" }, bulkAction: bulkAction ? { id: bulkAction, title: "Delete contacts" } : null, now: at,
    }));
  }
}
const req = (uid, data) => ({ auth: { uid, token: { email: PROFILES[uid]?.email } }, data: { accountId: "s1", ...data } });
const binJob = (uid, data) => jobs.handleBulkJobs(req(uid, { action: "recycle_bin_job", ...data }));
const tagJobStart = (uid, data) => jobs.handleBulkJobs(req(uid, { action: "tag_job", ...data }));
/** One chunk per run, as the minute scheduler would after a time budget runs out. */
async function step(id) {
  store.set(`BulkAction/${id}`, { ...action(id), next_run_at: null });
  return jobs.processJob(id, { budgetMs: 0 });
}
async function runToEnd(id) {
  for (let i = 0; i < 1000; i++) {
    const r = await step(id);
    if (r.status || !r.processed) return r;
  }
  throw new Error("did not finish");
}
/** The largest page read from each collection while `fn` runs. */
async function largestReads(fn) {
  const largest = {};
  hooks.onRead = (coll, n) => { largest[coll] = Math.max(largest[coll] || 0, n); };
  try {
    await fn();
  } finally {
    hooks.onRead = null;
  }
  return largest;
}
/** Makes the batch that marks a chunk done throw `times` times (the work before it may already be saved). */
function failFinishBatches(times) {
  const realBatch = fakeDb.batch;
  let left = times;
  fakeDb.batch = () => {
    const b = realBatch();
    let finishing = false;
    const update = b.update;
    b.update = (ref, data) => { if (data && data.status === "done") finishing = true; return update(ref, data); };
    const commit = b.commit;
    b.commit = async () => { if (finishing && left > 0) { left--; throw new Error("DEADLINE_EXCEEDED"); } return commit(); };
    return b;
  };
  return () => { fakeDb.batch = realBatch; };
}

// ---- Recycle Bin ------------------------------------------------------------------------------------------------------

test("recycle bin jobs: delete permission to restore, a sub-account admin to delete forever / empty; nothing made when refused", async () => {
  seed();
  seedBin(3);
  const restore = { op: "restore", ids: ids(3) };
  await assert.rejects(binJob("staff", restore), (e) => e.code === "permission-denied");
  await assert.rejects(binJob("viewer", restore), (e) => e.code === "permission-denied");
  await assert.rejects(binJob("outsider", restore), (e) => e.code === "permission-denied");
  await assert.rejects(jobs.handleBulkJobs({ data: { action: "recycle_bin_job", accountId: "s1", ...restore } }), (e) => e.code === "unauthenticated");
  await assert.rejects(binJob("staffDel", { op: "purge", ids: ids(3) }), (e) => e.code === "permission-denied" && /admin/.test(e.message));
  await assert.rejects(binJob("staffDel", { op: "empty" }), (e) => e.code === "permission-denied");
  await assert.rejects(binJob("admin", { op: "shred" }), (e) => e.code === "invalid-argument");
  await assert.rejects(binJob("admin", { op: "restore", ids: [] }), (e) => e.code === "invalid-argument");
  assert.strictEqual(all("BulkAction").length, 0, "nothing is created when refused");
  assert.ok((await binJob("staffDel", restore)).actionId, "whoever may delete contacts may restore them");
  assert.ok((await binJob("admin", { op: "purge", ids: ids(1) })).actionId);
  assert.ok((await binJob("owner", { op: "empty" })).actionId);
});

test("restore selected: chunks of 200, the record counts restored / already back / gone, contacts come back stamped", async () => {
  seed();
  seedBin(450);
  store.set("Contact/c2", contact(2)); // brought back another way already
  store.delete("RecycleBin/Contact_c3"); // deleted forever meanwhile
  const res = await binJob("staffDel", { op: "restore", ids: [...ids(450), "c1"] });
  assert.strictEqual(res.total, 450, "duplicates count once");
  let a = action(res.actionId);
  assert.strictEqual(a.type, "contacts_restore");
  assert.strictEqual(a.runner, "server");
  assert.strictEqual(a.status, "queued");
  assert.strictEqual(a.title, "Restore 450 contacts from the Recycle Bin");
  assert.deepStrictEqual(chunks(res.actionId).map((c) => c.ids.length), [200, 200, 50]);
  assert.ok(store.get(`AuditLog/${res.actionId}_started`), "the 'started' entry is written by the start call");
  assert.strictEqual(store.has("Contact/c1"), false, "nothing restored by the start call");

  const first = await step(res.actionId);
  assert.strictEqual(first.chunks, 1);
  assert.strictEqual(action(res.actionId).stats.processed, 200);
  assert.strictEqual((await jobs.processJob(res.actionId)).processed, false, "out of time: the next run waits a few seconds");
  const out = await runToEnd(res.actionId);
  assert.strictEqual(out.status, "completed");
  a = action(res.actionId);
  assert.deepStrictEqual({ processed: a.stats.processed, succeeded: a.stats.succeeded, skipped: a.stats.skipped, failed: a.stats.failed }, { processed: 450, succeeded: 448, skipped: 2, failed: 0 });
  assert.deepStrictEqual(a.errors.map((e) => [e.contact_id, e.outcome]).sort(), [["c2", "skipped"], ["c3", "skipped"]]);
  assert.match(a.errors.find((e) => e.contact_id === "c2").reason, /Already back/);
  assert.match(a.errors.find((e) => e.contact_id === "c3").reason, /No longer in the Recycle Bin/);
  assert.strictEqual(all("Contact").length, 449);
  assert.strictEqual(all("RecycleBin").length, 0);
  const back = store.get("Contact/c10");
  assert.strictEqual(back.first_name, "Name10");
  assert.strictEqual(back.restored_by, "staffDel");
  assert.strictEqual(back.restored_bulk_action_id, res.actionId);
  assert.strictEqual(back.updated_by_source, "bulk_action", "the audit trigger names the bulk action");
  assert.strictEqual(store.get(`AuditLog/${res.actionId}_finished`).action, "bulk_action.completed");
  assert.ok(all("Notification").some((n) => n.type === "bulk_action" && /Restore 450 contacts/.test(n.title)), "a bell entry when it finishes");
});

test("restore resumes after a crash: contacts restored before the chunk was saved still count as restored, once", async () => {
  seed();
  seedBin(250);
  const { actionId } = await binJob("staffDel", { op: "restore", ids: ids(250) });
  const restoreBatch = failFinishBatches(1);
  try {
    const r = await jobs.processJob(actionId);
    assert.strictEqual(r.retrying, true);
  } finally {
    restoreBatch();
  }
  let a = action(actionId);
  assert.strictEqual(a.stats.processed, 0, "the crashed chunk counted nothing");
  assert.strictEqual(all("Contact").length, 200, "...but its contacts were restored");
  assert.strictEqual(chunks(actionId)[0].attempts, 1);
  // a worker that died holding the lease: nothing happens until it runs out, then the next run carries on
  store.set(`BulkAction/${actionId}`, { ...a, next_run_at: null, lease_until: new Date(Date.now() + 60000).toISOString() });
  assert.strictEqual((await jobs.processJob(actionId)).processed, false);
  store.set(`BulkAction/${actionId}`, { ...action(actionId), lease_until: new Date(Date.now() - 1000).toISOString() });
  const out = await jobs.processJob(actionId);
  assert.strictEqual(out.status, "completed");
  a = action(actionId);
  assert.deepStrictEqual({ processed: a.stats.processed, succeeded: a.stats.succeeded, skipped: a.stats.skipped }, { processed: 250, succeeded: 250, skipped: 0 });
  assert.strictEqual(all("Contact").length, 250);
});

test("undo bulk delete: a sweep that reads one page at a time, skips expired entries, and ends with the real total", async () => {
  seed();
  store.set("BulkAction/del1", { sub_account_id: "s1", title: "Delete 450 contacts", type: "contacts_delete", status: "completed", schema_version: 2 });
  seedBin(450, { bulk: "del1" });
  seedBin(5, { from: 1000 }); // deleted by hand: not part of it
  seedBin(1, { from: 2000, bulk: "del1", at: Date.now() - 40 * DAY }); // older than 30 days, TTL not run yet
  seedBin(3, { from: 3000, bulk: "del1", account: "s2" }); // another workspace's entries with the same id: never
  const res = await binJob("staffDel", { op: "restore_bulk_action", bulkActionId: "del1" });
  assert.strictEqual(res.total, 451);
  assert.strictEqual(res.title, 'Undo bulk delete "Delete 450 contacts"');
  assert.strictEqual(chunks(res.actionId).length, 1, "one sweep chunk, not a list of every entry");
  assert.strictEqual(action(res.actionId).sweep, true);
  const largest = await largestReads(() => runToEnd(res.actionId));
  assert.ok(largest.RecycleBin <= SWEEP_SIZE, `pages of at most ${SWEEP_SIZE} (read ${largest.RecycleBin})`);
  const a = action(res.actionId);
  assert.strictEqual(a.status, "completed");
  assert.deepStrictEqual({ succeeded: a.stats.succeeded, skipped: a.stats.skipped }, { succeeded: 450, skipped: 1 });
  assert.strictEqual(a.total, 451);
  assert.deepStrictEqual(chunks(res.actionId).map((c) => c.status), ["done", "done", "done"]);
  assert.strictEqual(all("Contact").length, 450);
  assert.strictEqual(all("RecycleBin").filter((e) => e.sub_account_id === "s1").length, 5, "the hand-deleted ones stay");
  assert.strictEqual(all("RecycleBin").filter((e) => e.sub_account_id === "s2").length, 3);
  assert.match(a.errors[0].reason, /Older than 30 days/);
  await assert.rejects(binJob("staffDel", { op: "restore_bulk_action", bulkActionId: "nope" }), (e) => e.code === "not-found");
  assert.deepStrictEqual(await binJob("staffDel", { op: "restore_bulk_action", bulkActionId: "del1" }), { success: true, actionId: null, total: 0 }, "nothing left: no job");
});

test("delete forever: admins, in the chunk's own batch with an audit entry each; gone ones are skipped", async () => {
  seed();
  seedBin(205);
  store.delete("RecycleBin/Contact_c5");
  const res = await binJob("admin", { op: "purge", ids: ids(205) });
  assert.strictEqual(action(res.actionId).type, "contacts_purge");
  assert.strictEqual(res.title, "Delete 205 contacts forever");
  await jobs.processJob(res.actionId);
  const a = action(res.actionId);
  assert.strictEqual(a.status, "completed");
  assert.deepStrictEqual({ succeeded: a.stats.succeeded, skipped: a.stats.skipped, deleted: a.stats.deleted }, { succeeded: 204, skipped: 1, deleted: 204 });
  assert.strictEqual(all("RecycleBin").length, 0);
  const purged = all("AuditLog").filter((e) => e.action === "contact.purged");
  assert.strictEqual(purged.length, 204);
  assert.ok(store.get(`AuditLog/bulk_${res.actionId}_c1_purged`), "fixed ids: a chunk run twice never writes twice");
  assert.ok(Math.max(...batchLog) < 500, `every batch under the 500-write limit (largest ${Math.max(...batchLog)})`);
});

test("empty: sweeps what was in the bin when it started, can be cancelled between pages, writes one 'emptied' entry", async () => {
  seed();
  seedBin(450);
  const res = await binJob("owner", { op: "empty" });
  assert.strictEqual(res.total, 450);
  assert.strictEqual(action(res.actionId).type, "contacts_bin_empty");
  await step(res.actionId);
  assert.strictEqual(all("RecycleBin").length, 250);
  // a contact deleted while it runs stays in the bin
  seedBin(1, { from: 9000, at: Date.now() + 1000 });
  // cancel while a worker holds it: it stops after its page
  store.set(`BulkAction/${res.actionId}`, { ...action(res.actionId), lease_until: new Date(Date.now() + 60000).toISOString() });
  assert.strictEqual((await bulk.applyControl(res.actionId, "s1", "cancel")).stopping, true);
  store.set(`BulkAction/${res.actionId}`, { ...action(res.actionId), lease_until: null, next_run_at: null });
  const out = await jobs.processJob(res.actionId);
  assert.strictEqual(out.status, "cancelled");
  let a = action(res.actionId);
  assert.strictEqual(a.stats.deleted, 200);
  assert.strictEqual(a.total, 450, "a cancelled sweep keeps the count it started with");
  assert.deepStrictEqual(chunks(res.actionId).map((c) => c.status), ["done", "cancelled"]);
  assert.match(store.get(`AuditLog/${res.actionId}_bin_emptied`).summary, /200 contacts deleted forever \(stopped before the end\)/);

  // again, to the end
  const again = await binJob("owner", { op: "empty" });
  await jobs.processJob(again.actionId);
  a = action(again.actionId);
  assert.strictEqual(a.status, "completed");
  assert.strictEqual(a.stats.deleted, 250);
  assert.strictEqual(a.total, 250);
  assert.deepStrictEqual(all("RecycleBin").map((e) => e.record_id), ["c9000"], "the contact deleted after it started stays");
  assert.match(store.get(`AuditLog/${again.actionId}_bin_emptied`).summary, /Emptied the Recycle Bin: 250 contacts deleted forever$/);
  assert.ok(Math.max(...batchLog) < 500);
});

test("a sweep page that keeps failing stops the job as failed, saying how far it got", async () => {
  seed();
  seedBin(450);
  const res = await binJob("owner", { op: "empty" });
  await step(res.actionId); // the first page goes through
  const restoreBatch = failFinishBatches(99);
  try {
    for (let i = 0; i < 3; i++) await step(res.actionId);
  } finally {
    restoreBatch();
  }
  assert.strictEqual((await step(res.actionId)).status, "failed", "no page left to do: it ends");
  const a = action(res.actionId);
  assert.strictEqual(a.status, "failed");
  assert.match(a.last_error, /Stopped after 200 of about 450: Could not be saved after 3 tries/);
  assert.strictEqual(all("RecycleBin").length, 250, "nothing else was deleted");
  assert.strictEqual(store.get(`AuditLog/${res.actionId}_finished`).action, "bulk_action.failed");
});

test("an empty bin: no job", async () => {
  seed();
  assert.deepStrictEqual(await binJob("owner", { op: "empty" }), { success: true, actionId: null, total: 0 });
  assert.strictEqual(all("BulkAction").length, 0);
});

// ---- tags ------------------------------------------------------------------------------------------------------------

test("retag: case-insensitive, one copy of the new name, null when nothing changes", () => {
  const rm = new Set(["vip"]);
  assert.deepStrictEqual(tagJob.retag(["Lead", "vip"], rm, "Gold"), ["Lead", "Gold"]);
  assert.deepStrictEqual(tagJob.retag(["VIP", "Gold"], rm, "Gold"), ["Gold"]);
  assert.deepStrictEqual(tagJob.retag(["Vip", "Lead"], rm, null), ["Lead"]);
  assert.strictEqual(tagJob.retag(["Lead"], rm, "Gold"), null);
  assert.strictEqual(tagJob.retag(["VIP"], rm, "VIP"), null, "a rename that only changes the case of a contact already right");
  assert.deepStrictEqual(tagJob.retag(["vip"], rm, "VIP"), ["VIP"]);
  assert.deepStrictEqual(tagJob.tagForms("hot lead"), ["hot lead", "HOT LEAD", "Hot lead", "Hot Lead"]);
});

test("tag rename: contacts edit permission; sweeps pages of tagged contacts only, snapshot first, total corrected", async () => {
  seed();
  for (let i = 1; i <= 450; i++) store.set(`Contact/c${i}`, contact(i, { tags: i % 3 === 0 ? ["vip", "Lead"] : i % 3 === 1 ? ["VIP"] : ["Vip", "Gold"] }));
  for (let i = 451; i <= 700; i++) store.set(`Contact/c${i}`, contact(i, { tags: ["Lead"] })); // not tagged: never read
  store.set("Contact/other1", contact(1, { sub_account_id: "s2", tags: ["VIP"] }));
  await assert.rejects(tagJobStart("viewer", { op: "rename", tag: "VIP", to: "Gold" }), (e) => e.code === "permission-denied");
  await assert.rejects(tagJobStart("outsider", { op: "rename", tag: "VIP", to: "Gold" }), (e) => e.code === "permission-denied");
  await assert.rejects(tagJobStart("owner", { op: "rename", tag: "VIP", to: "" }), (e) => e.code === "invalid-argument");
  await assert.rejects(tagJobStart("owner", { op: "rename", tag: "VIP", to: "VIP" }), (e) => e.code === "invalid-argument");
  assert.strictEqual(all("BulkAction").length, 0);

  const res = await tagJobStart("staff", { op: "rename", tag: "VIP", to: "Gold" });
  assert.strictEqual(res.total, 450);
  let a = action(res.actionId);
  assert.strictEqual(a.type, "tags_rename");
  assert.strictEqual(a.title, 'Rename tag "VIP" to "Gold" on contacts');
  assert.deepStrictEqual(a.params, { op: "tag_rename", tags: ["VIP"], to: "Gold" });
  assert.strictEqual(store.get("Contact/c1").tags[0], "VIP", "nothing changed by the start call");
  const largest = await largestReads(() => runToEnd(res.actionId));
  assert.ok(largest.Contact <= tagJob.SWEEP_SIZE, `pages of at most ${tagJob.SWEEP_SIZE} (read ${largest.Contact})`);
  a = action(res.actionId);
  assert.strictEqual(a.status, "completed");
  assert.deepStrictEqual({ processed: a.stats.processed, succeeded: a.stats.succeeded, failed: a.stats.failed }, { processed: 450, succeeded: 450, failed: 0 });
  assert.strictEqual(a.total, 450);
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["Gold"]);
  assert.deepStrictEqual(store.get("Contact/c2").tags, ["Gold"], "one copy when the contact had both");
  assert.deepStrictEqual(store.get("Contact/c3").tags, ["Gold", "Lead"], "in the old tag's place");
  assert.deepStrictEqual(store.get("Contact/c500").tags, ["Lead"]);
  assert.deepStrictEqual(store.get("Contact/other1").tags, ["VIP"], "other workspaces untouched");
  assert.strictEqual(store.get("Contact/c1").updated_by_source, "bulk_action");
  const snaps = all("VersionSnapshot").filter((s) => s.bulk_action_id === res.actionId);
  assert.strictEqual(snaps.reduce((n, s) => n + s.payload.contacts.length, 0), 450, "every changed contact has its snapshot");
  assert.ok(snaps.every((s) => !/ of \d/.test(s.summary)), "a sweep has no 'part n of m'");
  assert.ok(all("Notification").some((n) => n.type === "bulk_action" && /Rename tag/.test(n.title)));
  assert.deepStrictEqual(await tagJobStart("owner", { op: "rename", tag: "VIP", to: "Gold" }), { success: true, actionId: null, total: 0 }, "nobody carries it any more: no job");
});

test("tag delete: several tags, one after the other, each contact changed once; resume after a crash; cancel", async () => {
  seed();
  for (let i = 1; i <= 300; i++) store.set(`Contact/c${i}`, contact(i, { tags: i <= 150 ? ["Old", "Cold", "Lead"] : ["cold"] }));
  const res = await tagJobStart("owner", { op: "delete", tags: ["Old", "COLD", "old"] });
  assert.strictEqual(res.title, "Remove 2 tags from contacts: Old, COLD");
  assert.strictEqual(res.total, 450, "150 + 300, counted per tag at the start");
  // the first page's batch fails once: nothing of it is saved, the retry does it
  const restoreBatch = failFinishBatches(1);
  try {
    assert.strictEqual((await jobs.processJob(res.actionId)).retrying, true);
  } finally {
    restoreBatch();
  }
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["Old", "Cold", "Lead"]);
  const out = await runToEnd(res.actionId);
  assert.strictEqual(out.status, "completed");
  const a = action(res.actionId);
  assert.strictEqual(a.stats.succeeded, 300, "each contact once, though it carried both tags");
  assert.strictEqual(a.total, 300, "the total becomes what it really did");
  assert.ok(all("Contact").every((c) => !c.tags.some((t) => ["old", "cold"].includes(t.toLowerCase()))));
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["Lead"]);

  // cancel a queued tag job: nothing changes
  for (let i = 1; i <= 10; i++) store.set(`Contact/c${i}`, contact(i, { tags: ["Promo"] }));
  const second = await tagJobStart("owner", { op: "delete", tags: ["Promo"] });
  await bulk.applyControl(second.actionId, "s1", "cancel");
  assert.strictEqual(action(second.actionId).status, "cancelled");
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["Promo"]);
  await assert.rejects(tagJobStart("owner", { op: "delete", tags: [] }), (e) => e.code === "invalid-argument");
  await assert.rejects(tagJobStart("owner", { op: "delete", tags: Array.from({ length: 51 }, (_, i) => `t${i}`) }), /At most 50/);
});
