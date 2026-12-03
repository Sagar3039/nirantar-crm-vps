/**
 * The Activity documents the browser writes itself (tasks, notes, appointment / document / opportunity timeline
 * entries: firestore.rules `match /Activity`, module 'general'), on the `activities` table (migration 102):
 *
 *   GET    /accounts/:a/activities          { activities }  ?type=task,note&contact_id=&status=&where=<JSON on the document>&limit=
 *   POST   /accounts/:a/activities          { activity }    body { activity }           (201)
 *   PATCH  /accounts/:a/activities/:id      { activity }    body { patch, remove? }
 *   DELETE /accounts/:a/activities/:id      { deleted }
 * Messages, calls and e-mails are never created or changed here (their own routes, signed webhooks): a browser
 * entry is always `direction: internal` of one of BROWSER_TYPES, and the server-only call fields are refused.
 * Writes go through the activities outbox trigger (message.created / message.updated), so workflows ("task added",
 * "note added") and open pages see them like every other activity.
 */
import { withTx } from "../db/tx.js";
import { isId, newId } from "../lib/ids.js";
import * as repo from "../conversations/repo.js";
import { activityDoc } from "../conversations/model.js";
import { createNextOccurrence } from "./tasks.js";

const validZone = (tz) => { try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return tz; } catch { return "UTC"; } };

export const BROWSER_TYPES = new Set(["task", "note", "appointment", "document", "opportunity"]);
/** firestore.rules serverCallFields(): written by the call webhooks only. */
const SERVER_CALL_FIELDS = new Set(["recording_notice", "agent_uid", "agent_email", "last_recording_sid", "recording_kind"]);
const FIXED = new Set(["id", "sub_account_id", "agency_id", "type", "direction", "created_date", "updated_date", "provider_sid", "from_number", "to_number", "sender_id", "_source"]);
const KEY_RE = /^[A-Za-z0-9_$-]{1,100}$/;
const MAX_BYTES = 256 * 1024;
const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

export function activityRoutes(api, { pool, guard, HttpError }) {
  const fail = (status, code, message) => { throw new HttpError(status, code, message); };
  const need = (action) => ({ module: "general", action });

  function clean(raw) {
    if (!isObj(raw)) fail(400, "invalid-argument", "The activity must be an object.");
    const columns = {};
    const data = {};
    for (const [k, v] of Object.entries(raw)) {
      if (!KEY_RE.test(k)) fail(400, "invalid-argument", `${k.slice(0, 60)} is not a valid field name.`);
      if (v === undefined || FIXED.has(k)) continue;
      if (SERVER_CALL_FIELDS.has(k)) fail(403, "permission-denied", "Call details are written by the phone system only.");
      if (k === "status" || k === "title") columns[k] = v === null ? null : String(v).slice(0, 2000);
      else if (k === "description") columns.body = v === null ? null : String(v).slice(0, 100000);
      else if (k === "contact_id") {
        if (v !== null && !isId(String(v))) fail(400, "invalid-argument", "contact_id is invalid.");
        columns.contact_id = v === null ? null : String(v);
      } else data[k] = v;
    }
    if (Buffer.byteLength(JSON.stringify({ columns, data })) > MAX_BYTES) fail(413, "invalid-argument", "The activity is too large.");
    return { columns, data };
  }

  async function ownRow(db, accountId, id, { forUpdate = false } = {}) {
    if (!isId(id)) fail(404, "not-found", "Activity not found.");
    const row = await repo.getActivity(db, accountId, id, { forUpdate });
    if (!row || !BROWSER_TYPES.has(row.type)) fail(404, "not-found", "Activity not found.");
    return row;
  }

  api.get("/accounts/:accountId/activities", async (req) => {
    const ctx = await guard(req, req.params.accountId, need("view"));
    const q = req.query || {};
    const types = String(q.type || "task").split(",").map((s) => s.trim()).filter((t) => BROWSER_TYPES.has(t));
    if (!types.length) fail(400, "invalid-argument", "type must be one of task, note, appointment, document, opportunity.");
    const where = ["sub_account_id = $1", "type = ANY($2::text[])"];
    const p = [ctx.accountId, types];
    if (q.contact_id) {
      if (!isId(String(q.contact_id))) fail(400, "invalid-argument", "contact_id is invalid.");
      p.push(String(q.contact_id));
      where.push(`contact_id = $${p.length}`);
    }
    if (q.status) { p.push(String(q.status)); where.push(`status = $${p.length}`); }
    if (q.where) {
      let w;
      try { w = JSON.parse(String(q.where)); } catch { fail(400, "invalid-argument", "where must be a JSON object."); }
      if (!isObj(w)) fail(400, "invalid-argument", "where must be a JSON object.");
      for (const k of Object.keys(w)) if (!KEY_RE.test(k)) fail(400, "invalid-argument", "Invalid filter field.");
      p.push(JSON.stringify(w));
      where.push(`data @> $${p.length}::jsonb`);
    }
    const limit = Math.max(1, Math.min(Number(q.limit) || 1000, 2000));
    p.push(limit);
    const { rows } = await pool.query(`SELECT * FROM activities WHERE ${where.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT $${p.length}`, p);
    return { activities: rows.map(activityDoc) };
  });

  api.post("/accounts/:accountId/activities", async (req, reply) => {
    const raw = req.body?.activity;
    const type = String(raw?.type || "");
    if (!BROWSER_TYPES.has(type)) fail(400, "invalid-argument", "This kind of activity can't be created here.");
    const ctx = await guard(req, req.params.accountId, need("create"));
    const { columns, data } = clean(raw);
    const row = await withTx(pool, ctx.actor, async (db) => {
      if (columns.contact_id) {
        const c = (await db.query("SELECT 1 FROM contacts WHERE sub_account_id = $1 AND id = $2", [ctx.accountId, columns.contact_id])).rows[0];
        if (!c) fail(404, "not-found", "Contact not found.");
      }
      const id = req.body?.id && isId(String(req.body.id)) ? String(req.body.id) : newId();
      const created = raw.created_date && !Number.isNaN(Date.parse(raw.created_date)) ? new Date(raw.created_date).toISOString() : null;
      return repo.insertActivity(db, {
        id, sub_account_id: ctx.accountId, agency_id: ctx.subAccount?.agency_id || null, contact_id: columns.contact_id || null, type, direction: "internal",
        status: columns.status ?? (type === "task" ? "pending" : "completed"), title: columns.title ?? null, body: columns.body ?? null, sender_id: ctx.uid,
        data: { created_by: ctx.uid, ...data }, created_at: created,
      });
    });
    return reply.code(201).send({ activity: activityDoc(row) });
  });

  api.patch("/accounts/:accountId/activities/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, need("edit"));
    const { columns, data } = clean(req.body?.patch || {});
    for (const k of Array.isArray(req.body?.remove) ? req.body.remove : []) if (KEY_RE.test(String(k)) && !FIXED.has(String(k))) data[String(k)] = null;
    const row = await withTx(pool, ctx.actor, async (db) => {
      const before = await ownRow(db, ctx.accountId, req.params.id, { forUpdate: true });
      if (columns.contact_id) {
        const c = (await db.query("SELECT 1 FROM contacts WHERE sub_account_id = $1 AND id = $2", [ctx.accountId, columns.contact_id])).rows[0];
        if (!c) fail(404, "not-found", "Contact not found.");
      }
      const after = await repo.patchActivity(db, ctx.accountId, req.params.id, { columns, data: { ...data, updated_by: ctx.uid } });
      // completing a repeating task creates its next occurrence (src/records/tasks.js)
      if (after?.type === "task") {
        const tz = (await db.query("SELECT timezone FROM sub_accounts WHERE id = $1", [ctx.accountId])).rows[0]?.timezone || "UTC";
        await createNextOccurrence(db, ctx.accountId, before, after, { uid: ctx.uid, agencyId: ctx.subAccount?.agency_id, tz: validZone(tz) });
      }
      return after;
    });
    return { activity: activityDoc(row) };
  });

  api.delete("/accounts/:accountId/activities/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, need("delete"));
    await withTx(pool, ctx.actor, async (db) => {
      const row = await ownRow(db, ctx.accountId, req.params.id, { forUpdate: true });
      await db.query("DELETE FROM activities WHERE sub_account_id = $1 AND id = $2", [ctx.accountId, row.id]);
    });
    return { deleted: true };
  });
}
