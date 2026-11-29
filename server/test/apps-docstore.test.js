/** The Firestore-compatible document store over PostgreSQL (src/apps/docStore.cjs) on a real database. */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { startPg } from "./helpers/pg.js";
import { seedTenancy } from "./helpers/tenancy.js";

const require = createRequire(import.meta.url);
const { createStore, FieldValue, Timestamp } = require("../src/apps/docStore.cjs");

let db;
let store;
before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  await db.pool.query("SELECT crm_docstore_create('t_things', 'thing'), crm_docstore_create('t_msgs', 'thing_msg')");
  store = createStore(db.pool, {
    collections: { Thing: { table: "t_things", subcollections: { messages: "t_msgs" } } },
    virtual: { SubAccount: { get: async (id) => (id === "S1" ? { id: "S1", name: "One" } : null), query: async () => [] } },
  });
});
after(async () => { await db?.stop(); });

test("set / get / update with dotted paths and field values", async () => {
  const ref = store.collection("Thing").doc("a1");
  await ref.set({ sub_account_id: "S1", name: "A", tags: ["x"], n: 1, nested: { a: 1, b: 2 }, at: new Date("2026-01-01T00:00:00Z"), ts: Timestamp.fromMillis(0) });
  let snap = await ref.get();
  assert.equal(snap.exists, true);
  assert.equal(snap.data().at, "2026-01-01T00:00:00.000Z");
  assert.equal(snap.data().ts, "1970-01-01T00:00:00.000Z");
  await ref.update({ "nested.b": 3, n: FieldValue.increment(2), tags: FieldValue.arrayUnion("y", "x"), name: FieldValue.delete(), updated: FieldValue.serverTimestamp() });
  snap = await ref.get();
  const d = snap.data();
  assert.deepEqual(d.nested, { a: 1, b: 3 });
  assert.equal(d.n, 3);
  assert.deepEqual(d.tags, ["x", "y"]);
  assert.equal("name" in d, false);
  assert.match(d.updated, /^\d{4}-/);
  await ref.update({ tags: FieldValue.arrayRemove("x") });
  assert.deepEqual((await ref.get()).data().tags, ["y"]);
  await ref.set({ nested: { c: 1 } }, { merge: true });
  assert.deepEqual((await ref.get()).data().nested, { a: 1, b: 3, c: 1 });
  await assert.rejects(store.collection("Thing").doc("missing").update({ a: 1 }), (e) => e.code === 5);
  await assert.rejects(ref.create({ a: 1 }), (e) => e.code === "already-exists");
  const outbox = (await db.pool.query("SELECT topic, changed FROM outbox WHERE entity_type = 'thing' AND entity_id = 'a1' ORDER BY id")).rows;
  assert.equal(outbox[0].topic, "thing.created");
  assert.ok(outbox.slice(1).every((r) => r.topic === "thing.updated"));
});

test("queries: ==, in, array-contains, ranges, order, limit, count", async () => {
  const c = store.collection("Thing");
  for (let i = 0; i < 6; i++) await c.doc(`q${i}`).set({ sub_account_id: i < 4 ? "S1" : "S2", status: i % 2 ? "sent" : "draft", k: i, hashes: [`h${i}`], flag: i === 3 });
  const ids = (s) => s.docs.map((d) => d.id);
  assert.deepEqual(ids(await c.where("sub_account_id", "==", "S1").where("status", "==", "sent").get()), ["q1", "q3"]);
  assert.deepEqual(ids(await c.where("status", "in", ["sent"]).where("k", ">", 2).get()), ["q3", "q5"]);
  assert.deepEqual(ids(await c.where("hashes", "array-contains", "h4").get()), ["q4"]);
  assert.deepEqual(ids(await c.where("flag", "==", true).get()), ["q3"]);
  assert.deepEqual(ids(await c.where("sub_account_id", "==", "S1").orderBy("k", "desc").limit(2).get()), ["q3", "q2"]);
  assert.deepEqual(ids(await c.where("k", ">=", 1).where("k", "<", 3).get()), ["q1", "q2"]);
  assert.equal((await c.where("sub_account_id", "==", "S2").count().get()).data().count, 2);
  const page2 = await c.where("sub_account_id", "==", "S1").orderBy("k").startAfter(1).limit(2).get();
  assert.deepEqual(ids(page2), ["q2", "q3"]);
});

test("transactions lock and apply together; subcollections inherit the tenant", async () => {
  const ref = store.collection("Thing").doc("tx1");
  await ref.set({ sub_account_id: "S1", count: 0 });
  await Promise.all(Array.from({ length: 8 }, () => store.runTransaction(async (tx) => {
    const s = await tx.get(ref);
    tx.update(ref, { count: s.data().count + 1 });
  })));
  assert.equal((await ref.get()).data().count, 8);
  await assert.rejects(store.runTransaction(async (tx) => { tx.update(ref, { count: 99 }); throw new Error("boom"); }), /boom/);
  assert.equal((await ref.get()).data().count, 8);
  const m = await ref.collection("messages").add({ text: "hi" });
  const row = (await db.pool.query("SELECT parent_id, sub_account_id FROM t_msgs WHERE id = $1", [m.id])).rows[0];
  assert.deepEqual(row, { parent_id: "tx1", sub_account_id: "S1" });
  const b = store.batch();
  b.set(ref.collection("messages").doc("m2"), { text: "two" });
  b.delete(m);
  await b.commit();
  assert.deepEqual((await ref.collection("messages").get()).docs.map((d) => d.id), ["m2"]);
  const g = await store.collectionGroup("messages").where("text", "==", "two").get();
  assert.equal(g.docs[0].ref.parent.parent.id, "tx1");
});

test("virtual collections are read-only views; unknown collections are refused", async () => {
  assert.equal((await store.collection("SubAccount").doc("S1").get()).data().name, "One");
  assert.equal((await store.collection("SubAccount").doc("nope").get()).exists, false);
  await assert.rejects(store.collection("SubAccount").doc("S1").set({ a: 1 }), /read-only/);
  await assert.rejects(store.collection("Nope").doc("x").get(), /not on the VPS/);
});
