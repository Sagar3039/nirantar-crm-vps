/**
 * A tag put on a contact from any source joins the sub-account's tag list (SubAccount.tags_meta / tags) straight away,
 * through the Contact audit trigger (wave/audit.js auditContactWrite -> contacts/accountTagList.js). Writes that add no
 * tag read nothing; a big import reads the SubAccount about once per instance, not once per contact.
 */
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const L = require("../src/contacts/accountTagList");

/** A tiny Firestore stand-in: SubAccount docs in a Map, counted reads / writes, transactions run inline. */
function fakeDb(subs = {}) {
  const docs = new Map(Object.entries(subs).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  const stats = { reads: 0, writes: 0, tx: 0 };
  const snap = (id) => ({ exists: docs.has(id), data: () => JSON.parse(JSON.stringify(docs.get(id))) });
  const ref = (id) => ({ id, get: async () => { stats.reads++; await null; return snap(id); } });
  return {
    docs, stats,
    collection(name) {
      assert.equal(name, "SubAccount");
      return { doc: (id) => ref(id) };
    },
    async runTransaction(fn) {
      stats.tx++;
      const tx = {
        get: async (r) => { stats.reads++; return snap(r.id); },
        update: (r, patch) => { stats.writes++; docs.set(r.id, { ...docs.get(r.id), ...patch }); },
      };
      return fn(tx);
    },
  };
}

const contact = (tags, sub = "acc1") => ({ sub_account_id: sub, tags });

describe("account tag list: which tags a write added", () => {
  it("compares ignoring case and spaces; keeps the contact's spelling; text or array", () => {
    assert.deepEqual(L.addedTags({ tags: ["Lead"] }, { tags: ["lead ", "Hot  Lead", "VIP", "vip"] }), ["Hot Lead", "VIP"]);
    assert.deepEqual(L.addedTags(null, { tags: "a, B ;c" }), ["a", "B", "c"]);
    assert.deepEqual(L.addedTags({ tags: ["x"] }, null), []);
    assert.deepEqual(L.addedTags({ tags: ["x", "y"] }, { tags: ["X"] }), []);
  });

  it("listPatch: appends only names not listed (tags_meta or tags), in the Settings > Tags shape", () => {
    const sub = { tags_meta: [{ id: "t1", name: "Lead", color: "#f00", parent_id: null }], tags: ["Lead", "Old"] };
    const out = L.listPatch(sub, ["LEAD", "old ", "New  One", "new one"], "2026-11-28T00:00:00.000Z");
    assert.deepEqual(out.added, ["New One"]);
    assert.equal(out.patch.tags_meta.length, 2);
    assert.deepEqual(out.patch.tags_meta[0], sub.tags_meta[0], "existing entries kept as they are");
    const m = out.patch.tags_meta[1];
    assert.equal(m.name, "New One");
    assert.match(m.id, /^tag_\d+_/);
    assert.equal(m.color, "#64748B");
    for (const k of ["parent_id", "parent_name", "description", "category_id", "category_name", "contact_count", "created_at", "updated_at"]) {
      assert.ok(k in m, `tags_meta entry has ${k}`);
    }
    assert.deepEqual(out.patch.tags, ["Lead", "Old", "New One"]);
    assert.equal(L.listPatch(sub, ["lead", "OLD"]), null);
  });

  it("listPatch: stops at the list cap (SubAccount document size)", () => {
    const sub = { tags_meta: [{ name: "a" }, { name: "b" }], tags: ["a", "b"] };
    assert.deepEqual(L.listPatch(sub, ["c", "d"], undefined, { max: 3 }).added, ["c"]);
    assert.equal(L.listPatch(sub, ["c"], undefined, { max: 2 }), null);
  });
});

describe("account tag list: on Contact writes", () => {
  it("a write that adds no tag reads nothing", async () => {
    const db = fakeDb({ acc1: { tags_meta: [], tags: [] } });
    const list = L.createAccountTagList({ db });
    assert.deepEqual(await list.onContactWrite(contact(["A"]), { ...contact(["a"]), first_name: "x" }), []);
    assert.deepEqual(await list.onContactWrite(contact(["A", "B"]), contact(["A"])), []);
    assert.deepEqual(await list.onContactWrite(contact(["A"]), null), []);
    assert.deepEqual(await list.onContactWrite(null, { tags: ["A"] }), [], "no sub-account");
    assert.deepEqual(db.stats, { reads: 0, writes: 0, tx: 0 });
  });

  it("a new tag is added to tags_meta and tags; existing spelling and entries kept", async () => {
    const db = fakeDb({ acc1: { name: "Acme", tags_meta: [{ id: "t1", name: "Lead", color: "#f00" }], tags: ["Lead"] } });
    const list = L.createAccountTagList({ db, now: () => Date.parse("2026-11-28T10:00:00Z") });
    assert.deepEqual(await list.onContactWrite(contact(["Lead"]), contact(["Lead", "Webinar Nov"])), ["Webinar Nov"]);
    const sub = db.docs.get("acc1");
    assert.equal(sub.name, "Acme");
    assert.deepEqual(sub.tags, ["Lead", "Webinar Nov"]);
    assert.deepEqual(sub.tags_meta.map((m) => m.name), ["Lead", "Webinar Nov"]);
    assert.equal(sub.tags_meta[0].color, "#f00");
    assert.equal(sub.tags_meta[1].created_at, "2026-11-28T10:00:00.000Z");
    // Typed again in another case on another contact: already listed, nothing read or written.
    const before = { ...db.stats };
    assert.deepEqual(await list.onContactWrite(null, contact(["webinar  nov"])), []);
    assert.deepEqual(db.stats, before);
  });

  it("a tag the list already has: one read, no write; then cached", async () => {
    const db = fakeDb({ acc1: { tags_meta: [{ name: "VIP" }], tags: ["VIP"] } });
    const list = L.createAccountTagList({ db });
    assert.deepEqual(await list.onContactWrite(null, contact(["vip"])), []);
    assert.deepEqual(await list.onContactWrite(null, contact(["VIP "])), []);
    assert.deepEqual(db.stats, { reads: 1, writes: 0, tx: 0 });
  });

  it("a big import with the same tags: one SubAccount read and one write for the whole batch", async () => {
    const db = fakeDb({ acc1: { tags_meta: [], tags: [] } });
    const list = L.createAccountTagList({ db });
    const writes = [];
    for (let i = 0; i < 500; i++) writes.push(list.onContactWrite(null, contact(["Imported Nov", i % 2 ? "lead" : "Lead"])));
    const added = (await Promise.all(writes)).flat();
    assert.deepEqual(added.sort(), ["Imported Nov", "Lead"]);
    assert.equal(db.stats.writes, 1);
    assert.ok(db.stats.reads <= 2, `reads: ${db.stats.reads}`);
    assert.deepEqual(db.docs.get("acc1").tags, ["Imported Nov", "Lead"]);
  });

  it("the cache expires: after the TTL the list is read again (a tag removed in Settings > Tags comes back)", async () => {
    let t = 0;
    const db = fakeDb({ acc1: { tags_meta: [], tags: [] } });
    const list = L.createAccountTagList({ db, now: () => t, ttlMs: 1000 });
    await list.onContactWrite(null, contact(["X"]));
    db.docs.set("acc1", { tags_meta: [], tags: [] }); // removed in Settings > Tags
    assert.deepEqual(await list.onContactWrite(null, contact(["X"])), [], "within the TTL: cached");
    t = 5000;
    assert.deepEqual(await list.onContactWrite(null, contact(["X"])), ["X"]);
    assert.deepEqual(db.docs.get("acc1").tags, ["X"]);
  });

  it("another instance added it in the meantime: the transaction sees it and writes nothing", async () => {
    const db = fakeDb({ acc1: { tags_meta: [], tags: [] } });
    const list = L.createAccountTagList({ db });
    const realGet = db.collection("SubAccount").doc("acc1").get;
    db.collection = () => ({ doc: (id) => ({ id, get: async () => { const s = await realGet(); db.docs.set("acc1", { tags_meta: [{ name: "Y" }], tags: ["Y"] }); return s; } }) });
    assert.deepEqual(await list.onContactWrite(null, contact(["y"])), []);
    assert.equal(db.stats.writes, 0);
  });

  it("a sub-account that does not exist: nothing written", async () => {
    const db = fakeDb({});
    const list = L.createAccountTagList({ db });
    assert.deepEqual(await list.onContactWrite(null, contact(["Z"], "gone")), []);
    assert.equal(db.stats.writes, 0);
  });

  it("the audit trigger's on-write step hands the write to the list keeper", async () => {
    const { addNewTagsToAccountList } = require("../src/wave/audit");
    const db = fakeDb({ acc1: { tags_meta: [], tags: [] } });
    const list = L.createAccountTagList({ db });
    assert.deepEqual(await addNewTagsToAccountList({ before: null, after: contact(["From API"]), list }), ["From API"]);
  });
});
