/**
 * The apps document store of this process (docs/vps/APPS.md): Firestore collection names -> the 95x_apps_* tables,
 * plus read-only views of the typed VPS tables the vendored code reads (SubAccount, Users, Agency, Contact).
 * appStore(pool) builds it once per pool and makes it the `db` of src/apps/fb/admin.cjs.
 */
import { createRequire } from "node:module";
import { getSubAccountDoc, getUserDoc, getAgencyDoc } from "../repo/tenancy.js";
import { contactDoc } from "../lib/contactModel.js";
import { dealDoc, pipelineDoc } from "../lib/dealModel.js";
import { contactDoc as rowDoc, parseContactInput } from "../lib/contactModel.js";
import { insertContact, updateContact } from "../repo/contacts.js";
import { insertActivity } from "../conversations/repo.js";
import { activityDoc } from "../conversations/model.js";

const require = createRequire(import.meta.url);
const { createStore, FieldValue, Timestamp } = require("./docStore.cjs");
const fbAdmin = require("./fb/admin.cjs");

/** Collection -> table. Modules add theirs with registerCollections() before the first appStore() call. */
const COLLECTIONS = {};
export function registerCollections(map) {
  Object.assign(COLLECTIONS, map);
}

const byEq = (filters, field) => filters.find((f) => f.field === field && f.op === "==")?.value;

/** Contact writes of vendored code -> repo/contacts.js (outbox contact.*); last_activity_* moved forward by SQL. */
async function writeContact(op, db) {
  const { last_activity_at: la, last_activity_type: lt, sub_account_id: sub, agency_id: agency, ...rest } = op.data || {};
  let row;
  if (op.type === "set" || op.type === "create") {
    const existing = (await db.query("SELECT sub_account_id FROM contacts WHERE id = $1", [op.id])).rows[0];
    if (existing && op.merge) row = await updateContact(db, { accountId: existing.sub_account_id, id: op.id, actorUid: "system:apps", source: "apps", input: parseContactInput(rest) });
    else {
      if (!sub) throw new Error("A new contact needs sub_account_id.");
      row = await insertContact(db, { accountId: sub, agencyId: agency || null, actorUid: "system:apps", source: rest.created_source || "apps", input: parseContactInput(rest), id: op.id });
    }
  } else if (op.type === "update") {
    const existing = (await db.query("SELECT sub_account_id FROM contacts WHERE id = $1 AND deleted_at IS NULL", [op.id])).rows[0];
    if (!existing) throw Object.assign(new Error(`No contact to update: ${op.id}`), { code: 5 });
    row = await updateContact(db, { accountId: existing.sub_account_id, id: op.id, actorUid: "system:apps", source: "apps", input: parseContactInput(rest) });
  } else {
    throw new Error("Contacts are deleted through the contacts module.");
  }
  if (row && la) {
    await db.query("UPDATE contacts SET last_activity_at = $2::timestamptz, last_activity_type = $3 WHERE id = $1 AND (last_activity_at IS NULL OR last_activity_at < $2::timestamptz)", [op.id, la, lt || null]);
  }
  return row ? rowDoc(row) : null;
}

const ACTIVITY_COLS = ["type", "direction", "status", "title", "from_number", "to_number", "provider_sid", "sender_id", "contact_id", "agency_id"];
/** Activity writes (live chat messages, ...) -> the `activities` table (outbox message.*, the inbox triggers). */
async function writeActivity(op, db) {
  if (op.type === "delete") throw new Error("Activities are deleted through the conversations module.");
  if (op.type === "update") {
    await db.query("UPDATE activities SET data = data || $2::jsonb, updated_at = now() WHERE id = $1", [op.id, op.data || {}]);
    return null;
  }
  const d = { ...(op.data || {}) };
  const row = { id: op.id, sub_account_id: d.sub_account_id, body: d.description ?? d.body ?? null, created_at: d.created_date || d.created_at || null };
  for (const c of ACTIVITY_COLS) { row[c] = d[c] ?? null; delete d[c]; }
  delete d.sub_account_id;
  row.data = d;
  await insertActivity(db, row, { onConflict: "nothing" });
  return null;
}

const VIRTUAL = {
  Activity: {
    get: async (id, db) => { const { rows } = await db.query("SELECT * FROM activities WHERE id = $1", [id]); return rows[0] ? activityDoc(rows[0]) : null; },
    /** sub_account_id + contact_id (a contact's history, newest 200). */
    async query(filters, limit, db) {
      const sub = byEq(filters, "sub_account_id");
      const contact = byEq(filters, "contact_id");
      if (!sub || !contact) return [];
      const { rows } = await db.query("SELECT * FROM activities WHERE sub_account_id = $1 AND contact_id = $2 ORDER BY created_at DESC LIMIT $3", [sub, contact, Math.min(Number(limit) || 200, 200)]);
      return rows.map(activityDoc);
    },
    write: writeActivity,
  },
  SubAccount: { get: (id, db) => getSubAccountDoc(db, id), query: async () => [] },
  Users: { get: (id, db) => getUserDoc(db, id), query: async () => [] },
  User: { get: (id, db) => getUserDoc(db, id), query: async () => [] },
  Agency: { get: (id, db) => getAgencyDoc(db, id), query: async () => [] },
  Deal: { async get(id, db) { const { rows } = await db.query("SELECT * FROM deals WHERE id = $1", [id]); return rows[0] ? dealDoc(rows[0]) : null; }, query: async () => [] },
  Pipeline: { async get(id, db) { const { rows } = await db.query("SELECT * FROM pipelines WHERE id = $1", [id]); return rows[0] ? pipelineDoc(rows[0]) : null; }, query: async () => [] },
  Contact: {
    write: writeContact,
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
