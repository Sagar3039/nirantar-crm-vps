/**
 * Recycle Bin for deleted contacts (functions/src/recycleBin): what a delete keeps, who may see / restore / delete for
 * good, restoring under the same id (no "new contact" workflows, deals reconnect, audit says "Restored"), undoing a whole
 * bulk delete, merges and workspace purges that must not fill the bin, and the 30-day limit.
 */
const test = require("node:test");
const assert = require("node:assert");
const { store, fakeDb, stub, stubFirestoreSdk } = require("./helpers/fakeFirestore");

stubFirestoreSdk();
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });
stub("../src/lib/rateLimit.js", { enforceRateLimit: async () => {} });
{ const hooks = require("../src/billing/hooks.js"); hooks.checkCanSend = async () => {}; hooks.checkNotLocked = async () => {}; }

const model = require("../src/recycleBin/model");
const { createRecycleBin, handleRecycleBin } = require("../src/recycleBin/service");
const jobs = require("../src/bulkJobs");
const engine = require("../src/automation/engine");
const oppJobs = require("../src/automation/opportunityJobs");
const records = require("../src/audit/records");
const crm = require("../src/wave/crmModel");
const { keepDeletedContact } = require("../src/wave/audit");

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse("2026-11-26T10:00:00.000Z");
let now = T0;
const clock = () => now;
const bin = createRecycleBin({ db: fakeDb, clock });

const PROFILES = {
  owner: { email: "owner@x.com", display_name: "Olivia Owner", status: "active", agency_id: "ag1", role: "agency_owner" },
  admin: { email: "admin@x.com", full_name: "Adam Admin", status: "active", agency_id: "ag1", role: "sub_account_admin", assigned_subaccounts: ["s1"] },
  staff: { email: "staff@x.com", full_name: "Sam Staff", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"] },
  staffDel: { email: "del@x.com", full_name: "Dee Deleter", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"], permissions: { contacts: { delete: true } } },
  viewer: { email: "v@x.com", status: "active", agency_id: "ag1", role: "viewer", assigned_subaccounts: ["s1"] },
  outsider: { email: "o@y.com", status: "active", agency_id: "ag2", role: "agency_owner" },
};

const all = (coll) => [...store.entries()].filter(([k]) => k.startsWith(`${coll}/`)).map(([k, v]) => ({ id: k.slice(coll.length + 1), ...v }));
const entry = (id) => store.get(`RecycleBin/Contact_${id}`);
const contact = (i, extra = {}) => ({ sub_account_id: "s1", agency_id: "ag1", first_name: `Name${i}`, last_name: "Kumar", email: `c${i}@x.com`, phone: `+91 98765 4${String(i).padStart(4, "0")}`, tags: ["Lead"], updated_at: "2026-01-01T00:00:00.000Z", ...extra });

function seed(n = 3) {
  store.clear();
  now = T0;
  store.set("SubAccount/s1", { agency_id: "ag1", name: "One" });
  store.set("SubAccount/s2", { agency_id: "ag1", name: "Two" });
  for (const [uid, p] of Object.entries(PROFILES)) store.set(`Users/${uid}`, p);
  for (let i = 1; i <= n; i++) store.set(`Contact/c${i}`, contact(i));
}
/** Deletes a contact the way the app does and runs the delete trigger's Recycle Bin step on it. */
async function deleteContact(id, actor = { type: "user", id: "staffDel", name: "Dee Deleter" }) {
  const before = store.get(`Contact/${id}`);
  store.delete(`Contact/${id}`);
  return bin.capture({ contactId: id, data: before, resolveActor: async () => actor });
}
const req = (uid, data) => ({ auth: { uid, token: { email: PROFILES[uid]?.email } }, data: { accountId: "s1", ...data } });
const call = (uid, data) => jobs.handleBulkJobs(req(uid, { action: "recycle_bin", ...data }));
/** The same callable code on the test clock (bulkJobs routes to it with the real one). */
const callAt = (uid, data) => { const r = req(uid, data); return handleRecycleBin(r, r.data, { service: bin }); };

// ---- model ----------------------------------------------------------------------------------------------------------

test("model: an entry keeps the whole contact for 30 days, with search copies and who deleted it", () => {
  const e = model.buildEntry("c1", { id: "c1", ...contact(1) }, { actor: { type: "user", id: "u1", name: "Priya" }, now: T0 });
  assert.strictEqual(e.record_id, "c1");
  assert.strictEqual(e.sub_account_id, "s1");
  assert.strictEqual(e.name, "Name1 Kumar");
  assert.strictEqual(e.name_lower, "name1 kumar");
  assert.strictEqual(e.email_lower, "c1@x.com");
  assert.strictEqual(e.phone_tail, "9876540001");
  assert.strictEqual(e.expires_at.getTime(), T0 + 30 * DAY);
  assert.strictEqual(model.RETENTION_DAYS, 30);
  assert.deepStrictEqual(e.deleted_by, { type: "user", id: "u1", name: "Priya" });
  assert.strictEqual(e.via, "manual");
  assert.strictEqual(e.data.id, undefined, "the id is the document's, not a field");
  assert.strictEqual(e.data.first_name, "Name1");
  const b = model.buildEntry("c2", contact(2), { bulkAction: { id: "ba1", title: "Delete 2 contacts" }, now: T0 });
  assert.strictEqual(b.via, "bulk");
  assert.strictEqual(b.bulk_action_id, "ba1");
  assert.deepStrictEqual(b.deleted_by, { type: "system", id: "system", name: "System" });
});

test("model: search box -> email prefix, phone digits (last 10), or name prefix", () => {
  assert.deepStrictEqual(model.searchPlan("Raj@"), { field: "email_lower", from: "raj@", to: "raj@" });
  assert.strictEqual(model.searchPlan("+91 98765-43210").field, "phone_tail");
  assert.strictEqual(model.searchPlan("+91 98765-43210").from, "9876543210");
  assert.strictEqual(model.searchPlan("98765").from, "98765");
  assert.strictEqual(model.searchPlan("Name1 K").field, "name_lower");
  assert.strictEqual(model.searchPlan("  "), null);
  assert.throws(() => model.cleanIds([]), (e) => e.code === "invalid-argument");
  assert.throws(() => model.cleanIds(Array.from({ length: 101 }, (_, i) => `x${i}`)), (e) => e.code === "invalid-argument");
  assert.deepStrictEqual(model.cleanIds(["a", "a", " b ", "../c", ""]), ["a", "b"]);
});

// ---- keeping deleted contacts -------------------------------------------------------------------------------------

test("a deleted contact goes to the bin once, named after who deleted it; markers, missing or purging workspaces are skipped", async () => {
  seed(4);
  assert.strictEqual(await deleteContact("c1"), "kept");
  assert.strictEqual(entry("c1").deleted_by.name, "Dee Deleter");
  assert.strictEqual(entry("c1").data.email, "c1@x.com");
  assert.strictEqual(await bin.capture({ contactId: "c1", data: contact(1) }), "exists", "a second event for the same delete changes nothing");
  // brought back through version history (the entry stays behind), edited, deleted again a day later: the new copy wins
  now = T0 + 24 * 60 * 60 * 1000;
  store.set("Contact/c1", contact(1, { email: "new1@x.com" }));
  assert.strictEqual(await deleteContact("c1"), "kept");
  assert.strictEqual(entry("c1").data.email, "new1@x.com");
  assert.strictEqual(entry("c1").deleted_at, new Date(now).toISOString());
  now = T0;
  // merge marker: not kept
  store.set("RecycleBin/Contact_c2", model.skipMarker("merged", { now: T0 }));
  assert.strictEqual(await deleteContact("c2"), "exists");
  assert.strictEqual(entry("c2").skip, "merged");
  // the workspace is being purged (lifecycle.js sets purge_started_at first): nothing is kept
  store.set("SubAccount/s1", { ...store.get("SubAccount/s1"), purge_started_at: new Date(T0).toISOString() });
  assert.strictEqual(await deleteContact("c3"), "skipped");
  assert.strictEqual(entry("c3"), undefined);
  store.delete("SubAccount/s1");
  assert.strictEqual(await deleteContact("c4"), "skipped");
  assert.strictEqual(await bin.capture({ contactId: "x", data: { first_name: "No tenant" } }), "ignored");
});

test("the Contact delete trigger step names the person from the auth context", async () => {
  seed(1);
  const before = store.get("Contact/c1");
  store.delete("Contact/c1");
  const attrib = { resolve: async ({ authType, authId, after }) => (authType === "unknown" && authId === "staffDel" && after === null ? { actor: { type: "user", id: "staffDel", name: "Dee Deleter" } } : null) };
  assert.strictEqual(await keepDeletedContact({ id: "c1", before, authType: "unknown", authId: "staffDel", service: bin, attrib }), "kept");
  assert.strictEqual(entry("c1").deleted_by.id, "staffDel");
});

// ---- callable: permissions -------------------------------------------------------------------------------------------

test("permissions: whoever may delete contacts sees and restores; only admins delete forever; viewers and outsiders never", async () => {
  seed(2);
  await deleteContact("c1");
  await deleteContact("c2");
  await assert.rejects(call("staff", { op: "list" }), (e) => e.code === "permission-denied");
  await assert.rejects(call("viewer", { op: "list" }), (e) => e.code === "permission-denied");
  await assert.rejects(call("outsider", { op: "list" }), (e) => e.code === "permission-denied");
  await assert.rejects(jobs.handleBulkJobs({ data: { action: "recycle_bin", op: "list", accountId: "s1" } }), (e) => e.code === "unauthenticated");
  assert.strictEqual((await call("staffDel", { op: "list" })).items.length, 2);
  assert.strictEqual((await call("admin", { op: "summary" })).total, 2);
  await assert.rejects(call("staffDel", { op: "purge", ids: ["c1"] }), (e) => e.code === "permission-denied");
  await assert.rejects(call("staffDel", { op: "empty" }), (e) => e.code === "permission-denied");
  await assert.rejects(call("admin", { op: "explode" }), (e) => e.code === "invalid-argument");
  assert.strictEqual((await call("admin", { op: "purge", ids: ["c1"] })).deleted, 1);
});

// ---- list --------------------------------------------------------------------------------------------------------

test("list: newest first in pages, search by name / email / phone, one bulk action, expired ones hidden", async () => {
  seed(7);
  for (let i = 1; i <= 6; i++) { now = T0 + i * 1000; await deleteContact(`c${i}`); }
  store.set("SubAccount/s2", { agency_id: "ag1", name: "Two" });
  store.set("Contact/z1", { ...contact(9), sub_account_id: "s2" });
  await deleteContact("z1");
  now = T0 + 10000;
  const p1 = await bin.list({ accountId: "s1", limit: 4 });
  assert.deepStrictEqual(p1.items.map((r) => r.id), ["c6", "c5", "c4", "c3"]);
  assert.strictEqual(p1.more, true);
  assert.strictEqual(p1.total, 6, "another workspace's entries are not counted");
  assert.strictEqual(p1.items[0].days_left, 30);
  assert.strictEqual(p1.items[0].deleted_by, "Dee Deleter");
  assert.strictEqual(p1.items[0].data, undefined, "a list row never carries the whole contact");
  const p2 = await bin.list({ accountId: "s1", limit: 4, cursor: p1.cursor });
  assert.deepStrictEqual(p2.items.map((r) => r.id), ["c2", "c1"]);
  assert.strictEqual(p2.more, false);
  assert.deepStrictEqual((await bin.list({ accountId: "s1", q: "c3@" })).items.map((r) => r.id), ["c3"]);
  assert.deepStrictEqual((await bin.list({ accountId: "s1", q: "+91 98765 40004" })).items.map((r) => r.id), ["c4"]);
  assert.deepStrictEqual((await bin.list({ accountId: "s1", q: "name5" })).items.map((r) => r.id), ["c5"]);
  // past 30 days: hidden even before the TTL policy removes it
  now = T0 + 31 * DAY;
  assert.strictEqual((await bin.list({ accountId: "s1" })).items.length, 0);
});

// ---- restore --------------------------------------------------------------------------------------------------------

test("restore: the contact comes back under its own id with its data; the entry goes; other workspaces' entries never", async () => {
  seed(3);
  await deleteContact("c1");
  await deleteContact("c2");
  store.set("SubAccount/s2", { agency_id: "ag1", name: "Two" });
  store.set("Contact/z1", { ...contact(9), sub_account_id: "s2" });
  await deleteContact("z1");
  now = T0 + DAY;
  const r = await callAt("staffDel", { op: "restore", ids: ["c1", "z1", "nope"] });
  assert.deepStrictEqual([r.restored, r.missing, r.already, r.failed], [1, 2, 0, 0]);
  assert.deepStrictEqual(r.names, ["Name1 Kumar"]);
  const back = store.get("Contact/c1");
  assert.strictEqual(back.email, "c1@x.com");
  assert.deepStrictEqual(back.tags, ["Lead"]);
  assert.strictEqual(back.restored_at, new Date(T0 + DAY).toISOString());
  assert.strictEqual(back.updated_at, back.restored_at, "a fresh updated_at: the large-account search index sees it");
  assert.strictEqual(back.restored_by, "staffDel");
  assert.strictEqual(back.updated_by, "staffDel", "audit stamp: the log names who restored it");
  assert.strictEqual(entry("c1"), undefined);
  assert.ok(entry("z1"), "another workspace's entry is untouched");
  // brought back another way (version history): the stale entry is dropped
  store.set("Contact/c2", contact(2));
  const again = await callAt("staffDel", { op: "restore", ids: ["c2"] });
  assert.strictEqual(again.already, 1);
  assert.strictEqual(entry("c2"), undefined);
  // too late
  await deleteContact("c3");
  now = T0 + 40 * DAY;
  assert.strictEqual((await callAt("staffDel", { op: "restore", ids: ["c3"] })).missing, 1);
  assert.strictEqual(store.has("Contact/c3"), false);
});

test("a restored contact is not a new lead: no 'Contact created' workflows, its deals reconnect, the audit log says Restored", () => {
  const restored = model.restoredContact(model.buildEntry("c1", contact(1), { now: T0 }), { now: T0 + 5, uid: "u1" });
  assert.deepStrictEqual(engine.detectContactEvents("c1", null, restored), []);
  assert.ok(engine.detectContactEvents("c1", null, contact(1)).length > 0, "a really new contact still triggers");
  assert.deepStrictEqual(oppJobs.contactDealPatch(null, restored), { contact_deleted: false, contact_name: "Name1 Kumar", contact_email: "c1@x.com", contact_phone: "+91 98765 40001", contact_company: null });
  assert.strictEqual(oppJobs.contactDealPatch(null, contact(1)), null, "new contacts still cost no deal query");
  const [a] = records.contactEntries("c1", null, restored);
  assert.strictEqual(a.action, "contact.restored");
  assert.match(a.summary, /Restored contact Name1 Kumar from the Recycle Bin/);
  const catalog = require("../src/audit/catalog.json");
  for (const code of ["contact.restored", "contact.purged", "contact.bin_emptied"]) assert.ok(catalog.actions[code], `${code} is in the audit catalog`);
});

// ---- bulk delete + undo -----------------------------------------------------------------------------------------

test("bulk delete keeps every contact with its bulk action; 'undo whole bulk delete' brings them all back", async () => {
  seed(250);
  const { actionId } = await jobs.handleBulkJobs(req("owner", { action: "start", op: "delete", contactIds: Array.from({ length: 250 }, (_, i) => `c${i + 1}`) }));
  await jobs.processJob(actionId);
  assert.strictEqual(all("Contact").filter((c) => c.sub_account_id === "s1").length, 0);
  const kept = all("RecycleBin").filter((e) => e.bulk_action_id === actionId);
  assert.strictEqual(kept.length, 250);
  assert.ok(kept.every((e) => e.via === "bulk" && e.deleted_by.id === "owner" && e.bulk_action_title === "Delete 250 contacts" && e.data.first_name));
  // the delete trigger afterwards finds the entries already there
  now = Date.now(); // the bulk job wrote them on the real clock
  assert.strictEqual(await bin.capture({ contactId: "c1", data: contact(1) }), "exists");
  const listed = await call("staffDel", { op: "list", bulkActionId: actionId, limit: 100 });
  assert.strictEqual(listed.total, 250);
  await assert.rejects(call("staffDel", { op: "restore_bulk_action", bulkActionId: "other" }), (e) => e.code === "not-found");
  let rounds = 0;
  let restored = 0;
  for (;;) {
    rounds++;
    const r = await call("staffDel", { op: "restore_bulk_action", bulkActionId: actionId });
    restored += r.restored;
    if (!r.more) break;
  }
  assert.strictEqual(restored, 250);
  assert.ok(rounds >= 1 && rounds <= 2, `restored in ${rounds} calls`);
  assert.strictEqual(all("Contact").filter((c) => c.sub_account_id === "s1").length, 250);
  assert.strictEqual(all("RecycleBin").length, 0);
});

test("merging duplicates does not fill the bin (the duplicates' history moved to the contact kept)", async () => {
  seed(2);
  store.set("Contact/c2", { ...contact(1) });
  await crm.runMergeContacts(fakeDb, { accountId: "s1", primaryId: "c1", duplicateIds: ["c2"] });
  assert.strictEqual(store.has("Contact/c2"), false);
  assert.strictEqual(entry("c2").skip, "merged");
  assert.strictEqual(entry("c2").sub_account_id, undefined, "a marker is never listed");
  assert.strictEqual(await bin.capture({ contactId: "c2", data: contact(1) }), "exists");
  assert.strictEqual((await bin.list({ accountId: "s1" })).items.length, 0);
});

// ---- delete forever / empty -------------------------------------------------------------------------------------------

test("delete forever and empty: admins only, in parts, each written to the audit log", async () => {
  seed(model.MAX_SWEEP_PER_CALL + 5);
  for (let i = 1; i <= model.MAX_SWEEP_PER_CALL + 5; i++) await deleteContact(`c${i}`);
  const p = await call("admin", { op: "purge", ids: ["c1", "c2"] });
  assert.strictEqual(p.deleted, 2);
  const purged = all("AuditLog").filter((e) => e.action === "contact.purged");
  assert.strictEqual(purged.length, 2);
  assert.ok(purged.every((e) => e.sub_account_id === "s1" && e.actor.id === "admin"));
  const first = await call("admin", { op: "empty" });
  assert.deepStrictEqual(first, { deleted: model.MAX_SWEEP_PER_CALL, more: true });
  const second = await call("admin", { op: "empty" });
  assert.deepStrictEqual(second, { deleted: 3, more: false });
  assert.deepStrictEqual(await call("admin", { op: "empty" }), { deleted: 0, more: false });
  assert.strictEqual(all("RecycleBin").length, 0);
  assert.strictEqual(all("AuditLog").filter((e) => e.action === "contact.bin_emptied").length, 2);
});

test("a workspace purge says so before deleting, so its contacts never land in the bin", async () => {
  const { createLifecycle } = require("../src/billing/lifecycle");
  seed(2);
  store.set("SubAccount/s1", { agency_id: "ag1", name: "One", lifecycle_status: "pending_deletion", purge_at: new Date(T0 - DAY).toISOString() });
  const lifecycle = createLifecycle({ db: fakeDb, clock: () => T0 });
  // Each contact the purge deletes: was the workspace already marked, and what would the delete trigger do?
  const marked = [];
  const outcomes = [];
  const realDelete = store.delete.bind(store);
  store.delete = (key) => {
    if (key.startsWith("Contact/")) {
      marked.push(Boolean(store.get("SubAccount/s1")?.purge_started_at));
      const data = store.get(key);
      outcomes.push(bin.capture({ contactId: key.slice(8), data }));
    }
    return realDelete(key);
  };
  try {
    await lifecycle.purgeSubAccount("s1");
  } finally {
    store.delete = realDelete;
  }
  assert.deepStrictEqual(marked, [true, true]);
  assert.deepStrictEqual(await Promise.all(outcomes), ["skipped", "skipped"]);
  assert.strictEqual(all("Contact").filter((c) => c.sub_account_id === "s1").length, 0);
  assert.strictEqual(all("RecycleBin").length, 0);
});
