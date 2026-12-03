/**
 * Quick Notes: the caller's own notes (Firestore QuickNote before Firebase-zero; src/components/QuickNotesWidget.jsx,
 * the dialer's "save to Quick Notes"). Signed in, active people only, always the caller's own notes.
 *   GET    /v1/me/quick-notes            -> { notes: [{ id, text, owner_uid, owner_email, created_date, updated_date }] } (newest first, 500)
 *   POST   /v1/me/quick-notes   { text } -> the note
 *   PATCH  /v1/me/quick-notes/:id { text } -> the note
 *   DELETE /v1/me/quick-notes/:id        -> { ok }
 */
import { newId } from "../lib/ids.js";
import { activeCaller } from "../admin/people.js";

const MAX_TEXT = 20000;
const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);
const noteOut = (r) => ({ ...(r.data || {}), id: r.id, text: r.text, owner_uid: r.owner_uid, created_date: iso(r.created_at), updated_date: iso(r.updated_at) });

export function quickNoteRoutes(api, { pool, HttpError }) {
  const me = async (req) => {
    try { return await activeCaller(pool, req); } catch (err) {
      if (err?.code && !err.statusCode) throw new HttpError(err.code === "unauthenticated" ? 401 : 403, err.code, err.message);
      throw err;
    }
  };
  const textOf = (b) => {
    const t = typeof b?.text === "string" ? b.text.trim() : "";
    if (!t) throw new HttpError(400, "invalid-argument", "Write the note first.");
    return t.slice(0, MAX_TEXT);
  };

  api.get("/me/quick-notes", async (req) => {
    const c = await me(req);
    const { rows } = await pool.query("SELECT * FROM quick_notes WHERE owner_uid = $1 ORDER BY created_at DESC LIMIT 500", [c.uid]);
    return { notes: rows.map(noteOut) };
  });
  api.post("/me/quick-notes", async (req, reply) => {
    const c = await me(req);
    const text = textOf(req.body);
    const email = typeof req.body?.owner_email === "string" ? req.body.owner_email.slice(0, 320) : c.email || "";
    const { rows } = await pool.query("INSERT INTO quick_notes (id, owner_uid, text, data) VALUES ($1, $2, $3, $4) RETURNING *", [newId(), c.uid, text, { owner_email: email }]);
    return reply.code(201).send(noteOut(rows[0]));
  });
  api.patch("/me/quick-notes/:id", async (req) => {
    const c = await me(req);
    const { rows } = await pool.query("UPDATE quick_notes SET text = $3, updated_at = now() WHERE id = $1 AND owner_uid = $2 RETURNING *", [req.params.id, c.uid, textOf(req.body)]);
    if (!rows[0]) throw new HttpError(404, "not-found", "Note not found.");
    return noteOut(rows[0]);
  });
  api.delete("/me/quick-notes/:id", async (req) => {
    const c = await me(req);
    const { rowCount } = await pool.query("DELETE FROM quick_notes WHERE id = $1 AND owner_uid = $2", [req.params.id, c.uid]);
    if (!rowCount) throw new HttpError(404, "not-found", "Note not found.");
    return { ok: true };
  });
}
