// Run with: cd functions && node --test test/lock-markers.test.js
const test = require("node:test");
const assert = require("node:assert");
const { markersFor, syncAgency, syncSubAccount } = require("../src/billing/lockMarkers");

function makeDb() {
  const store = new Map();
  const ref = (c, id) => ({ get: async () => ({ exists: store.has(`${c}/${id}`), data: () => store.get(`${c}/${id}`) }), set: async (d) => store.set(`${c}/${id}`, d), delete: async () => store.delete(`${c}/${id}`) });
  const q = (c, f = []) => ({ where: (a, _o, v) => q(c, [...f, [a, v]]), limit: () => q(c, f), get: async () => { const docs = [...store.entries()].filter(([k, v]) => k.startsWith(`${c}/`) && f.every(([a, val]) => v[a] === val)).map(([k, v]) => ({ id: k.split("/")[1], data: () => v })); return { docs, size: docs.length }; } });
  return { store, collection: (c) => ({ doc: (id) => ref(c, id), where: (...a) => q(c).where(...a) }) };
}

test("markers: agency lock closes everything, a paused sub-account only its own users", () => {
  assert.deepStrictEqual(markersFor("S1", {}, {}), { S1: false, S1__all: false });
  assert.deepStrictEqual(markersFor("S1", { lifecycle_status: "paused" }, {}), { S1: true, S1__all: false });
  // waiting to be deleted: its own users are locked out, the agency owner is not
  assert.deepStrictEqual(markersFor("S1", { lifecycle_status: "pending_deletion" }, {}), { S1: true, S1__all: false });
  assert.deepStrictEqual(markersFor("S1", { billing_locked: true }, {}), { S1: true, S1__all: false });
  assert.deepStrictEqual(markersFor("S1", {}, { billing_locked: true }), { S1: true, S1__all: true });
  assert.deepStrictEqual(markersFor("S1", {}, { status: "suspended" }), { S1: true, S1__all: true });
});

test("sync: locking an agency marks all its sub-accounts; unlocking clears them but keeps a paused one", async () => {
  const db = makeDb();
  db.store.set("Agency/A", { billing_locked: true });
  db.store.set("SubAccount/S1", { agency_id: "A" });
  db.store.set("SubAccount/S2", { agency_id: "A", lifecycle_status: "paused" });
  db.store.set("SubAccount/X", { agency_id: "B" });
  await syncAgency(db, "A");
  for (const id of ["agency_A", "S1", "S1__all", "S2", "S2__all"]) assert.ok(db.store.has(`TenantLock/${id}`), id);
  assert.ok(!db.store.has("TenantLock/X"));
  db.store.set("Agency/A", { billing_locked: false });
  await syncAgency(db, "A");
  assert.deepStrictEqual([...db.store.keys()].filter((k) => k.startsWith("TenantLock/")).sort(), ["TenantLock/S2"]);
  db.store.set("SubAccount/S2", { agency_id: "A", lifecycle_status: "active" });
  await syncSubAccount(db, "S2");
  assert.ok(!db.store.has("TenantLock/S2"));
});
