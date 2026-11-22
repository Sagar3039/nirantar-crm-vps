/** Small in-memory Firestore for the agency-* tests: where (== < <= > >=), orderBy, startAfter, limit, merge, tx, batch. */
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

function makeAgencyDb() {
  const store = new Map();
  let n = 0;

  const snapOf = (coll, id) => {
    const key = `${coll}/${id}`;
    const exists = store.has(key);
    return { id, exists, data: () => clone(store.get(key)), ref: docRef(coll, id) };
  };

  function docRef(coll, id) {
    const key = `${coll}/${id}`;
    return {
      id,
      async get() { return snapOf(coll, id); },
      async set(d, opts) {
        const base = opts && opts.merge && store.has(key) ? store.get(key) : {};
        store.set(key, clone({ ...base, ...d }));
      },
      async update(d) {
        if (!store.has(key)) throw new Error("not found");
        store.set(key, clone({ ...store.get(key), ...d }));
      },
      async delete() { store.delete(key); },
    };
  }

  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

  function query(coll, st = { filters: [], order: [], after: null, lim: Infinity }) {
    const next = (patch) => query(coll, { ...st, ...patch });
    return {
      where: (f, op, v) => next({ filters: [...st.filters, [f, op, v]] }),
      orderBy: (f, dir = "asc") => next({ order: [...st.order, [typeof f === "string" ? f : "__name__", dir]] }),
      startAfter: (v) => next({ after: v }),
      limit: (x) => next({ lim: x }),
      async get() {
        let docs = [];
        for (const [k, v] of store) {
          if (!k.startsWith(`${coll}/`)) continue;
          const id = k.slice(coll.length + 1);
          if (id.includes("/")) continue;
          const ok = st.filters.every(([f, op, val]) => {
            const x = v[f];
            switch (op) {
              case "==": return x === val;
              case ">": return x !== undefined && x > val;
              case ">=": return x !== undefined && x >= val;
              case "<": return x !== undefined && x < val;
              case "<=": return x !== undefined && x <= val;
              case "array-contains": return Array.isArray(x) && x.includes(val);
              case "in": return Array.isArray(val) && val.includes(x);
              default: return false;
            }
          });
          if (ok) docs.push({ id, v });
        }
        const order = st.order.length ? st.order : [["__name__", "asc"]];
        const valOf = (d, f) => (f === "__name__" ? d.id : d.v[f]);
        docs.sort((a, b) => {
          for (const [f, dir] of order) {
            const c = cmp(valOf(a, f), valOf(b, f));
            if (c) return dir === "desc" ? -c : c;
          }
          return cmp(a.id, b.id);
        });
        if (st.after !== null && st.after !== undefined) {
          const afterId = typeof st.after === "object" ? st.after.id : null;
          if (afterId) {
            const i = docs.findIndex((d) => d.id === afterId);
            docs = i >= 0 ? docs.slice(i + 1) : docs;
          } else {
            const [f, dir] = order[0];
            docs = docs.filter((d) => (dir === "desc" ? cmp(valOf(d, f), st.after) < 0 : cmp(valOf(d, f), st.after) > 0));
          }
        }
        const sliced = docs.slice(0, st.lim).map((d) => snapOf(coll, d.id));
        return { docs: sliced, empty: sliced.length === 0, size: sliced.length };
      },
    };
  }

  const db = {
    store,
    collection: (coll) => ({
      doc: (id) => docRef(coll, id === undefined ? `auto${++n}` : id),
      async add(d) { const id = `auto${++n}`; store.set(`${coll}/${id}`, clone(d)); return docRef(coll, id); },
      ...query(coll),
    }),
    async runTransaction(fn) {
      return fn({
        get: (r) => r.get(),
        set: (r, d, o) => r.set(d, o),
        update: (r, d) => r.update(d),
        delete: (r) => r.delete(),
      });
    },
    batch() {
      const ops = [];
      return {
        set: (r, d, o) => ops.push(() => r.set(d, o)),
        delete: (r) => ops.push(() => r.delete()),
        async commit() { for (const op of ops) await op(); },
      };
    },
  };
  return db;
}

module.exports = { makeAgencyDb };
