/** In-memory Firestore + module stubs shared by the tracking / campaign tests. */
const path = require("node:path");
// ---- tiny in-memory Firestore ----
let store = new Map(); // "Coll/id" -> data (bindStore: share another Map, e.g. the page tests' web SDK fake)
/** Optional observers (page tests): onWrite(kind, key, data) after each write, onRead(coll, n) after each query. */
const hooks = { onWrite: null, onRead: null };
function bindStore(map) { store = map; }
const INC = Symbol("inc");
const DEL = Symbol("del");
const FieldValue = { increment: (n) => ({ [INC]: n }), delete: () => ({ [DEL]: true }) };
// FieldPath.documentId(): orderBy it sorts by document id; startAfter(id) then takes the id itself.
const FieldPath = { documentId: () => "__name__" };
// arrayUnion / arrayRemove sentinels (update() only, like increment / delete).
const ARR_ADD = Symbol("arrayUnion");
const ARR_REM = Symbol("arrayRemove");
FieldValue.arrayUnion = (...vals) => ({ [ARR_ADD]: vals });
FieldValue.arrayRemove = (...vals) => ({ [ARR_REM]: vals });
const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function applyArrayOp(current, v) {
  const list = Array.isArray(current) ? current : [];
  if (v[ARR_REM]) return list.filter((x) => !v[ARR_REM].some((r) => sameValue(r, x)));
  return [...list, ...v[ARR_ADD].filter((a) => !list.some((x) => sameValue(a, x)))];
}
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
    if (v && typeof v === "object" && (v[ARR_ADD] || v[ARR_REM])) { target[last] = applyArrayOp(target[last], v); continue; }
    target[last] = v && typeof v === "object" && v[INC] !== undefined ? (Number(target[last]) || 0) + v[INC] : v;
  }
  return out;
}
function docRef(coll, id) {
  const key = `${coll}/${id}`;
  return {
    id,
    async get() { const d = store.get(key); return { id, exists: store.has(key), data: () => (d ? JSON.parse(JSON.stringify(d)) : undefined), ref: docRef(coll, id) }; },
    async set(data, opts) { store.set(key, opts?.merge ? applyUpdate(store.get(key) || {}, data) : JSON.parse(JSON.stringify(data))); hooks.onWrite?.("set", key, data); },
    async create(data) { if (store.has(key)) { const e = new Error("already exists"); e.code = 6; throw e; } store.set(key, JSON.parse(JSON.stringify(data))); },
    async update(upd) { if (!store.has(key)) throw new Error("not found"); store.set(key, applyUpdate(store.get(key), upd)); hooks.onWrite?.("update", key, upd); },
    async delete() { store.delete(key); hooks.onWrite?.("delete", key, null); },
  };
}
const fieldOf = (data, f) => (f in data ? data[f] : f.split(".").reduce((o, k) => (o && typeof o === "object" ? o[k] : undefined), data));
function query(coll, filters = [], lim = Infinity, order = [], after = null) {
  return {
    where: (f, op, v) => query(coll, [...filters, [f, op, v]], lim, order, after),
    limit: (n) => query(coll, filters, n, order, after),
    orderBy: (f, dir = "asc") => query(coll, filters, lim, [...order, [f, dir]], after),
    startAfter: (doc) => query(coll, filters, lim, order, typeof doc === "string" ? doc : doc.id),
    // Aggregation: query.count().get() -> { data: () => ({ count }) } (limit applies, like Firestore).
    count: () => ({ async get() { const s = await query(coll, filters, lim, order).get({ silent: true }); return { data: () => ({ count: s.size }) }; } }),
    async get({ silent = false } = {}) {
      const docs = [];
      for (const [key, data] of store) {
        if (!key.startsWith(`${coll}/`)) continue;
        const ok = filters.every(([f, op, v]) => {
          const x = fieldOf(data, f);
          if (op === "==") return x === v;
          if (op === "<=") return x !== undefined && x !== null && x <= v;
          if (op === "<") return x !== undefined && x !== null && x < v;
          if (op === ">") return x !== undefined && x !== null && x > v;
          if (op === ">=") return x !== undefined && x !== null && x >= v;
          if (op === "in") return Array.isArray(v) && v.includes(x);
          if (op === "array-contains") return Array.isArray(x) && x.includes(v);
          if (op === "array-contains-any") return Array.isArray(x) && Array.isArray(v) && v.some((y) => x.includes(y));
          return false;
        });
        if (ok) docs.push({ id: key.split("/")[1], data: () => JSON.parse(JSON.stringify(data)), ref: docRef(coll, key.split("/")[1]) });
      }
      for (const [f, dir] of [...order].reverse()) {
        docs.sort((a, b) => { const x = f === "__name__" ? a.id : a.data()[f]; const y = f === "__name__" ? b.id : b.data()[f]; const c = x === y ? 0 : x === undefined || x === null ? -1 : y === undefined || y === null ? 1 : x < y ? -1 : 1; return dir === "desc" ? -c : c; });
      }
      const from = after === null ? 0 : docs.findIndex((d) => d.id === after) + 1;
      const sliced = docs.slice(from, from + lim);
      if (!silent) hooks.onRead?.(coll, sliced.length);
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
      set: (ref, data, opts) => ref.set(data, opts),
      create: (ref, data) => ref.create(data),
      update: (ref, upd) => ref.update(upd),
      delete: (ref) => ref.delete(),
    });
  },
  // Write batch: ops run in order on commit(). batchLog records the op count of every commit (tests check limits).
  batch() {
    const ops = [];
    return {
      set: (ref, data, opts) => { ops.push(() => ref.set(data, opts)); },
      create: (ref, data) => { ops.push(() => ref.create(data)); },
      update: (ref, upd) => { ops.push(() => ref.update(upd)); },
      delete: (ref) => { ops.push(() => ref.delete()); },
      async commit() { batchLog.push(ops.length); for (const op of ops) await op(); },
    };
  },
};
const batchLog = [];


function stub(rel, exports_) {
  const abs = require.resolve(path.join(__dirname, "..", rel));
  require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exports_ };
}
function stubFirestoreSdk() {
  require.cache[require.resolve("firebase-admin/firestore")] = { id: "x", filename: "x", loaded: true, exports: { FieldValue, FieldPath } };
}
module.exports = { store, fakeDb, FieldValue, FieldPath, stub, stubFirestoreSdk, batchLog, bindStore, hooks };
