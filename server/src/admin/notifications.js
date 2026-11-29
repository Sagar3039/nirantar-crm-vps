/**
 * The bell (Notification documents) on PostgreSQL: staff_notifications (workflows module, 201_workflows.sql; read_at
 * and data added by 801_admin.sql). Same rules as firestore.rules match /Notification: a person reads only their own,
 * may flip read / read_at and delete their own; only server code creates them (lib/notify.js on Firebase,
 * workflows/staffNotify.js and the admin module here).
 *
 *   GET  /v1/notifications?mode=all|unread&limit=&cursor=   -> { notifications, nextCursor }
 *   GET  /v1/notifications/unread                           -> { count, ids (newest 400) }
 *   POST /v1/notifications/read   { ids, read }             -> { done, failed }
 *   POST /v1/notifications/read-all                         -> { count, failed: [] }
 *   POST /v1/notifications/delete { ids }                   -> { done, failed }
 */
const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);

export function notificationDoc(r) {
  return {
    ...(r.data || {}), id: r.id, user_id: r.user_id, sub_account_id: r.sub_account_id, sub_account_name: r.sub_account_name, agency_id: r.agency_id, type: r.type,
    title: r.title, body: r.body, link: r.link, record_id: r.record_id, contact_id: r.contact_id, ...(r.automation_id ? { automation_id: r.automation_id } : {}),
    read: r.read, read_at: iso(r.read_at), created_at: iso(r.created_at),
  };
}

const cursorOf = (r) => Buffer.from(JSON.stringify([iso(r.created_at), r.id])).toString("base64url");
function readCursor(c) {
  try {
    const [at, id] = JSON.parse(Buffer.from(String(c), "base64url").toString("utf8"));
    return typeof at === "string" && typeof id === "string" ? { at, id } : null;
  } catch { return null; }
}
const idList = (v) => (Array.isArray(v) ? [...new Set(v.map(String))].filter((x) => x && x.length <= 300).slice(0, 2000) : []);

export function notificationRoutes(api, { pool, HttpError }) {
  const uidOf = (req) => {
    if (!req.uid || req.token?.chat_session) throw new HttpError(403, "permission-denied", "Sign in to see notifications.");
    return req.uid;
  };

  api.get("/notifications", async (req) => {
    const uid = uidOf(req);
    const q = req.query || {};
    const size = Math.max(1, Math.min(100, Number(q.limit) || 20));
    const c = q.cursor ? readCursor(q.cursor) : null;
    const args = [uid];
    let where = "user_id = $1";
    if (q.mode === "unread") where += " AND NOT read";
    if (c) { args.push(c.at, c.id); where += ` AND (created_at, id) < ($2::timestamptz, $3)`; }
    args.push(size + 1);
    const { rows } = await pool.query(`SELECT * FROM staff_notifications WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT $${args.length}`, args);
    const page = rows.slice(0, size);
    return { notifications: page.map(notificationDoc), nextCursor: rows.length > size ? cursorOf(page[page.length - 1]) : null };
  });

  api.get("/notifications/unread", async (req) => {
    const uid = uidOf(req);
    const [{ rows: n }, { rows }] = await Promise.all([
      pool.query("SELECT count(*)::int AS n FROM staff_notifications WHERE user_id = $1 AND NOT read", [uid]),
      pool.query("SELECT id FROM staff_notifications WHERE user_id = $1 AND NOT read ORDER BY created_at DESC LIMIT 400", [uid]),
    ]);
    return { count: n[0].n, ids: rows.map((r) => r.id) };
  });

  api.post("/notifications/read", async (req) => {
    const uid = uidOf(req);
    const ids = idList(req.body?.ids);
    const read = req.body?.read !== false;
    const { rows } = await pool.query(
      "UPDATE staff_notifications SET read = $3, read_at = CASE WHEN $3 THEN now() ELSE NULL END, updated_at = now() WHERE user_id = $1 AND id = ANY($2::text[]) RETURNING id",
      [uid, ids, read],
    );
    const ok = new Set(rows.map((r) => r.id));
    // Someone else's (or a missing) id: missing counts as done (gone anyway), like the Firestore version.
    const { rows: foreign } = await pool.query("SELECT id FROM staff_notifications WHERE id = ANY($1::text[]) AND user_id <> $2", [ids, uid]);
    const denied = new Set(foreign.map((r) => r.id));
    return { done: ids.filter((id) => ok.has(id) || !denied.has(id)), failed: [...denied].map((id) => ({ id, code: "permission-denied" })) };
  });

  api.post("/notifications/read-all", async (req) => {
    const uid = uidOf(req);
    const r = await pool.query("UPDATE staff_notifications SET read = true, read_at = now(), updated_at = now() WHERE user_id = $1 AND NOT read", [uid]);
    return { count: r.rowCount, failed: [] };
  });

  api.post("/notifications/delete", async (req) => {
    const uid = uidOf(req);
    const ids = idList(req.body?.ids);
    await pool.query("DELETE FROM staff_notifications WHERE user_id = $1 AND id = ANY($2::text[])", [uid, ids]);
    const { rows: foreign } = await pool.query("SELECT id FROM staff_notifications WHERE id = ANY($1::text[])", [ids]);
    const denied = new Set(foreign.map((r) => r.id));
    return { done: ids.filter((id) => !denied.has(id)), failed: [...denied].map((id) => ({ id, code: "permission-denied" })) };
  });
}
