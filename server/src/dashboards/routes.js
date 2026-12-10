/**
 * Custom dashboards (Dashboard page; migration 999zzzza_dashboards.sql, widgets: src/dashboards/model.js).
 *
 *   GET    /accounts/:a/dashboards                 { dashboards (without widgets), can_create, can_set_default }
 *   POST   /accounts/:a/dashboards { name, visibility, shared_with, layout }      -> 201 { dashboard }
 *   GET    /accounts/:a/dashboards/:id             { dashboard }
 *   PATCH  /accounts/:a/dashboards/:id { version, name?, visibility?, shared_with?, layout? }   409 when someone else saved
 *   POST   /accounts/:a/dashboards/:id/duplicate { name }       a private copy of one the caller can see
 *   DELETE /accounts/:a/dashboards/:id
 *   POST   /accounts/:a/dashboards/default { id | null }        the sub-account's first dashboard (null = Overview); admins
 *   POST   /accounts/:a/dashboards/data { widgets, from, to, tz }   { results: [{ id, data } | { id, error }], currency }
 *
 * Who: everybody with access to the sub-account sees the dashboards shared with everyone, those shared with them, and
 * their own. A private one is its owner's alone (anyone else, admins included, gets a 404); admins also see the ones
 * shared with chosen people. The owner and the sub-account's admins change / delete; viewers only look. The data route
 * checks each widget's own permission.
 */
import { withTx } from "../db/tx.js";
import { isAdminOf, checkPermission } from "../auth/permissions.js";
import { InputError } from "../lib/contactModel.js";
import { isId, newId } from "../lib/ids.js";
import { M as reportMath } from "../admin/reports.js";
import { assignableUsers, userName } from "../records/assignees.js";
import { cleanLayout, cleanName, cleanRange, cleanVisibility, cleanWidget, MAX_PER_OWNER, MAX_SHARED, MAX_WIDGETS } from "./model.js";
import { widgetData, WidgetError } from "./metrics.js";

const VIEW = { module: "general", action: "view" };
const EDIT = { module: "general", action: "edit" };
/** Widgets of one page counted at the same time. */
const PARALLEL = 3;

const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);
const widgetsOf = (d) => (Array.isArray(d.layout) ? d.layout : []);

export function dashboardRoutes(api, { pool, HttpError, guard }) {
  const base = "/accounts/:accountId/dashboards";
  const tx = (ctx, fn) => withTx(pool, ctx.actor, fn);
  const notFound = () => new HttpError(404, "not-found", "This dashboard does not exist or is not shared with you.");
  const adminOf = (ctx) => isAdminOf(ctx.profile, ctx.uid, ctx.accountId, ctx.subAccount);
  const canEdit = (ctx, d) => checkPermission(ctx, EDIT.module, EDIT.action).ok && (d.owner_id === ctx.uid || adminOf(ctx));

  const VISIBLE = "(d.owner_id = $2 OR d.visibility = 'everyone' OR (d.visibility = 'people' AND ($3::boolean OR $2 = ANY (d.shared_with))))";
  const SELECT = "SELECT d.*, u.email, u.display_name, u.full_name, u.first_name, u.last_name FROM dashboards d LEFT JOIN users u ON u.id = d.owner_id";
  const seen = (ctx) => [ctx.accountId, ctx.uid, adminOf(ctx)];

  const doc = (ctx, d, { layout = true } = {}) => ({
    id: d.id, name: d.name, visibility: d.visibility, owner_id: d.owner_id, owner_name: userName(d), mine: d.owner_id === ctx.uid, is_default: d.is_default,
    can_edit: canEdit(ctx, d), ...(canEdit(ctx, d) ? { shared_with: d.shared_with } : {}), version: d.version, updated_at: iso(d.updated_at),
    ...(layout ? { layout: widgetsOf(d) } : {}),
  });

  /** One dashboard the caller may see. */
  async function visible(db, ctx, id, { lock = false } = {}) {
    const { rows } = isId(id) ? await db.query(`${SELECT} WHERE d.sub_account_id = $1 AND ${VISIBLE} AND d.id = $4${lock ? " FOR UPDATE OF d" : ""}`, [...seen(ctx), id]) : { rows: [] };
    if (!rows[0]) throw notFound();
    return rows[0];
  }
  async function editable(db, ctx, id) {
    const d = await visible(db, ctx, id, { lock: true });
    if (!canEdit(ctx, d)) throw new HttpError(403, "permission-denied", "Only the person who made this dashboard or an admin can change it.");
    return d;
  }

  /** The people a dashboard is shared with: all must be able to open the sub-account. */
  async function people(db, ctx, raw) {
    const ids = [...new Set((Array.isArray(raw) ? raw : []).map((x) => String(x ?? "")))].filter(Boolean);
    if (ids.length > MAX_SHARED) throw new InputError("A dashboard can be shared with at most 100 people.");
    const usable = ids.length ? new Set((await assignableUsers(db, ctx.accountId, ctx.subAccount?.agency_id || null)).filter((u) => !u.suspended).map((u) => u.id)) : new Set();
    if (ids.some((id) => !usable.has(id))) throw new InputError("A person you picked does not have access to this sub-account.");
    return ids;
  }

  async function insert(db, ctx, d) {
    const { rows: [n] } = await db.query("SELECT count(*)::int AS n FROM dashboards WHERE sub_account_id = $1 AND owner_id = $2", [ctx.accountId, ctx.uid]);
    if (n.n >= MAX_PER_OWNER) throw new InputError("You can have at most 50 dashboards. Delete one first.");
    const id = newId();
    await db.query(
      "INSERT INTO dashboards (id, sub_account_id, owner_id, name, visibility, shared_with, layout, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $3)",
      [id, ctx.accountId, ctx.uid, d.name, d.visibility, d.shared_with, JSON.stringify(d.layout)],
    );
    return id;
  }
  const answer = async (ctx, id) => ({ dashboard: doc(ctx, await visible(pool, ctx, id)) });

  api.get(base, async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const { rows } = await pool.query(`${SELECT} WHERE d.sub_account_id = $1 AND ${VISIBLE} ORDER BY lower(d.name), d.id LIMIT 500`, seen(ctx));
    return { dashboards: rows.map((d) => doc(ctx, d, { layout: false })), can_create: checkPermission(ctx, EDIT.module, EDIT.action).ok, can_set_default: adminOf(ctx) };
  });

  api.post(base, async (req, reply) => {
    const ctx = await guard(req, req.params.accountId, EDIT);
    const b = req.body || {};
    const name = cleanName(b.name);
    const visibility = cleanVisibility(b.visibility ?? "private");
    const layout = cleanLayout(b.layout ?? []);
    const id = await tx(ctx, async (db) => insert(db, ctx, { name, visibility, layout, shared_with: visibility === "people" ? await people(db, ctx, b.shared_with) : [] }));
    return reply.code(201).send(await answer(ctx, id));
  });

  api.get(`${base}/:id`, async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    return answer(ctx, req.params.id);
  });

  api.patch(`${base}/:id`, async (req) => {
    const ctx = await guard(req, req.params.accountId, EDIT);
    const b = req.body || {};
    if (!Number.isInteger(b.version)) throw new InputError("version is required.");
    const row = await tx(ctx, async (db) => {
      const d = await editable(db, ctx, req.params.id);
      if (d.version !== b.version) throw new HttpError(409, "conflict", "Someone else changed this dashboard. Load it again and repeat your change.");
      const visibility = b.visibility === undefined ? d.visibility : cleanVisibility(b.visibility);
      if (visibility === "private" && d.owner_id !== ctx.uid) throw new HttpError(403, "permission-denied", "Only the person who made this dashboard can make it private.");
      const shared = visibility !== "people" ? [] : b.shared_with === undefined ? d.shared_with : await people(db, ctx, b.shared_with);
      const { rows } = await db.query(
        `UPDATE dashboards SET name = $2, visibility = $3, shared_with = $4, layout = $5, is_default = is_default AND $3 = 'everyone', version = version + 1, updated_at = now(), updated_by = $6
          WHERE id = $1 RETURNING *`,
        [d.id, b.name === undefined ? d.name : cleanName(b.name), visibility, shared, JSON.stringify(b.layout === undefined ? widgetsOf(d) : cleanLayout(b.layout)), ctx.uid],
      );
      return { ...d, ...rows[0] };
    });
    return { dashboard: doc(ctx, row) };
  });

  api.post(`${base}/:id/duplicate`, async (req, reply) => {
    const ctx = await guard(req, req.params.accountId, EDIT);
    const id = await tx(ctx, async (db) => {
      const d = await visible(db, ctx, req.params.id);
      return insert(db, ctx, { name: cleanName(req.body?.name ?? d.name), visibility: "private", shared_with: [], layout: widgetsOf(d) });
    });
    return reply.code(201).send(await answer(ctx, id));
  });

  api.delete(`${base}/:id`, async (req) => {
    const ctx = await guard(req, req.params.accountId, EDIT);
    await tx(ctx, async (db) => {
      const d = await editable(db, ctx, req.params.id);
      await db.query("DELETE FROM dashboards WHERE id = $1", [d.id]);
    });
    return { ok: true };
  });

  api.post(`${base}/default`, async (req) => {
    const ctx = await guard(req, req.params.accountId, { ...EDIT, admin: true });
    const id = req.body?.id ?? null;
    await tx(ctx, async (db) => {
      const d = id === null ? null : await visible(db, ctx, id, { lock: true });
      if (d && d.visibility !== "everyone") throw new HttpError(412, "failed-precondition", "Share this dashboard with everyone before making it the default.");
      await db.query("UPDATE dashboards SET is_default = false WHERE sub_account_id = $1 AND is_default", [ctx.accountId]);
      if (d) await db.query("UPDATE dashboards SET is_default = true WHERE id = $1", [d.id]);
    });
    return { ok: true };
  });

  api.post(`${base}/data`, async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const b = req.body || {};
    const list = Array.isArray(b.widgets) ? b.widgets : null;
    if (!list) throw new InputError("widgets must be a list.");
    if (list.length > MAX_WIDGETS) throw new InputError("A dashboard can have at most 30 widgets.");
    const currency = reportMath.currencyOf(ctx.subAccount);
    const scope = { pool, ctx, range: cleanRange(b, ctx.subAccount?.timezone), currency, now: Date.now() };
    const results = new Array(list.length);
    let next = 0;
    const worker = async () => {
      while (next < list.length) {
        const i = next++;
        const id = typeof list[i]?.id === "string" ? list[i].id.slice(0, 40) : String(i);
        try {
          results[i] = { id, data: await widgetData(scope, cleanWidget(list[i])) };
        } catch (err) {
          const known = err instanceof WidgetError || err instanceof InputError;
          if (!known) req.log?.warn?.(`[dashboards] widget ${list[i]?.metric}: ${err.message}`);
          results[i] = { id, error: known ? { code: err.code, message: err.message } : { code: "internal", message: "The numbers could not be loaded." } };
        }
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
    return { results, currency };
  });
}
