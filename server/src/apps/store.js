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
import { insertActivity, patchActivity } from "../conversations/repo.js";
import { activityDoc } from "../conversations/model.js";
import { createSecretBox } from "../lib/secretBox.js";
import { upsertLeadAdsPageDoc, openPageToken } from "../repo/intake.js";

const require = createRequire(import.meta.url);
const { isLastActivityType } = require("../lib/lastActivityRule.cjs");
const { createStore, FieldValue, Timestamp } = require("./docStore.cjs");
const fbAdmin = require("./fb/admin.cjs");

/** Collection -> table. Modules add theirs with registerCollections() before the first appStore() call. */
const COLLECTIONS = {};
export function registerCollections(map) {
  Object.assign(COLLECTIONS, map);
}

const byEq = (filters, field) => filters.find((f) => f.field === field && f.op === "==")?.value;
const byIn = (filters, field) => filters.find((f) => f.field === field && f.op === "in")?.value;

/**
 * The CREDENTIALS_KEY secret box that seals stored tokens (sealed collection fields, MetaConnection Page tokens).
 * setStoreSealer(box) is called by modules that hold the configured key (src/meta/index.js); until then the
 * environment's CREDENTIALS_KEY is used.
 */
let sealBox = null;
export function setStoreSealer(box) {
  sealBox = box;
}
export function storeSealer() {
  if (!sealBox) sealBox = createSecretBox(process.env.CREDENTIALS_KEY || "", { oldKeys: [process.env.CREDENTIALS_KEY_OLD].filter(Boolean) });
  return sealBox;
}

/** Contact writes of vendored code -> repo/contacts.js (outbox contact.*); last_activity_* moved forward by SQL, for communication only. */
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
  if (row && la && isLastActivityType(lt)) { // only communication (lib/lastActivityRule.cjs)
    await db.query("UPDATE contacts SET last_activity_at = $2::timestamptz, last_activity_type = $3 WHERE id = $1 AND (last_activity_at IS NULL OR last_activity_at < $2::timestamptz)", [op.id, la, lt || null]);
  }
  return row ? rowDoc(row) : null;
}

const ACTIVITY_COLS = ["type", "direction", "status", "title", "from_number", "to_number", "provider_sid", "sender_id", "contact_id", "agency_id"];
/** Activity writes (live chat messages, ...) -> the `activities` table (outbox message.*, the inbox triggers). */
const PATCH_COLS = ["status", "title", "from_number", "to_number"];
const NOT_PATCHED = ["id", "sub_account_id", "contact_id", "type", "direction", "created_date", "updated_date", "provider_sid", "agency_id", "sender_id", "body"];
/** A partial write to an existing message (delivery status, ...): columns + a jsonb merge into data. -> false when missing. */
async function patchActivityDoc(op, db) {
  const { rows } = await db.query("SELECT sub_account_id FROM activities WHERE id = $1", [op.id]);
  if (!rows[0]) return false;
  const d = { ...(op.data || {}) };
  const columns = {};
  for (const c of PATCH_COLS) if (d[c] !== undefined) { columns[c] = d[c]; delete d[c]; }
  if (d.description !== undefined) { columns.body = d.description; delete d.description; }
  for (const k of NOT_PATCHED) delete d[k];
  await patchActivity(db, rows[0].sub_account_id, op.id, { columns, data: Object.keys(d).length ? d : null });
  return true;
}

async function writeActivity(op, db) {
  if (op.type === "delete") throw new Error("Activities are deleted through the conversations module.");
  if (op.type === "update") {
    if (!(await patchActivityDoc(op, db))) throw Object.assign(new Error(`No activity to update: ${op.id}`), { code: 5 });
    return null;
  }
  // set(..., { merge: true }) on an existing message (delivery statuses): a patch, never a second row.
  if (op.type === "set" && op.merge && (await patchActivityDoc(op, db))) return null;
  const d = { ...(op.data || {}) };
  const row = { id: op.id, sub_account_id: d.sub_account_id, body: d.description ?? d.body ?? null, created_at: d.created_date || d.created_at || null };
  for (const c of ACTIVITY_COLS) { row[c] = d[c] ?? null; delete d[c]; }
  delete d.sub_account_id;
  row.data = d;
  await insertActivity(db, row, { onConflict: "nothing" });
  return null;
}

const EXTRA_IDS = ["whatsapp_wa_id", "facebook_psid", "instagram_igsid"];

/* ---- MetaConnection = lead_ads_pages: one row per Facebook Page (Messenger, Instagram DMs and lead ads) ---------- */

const iso = (v) => (v instanceof Date ? v.toISOString() : v || null);
function pageDoc(row) {
  if (!row) return null;
  return {
    ...(row.data || {}), page_id: row.page_id, sub_account_id: row.sub_account_id, agency_id: row.agency_id, page_name: row.page_name, status: row.status,
    leads_permission: row.leads_permission, leads_subscribed: row.leads_subscribed, leads_error: row.leads_error, leads_last_at: iso(row.leads_last_at),
    page_token: openPageToken(storeSealer(), row),
  };
}
async function readPage(db, id) {
  const { rows } = await db.query("SELECT * FROM lead_ads_pages WHERE page_id = $1", [id]);
  return rows[0] || null;
}
/** Page token sealed into page_token_enc (repo/intake.js upsertLeadAdsPageDoc), the other fields in data. */
async function writePage(op, db) {
  if (op.type === "delete") {
    await db.query("DELETE FROM lead_ads_pages WHERE page_id = $1", [op.id]);
    return null;
  }
  const cur = await readPage(db, op.id);
  if (op.type === "update" && !cur) throw Object.assign(new Error(`No MetaConnection to update: ${op.id}`), { code: 5 });
  if (op.type === "create" && cur) throw Object.assign(new Error(`MetaConnection ${op.id} already exists.`), { code: 6 });
  const base = (op.type === "update" || op.merge) && cur ? pageDoc(cur) : {};
  const next = { ...base, ...(op.data || {}) };
  for (const [k, v] of Object.entries(next)) if (v === undefined) delete next[k];
  if (!next.sub_account_id) throw new Error("A MetaConnection needs sub_account_id.");
  delete next.page_id;
  await upsertLeadAdsPageDoc(db, op.id, next, { box: storeSealer() });
  return null;
}

const VIRTUAL = {
  MetaConnection: {
    get: async (id, db) => pageDoc(await readPage(db, id)),
    /** ig_account_id (Instagram routing) or sub_account_id (the connections list). */
    async query(filters, limit, db) {
      const ig = byEq(filters, "ig_account_id");
      const sub = byEq(filters, "sub_account_id");
      const n = Math.min(Number(limit) || 200, 500);
      let r;
      if (ig) r = await db.query("SELECT * FROM lead_ads_pages WHERE data ->> 'ig_account_id' = $1 ORDER BY page_id LIMIT $2", [String(ig), n]);
      else if (sub) r = await db.query("SELECT * FROM lead_ads_pages WHERE sub_account_id = $1 ORDER BY page_name, page_id LIMIT $2", [String(sub), n]);
      else return [];
      return r.rows.map((row) => ({ id: row.page_id, ...pageDoc(row) }));
    },
    write: writePage,
  },
  Activity: {
    get: async (id, db) => { const { rows } = await db.query("SELECT * FROM activities WHERE id = $1", [id]); return rows[0] ? activityDoc(rows[0]) : null; },
    /** provider_sid (delivery statuses), or sub_account_id + contact_id (a contact's history, newest 200). */
    async query(filters, limit, db) {
      const sid = byEq(filters, "provider_sid");
      if (sid) {
        const { rows } = await db.query("SELECT * FROM activities WHERE provider_sid = $1 ORDER BY created_at LIMIT $2", [String(sid), Math.min(Number(limit) || 10, 50)]);
        return rows.map(activityDoc);
      }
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
    /**
     * sub_account_id + email / phone equality, phone "in" (WhatsApp number spellings), or one of the channel ids kept in
     * contacts.extra (whatsapp_wa_id, facebook_psid, instagram_igsid): the lookups the vendored code makes.
     */
    async query(filters, limit, db) {
      const sub = byEq(filters, "sub_account_id");
      if (!sub) return [];
      const email = byEq(filters, "email");
      const phone = byEq(filters, "phone");
      const phones = byIn(filters, "phone");
      const channelId = EXTRA_IDS.map((f) => [f, byEq(filters, f)]).find(([, v]) => v !== undefined && v !== null && v !== "");
      const n = Math.min(Number(limit) || 10, 50);
      let r;
      if (channelId) r = await db.query("SELECT * FROM contacts WHERE sub_account_id = $1 AND extra @> $2::jsonb AND deleted_at IS NULL ORDER BY created_at LIMIT $3", [sub, JSON.stringify({ [channelId[0]]: channelId[1] }), n]);
      else if (Array.isArray(phones) && phones.length) {
        const tails = [...new Set(phones.map((p) => String(p).replace(/\D/g, "").slice(-10)).filter((t) => t.length >= 7))];
        if (!tails.length) return [];
        r = await db.query("SELECT * FROM contacts WHERE sub_account_id = $1 AND phone_tail = ANY ($2::text[]) AND deleted_at IS NULL ORDER BY created_at LIMIT $3", [sub, tails, n]);
      } else if (email) r = await db.query("SELECT * FROM contacts WHERE sub_account_id = $1 AND email_key = lower(trim($2)) AND deleted_at IS NULL ORDER BY created_at LIMIT $3", [sub, String(email), Math.min(Number(limit) || 10, 50)]);
      else if (phone) r = await db.query("SELECT * FROM contacts WHERE sub_account_id = $1 AND phone_tail = right(regexp_replace($2, '\\D', '', 'g'), 10) AND deleted_at IS NULL ORDER BY created_at LIMIT $3", [sub, String(phone), Math.min(Number(limit) || 10, 50)]);
      else return [];
      return r.rows.map(contactDoc);
    },
  },
};

const stores = new WeakMap();

export function appStore(pool) {
  if (stores.has(pool)) return stores.get(pool);
  const store = createStore(pool, { collections: COLLECTIONS, virtual: VIRTUAL, sealer: storeSealer });
  stores.set(pool, store);
  fbAdmin.setStore(store);
  return store;
}

export { FieldValue, Timestamp };
