/**
 * Account records on the VPS (migrations/998_account_records.sql, docs/vps/FIRESTORE_LEFTOVERS.md): the small
 * per-sub-account Firestore collections that had no VPS table, read and written by the pages through one REST API.
 *
 *   GET    /accounts/:a/records/:collection              { records }   ?where=<JSON object of top-level equalities>&limit=
 *   GET    /accounts/:a/records/:collection/:id          { record }
 *   POST   /accounts/:a/records/:collection              { record }    body { record, id? }        (201)
 *   PATCH  /accounts/:a/records/:collection/:id          { record }    body { patch, remove? }     merge; `remove` = keys to drop
 *   DELETE /accounts/:a/records/:collection/:id          { ok }
 *   POST   /accounts/:a/records/:collection/batch        { records }   body { ops: [{ op: set|update|delete, id, data? }] }
 *                                                                       (writeBatch: all or nothing, at most 500)
 * Permissions follow firestore.rules for each collection (COLLECTIONS below): read = access to the sub-account
 * (canReadTenantDoc), create / update / delete = the module's permission (delete needs an explicit grant), or a
 * sub-account admin where the rules say canFullyWriteTenantDoc. `sub_account_id` and `agency_id` always come from the
 * route's sub-account, never from the body.
 */
import { withTx } from "../db/tx.js";
import { seesOnlyAssigned } from "../auth/permissions.js";
import { isId, newId } from "../lib/ids.js";

/** Collection -> { module, write?: action for every write, admin?: writes need a sub-account admin, check?(doc) }. */
export const COLLECTIONS = Object.freeze({
  SmartList: { module: "contacts" },
  CompanyList: { module: "contacts" }, // saved lists of Contacts > Companies (filters, sort, columns)
  SmsTemplate: { module: "marketing" },
  Snippet: { module: "conversations" },
  SnippetFolder: { module: "conversations" },
  // Only workflow folders live here (firestore.rules isWorkflowFolder); custom field folders are custom_field_folders.
  Folder: { module: "automation", write: "edit", check: (d) => d.folder_type === "workflow" || "Only workflow folders are kept here." },
  Task: { module: "general" },
  CountdownTimer: { module: "marketing" },
  AdCampaign: { module: "marketing" },
  Affiliate: { module: "marketing" },
  VersionSnapshot: { module: "general", admin: true },
  // A contact's uploaded files / saved links (Firestore Document without `blocks`; contracts live in app_documents).
  // Bulk actions this browser tab runs itself (bulkActions.startBrowserBulkAction); server jobs are the `jobs` table.
  BulkAction: { module: "general", check: (d) => (d.runner === "browser" && ["in_progress", "completed", "completed_with_errors", "failed", "cancelled"].includes(d.status)) || "Only browser-run bulk actions are kept here." },
  ContactFile: { module: "contacts", check: (d) => typeof d.contact_id === "string" && d.contact_id.length > 0 || "A contact file needs contact_id." },
  InvoiceTemplate: { module: "payments", check: (d) => (["invoice", "estimate"].includes(d.kind) && typeof d.name === "string" && d.name.trim().length > 0 && Array.isArray(d.items)) || "A template needs a name, a kind and items." },
  // Legacy Payment history (read-only, firestore.rules: create / update false; admins may delete). Loaded by the importer.
  Payment: { module: "payments", readOnly: true, admin: true, ofContact: true },
});
export const RECORD_COLLECTIONS = Object.keys(COLLECTIONS);

const MAX_DOC_BYTES = 512 * 1024;
const MAX_LIST = 2000;
const MAX_BATCH = 500;
const KEY_RE = /^[A-Za-z0-9_$-]{1,100}$/;
const SERVER_KEYS = new Set(["id", "sub_account_id", "agency_id"]);
const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/** A row -> the Firestore document shape the pages use ({ id, ...doc } with the tenant stamped). */
export function recordDoc(r) {
  if (!r) return null;
  return { ...(r.doc || {}), id: r.id, sub_account_id: r.sub_account_id, ...(r.agency_id ? { agency_id: r.agency_id } : {}) };
}

/** The importer / tests: one exported document (upsert by id; only rewritten when something changed). */
export async function upsertRecordDoc(db, collection, id, d, { createdAt = null, updatedAt = null } = {}) {
  const { id: _i, sub_account_id: sub, agency_id: agency, ...doc } = d || {};
  const { rows } = await db.query(
    `INSERT INTO account_records (collection, id, sub_account_id, agency_id, doc, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, coalesce($6::timestamptz, now()), coalesce($7::timestamptz, now()))
     ON CONFLICT (collection, id) DO UPDATE SET sub_account_id = EXCLUDED.sub_account_id, agency_id = EXCLUDED.agency_id, doc = EXCLUDED.doc, updated_at = EXCLUDED.updated_at
       WHERE account_records.doc IS DISTINCT FROM EXCLUDED.doc OR account_records.sub_account_id IS DISTINCT FROM EXCLUDED.sub_account_id
     RETURNING (xmax = 0) AS inserted`,
    [collection, id, sub, agency || null, doc, createdAt, updatedAt],
  );
  return rows[0] ? (rows[0].inserted ? "inserted" : "updated") : "unchanged";
}

export function recordRoutes(api, { pool, guard, HttpError }) {
  const fail = (status, code, message) => { throw new HttpError(status, code, message); };

  function spec(req) {
    const s = COLLECTIONS[req.params.collection];
    if (!s) fail(404, "not-found", "Unknown record type.");
    return s;
  }
  const need = (s, action) => {
    if (action === "view") return { module: s.module, action: "view" };
    if (s.readOnly && action !== "delete") fail(403, "permission-denied", "These records are read-only.");
    return { module: s.module, action: s.write || action, ...(s.admin ? { admin: true } : {}) };
  };
  function cleanDoc(raw, s, { partial = false } = {}) {
    if (!isObj(raw)) fail(400, "invalid-argument", "The record must be an object.");
    const out = {};
    for (const [k, v] of Object.entries(raw)) {
      if (!KEY_RE.test(k)) fail(400, "invalid-argument", `${k.slice(0, 60)} is not a valid field name.`);
      if (SERVER_KEYS.has(k) || v === undefined) continue;
      out[k] = v;
    }
    if (Buffer.byteLength(JSON.stringify(out)) > MAX_DOC_BYTES) fail(413, "invalid-argument", "The record is too large.");
    if (!partial && s.check) {
      const r = s.check(out);
      if (r !== true) fail(400, "invalid-argument", r);
    }
    return out;
  }
  const idOf = (v) => {
    const id = String(v || "");
    if (!isId(id)) fail(400, "invalid-argument", "Invalid record id.");
    return id;
  };

  async function insert(db, ctx, collection, id, doc) {
    const { rows } = await db.query(
      `INSERT INTO account_records (collection, id, sub_account_id, agency_id, doc) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (collection, id) DO NOTHING RETURNING *`,
      [collection, id, ctx.accountId, ctx.subAccount?.agency_id || null, doc],
    );
    if (!rows[0]) fail(409, "already-exists", "A record with this id already exists.");
    return rows[0];
  }
  async function replace(db, ctx, collection, id, doc, s) {
    const cur = (await db.query("SELECT sub_account_id FROM account_records WHERE collection = $1 AND id = $2 FOR UPDATE", [collection, id])).rows[0];
    if (cur && cur.sub_account_id !== ctx.accountId) fail(404, "not-found", "Record not found.");
    if (!cur) return insert(db, ctx, collection, id, doc);
    if (s.check) { const r = s.check(doc); if (r !== true) fail(400, "invalid-argument", r); }
    return (await db.query("UPDATE account_records SET doc = $3, updated_at = now() WHERE collection = $1 AND id = $2 RETURNING *", [collection, id, doc])).rows[0];
  }
  async function patch(db, ctx, collection, id, p, remove, s) {
    const cur = (await db.query("SELECT * FROM account_records WHERE collection = $1 AND id = $2 AND sub_account_id = $3 FOR UPDATE", [collection, id, ctx.accountId])).rows[0];
    if (!cur) fail(404, "not-found", "Record not found.");
    const next = { ...(cur.doc || {}), ...p };
    for (const k of remove) delete next[k];
    if (s.check) { const r = s.check(next); if (r !== true) fail(400, "invalid-argument", r); }
    return (await db.query("UPDATE account_records SET doc = $3, updated_at = now() WHERE collection = $1 AND id = $2 RETURNING *", [collection, id, next])).rows[0];
  }
  async function remove(db, ctx, collection, id) {
    const r = await db.query("DELETE FROM account_records WHERE collection = $1 AND id = $2 AND sub_account_id = $3", [collection, id, ctx.accountId]);
    return r.rowCount > 0;
  }
  /** "Only assigned data" staff read a customer's records only when that contact is assigned to them. */
  const ownOnly = (s, ctx) => (s.ofContact && seesOnlyAssigned(ctx) ? ctx.uid : null);
  const OWN_SQL = (n) => `($${n}::text IS NULL OR EXISTS (SELECT 1 FROM contacts c WHERE c.sub_account_id = account_records.sub_account_id AND c.id = account_records.doc->>'contact_id' AND c.assigned_to = $${n} AND c.deleted_at IS NULL))`;
  const removeKeys = (v) => (Array.isArray(v) ? v.map(String).filter((k) => KEY_RE.test(k) && !SERVER_KEYS.has(k)) : []);

  api.get("/accounts/:accountId/records/:collection", async (req) => {
    const s = spec(req);
    const ctx = await guard(req, req.params.accountId, need(s, "view"));
    let where = {};
    if (req.query?.where) {
      try { where = JSON.parse(String(req.query.where)); } catch { fail(400, "invalid-argument", "where must be a JSON object."); }
      if (!isObj(where)) fail(400, "invalid-argument", "where must be a JSON object.");
      for (const k of Object.keys(where)) if (!KEY_RE.test(k)) fail(400, "invalid-argument", "Invalid filter field.");
      delete where.sub_account_id;
    }
    const limit = Math.max(1, Math.min(Number(req.query?.limit) || MAX_LIST, MAX_LIST));
    const { rows } = await pool.query(
      `SELECT * FROM account_records WHERE sub_account_id = $1 AND collection = $2 AND doc @> $3::jsonb AND ${OWN_SQL(5)} ORDER BY created_at DESC, id LIMIT $4`,
      [ctx.accountId, req.params.collection, JSON.stringify(where), limit, ownOnly(s, ctx)],
    );
    return { records: rows.map(recordDoc) };
  });

  api.get("/accounts/:accountId/records/:collection/:id", async (req) => {
    const s = spec(req);
    const ctx = await guard(req, req.params.accountId, need(s, "view"));
    const id = idOf(req.params.id);
    const row = (await pool.query(`SELECT * FROM account_records WHERE collection = $1 AND id = $2 AND sub_account_id = $3 AND ${OWN_SQL(4)}`, [req.params.collection, id, ctx.accountId, ownOnly(s, ctx)])).rows[0];
    if (!row) fail(404, "not-found", "Record not found.");
    return { record: recordDoc(row) };
  });

  api.post("/accounts/:accountId/records/:collection", async (req, reply) => {
    const s = spec(req);
    const ctx = await guard(req, req.params.accountId, need(s, "create"));
    const doc = cleanDoc(req.body?.record, s);
    const id = req.body?.id ? idOf(req.body.id) : newId();
    const row = await withTx(pool, ctx.actor, (db) => insert(db, ctx, req.params.collection, id, doc));
    return reply.code(201).send({ record: recordDoc(row) });
  });

  api.patch("/accounts/:accountId/records/:collection/:id", async (req) => {
    const s = spec(req);
    const ctx = await guard(req, req.params.accountId, need(s, "edit"));
    const id = idOf(req.params.id);
    const p = cleanDoc(req.body?.patch || {}, s, { partial: true });
    const row = await withTx(pool, ctx.actor, (db) => patch(db, ctx, req.params.collection, id, p, removeKeys(req.body?.remove), s));
    return { record: recordDoc(row) };
  });

  api.delete("/accounts/:accountId/records/:collection/:id", async (req) => {
    const s = spec(req);
    const ctx = await guard(req, req.params.accountId, need(s, "delete"));
    const id = idOf(req.params.id);
    const deleted = await withTx(pool, ctx.actor, (db) => remove(db, ctx, req.params.collection, id));
    if (!deleted) fail(404, "not-found", "Record not found.");
    return { ok: true };
  });

  api.post("/accounts/:accountId/records/:collection/batch", async (req) => {
    const s = spec(req);
    const ops = Array.isArray(req.body?.ops) ? req.body.ops : null;
    if (!ops || !ops.length) fail(400, "invalid-argument", "ops must be a non-empty list.");
    if (ops.length > MAX_BATCH) fail(400, "invalid-argument", `At most ${MAX_BATCH} changes at a time.`);
    const kinds = new Set(ops.map((o) => o?.op));
    for (const k of kinds) if (!["set", "update", "delete"].includes(k)) fail(400, "invalid-argument", "op must be set, update or delete.");
    // every permission the batch needs, checked before anything is written
    let ctx = null;
    for (const action of [...new Set(ops.map((o) => (o.op === "delete" ? "delete" : o.op === "set" ? "create" : "edit")))]) ctx = await guard(req, req.params.accountId, need(s, action));
    if (kinds.has("set") && !s.write) ctx = await guard(req, req.params.accountId, need(s, "edit"));
    const out = await withTx(pool, ctx.actor, async (db) => {
      const written = [];
      for (const o of ops) {
        const id = idOf(o.id);
        if (o.op === "delete") { await remove(db, ctx, req.params.collection, id); continue; }
        if (o.op === "set") written.push(await replace(db, ctx, req.params.collection, id, cleanDoc(o.data, s), s));
        else written.push(await patch(db, ctx, req.params.collection, id, cleanDoc(o.data || {}, s, { partial: true }), removeKeys(o.remove), s));
      }
      return written;
    });
    return { records: out.map(recordDoc) };
  });
}
