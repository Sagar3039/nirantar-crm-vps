/**
 * A small Firestore-compatible document store over PostgreSQL, for the modules whose Firebase logic is vendored
 * unchanged (documents, reputation, live chat, AI agents, WhatsApp / Meta). Their collections are tables shaped
 *   (parent_id text, id text, sub_account_id text, doc jsonb, created_at, updated_at)   PRIMARY KEY (parent_id, id)
 * with a GIN (doc jsonb_path_ops) index, created by server/migrations/95x_apps_*.sql (docs/vps/APPS.md).
 *
 * Supported (the subset the vendored code uses):
 *   db.collection(name).doc(id?) / .add(data) / .where(f, op, v) / .orderBy(f, dir) / .limit(n) / .offset(n) / .get()
 *   / .count().get() ;  ref.get() / set(data, { merge }) / create(data) / update(patch) / delete() / ref.collection(sub)
 *   db.runTransaction(fn)  (SELECT ... FOR UPDATE on reads; writes applied in the same PostgreSQL transaction)
 *   db.batch()             (set / update / delete / commit in one transaction)
 *   db.getAll(...refs)
 *   FieldValue.serverTimestamp() / increment(n) / arrayUnion(...) / arrayRemove(...) / delete()
 *   where ops: == != < <= > >= in not-in array-contains array-contains-any ; dotted field paths
 * Values: Date / Timestamp are stored as ISO strings (what the Firestore export loader writes too), serverTimestamp
 * is the current ISO time. Reads return plain JSON.
 *
 * Read-only "virtual" collections map Firestore names onto the typed VPS tables (SubAccount, Users, Agency, Contact):
 * passed in by the caller (src/apps/store.js) as { get(id), query(filters, limit) }.
 */
"use strict";

const crypto = require("node:crypto");

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
function autoId(n = 20) {
  let out = "";
  while (out.length < n) for (const b of crypto.randomBytes(n * 2)) { if (b < 248) out += ALPHABET[b % 62]; if (out.length === n) break; }
  return out;
}

/* ---- FieldValue / Timestamp --------------------------------------------------------------------------------------- */

class Sentinel {
  constructor(kind, arg) { this.kind = kind; this.arg = arg; }
}
const FieldValue = {
  serverTimestamp: () => new Sentinel("ts"),
  increment: (n) => new Sentinel("inc", Number(n) || 0),
  arrayUnion: (...v) => new Sentinel("union", v),
  arrayRemove: (...v) => new Sentinel("remove", v),
  delete: () => new Sentinel("delete"),
};
class Timestamp {
  constructor(seconds, nanoseconds = 0) { this.seconds = seconds; this.nanoseconds = nanoseconds; }
  static now() { return Timestamp.fromMillis(Date.now()); }
  static fromMillis(ms) { return new Timestamp(Math.floor(ms / 1000), (ms % 1000) * 1e6); }
  static fromDate(d) { return Timestamp.fromMillis(d.getTime()); }
  toMillis() { return this.seconds * 1000 + Math.floor(this.nanoseconds / 1e6); }
  toDate() { return new Date(this.toMillis()); }
  toISOString() { return this.toDate().toISOString(); }
  toJSON() { return this.toISOString(); }
}

class StoreError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/* ---- plain JSON values -------------------------------------------------------------------------------------------- */

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v) && !(v instanceof Sentinel) && !(v instanceof Date) && !(v instanceof Timestamp);

/** Value -> JSON-safe value (Dates / Timestamps to ISO, undefined dropped). Sentinels must be resolved before. */
function plain(v, now) {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (v instanceof Sentinel) {
    if (v.kind === "ts") return now;
    if (v.kind === "inc") return v.arg;
    if (v.kind === "union") return v.arg.map((x) => plain(x, now));
    if (v.kind === "remove") return [];
    return undefined;
  }
  if (v instanceof Date) return Number.isFinite(v.getTime()) ? v.toISOString() : null;
  if (v instanceof Timestamp || (v && typeof v.toDate === "function" && typeof v.toMillis === "function")) return new Date(v.toMillis()).toISOString();
  if (Buffer.isBuffer(v)) return v.toString("base64");
  if (Array.isArray(v)) return v.map((x) => { const p = plain(x, now); return p === undefined ? null : p; });
  if (typeof v === "object") {
    const out = {};
    for (const [k, x] of Object.entries(v)) {
      const p = plain(x, now);
      if (p !== undefined) out[k] = p;
    }
    return out;
  }
  if (typeof v === "number" && !Number.isFinite(v)) return null;
  return v;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Applies one value (maybe a sentinel) at `path` (array of keys) of `target` (mutated). */
function applyAt(target, path, value, now) {
  let cur = target;
  for (let i = 0; i < path.length - 1; i++) {
    if (!isPlainObject(cur[path[i]])) cur[path[i]] = {};
    cur = cur[path[i]];
  }
  const key = path[path.length - 1];
  if (value instanceof Sentinel) {
    if (value.kind === "delete") { delete cur[key]; return; }
    if (value.kind === "ts") { cur[key] = now; return; }
    if (value.kind === "inc") { cur[key] = (typeof cur[key] === "number" ? cur[key] : 0) + value.arg; return; }
    const arr = Array.isArray(cur[key]) ? cur[key].slice() : [];
    const vals = value.arg.map((x) => plain(x, now));
    if (value.kind === "union") { for (const x of vals) if (!arr.some((y) => same(x, y))) arr.push(x); cur[key] = arr; return; }
    if (value.kind === "remove") { cur[key] = arr.filter((y) => !vals.some((x) => same(x, y))); return; }
  }
  const p = plain(value, now);
  if (p === undefined) return;
  cur[key] = p;
}

/** Deep merge (set with { merge: true }): maps merge, everything else replaces. */
function mergeInto(target, data, now, path = []) {
  for (const [k, v] of Object.entries(data || {})) {
    if (isPlainObject(v)) {
      if (!isPlainObject(target[k])) target[k] = {};
      mergeInto(target[k], v, now, [...path, k]);
    } else {
      applyAt(target, [k], v, now);
    }
  }
  return target;
}

/** set without merge: sentinels resolved against an empty document. */
function fresh(data, now) {
  return mergeInto({}, data, now);
}

/** update(patch): dotted keys are paths. */
function applyUpdate(doc, patch, now) {
  const out = JSON.parse(JSON.stringify(doc || {}));
  for (const [k, v] of Object.entries(patch || {})) {
    applyAt(out, String(k).split("."), v, now);
  }
  return out;
}

function getPath(doc, field) {
  let cur = doc;
  for (const k of String(field).split(".")) {
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
    cur = cur[k];
  }
  return cur;
}

/* ---- snapshots ---------------------------------------------------------------------------------------------------- */

class DocSnap {
  constructor(ref, data, row = null) {
    this.ref = ref;
    this.id = ref.id;
    this._data = data;
    this.exists = data !== null && data !== undefined;
    this.createTime = row?.created_at ? Timestamp.fromDate(new Date(row.created_at)) : undefined;
    this.updateTime = row?.updated_at ? Timestamp.fromDate(new Date(row.updated_at)) : undefined;
  }
  data() { return this.exists ? JSON.parse(JSON.stringify(this._data)) : undefined; }
  get(field) { return this.exists ? getPath(this._data, field) : undefined; }
}
class QuerySnap {
  constructor(docs) { this.docs = docs; this.size = docs.length; this.empty = docs.length === 0; }
  forEach(fn) { this.docs.forEach(fn); }
}

/* ---- the store ---------------------------------------------------------------------------------------------------- */

const IDENT = /^[a-z_][a-z0-9_]*$/;

/**
 * createStore(pool, { collections: { Name: "table" | { table, subcollections: { messages: "table2" }, sealed: ["field"] } },
 *   virtual, actor, sealer })
 * `sealed` top-level fields (tokens, secrets) are stored as "sealed:<CREDENTIALS_KEY ciphertext of the JSON value>" and
 * read back in clear; `sealer()` returns the secret box (src/lib/secretBox.js). They cannot be queried on.
 */
function createStore(pool, { collections = {}, virtual = {}, actor = { type: "system", source: "apps" }, clock = () => Date.now(), sealer = () => null } = {}) {
  const nowIso = () => new Date(clock()).toISOString();
  const tables = new Map(); // "Name" or "Parent/sub" -> table
  const sealedOf = new Map(); // table -> [fields]
  for (const [name, spec] of Object.entries(collections)) {
    const t = typeof spec === "string" ? spec : spec.table;
    if (!IDENT.test(t)) throw new Error(`bad table ${t}`);
    tables.set(name, t);
    if (typeof spec === "object" && Array.isArray(spec.sealed) && spec.sealed.length) sealedOf.set(t, spec.sealed);
    for (const [sub, st] of Object.entries((typeof spec === "object" && spec.subcollections) || {})) {
      if (!IDENT.test(st)) throw new Error(`bad table ${st}`);
      tables.set(`${name}/${sub}`, st);
    }
  }

  /** The table of a collection path ("Document", "ChatSession/<id>/messages"). -> { table, parentId, parentRef, key } */
  function resolve(collPath) {
    const parts = String(collPath).split("/");
    if (parts[0] === "__group__") {
      const key = [...tables.keys()].find((k) => k.endsWith(`/${parts[1]}`));
      if (!key) throw new StoreError("unimplemented", `Collection group ${parts[1]} is not on the VPS.`);
      return { table: tables.get(key), group: key.split("/"), key };
    }
    if (parts.length === 1) {
      const table = tables.get(parts[0]);
      if (!table && !virtual[parts[0]]) throw new StoreError("unimplemented", `Collection ${parts[0]} is not on the VPS.`);
      return { table, parentId: "", key: parts[0], virtual: !table ? virtual[parts[0]] : null };
    }
    if (parts.length === 3) {
      const key = `${parts[0]}/${parts[2]}`;
      const table = tables.get(key);
      if (!table) throw new StoreError("unimplemented", `Collection ${key} is not on the VPS.`);
      return { table, parentId: parts[1], key, parentColl: parts[0] };
    }
    throw new StoreError("unimplemented", `Nested path ${collPath} is not supported.`);
  }

  async function withClient(client, fn) {
    if (client) return fn(client);
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('crm.actor', $1, true)", [JSON.stringify(actor)]);
      const out = await fn(c);
      await c.query("COMMIT");
      return out;
    } catch (err) {
      await c.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      c.release();
    }
  }

  async function subOf(client, ref, doc) {
    if (doc && typeof doc.sub_account_id === "string" && doc.sub_account_id) return doc.sub_account_id;
    if (ref.parent.parentDoc) {
      const p = ref.parent.parentDoc;
      const pt = tables.get(p.parent.path);
      if (pt) {
        const { rows } = await client.query(`SELECT sub_account_id FROM ${pt} WHERE parent_id = '' AND id = $1`, [p.id]);
        return rows[0]?.sub_account_id || null;
      }
    }
    return null;
  }

  const SEALED = "sealed:";
  function sealDoc(table, doc) {
    const fields = sealedOf.get(table);
    if (!fields || !doc) return doc;
    const out = { ...doc };
    for (const f of fields) {
      const v = out[f];
      if (v === undefined || v === null || v === "" || (typeof v === "string" && v.startsWith(SEALED))) continue;
      const box = sealer();
      if (!box || !box.configured) throw new StoreError("failed-precondition", "CREDENTIALS_KEY is not set: secrets cannot be stored.");
      out[f] = SEALED + box.seal(JSON.stringify(v));
    }
    return out;
  }
  function openDoc(table, doc) {
    const fields = sealedOf.get(table);
    if (!fields || !doc) return doc;
    const out = { ...doc };
    for (const f of fields) {
      const v = out[f];
      if (typeof v !== "string" || !v.startsWith(SEALED)) continue;
      try {
        const box = sealer();
        out[f] = box && box.configured ? JSON.parse(box.open(v.slice(SEALED.length))) : null;
      } catch {
        out[f] = null; // another key (rotation not finished, other environment): as if missing
      }
    }
    return out;
  }
  const openRow = (table, row) => (row && sealedOf.has(table) ? { ...row, doc: openDoc(table, row.doc) } : row);

  async function readRow(client, ref, { lock = false } = {}) {
    const r = resolve(ref.parent.path);
    if (r.virtual) {
      const d = await r.virtual.get(ref.id, client || pool);
      return d ? { doc: d } : null;
    }
    const q = `SELECT doc, created_at, updated_at FROM ${r.table} WHERE parent_id = $1 AND id = $2${lock ? " FOR UPDATE" : ""}`;
    const { rows } = await (client || pool).query(q, [r.parentId, ref.id]);
    return openRow(r.table, rows[0] || null);
  }

  async function writeRow(client, ref, doc) {
    const r = resolve(ref.parent.path);
    if (r.virtual) throw new StoreError("permission-denied", `${r.key} is read-only here (written through its own VPS module).`);
    const sub = await subOf(client, ref, doc);
    await client.query(
      `INSERT INTO ${r.table} (parent_id, id, sub_account_id, doc) VALUES ($1, $2, $3, $4)
       ON CONFLICT (parent_id, id) DO UPDATE SET doc = EXCLUDED.doc, sub_account_id = EXCLUDED.sub_account_id, updated_at = now()`,
      [r.parentId, ref.id, sub, sealDoc(r.table, doc)],
    );
  }

  async function deleteRow(client, ref) {
    const r = resolve(ref.parent.path);
    if (r.virtual) throw new StoreError("permission-denied", `${r.key} is read-only here.`);
    await client.query(`DELETE FROM ${r.table} WHERE parent_id = $1 AND id = $2`, [r.parentId, ref.id]);
  }

  // One write op against a client: { type: set | create | update | delete, ref, data, merge }
  async function applyOp(client, op) {
    const now = nowIso();
    const vr = resolve(op.ref.parent.path);
    if (vr.virtual) {
      // Typed VPS tables (Contact, Activity): the caller's adapter writes them through their own module.
      if (!vr.virtual.write) throw new StoreError("permission-denied", `${vr.key} is read-only here (written through its own VPS module).`);
      const data = op.type === "delete" ? null : plain(op.data, now);
      return vr.virtual.write({ type: op.type, id: op.ref.id, data, merge: Boolean(op.merge), now }, client);
    }
    if (op.type === "delete") return deleteRow(client, op.ref);
    const row = await readRow(client, op.ref, { lock: true });
    const cur = row ? row.doc : null;
    let next;
    if (op.type === "create") {
      if (cur) throw new StoreError("already-exists", `Document ${op.ref.path} already exists.`);
      next = fresh(op.data, now);
    } else if (op.type === "set") {
      next = op.merge ? mergeInto(JSON.parse(JSON.stringify(cur || {})), op.data, now) : fresh(op.data, now);
    } else {
      if (!cur) { const e = new StoreError("not-found", `No document to update: ${op.ref.path}`); e.code = 5; e.status = "NOT_FOUND"; throw e; }
      next = applyUpdate(cur, op.data, now);
    }
    await writeRow(client, op.ref, next);
  }

  /* ---- queries ---- */

  function jsonAt(field, value) {
    const keys = String(field).split(".");
    let v = value;
    for (let i = keys.length - 1; i >= 0; i--) v = { [keys[i]]: v };
    return v;
  }
  const pathSql = (field, n) => `doc #> $${n}::text[]`;

  async function runQuery(client, q, { lock = false } = {}) {
    const r = resolve(q.collPath);
    if (r.virtual) {
      const docs = await r.virtual.query(q.filters, q.limitN, client || pool);
      return docs.map((d) => new DocSnap(new DocRef(new CollRef(q.collPath), d.id), d));
    }
    const params = r.group ? [] : [r.parentId];
    const where = r.group ? ["true"] : ["parent_id = $1"];
    const add = (v) => { params.push(v); return params.length; };
    for (const { field, op, value } of q.filters) {
      if (field === "__name__" || field === "id") {
        if (op === "==") where.push(`id = $${add(String(value?.id ?? value))}`);
        else if (op === "in") where.push(`id = ANY($${add((value || []).map((v) => String(v?.id ?? v)))}::text[])`);
        else throw new StoreError("unimplemented", `Unsupported id filter ${op}`);
        continue;
      }
      const v = plain(value, nowIso());
      const path = String(field).split(".");
      if (field === "sub_account_id" && op === "==") { where.push(`sub_account_id = $${add(v)}`); continue; }
      if (op === "==") {
        if (v === null) where.push(`(${pathSql(field, add(path))} IS NULL OR ${pathSql(field, params.length)} = 'null'::jsonb)`);
        else where.push(`doc @> $${add(JSON.stringify(jsonAt(field, v)))}::jsonb`);
      } else if (op === "!=") {
        where.push(`(${pathSql(field, add(path))} IS NOT NULL AND ${pathSql(field, params.length)} <> $${add(JSON.stringify(v))}::jsonb)`);
      } else if (op === "array-contains") {
        where.push(`doc @> $${add(JSON.stringify(jsonAt(field, [v])))}::jsonb`);
      } else if (op === "array-contains-any") {
        const ors = (v || []).map((x) => `doc @> $${add(JSON.stringify(jsonAt(field, [x])))}::jsonb`);
        where.push(ors.length ? `(${ors.join(" OR ")})` : "false");
      } else if (op === "in" || op === "not-in") {
        const ors = (v || []).map((x) => `doc @> $${add(JSON.stringify(jsonAt(field, x)))}::jsonb`);
        if (op === "in") where.push(ors.length ? `(${ors.join(" OR ")})` : "false");
        else where.push(`(${pathSql(field, add(path))} IS NOT NULL${ors.length ? ` AND NOT (${ors.join(" OR ")})` : ""})`);
      } else if (["<", "<=", ">", ">="].includes(op)) {
        const n = add(path);
        // Firestore compares within one type only.
        const t = typeof v === "number" ? "number" : typeof v === "boolean" ? "boolean" : "string";
        where.push(`(jsonb_typeof(${pathSql(field, n)}) = '${t}' AND ${pathSql(field, n)} ${op} $${add(JSON.stringify(v))}::jsonb)`);
      } else {
        throw new StoreError("unimplemented", `Unsupported operator ${op}`);
      }
    }
    const order = [];
    for (const { field, dir } of q.orders) {
      if (field === "__name__" || field === "id") { order.push(`id ${dir === "desc" ? "DESC" : "ASC"}`); continue; }
      const n = add(String(field).split("."));
      where.push(`${pathSql(field, n)} IS NOT NULL`);
      order.push(`${pathSql(field, n)} ${dir === "desc" ? "DESC" : "ASC"}`);
    }
    if (q.startAfterValues) {
      // startAfter(value) on the first orderBy; startAfter(value, id) when the second orderBy is the document id
      // (orderBy(f).orderBy("__name__"), same direction) compares the pair, so ties on `value` page correctly.
      const o = q.orders[0];
      const isName = (f) => f === "__name__" || f === "id";
      const lhs = (f) => (isName(f) ? "to_jsonb(id)" : pathSql(f, add(String(f).split("."))));
      const cmp = o?.dir === "desc" ? "<" : ">";
      const o2 = q.orders[1];
      if (o && o2 && isName(o2.field) && !isName(o.field) && o2.dir === o.dir && q.startAfterValues.length > 1) {
        where.push(`(${lhs(o.field)}, to_jsonb(id)) ${cmp} ($${add(JSON.stringify(plain(q.startAfterValues[0], nowIso())))}::jsonb, $${add(JSON.stringify(String(q.startAfterValues[1])))}::jsonb)`);
      } else if (o) where.push(`${lhs(o.field)} ${cmp} $${add(JSON.stringify(plain(q.startAfterValues[0], nowIso())))}::jsonb`);
    }
    order.push(`id ${q.orders[0]?.dir === "desc" ? "DESC" : "ASC"}`);
    let sql = `SELECT parent_id, id, doc, created_at, updated_at FROM ${r.table} WHERE ${where.join(" AND ")} ORDER BY ${order.join(", ")}`;
    if (q.limitN != null) sql += ` LIMIT ${Math.max(0, Math.floor(Number(q.limitN)))}`;
    if (q.offsetN) sql += ` OFFSET ${Math.max(0, Math.floor(Number(q.offsetN)))}`;
    if (q.countOnly) sql = `SELECT count(*)::int AS n FROM (${sql}) x`;
    else if (lock) sql += " FOR UPDATE";
    const { rows: raw } = await (client || pool).query(sql, params);
    if (q.countOnly) return raw[0].n;
    const rows = sealedOf.has(r.table) ? raw.map((row) => openRow(r.table, row)) : raw;
    if (r.group) {
      const [parentColl, sub] = r.group;
      return rows.map((row) => new DocSnap(new DocRef(new CollRef(`${parentColl}/${row.parent_id}/${sub}`, new DocRef(new CollRef(parentColl), row.parent_id)), row.id), row.doc, row));
    }
    const coll = new CollRef(q.collPath);
    return rows.map((row) => new DocSnap(new DocRef(coll, row.id), row.doc, row));
  }

  /* ---- references ---- */

  class Query {
    constructor(collPath, state = {}) {
      this.collPath = collPath;
      this.filters = state.filters || [];
      this.orders = state.orders || [];
      this.limitN = state.limitN ?? null;
      this.offsetN = state.offsetN ?? 0;
      this.startAfterValues = state.startAfterValues || null;
    }
    _with(patch) { return new Query(this.collPath, { ...this, ...patch }); }
    where(field, op, value) {
      if (field && typeof field === "object" && field.field) return this._with({ filters: [...this.filters, field] });
      return this._with({ filters: [...this.filters, { field: String(field?.segments ? field.segments.join(".") : field), op, value }] });
    }
    orderBy(field, dir = "asc") { return this._with({ orders: [...this.orders, { field: String(field), dir: String(dir).toLowerCase() }] }); }
    limit(n) { return this._with({ limitN: n }); }
    limitToLast(n) { return this._with({ limitN: n }); }
    offset(n) { return this._with({ offsetN: n }); }
    select() { return this; }
    startAfter(...vals) {
      const v = vals.map((x) => (x instanceof DocSnap ? getPath(x._data, this.orders[0]?.field) : x));
      return this._with({ startAfterValues: v });
    }
    async get() { return new QuerySnap(await runQuery(null, this)); }
    count() { const q = this; return { async get() { const n = await runQuery(null, { ...q, countOnly: true }); return { data: () => ({ count: n }) }; } }; }
    onSnapshot() { throw new StoreError("unimplemented", "Live listeners are not available on the VPS (use the outbox / SSE)."); }
  }

  class CollRef extends Query {
    constructor(path, parentDoc = null) {
      super(path);
      this.path = path;
      this.id = String(path).split("/").pop();
      this.parentDoc = parentDoc;
      this.parent = parentDoc;
    }
    doc(id) { return new DocRef(this, id === undefined ? autoId() : String(id)); }
    async add(data) { const ref = this.doc(); await ref.set(data); return ref; }
  }

  class DocRef {
    constructor(coll, id) {
      if (!id || /\//.test(id)) throw new StoreError("invalid-argument", `Bad document id ${id}`);
      this.parent = coll;
      this.id = id;
      this.path = `${coll.path}/${id}`;
      this.firestore = api;
    }
    collection(name) { return new CollRef(`${this.path}/${name}`, this); }
    async get() { const row = await readRow(null, this); return new DocSnap(this, row ? row.doc : null, row); }
    set(data, opts = {}) { return withClient(null, (c) => applyOp(c, { type: "set", ref: this, data, merge: Boolean(opts.merge || opts.mergeFields) })); }
    create(data) { return withClient(null, (c) => applyOp(c, { type: "create", ref: this, data })); }
    update(patch, ...rest) {
      if (typeof patch === "string") { const p = {}; p[patch] = rest[0]; for (let i = 1; i + 1 < rest.length; i += 2) p[rest[i]] = rest[i + 1]; patch = p; }
      return withClient(null, (c) => applyOp(c, { type: "update", ref: this, data: patch }));
    }
    delete() { return withClient(null, (c) => applyOp(c, { type: "delete", ref: this })); }
    isEqual(o) { return o && o.path === this.path; }
  }

  function txApi(client) {
    const tx = {
      async get(target) {
        if (target instanceof DocRef) { const row = await readRow(client, target, { lock: true }); return new DocSnap(target, row ? row.doc : null, row); }
        return new QuerySnap(await runQuery(client, target));
      },
      async getAll(...refs) { const out = []; for (const r of refs) out.push(await tx.get(r)); return out; },
      set(ref, data, opts = {}) { tx._ops.push({ type: "set", ref, data, merge: Boolean(opts.merge) }); return tx; },
      create(ref, data) { tx._ops.push({ type: "create", ref, data }); return tx; },
      update(ref, patch) { tx._ops.push({ type: "update", ref, data: patch }); return tx; },
      delete(ref) { tx._ops.push({ type: "delete", ref }); return tx; },
      _ops: [],
    };
    return tx;
  }

  async function runTransaction(fn) {
    for (let attempt = 0; ; attempt++) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT set_config('crm.actor', $1, true)", [JSON.stringify(actor)]);
        const tx = txApi(client);
        const out = await fn(tx);
        for (const op of tx._ops) await applyOp(client, op);
        await client.query("COMMIT");
        return out;
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        if (attempt < 3 && (err.code === "40001" || err.code === "40P01")) continue;
        throw err;
      } finally {
        client.release();
      }
    }
  }

  function batch() {
    const ops = [];
    const b = {
      set(ref, data, opts = {}) { ops.push({ type: "set", ref, data, merge: Boolean(opts.merge) }); return b; },
      create(ref, data) { ops.push({ type: "create", ref, data }); return b; },
      update(ref, patch) { ops.push({ type: "update", ref, data: patch }); return b; },
      delete(ref) { ops.push({ type: "delete", ref }); return b; },
      async commit() { if (!ops.length) return []; await withClient(null, async (c) => { for (const op of ops) await applyOp(c, op); }); return ops.map(() => ({})); },
    };
    return b;
  }

  const api = {
    collection: (path) => {
      const parts = String(path).split("/");
      if (parts.length === 3) return new CollRef(path, new DocRef(new CollRef(parts[0]), parts[1]));
      return new CollRef(path);
    },
    doc: (path) => { const parts = String(path).split("/"); return api.collection(parts.slice(0, -1).join("/")).doc(parts[parts.length - 1]); },
    runTransaction,
    batch,
    async getAll(...refs) { return Promise.all(refs.map((r) => r.get())); },
    bulkWriter() { const b = batch(); return { set: b.set, update: b.update, delete: b.delete, create: b.create, close: b.commit, flush: b.commit, onWriteError() {} }; },
    collectionGroup(name) {
      resolve(`__group__/${name}`);
      return new Query(`__group__/${name}`);
    },
    pool,
    nowIso,
    resolveTable: (path) => resolve(path).table,
  };
  return api;
}

module.exports = { createStore, FieldValue, Timestamp, StoreError, autoId, plain, applyUpdate, mergeInto, getPath };
