/**
 * fakeFirestore's in-memory db, plus the query features lib/notify.js uses: where() on dotted map paths
 * ("subaccount_access.s1.role") and the "in" operator. Same `store`, so tests seed and inspect it as usual.
 */
const { store, fakeDb } = require("./fakeFirestore");

const at = (obj, path) => path.split(".").reduce((o, k) => (o === null || o === undefined ? undefined : o[k]), obj);
const clone = (v) => JSON.parse(JSON.stringify(v));

function query(coll, filters = [], lim = Infinity) {
  return {
    where: (f, op, v) => query(coll, [...filters, [f, op, v]], lim),
    limit: (n) => query(coll, filters, n),
    async get() {
      const docs = [];
      for (const [key, data] of store) {
        if (!key.startsWith(`${coll}/`)) continue;
        const id = key.slice(coll.length + 1);
        const ok = filters.every(([f, op, v]) => {
          const x = at(data, f);
          if (op === "==") return x === v;
          if (op === "in") return Array.isArray(v) && v.includes(x);
          if (op === "array-contains") return Array.isArray(x) && x.includes(v);
          if (op === "<") return x !== undefined && x !== null && x < v;
          if (op === "<=") return x !== undefined && x !== null && x <= v;
          return false;
        });
        if (ok) docs.push({ id, data: () => clone(data), ref: fakeDb.collection(coll).doc(id) });
      }
      const sliced = docs.slice(0, lim);
      return { docs: sliced, empty: !sliced.length, size: sliced.length };
    },
  };
}

const queryDb = {
  ...fakeDb,
  collection: (coll) => ({ ...fakeDb.collection(coll), where: (...a) => query(coll).where(...a) }),
};

module.exports = { queryDb, store };
