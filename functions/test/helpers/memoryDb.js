/**
 * In-memory Firestore and Cloud Storage bucket for the data-rights tests (export, deletion, legal hold).
 *
 *   const { makeDb, makeBucket, DOC_ID, FieldValue } = require("./helpers/memoryDb");
 *   const db = makeDb({ "Contact/c1": { sub_account_id: "s1" } });
 *
 * Firestore: doc get / set (merge) / update (dotted paths, FieldValue.delete()) / create / delete, subcollections,
 * add, where (== in < <= > >= array-contains array-contains-any, dotted fields), orderBy (a field or DOC_ID),
 * startAfter (values or a snapshot), limit, count().get(), getAll, runTransaction. Without orderBy, results come in
 * document-id order, as in Firestore.
 * `db.store` is the Map behind it: "Coll/id" (or "Coll/id/sub/id2") -> data.
 *
 * Transactions behave like Firestore's: reads (documents and queries) come first, writes are held back and applied
 * together at the end, and when anything the transaction read (a document, or what a query returned) was changed by
 * someone else in the meantime, the whole function runs again (up to 5 times). So two transactions running at the
 * same time (Promise.all) end as if one ran after the other, which the race tests rely on.
 */
const DOC_ID = { __docId: true };
const DEL = Symbol("delete");
const FieldValue = { delete: () => ({ [DEL]: true }) };

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const at = (obj, path) => String(path).split(".").reduce((o, k) => (o === null || o === undefined ? undefined : o[k]), obj);
const cmp = (a, b) => (a === b ? 0 : a === undefined || a === null ? -1 : b === undefined || b === null ? 1 : a < b ? -1 : 1);

function makeDb(seed = {}) {
  const store = new Map(Object.entries(seed).map(([k, v]) => [k, clone(v)]));
  let auto = 0;
  const writes = []; // every write, for "nothing else was touched" assertions: { op, path }

  function docRef(collPath, id) {
    const path = `${collPath}/${id}`;
    const ref = {
      id,
      path,
      get: async () => ({ id, exists: store.has(path), data: () => clone(store.get(path)), ref }),
      set: async (data, opts) => setSync(path, data, opts),
      create: async (data) => createSync(path, data),
      update: async (patch) => updateSync(path, patch),
      delete: async () => deleteSync(path),
      collection: (sub) => collection(`${path}/${sub}`),
    };
    return ref;
  }

  // Synchronous underneath, so a transaction applies all of its writes without anything else running in between.
  // Every write stores a new object: the object identity is the document's version.
  function setSync(path, data, opts) {
    writes.push({ op: "set", path });
    store.set(path, opts?.merge ? { ...(store.get(path) || {}), ...clone(data) } : clone(data));
  }
  function createSync(path, data) {
    if (store.has(path)) throw Object.assign(new Error("ALREADY_EXISTS"), { code: 6 });
    writes.push({ op: "create", path });
    store.set(path, clone(data));
  }
  function updateSync(path, patch) {
    if (!store.has(path)) throw Object.assign(new Error("NOT_FOUND"), { code: 5 });
    writes.push({ op: "update", path });
    const cur = clone(store.get(path));
    for (const [k, v] of Object.entries(patch)) {
      const parts = k.split(".");
      let t = cur;
      for (let i = 0; i < parts.length - 1; i++) {
        if (!t[parts[i]] || typeof t[parts[i]] !== "object") t[parts[i]] = {};
        t = t[parts[i]];
      }
      if (v && typeof v === "object" && v[DEL]) delete t[parts[parts.length - 1]];
      else t[parts[parts.length - 1]] = clone(v);
    }
    store.set(path, cur);
  }
  function deleteSync(path) {
    writes.push({ op: "delete", path });
    store.delete(path);
  }

  function query(collPath, st = { filters: [], orders: [], lim: Infinity, after: null }) {
    const q = (o) => query(collPath, { ...st, ...o });
    const depth = collPath.split("/").length + 1;
    return {
      where: (field, op, value) => q({ filters: [...st.filters, { field, op, value }] }),
      orderBy: (field, dir = "asc") => q({ orders: [...st.orders, { field, dir }] }),
      limit: (n) => q({ lim: n }),
      startAfter: (...values) => q({ after: values }),
      get: async () => run(),
      count: () => ({ get: async () => { const n = run().size; return { data: () => ({ count: n }) }; } }),
      /** The same query, run synchronously: a transaction checks at commit that its queries still return the same. */
      _run: () => run(),
    };
    function run() {
      { // (one block: the body of the old async get)
        const fieldOf = (id, data, f) => (f === DOC_ID || f === "__name__" ? id : at(data, f));
        let rows = [];
        for (const [path, data] of store) {
          if (!path.startsWith(`${collPath}/`) || path.split("/").length !== depth) continue;
          const id = path.slice(collPath.length + 1);
          const ok = st.filters.every(({ field, op, value }) => {
            const x = fieldOf(id, data, field);
            if (op === "==") return x === value;
            if (op === "in") return Array.isArray(value) && value.includes(x);
            if (op === "array-contains") return Array.isArray(x) && x.includes(value);
            if (op === "array-contains-any") return Array.isArray(x) && Array.isArray(value) && value.some((v) => x.includes(v));
            if (x === undefined || x === null) return false;
            if (op === "<") return x < value;
            if (op === "<=") return x <= value;
            if (op === ">") return x > value;
            if (op === ">=") return x >= value;
            throw new Error(`op not supported in memoryDb: ${op}`);
          });
          if (ok) rows.push({ id, data });
        }
        const orders = st.orders.length ? st.orders : [{ field: DOC_ID, dir: "asc" }];
        rows.sort((a, b) => {
          for (const o of orders) {
            const c = cmp(fieldOf(a.id, a.data, o.field), fieldOf(b.id, b.data, o.field));
            if (c) return o.dir === "desc" ? -c : c;
          }
          return cmp(a.id, b.id);
        });
        if (st.after) {
          const first = st.after[0];
          if (first && typeof first === "object" && typeof first.data === "function") {
            rows = rows.filter((r) => r.id > first.id); // a snapshot: implicit document-id order
          } else {
            rows = rows.filter((r) => {
              for (let i = 0; i < st.after.length; i++) {
                const o = orders[i];
                const c = cmp(fieldOf(r.id, r.data, o.field), st.after[i]);
                if (c) return o.dir === "desc" ? c < 0 : c > 0;
              }
              return false;
            });
          }
        }
        // _v: the stored object when the query ran, i.e. the version of the document this snapshot saw.
        const docs = rows.slice(0, st.lim).map((r) => ({ id: r.id, exists: true, data: () => clone(r.data), ref: docRef(collPath, r.id), _v: r.data }));
        return { docs, empty: docs.length === 0, size: docs.length };
      }
    }
  }

  function collection(collPath) {
    return {
      doc: (id) => docRef(collPath, id === undefined ? `auto${String(++auto).padStart(5, "0")}` : String(id)),
      add: async (data) => {
        const id = `auto${String(++auto).padStart(5, "0")}`;
        writes.push({ op: "add", path: `${collPath}/${id}` });
        store.set(`${collPath}/${id}`, clone(data));
        return { id };
      },
      ...query(collPath),
    };
  }

  /** What a query returned: each document's path and the version it saw. */
  const resultOf = (snap) => snap.docs.map((d) => [d.ref.path, d._v]);
  const sameResult = (a, b) => a.length === b.length && a.every(([p, v], i) => b[i][0] === p && b[i][1] === v);

  async function runTransaction(fn, { maxAttempts = 5 } = {}) {
    for (let attempt = 1; ; attempt++) {
      const docsRead = new Map(); // path -> the object stored there when it was read (undefined: no document)
      const queriesRead = []; // { query, result }
      const ops = [];
      const tx = {
        get: async (target) => {
          if (ops.length) throw new Error("Firestore transactions require all reads to be executed before all writes.");
          if (typeof target.where === "function") { // a query, or a whole collection
            const snap = await target.get();
            queriesRead.push({ query: target, result: resultOf(snap) });
            return snap;
          }
          if (!docsRead.has(target.path)) docsRead.set(target.path, store.get(target.path));
          return target.get();
        },
        set: (ref, data, opts) => { ops.push(() => setSync(ref.path, data, opts)); return tx; },
        update: (ref, patch) => { ops.push(() => updateSync(ref.path, patch)); return tx; },
        create: (ref, data) => { ops.push(() => createSync(ref.path, data)); return tx; },
        delete: (ref) => { ops.push(() => deleteSync(ref.path)); return tx; },
      };
      const result = await fn(tx);
      // Commit. Nothing from here to the return awaits, so no other code runs between the check and the writes.
      const changed = [...docsRead].some(([p, v]) => store.get(p) !== v)
        || queriesRead.some(({ query, result: r }) => !sameResult(resultOf(query._run()), r));
      if (!changed) {
        for (const op of ops) op();
        return result;
      }
      if (attempt >= maxAttempts) throw Object.assign(new Error("ABORTED: too much contention on these documents."), { code: 10 });
    }
  }

  return {
    store,
    writes,
    collection,
    getAll: async (...refs) => Promise.all(refs.map((r) => r.get())),
    runTransaction,
    /** ids of the documents directly in a collection */
    ids: (collPath) => [...store.keys()].filter((k) => k.startsWith(`${collPath}/`) && k.split("/").length === collPath.split("/").length + 1).map((k) => k.slice(collPath.length + 1)).sort(),
  };
}

/**
 * For race tests: the next read (a document get, or a query) of `collName` through `db.collection`, after `skip`
 * others, reads as usual, then waits until `release()` before handing its snapshot back. `reached` resolves when it is
 * waiting. So a
 * transaction can be stopped right after its reads, someone else can change things, and then it carries on to its
 * commit (where memoryDb notices and runs it again, as Firestore would). `restore()` puts db.collection back.
 */
function pauseAfterRead(db, collName, { skip = 0 } = {}) {
  const original = db.collection;
  let signal;
  let open;
  const reached = new Promise((r) => { signal = r; });
  const gate = new Promise((r) => { open = r; });
  let armed = true;
  let toSkip = skip;
  const pause = async (snap) => {
    if (armed && toSkip-- <= 0) { armed = false; signal(); await gate; }
    return snap;
  };
  const wrapQuery = (q) => ({
    ...q,
    where: (...a) => wrapQuery(q.where(...a)),
    orderBy: (...a) => wrapQuery(q.orderBy(...a)),
    limit: (n) => wrapQuery(q.limit(n)),
    startAfter: (...a) => wrapQuery(q.startAfter(...a)),
    get: async () => pause(await q.get()),
  });
  db.collection = (name) => {
    const c = original(name);
    if (name !== collName) return c;
    return {
      ...wrapQuery(c),
      add: c.add,
      doc: (id) => { const r = c.doc(id); return { ...r, get: async () => pause(await r.get()) }; },
    };
  };
  return { reached, release: () => open(), restore: () => { db.collection = original; } };
}

/** Cloud Storage bucket: just the calls the export and the purge make. `bucket.objects` is name -> { data, metadata }. */
function makeBucket({ name = "test-bucket", canSign = true, pageSize = 1000 } = {}) {
  const objects = new Map();
  const calls = { combine: 0, deleteFiles: [], signed: [] };
  const bucket = {
    name,
    objects,
    calls,
    canSign,
    failNext: null, // { method, error } - the next call of that method throws once
    file(path) {
      const fail = (method) => {
        if (bucket.failNext?.method === method) {
          const e = bucket.failNext.error;
          bucket.failNext = null;
          throw e;
        }
      };
      return {
        name: path,
        get metadata() { return objects.get(path)?.metadata || {}; },
        save: async (data, opts = {}) => {
          fail("save");
          objects.set(path, { data: Buffer.from(data), metadata: { size: String(Buffer.byteLength(data)), contentType: opts.contentType || null, metadata: {} } });
        },
        exists: async () => [objects.has(path)],
        delete: async () => { objects.delete(path); },
        download: async () => [objects.get(path).data],
        getMetadata: async () => [objects.get(path).metadata],
        setMetadata: async (m) => {
          const o = objects.get(path);
          o.metadata = { ...o.metadata, ...m, metadata: { ...(o.metadata.metadata || {}), ...(m.metadata || {}) } };
        },
        getSignedUrl: async (opts) => {
          if (!bucket.canSign) throw new Error("Permission 'iam.serviceAccounts.signBlob' denied");
          calls.signed.push({ path, ...opts });
          return [`https://storage.example/signed/${encodeURIComponent(path)}?expires=${opts.expires}`];
        },
      };
    },
    combine: async (sources, destination) => {
      if (bucket.failNext?.method === "combine") {
        const e = bucket.failNext.error;
        bucket.failNext = null;
        throw e;
      }
      if (sources.length > 32) throw new Error("compose accepts at most 32 sources");
      calls.combine += 1;
      const data = Buffer.concat(sources.map((s) => {
        if (!objects.has(s.name)) throw new Error(`compose source missing: ${s.name}`);
        return objects.get(s.name).data;
      }));
      objects.set(destination.name, { data, metadata: { size: String(data.length), metadata: {} } });
    },
    deleteFiles: async ({ prefix }) => {
      if (bucket.failNext?.method === "deleteFiles") {
        const e = bucket.failNext.error;
        bucket.failNext = null;
        throw e;
      }
      calls.deleteFiles.push(prefix);
      for (const k of [...objects.keys()]) if (k.startsWith(prefix)) objects.delete(k);
    },
    getFiles: async ({ prefix, pageToken }) => {
      const names = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
      const start = pageToken ? Number(pageToken) : 0;
      const page = names.slice(start, start + pageSize).map((n) => bucket.file(n));
      const next = start + pageSize < names.length ? { pageToken: String(start + pageSize) } : null;
      return [page, next];
    },
    names: (prefix = "") => [...objects.keys()].filter((k) => k.startsWith(prefix)).sort(),
  };
  return bucket;
}

/** Reads a zip the way an unzip tool does: end record -> central directory -> each entry (inflated, CRC checked). */
function readZip(buf) {
  const zlib = require("node:zlib");
  const { crc32 } = require("../../src/dataRights/zip");
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error("no end-of-central-directory record");
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  const files = {};
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("bad central directory entry");
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const offset = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nameLen).toString("utf8");
    if (buf.readUInt32LE(offset) !== 0x04034b50) throw new Error(`bad local header for ${name}`);
    const lNameLen = buf.readUInt16LE(offset + 26);
    const lExtraLen = buf.readUInt16LE(offset + 28);
    const start = offset + 30 + lNameLen + lExtraLen;
    const data = zlib.inflateRawSync(buf.slice(start, start + csize));
    if (data.length !== usize) throw new Error(`size mismatch for ${name}`);
    if (crc32(data) !== crc) throw new Error(`crc mismatch for ${name}`);
    files[name] = data;
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

const ndjson = (buf) => buf.toString("utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

module.exports = { makeDb, makeBucket, readZip, ndjson, pauseAfterRead, DOC_ID, FieldValue, DEL };
