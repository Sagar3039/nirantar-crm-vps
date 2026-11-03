/** In-memory Firestore + module stubs shared by the tracking / campaign tests. */
const path = require("node:path");
// ---- tiny in-memory Firestore ----
const store = new Map(); // "Coll/id" -> data
const INC = Symbol("inc");
const DEL = Symbol("del");
const FieldValue = { increment: (n) => ({ [INC]: n }), delete: () => ({ [DEL]: true }) };
function applyUpdate(cur, upd) {
  const out = JSON.parse(JSON.stringify(cur));
  for (const [k, v] of Object.entries(upd)) {
    const path = k.split(".");
    let target = out;
    for (let i = 0; i < path.length - 1; i++) {
      if (!target[path[i]] || typeof target[path[i]] !== "object") target[path[i]] = {};
      target = target[path[i]];
    }
    const last = path[path.length - 1];
    if (v && typeof v === "object" && v[DEL]) { delete target[last]; continue; }
    target[last] = v && typeof v === "object" && v[INC] !== undefined ? (Number(target[last]) || 0) + v[INC] : v;
  }
  return out;
}
function docRef(coll, id) {
  const key = `${coll}/${id}`;
  return {
    id,
    async get() { const d = store.get(key); return { id, exists: store.has(key), data: () => (d ? JSON.parse(JSON.stringify(d)) : undefined), ref: docRef(coll, id) }; },
    async set(data) { store.set(key, JSON.parse(JSON.stringify(data))); },
    async create(data) { if (store.has(key)) { const e = new Error("already exists"); e.code = 6; throw e; } store.set(key, JSON.parse(JSON.stringify(data))); },
    async update(upd) { if (!store.has(key)) throw new Error("not found"); store.set(key, applyUpdate(store.get(key), upd)); },
    async delete() { store.delete(key); },
  };
}
function query(coll, filters = [], lim = Infinity) {
  return {
    where: (f, op, v) => query(coll, [...filters, [f, op, v]], lim),
    limit: (n) => query(coll, filters, n),
    async get() {
      const docs = [];
      for (const [key, data] of store) {
        if (!key.startsWith(`${coll}/`)) continue;
        const ok = filters.every(([f, op, v]) => {
          const x = data[f];
          if (op === "==") return x === v;
          if (op === "<=") return x !== undefined && x !== null && x <= v;
          if (op === "<") return x !== undefined && x !== null && x < v;
          if (op === "array-contains") return Array.isArray(x) && x.includes(v);
          return false;
        });
        if (ok) docs.push({ id: key.split("/")[1], data: () => JSON.parse(JSON.stringify(data)), ref: docRef(coll, key.split("/")[1]) });
      }
      const sliced = docs.slice(0, lim);
      return { docs: sliced, empty: !sliced.length, size: sliced.length };
    },
  };
}
let autoCounter = 0;
const fakeDb = {
  collection: (coll) => ({
    doc: (id) => docRef(coll, id === undefined ? `auto${++autoCounter}${Math.random().toString(36).slice(2, 10)}` : id),
    where: (...a) => query(coll).where(...a),
    async add(data) { const id = `auto_${store.size}_${Math.random().toString(36).slice(2, 8)}`; store.set(`${coll}/${id}`, JSON.parse(JSON.stringify(data))); return { id }; },
  }),
  async runTransaction(fn) {
    return fn({
      get: (ref) => ref.get(),
      set: (ref, data) => ref.set(data),
      update: (ref, upd) => ref.update(upd),
      delete: (ref) => ref.delete(),
    });
  },
};


function stub(rel, exports_) {
  const abs = require.resolve(path.join(__dirname, "..", rel));
  require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exports_ };
}
function stubFirestoreSdk() {
  require.cache[require.resolve("firebase-admin/firestore")] = { id: "x", filename: "x", loaded: true, exports: { FieldValue } };
}
module.exports = { store, fakeDb, FieldValue, stub, stubFirestoreSdk };
