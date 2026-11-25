/**
 * contactsQuery (src/contacts/query.js): who may ask, pages / ids / rows / counts / duplicates of a large list, the
 * in-memory copy staying right (changes, additions, deletions), and no other sub-account's contacts ever returned.
 */
const test = require("node:test");
const assert = require("node:assert");
const { store, fakeDb, stub, stubFirestoreSdk } = require("./helpers/fakeFirestore");

stubFirestoreSdk();
let reads = 0;
const countingDb = {
  ...fakeDb,
  collection: (coll) => {
    const c = fakeDb.collection(coll);
    if (coll !== "Contact") return c;
    const wrap = (q) => ({ ...q, where: (...a) => wrap(q.where(...a)), limit: (n) => wrap(q.limit(n)), orderBy: (...a) => wrap(q.orderBy(...a)), get: async () => { const s = await q.get(); reads += s.size; return s; } });
    return { ...c, where: (...a) => wrap(c.where(...a)) };
  },
};
stub("../src/lib/admin.js", { db: countingDb, admin: {} });

const q = require("../src/contacts/query");

const PROFILES = {
  owner: { email: "owner@x.com", status: "active", agency_id: "ag1", role: "agency_owner" },
  staff: { email: "staff@x.com", full_name: "Sam Staff", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"] },
  stranger: { email: "o@y.com", status: "active", agency_id: "ag2", role: "agency_owner" },
  suspended: { email: "s@x.com", status: "suspended", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"] },
};

function seed(n = 60) {
  store.clear();
  q._tables.clear();
  reads = 0;
  store.set("SubAccount/s1", { name: "Acme", agency_id: "ag1" });
  store.set("SubAccount/s2", { name: "Other", agency_id: "ag2" });
  for (const [uid, p] of Object.entries(PROFILES)) store.set(`Users/${uid}`, p);
  for (let i = 0; i < n; i++) {
    store.set(`Contact/c${String(i).padStart(3, "0")}`, {
      sub_account_id: "s1", first_name: i % 2 ? "Asha" : "Ben", last_name: `L${i}`, email: `p${i % 55}@x.com`, status: i % 3 ? "lead" : "customer",
      tags: i % 4 ? ["salesql"] : ["VIP"], company: i % 5 ? "Garmin" : "ISPN", custom_fields: { cf1: String(i) }, import_file: "big.csv",
      created_date: new Date(Date.UTC(2026, 0, 1, i)).toISOString(), updated_at: new Date(Date.UTC(2026, 0, 1, i)).toISOString(),
    });
  }
  store.set("Contact/other1", { sub_account_id: "s2", first_name: "Asha", email: "p1@x.com", created_date: "2026-01-01", updated_at: "2026-01-01" });
  store.set("CustomField/cf1", { sub_account_id: "s1", field_name: "Budget", field_type: "number" });
  store.set("SmartList/l1", { sub_account_id: "s1", name: "Big", filters: { match: "all", groups: [{ match: "all", conditions: [{ field: "custom.cf1", operator: "gt", value: "49" }] }] } });
  store.set("SmartList/foreign", { sub_account_id: "s2", name: "Not yours", filters: null });
}

const as = (uid, data) => q.handleContactsQuery({ auth: { uid, token: { email: PROFILES[uid]?.email, email_verified: true } }, data: { accountId: "s1", ...data } });

test("only people of the sub-account may ask", async () => {
  seed();
  for (const uid of ["owner", "staff"]) assert.equal((await as(uid, { action: "page", spec: {} })).total, 60);
  for (const uid of ["stranger", "suspended"]) await assert.rejects(as(uid, { action: "page", spec: {} }), (e) => ["permission-denied", "unauthenticated"].includes(e.code));
  await assert.rejects(q.handleContactsQuery({ data: { accountId: "s1", action: "page" } }), (e) => e.code === "unauthenticated");
  await assert.rejects(as("owner", { action: "nope" }), (e) => e.code === "invalid-argument");
});

test("pages: newest first, full documents, page numbers kept in range", async () => {
  seed();
  const p1 = await as("owner", { action: "page", spec: {}, page: 1, pageSize: 20 });
  assert.equal(p1.contacts.length, 20);
  assert.equal(p1.contacts[0].id, "c059");
  assert.equal(p1.contacts[0].import_file, "big.csv", "rows are whole documents, not the slimmed copy");
  assert.deepEqual((await as("owner", { action: "page", spec: {}, page: 99, pageSize: 20 })).page, 3);
  assert.equal((await as("owner", { action: "page", spec: {}, page: 1, pageSize: 9999 })).contacts.length, 60, "page size is capped at 100");
  const name = await as("owner", { action: "page", spec: { sortField: "name", sortDirection: "asc" }, page: 1, pageSize: 2 });
  assert.equal(name.contacts[0].first_name, "Asha");
});

test("search, conditions on custom fields, saved lists, select all", async () => {
  seed();
  assert.equal((await as("owner", { action: "page", spec: { search: "ispn" } })).total, 12);
  assert.equal((await as("owner", { action: "page", spec: { tag: "vip" } })).total, 15);
  assert.equal((await as("owner", { action: "page", spec: { listId: "l1" } })).total, 10);
  await assert.rejects(as("owner", { action: "page", spec: { listId: "foreign" } }), (e) => e.code === "not-found");
  const all = await as("owner", { action: "ids", spec: { listStatus: "customer" } });
  assert.equal(all.total, 20);
  assert.equal(all.ids.length, 20);
  assert.ok(!all.ids.includes("other1"));
  const counts = await as("owner", { action: "counts", lists: ["l1", "foreign", "gone"], specs: [{ status: "lead" }, {}] });
  assert.deepEqual(counts, { total: 60, lists: { l1: 10 }, specs: [40, 60] });
});

test("bulk rows are compact and come in parts; chosen ids of another sub-account are left out", async () => {
  seed();
  const first = await as("owner", { action: "rows", spec: {}, offset: 0, limit: 25 });
  assert.equal(first.rows.length, 25);
  assert.equal(first.next, 25);
  assert.ok(!("custom_fields" in first.rows[0]) && !("import_file" in first.rows[0]));
  const last = await as("owner", { action: "rows", spec: {}, offset: 50, limit: 25 });
  assert.equal(last.rows.length, 10);
  assert.equal(last.next, null);
  const chosen = await as("owner", { action: "rows", ids: ["c001", "other1", "gone", "a/b"] });
  assert.deepEqual(chosen.rows.map((r) => r.id), ["c001"]);
  const full = await as("owner", { action: "full", ids: ["c001", "other1"] });
  assert.deepEqual(full.contacts.map((c) => [c.id, c.custom_fields.cf1]), [["c001", "1"]]);
});

test("duplicates and tag counts", async () => {
  seed();
  const d = await as("owner", { action: "duplicates", limit: 3 });
  assert.equal(d.total, 5);
  assert.equal(d.groups.length, 3);
  assert.equal(d.groups[0].reason, "Same email");
  assert.ok(d.groups.every((g) => g.contacts.every((c) => c.sub_account_id === "s1")));
  const f = await as("owner", { action: "facets" });
  assert.deepEqual(f.tags, [{ name: "salesql", count: 45 }, { name: "VIP", count: 15 }]);
});

test("the copy in memory is read once, then only what changed", async () => {
  seed(60);
  await as("owner", { action: "page", spec: {} });
  const firstRead = reads;
  assert.equal(firstRead, 60);
  await as("owner", { action: "page", spec: { search: "asha" } });
  await as("owner", { action: "page", spec: { search: "ben" }, page: 2 });
  assert.equal(reads, firstRead, "searching again reads nothing");

  // changed: seen at the next check
  store.set("Contact/c005", { ...store.get("Contact/c005"), first_name: "Renamed", updated_at: "2027-01-01T00:00:00.000Z" });
  q._tables.get("s1").checkedAt = 0;
  assert.equal((await as("owner", { action: "page", spec: { search: "renamed" } })).total, 1);
  assert.equal(reads, firstRead + 1, "only the changed contact was read");

  // added with updated_at
  store.set("Contact/new1", { sub_account_id: "s1", first_name: "Newcomer", created_date: "2027-01-02", updated_at: "2027-01-02T00:00:00.000Z" });
  q._tables.get("s1").checkedAt = 0;
  assert.equal((await as("owner", { action: "page", spec: { search: "newcomer" } })).total, 1);

  // deleted: the count no longer fits, everything is read again
  store.delete("Contact/new1");
  q._tables.get("s1").checkedAt = 0;
  assert.equal((await as("owner", { action: "page", spec: { search: "newcomer" } })).total, 0);

  // added without updated_at
  store.set("Contact/new2", { sub_account_id: "s1", first_name: "Quiet", created_date: "2027-01-03" });
  q._tables.get("s1").checkedAt = 0;
  assert.equal((await as("owner", { action: "page", spec: { search: "quiet" } })).total, 1);
});

test("a deleted contact never appears on a page, even before the next check", async () => {
  seed();
  await as("owner", { action: "page", spec: {}, pageSize: 5 });
  store.delete("Contact/c059");
  const p = await as("owner", { action: "page", spec: {}, pageSize: 5 });
  assert.ok(!p.contacts.some((c) => c.id === "c059"));
});

test("several requests at once share one read; at most three sub-accounts are kept", async () => {
  seed();
  await Promise.all([1, 2, 3, 4].map((n) => as("owner", { action: "page", spec: {}, page: n, pageSize: 10 })));
  assert.equal(reads, 60);
  for (const id of ["a1", "a2", "a3", "a4"]) await q.tableFor(id);
  assert.equal(q._tables.size, 3);
  assert.ok(!q._tables.has("s1"));
});

test("dates kept as Firestore Timestamps are sent as text", async () => {
  seed(1);
  const r = await q.handle({ action: "page", spec: {} }, "s1");
  assert.equal(typeof r.contacts[0].created_date, "string");
});
