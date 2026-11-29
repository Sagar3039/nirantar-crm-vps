/**
 * The apps document store of this process (docs/vps/APPS.md): Firestore collection names -> the 95x_apps_* tables,
 * plus read-only views of the typed VPS tables the vendored code reads (SubAccount, Users, Agency, Contact).
 * appStore(pool) builds it once per pool and makes it the `db` of src/apps/fb/admin.cjs.
 */
import { createRequire } from "node:module";
import { getSubAccountDoc, getUserDoc, getAgencyDoc } from "../repo/tenancy.js";
import { contactDoc } from "../lib/contactModel.js";
import { dealDoc, pipelineDoc } from "../lib/dealModel.js";

const require = createRequire(import.meta.url);
const { createStore, FieldValue, Timestamp } = require("./docStore.cjs");
const fbAdmin = require("./fb/admin.cjs");

/** Collection -> table. Modules add theirs with registerCollections() before the first appStore() call. */
const COLLECTIONS = {};
export function registerCollections(map) {
  Object.assign(COLLECTIONS, map);
}

const byEq = (filters, field) => filters.find((f) => f.field === field && f.op === "==")?.value;

const VIRTUAL = {
  SubAccount: { get: (id, db) => getSubAccountDoc(db, id), query: async () => [] },
  Users: { get: (id, db) => getUserDoc(db, id), query: async () => [] },
  User: { get: (id, db) => getUserDoc(db, id), query: async () => [] },
  Agency: { get: (id, db) => getAgencyDoc(db, id), query: async () => [] },
  Deal: { async get(id, db) { const { rows } = await db.query("SELECT * FROM deals WHERE id = $1", [id]); return rows[0] ? dealDoc(rows[0]) : null; }, query: async () => [] },
  Pipeline: { async get(id, db) { const { rows } = await db.query("SELECT * FROM pipelines WHERE id = $1", [id]); return rows[0] ? pipelineDoc(rows[0]) : null; }, query: async () => [] },
  Contact: {
    async get(id, db) {
      const { rows } = await db.query("SELECT * FROM contacts WHERE id = $1 AND deleted_at IS NULL", [id]);
      return rows[0] ? contactDoc(rows[0]) : null;
    },
    /** sub_account_id + email / phone equality (the lookups the vendored code makes). */
    async query(filters, limit, db) {
      const sub = byEq(filters, "sub_account_id");
      if (!sub) return [];
      const email = byEq(filters, "email");
      const phone = byEq(filters, "phone");
      let r;
      if (email) r = await db.query("SELECT * FROM contacts WHERE sub_account_id = $1 AND email_key = lower(trim($2)) AND deleted_at IS NULL ORDER BY created_at LIMIT $3", [sub, String(email), Math.min(Number(limit) || 10, 50)]);
      else if (phone) r = await db.query("SELECT * FROM contacts WHERE sub_account_id = $1 AND phone_tail = right(regexp_replace($2, '\\D', '', 'g'), 10) AND deleted_at IS NULL ORDER BY created_at LIMIT $3", [sub, String(phone), Math.min(Number(limit) || 10, 50)]);
      else return [];
      return r.rows.map(contactDoc);
    },
  },
};

const stores = new WeakMap();

export function appStore(pool) {
  if (stores.has(pool)) return stores.get(pool);
  const store = createStore(pool, { collections: COLLECTIONS, virtual: VIRTUAL });
  stores.set(pool, store);
  fbAdmin.setStore(store);
  return store;
}

export { FieldValue, Timestamp };
