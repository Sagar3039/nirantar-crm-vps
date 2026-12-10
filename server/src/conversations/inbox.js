/**
 * Conversations inbox parity with GoHighLevel (SLA, saved views, response analytics, the thread's Activities):
 *
 *   GET  /accounts/:a/conversations/sla-settings              { enabled, enabled_at, settings, can_edit, can_dismiss }
 *   PUT  /accounts/:a/conversations/sla-settings              { enabled, settings }  (sub-account admins)
 *   POST /accounts/:a/conversations/:key/sla/dismiss          stops the running SLA clock without a reply
 *   GET  /accounts/:a/inbox-views                             the signed-in person's saved views
 *   POST /accounts/:a/inbox-views { name, config }, PATCH /accounts/:a/inbox-views/:id, DELETE /accounts/:a/inbox-views/:id
 *   GET  /accounts/:a/conversations/response-stats?from&to    first / average response, overdue, per user and channel
 *   GET  /accounts/:a/conversations/:key/activities           appointments, opportunities, payments, invoices and
 *                                                             AI agent replies of the conversation's contact
 * Everything is read per sub-account with indexes and LIMITs (FranNest: ~170k contacts).
 */
import { withTx } from "../db/tx.js";
import { checkStaffBox, isAdminOf, seesOnlyAssigned } from "../auth/permissions.js";
import { newId } from "../lib/ids.js";
import { DEFAULT_SLA, SLA_CHANNELS, SlaError, normalizeSlaSettings, slaState, slaTargets, slaVariant } from "./sla.js";
import * as M from "./model.js";
import { InputError } from "../lib/contactModel.js";

const VIEW = { module: "conversations", action: "view" };
const WRITE = { module: "conversations", action: "edit" };
const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);
export const MAX_VIEWS = 30;
export const MAX_STATS_DAYS = 92;
const VIEW_SORTS = ["latest", "oldest", "unread_first", "manual_latest", "manual_oldest", "sla_overdue", "sla_next"];
const VIEW_RAILS = ["all", "mine", "unassigned", "unanswered", "internal", "followed"];
const VIEW_TABS = ["Unread", "Recent", "Starred", "All"];

/** The sub-account's SLA config: { enabled, enabledAt, settings } (defaults while never saved). */
export async function loadSlaConfig(db, accountId) {
  const { rows } = await db.query("SELECT enabled, enabled_at, settings FROM inbox_sla_settings WHERE sub_account_id = $1", [accountId]);
  const r = rows[0];
  if (!r) return { enabled: false, enabledAt: null, settings: { ...DEFAULT_SLA } };
  let settings;
  try { settings = normalizeSlaSettings(r.settings); } catch { settings = { ...DEFAULT_SLA }; }
  return { enabled: r.enabled, enabledAt: r.enabled_at ? r.enabled_at.getTime() : null, settings };
}

/** A conversation doc (repo.conversationDoc) plus its SLA now: { status, since, due_soon_at, overdue_at }. */
export function withSla(doc, config, now = Date.now()) {
  const v = slaVariant(config.settings);
  const s = slaState({ since: doc.sla_since?.[v], dismissedAt: doc.sla_dismissed_at, channel: doc.last_message?.type }, config, now);
  return { ...doc, sla: { status: s.status, since: s.since ? new Date(s.since).toISOString() : null, due_soon_at: s.dueSoonAt ? new Date(s.dueSoonAt).toISOString() : null, overdue_at: s.overdueAt ? new Date(s.overdueAt).toISOString() : null } };
}

/** A saved view's config, checked: { rail, tab, channel, sort, filters }. */
export function cleanViewConfig(raw) {
  const c = raw && typeof raw === "object" ? raw : {};
  const out = {};
  if (VIEW_RAILS.includes(c.rail)) out.rail = c.rail;
  if (VIEW_TABS.includes(c.tab)) out.tab = c.tab;
  if (typeof c.channel === "string" && /^[a-z_]{1,20}$/.test(c.channel)) out.channel = c.channel;
  if (VIEW_SORTS.includes(c.sort)) out.sort = c.sort;
  if (c.filters) {
    // Same rules as the list's ?filters= ("me" is kept: it means whoever opens the view).
    const conditions = (Array.isArray(c.filters.conditions) ? c.filters.conditions : []).map((x) => ({ ...x, value: x?.value === "me" ? "__me__" : x?.value }));
    const f = M.parseConversationFilters({ match: c.filters.match, conditions });
    if (f) out.filters = { match: f.match, conditions: f.conditions.map((x) => ({ ...x, value: x.value === "__me__" ? "me" : x.value })) };
  }
  return out;
}

const viewDoc = (r) => ({ id: r.id, name: r.name, config: r.config || {}, position: r.position, created_date: iso(r.created_at), updated_date: iso(r.updated_at) });

/** Range of the analytics view: from / to as ISO instants (default: the last 30 days), at most MAX_STATS_DAYS. */
export function statsRange(q, now = Date.now()) {
  const to = q?.to && Number.isFinite(Date.parse(q.to)) ? Date.parse(q.to) : now;
  const from = q?.from && Number.isFinite(Date.parse(q.from)) ? Date.parse(q.from) : to - 30 * 86_400_000;
  if (from >= to) throw new InputError("The start of the range must be before its end.");
  if (to - from > MAX_STATS_DAYS * 86_400_000) throw new InputError(`Choose at most ${MAX_STATS_DAYS} days.`);
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString() };
}

/**
 * Response times of a sub-account in a range. A "wait" starts at the customer's first message after the last counted
 * reply and ends at the next counted reply (the same rule as the SLA clock). first response = the first wait of each
 * conversation in the range. Overdue = waits answered after (or still open past) the overdue target.
 */
export async function responseStats(db, accountId, { from, to }, config, now = Date.now()) {
  const s = config.settings || DEFAULT_SLA;
  const kinds = ["manual", ...(s.count_workflow ? ["workflow", "bulk"] : []), ...(s.count_ai ? ["ai"] : [])];
  const p = [accountId, from, to, kinds, iso(new Date(now))];
  const target = (key) => {
    const base = slaTargets(s, "__common__")[key];
    const parts = s.mode === "channel" ? Object.keys(s.channels || {}).filter((c) => SLA_CHANNELS.includes(c)) : [];
    if (!parts.length) { p.push(base); return `$${p.length}::bigint`; }
    const cases = parts.map((ch) => { p.push(ch, slaTargets(s, ch)[key]); return `WHEN $${p.length - 1} THEN $${p.length}::bigint`; }).join(" ");
    p.push(base);
    return `(CASE w.channel ${cases} ELSE $${p.length}::bigint END)`;
  };
  const overdueMs = target("overdueMs");
  const { rows } = await db.query(
    `WITH m AS (
       SELECT conv_key, created_at, id, type, direction, sender_id,
              (crm_outbound_kind(direction, type, data) = ANY ($4::text[])) AS is_reply
         FROM activities
        WHERE sub_account_id = $1 AND created_at >= $2::timestamptz AND created_at < $3::timestamptz
          AND conv_key IS NOT NULL AND type = ANY (crm_inbox_types()) AND type <> 'note'
          AND (direction = 'inbound' OR direction = 'outbound')
     ), g AS (
       SELECT *, coalesce(sum(is_reply::int) OVER (PARTITION BY conv_key ORDER BY created_at, id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS grp
         FROM m
     ), w AS (
       SELECT conv_key, grp,
              min(created_at) FILTER (WHERE direction = 'inbound') AS started,
              (array_agg(type ORDER BY created_at, id) FILTER (WHERE direction = 'inbound'))[1] AS channel,
              min(created_at) FILTER (WHERE is_reply) AS answered,
              (array_agg(sender_id ORDER BY created_at, id) FILTER (WHERE is_reply))[1] AS responder,
              row_number() OVER (PARTITION BY conv_key ORDER BY grp) AS nth
         FROM g GROUP BY conv_key, grp
     ), x AS (
       SELECT w.*, extract(epoch FROM (w.answered - w.started)) * 1000 AS ms,
              extract(epoch FROM (coalesce(w.answered, $5::timestamptz) - w.started)) * 1000 > ${overdueMs} AS overdue,
              w.nth = min(w.nth) FILTER (WHERE w.started IS NOT NULL) OVER (PARTITION BY w.conv_key) AS first_wait
         FROM w WHERE w.started IS NOT NULL
     )
     SELECT 'all' AS dim, NULL AS key,
            count(*)::int AS waits, count(answered)::int AS answered,
            round(avg(ms))::bigint AS avg_ms, round(avg(ms) FILTER (WHERE first_wait))::bigint AS first_ms,
            count(*) FILTER (WHERE overdue)::int AS overdue
       FROM x
     UNION ALL
     SELECT 'user', coalesce(responder, ''), count(*)::int, count(answered)::int, round(avg(ms))::bigint,
            round(avg(ms) FILTER (WHERE first_wait))::bigint, count(*) FILTER (WHERE overdue)::int
       FROM x WHERE answered IS NOT NULL GROUP BY responder
     UNION ALL
     SELECT 'channel', coalesce(channel, 'sms'), count(*)::int, count(answered)::int, round(avg(ms))::bigint,
            round(avg(ms) FILTER (WHERE first_wait))::bigint, count(*) FILTER (WHERE overdue)::int
       FROM x GROUP BY channel`,
    p,
  );
  const row = (r) => ({ waits: r.waits, answered: r.answered, unanswered: r.waits - r.answered, avg_response_ms: r.avg_ms == null ? null : Number(r.avg_ms), first_response_ms: r.first_ms == null ? null : Number(r.first_ms), overdue: r.overdue });
  const all = rows.find((r) => r.dim === "all");
  return {
    from, to,
    totals: all ? row(all) : row({ waits: 0, answered: 0, avg_ms: null, first_ms: null, overdue: 0 }),
    by_user: rows.filter((r) => r.dim === "user").map((r) => ({ uid: r.key || null, ...row(r) })).sort((a, b) => b.answered - a.answered).slice(0, 100),
    by_channel: rows.filter((r) => r.dim === "channel").map((r) => ({ channel: r.key, ...row(r) })).sort((a, b) => b.waits - a.waits),
  };
}

/** May this person see the contact's payments? "View payments", and for "only assigned data" staff their own contact. */
async function seesPayments(db, ctx, contactId) {
  if (!checkStaffBox(ctx, "payments", "view_payments", "view payments").ok) return false;
  if (!seesOnlyAssigned(ctx)) return true;
  return Boolean((await db.query("SELECT 1 FROM contacts WHERE sub_account_id = $1 AND id = $2 AND assigned_to = $3", [ctx.accountId, contactId, ctx.uid])).rows[0]);
}

/** The thread's "Activities": records of the contact other than messages, newest first, at most `limit` per kind. */
export async function threadActivities(db, accountId, contactId, { limit = 50, payments = true } = {}) {
  const n = Math.min(Math.max(Number(limit) || 50, 1), 100);
  const [appts, deals, pays, invoices, ai] = await Promise.all([
    db.query(`SELECT id, title, status, start_time, end_time, created_at, updated_at FROM appointments
               WHERE sub_account_id = $1 AND contact_id = $2 ORDER BY coalesce(start_time, created_at) DESC LIMIT ${n}`, [accountId, contactId]),
    db.query(`SELECT d.id, d.title, d.status, d.stage, d.value, d.currency, d.created_at, d.updated_at FROM deals d
               WHERE d.sub_account_id = $1 AND (d.contact_id = $2 OR EXISTS (SELECT 1 FROM deal_contacts dc WHERE dc.sub_account_id = d.sub_account_id AND dc.deal_id = d.id AND dc.contact_id = $2))
               ORDER BY d.updated_at DESC LIMIT ${n}`, [accountId, contactId]),
    !payments ? { rows: [] } : db.query(`SELECT id, status, amount_cents, doc ->> 'currency' AS currency, created_at FROM pay_transactions
               WHERE sub_account_id = $1 AND contact_id = $2 ORDER BY created_at DESC LIMIT ${n}`, [accountId, contactId]),
    !payments ? { rows: [] } : db.query(`SELECT id, status, number, total_cents, doc ->> 'currency' AS currency, due_date, created_at, updated_at FROM pay_invoices
               WHERE sub_account_id = $1 AND contact_id = $2 ORDER BY created_at DESC LIMIT ${n}`, [accountId, contactId]),
    db.query(`SELECT id, type, left(coalesce(body, ''), 200) AS preview, data ->> 'ai_agent_id' AS agent_id, sender_id, created_at FROM activities
               WHERE sub_account_id = $1 AND contact_id = $2 AND direction = 'outbound' AND data ->> 'ai_generated' = 'true'
               ORDER BY created_at DESC LIMIT ${n}`, [accountId, contactId]),
  ]);
  const out = [];
  for (const r of appts.rows) out.push({ kind: "appointment", id: r.id, at: iso(r.start_time || r.created_at), title: r.title || "", status: r.status, start_time: iso(r.start_time), end_time: iso(r.end_time) });
  for (const r of deals.rows) out.push({ kind: "opportunity", id: r.id, at: iso(r.updated_at || r.created_at), title: r.title || "", status: r.status, stage: r.stage || null, value: Number(r.value) || 0, currency: r.currency || null });
  for (const r of pays.rows) out.push({ kind: "payment", id: r.id, at: iso(r.created_at), status: r.status, amount_cents: Number(r.amount_cents) || 0, currency: r.currency || null });
  for (const r of invoices.rows) out.push({ kind: "invoice", id: r.id, at: iso(r.created_at), status: r.status, number: r.number || null, total_cents: Number(r.total_cents) || 0, currency: r.currency || null, due_date: r.due_date || null });
  for (const r of ai.rows) out.push({ kind: "ai_log", id: r.id, at: iso(r.created_at), channel: r.type, preview: r.preview, agent_id: r.agent_id || null, sent_by: r.sender_id || null });
  return out.sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
}

export function inboxRoutes(api, { pool, HttpError, guard }) {
  const tx = (ctx, fn) => withTx(pool, { ...ctx.actor, source: "web" }, fn);
  const admin = (ctx) => isAdminOf(ctx.profile, ctx.uid, ctx.accountId, ctx.subAccount);
  const bad = (err) => {
    if (err instanceof SlaError) throw new HttpError(400, "invalid-argument", err.message);
    throw err;
  };

  api.get("/accounts/:accountId/conversations/sla-settings", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const c = await loadSlaConfig(pool, ctx.accountId);
    return { enabled: c.enabled, enabled_at: c.enabledAt ? new Date(c.enabledAt).toISOString() : null, settings: c.settings, can_edit: admin(ctx), can_dismiss: c.settings.dismiss === "all" || admin(ctx) };
  });

  api.put("/accounts/:accountId/conversations/sla-settings", async (req) => {
    const ctx = await guard(req, req.params.accountId, WRITE);
    if (!admin(ctx)) throw new HttpError(403, "permission-denied", "Only a sub-account admin can change the SLA settings.");
    let settings;
    try { settings = normalizeSlaSettings(req.body?.settings); } catch (err) { bad(err); }
    const enabled = req.body?.enabled === true;
    await tx(ctx, (db) => db.query(
      `INSERT INTO inbox_sla_settings (sub_account_id, enabled, enabled_at, settings, updated_at, updated_by)
       VALUES ($1, $2, CASE WHEN $2 THEN now() END, $3, now(), $4)
       ON CONFLICT (sub_account_id) DO UPDATE SET enabled = EXCLUDED.enabled,
         enabled_at = CASE WHEN NOT EXCLUDED.enabled THEN NULL WHEN inbox_sla_settings.enabled THEN inbox_sla_settings.enabled_at ELSE now() END,
         settings = EXCLUDED.settings, updated_at = now(), updated_by = EXCLUDED.updated_by`,
      [ctx.accountId, enabled, JSON.stringify(settings), ctx.uid],
    ));
    const c = await loadSlaConfig(pool, ctx.accountId);
    return { enabled: c.enabled, enabled_at: c.enabledAt ? new Date(c.enabledAt).toISOString() : null, settings: c.settings, can_edit: true, can_dismiss: true };
  });

  api.post("/accounts/:accountId/conversations/:key/sla/dismiss", async (req) => {
    const ctx = await guard(req, req.params.accountId, WRITE);
    const k = M.parseConversationKey(req.params.key);
    const c = await loadSlaConfig(pool, ctx.accountId);
    if (c.settings.dismiss === "admins" && !admin(ctx)) throw new HttpError(403, "permission-denied", "Only admins can dismiss an SLA in this sub-account.");
    const { rows } = await tx(ctx, (db) => db.query(
      "UPDATE conversations SET sla_dismissed_at = now(), sla_dismissed_by = $3 WHERE sub_account_id = $1 AND conv_key = $2 RETURNING conv_key, sla_dismissed_at",
      [ctx.accountId, k.key, ctx.uid],
    ));
    if (!rows[0]) throw new HttpError(404, "not-found", "Conversation not found.");
    return { id: rows[0].conv_key, sla_dismissed_at: iso(rows[0].sla_dismissed_at) };
  });

  /* ---- saved views ---- */

  api.get("/accounts/:accountId/inbox-views", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const { rows } = await pool.query(`SELECT * FROM inbox_views WHERE sub_account_id = $1 AND owner_uid = $2 ORDER BY position, created_at LIMIT ${MAX_VIEWS}`, [ctx.accountId, ctx.uid]);
    return { views: rows.map(viewDoc) };
  });

  const viewName = (v) => {
    const name = String(v ?? "").trim().slice(0, 60);
    if (!name) throw new HttpError(400, "invalid-argument", "Give the view a name.");
    return name;
  };

  api.post("/accounts/:accountId/inbox-views", async (req, reply) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const name = viewName(req.body?.name);
    const config = cleanViewConfig(req.body?.config);
    const row = await tx(ctx, async (db) => {
      const { rows: n } = await db.query("SELECT count(*)::int AS n, coalesce(max(position), -1) AS top FROM inbox_views WHERE sub_account_id = $1 AND owner_uid = $2", [ctx.accountId, ctx.uid]);
      if (n[0].n >= MAX_VIEWS) throw new HttpError(400, "invalid-argument", `You can save at most ${MAX_VIEWS} views.`);
      const { rows } = await db.query("INSERT INTO inbox_views (id, sub_account_id, owner_uid, name, config, position) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *",
        [newId(), ctx.accountId, ctx.uid, name, JSON.stringify(config), n[0].top + 1]);
      return rows[0];
    });
    reply.code(201);
    return { view: viewDoc(row) };
  });

  api.patch("/accounts/:accountId/inbox-views/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const b = req.body || {};
    const name = b.name !== undefined ? viewName(b.name) : null;
    const config = b.config !== undefined ? JSON.stringify(cleanViewConfig(b.config)) : null;
    const { rows } = await tx(ctx, (db) => db.query(
      `UPDATE inbox_views SET name = coalesce($4, name), config = coalesce($5::jsonb, config), updated_at = now()
        WHERE sub_account_id = $1 AND owner_uid = $2 AND id = $3 RETURNING *`,
      [ctx.accountId, ctx.uid, String(req.params.id), name, config],
    ));
    if (!rows[0]) throw new HttpError(404, "not-found", "View not found.");
    return { view: viewDoc(rows[0]) };
  });

  api.delete("/accounts/:accountId/inbox-views/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const { rowCount } = await tx(ctx, (db) => db.query("DELETE FROM inbox_views WHERE sub_account_id = $1 AND owner_uid = $2 AND id = $3", [ctx.accountId, ctx.uid, String(req.params.id)]));
    if (!rowCount) throw new HttpError(404, "not-found", "View not found.");
    return { ok: true };
  });

  /* ---- analytics + thread activities ---- */

  api.get("/accounts/:accountId/conversations/response-stats", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const range = statsRange(req.query);
    const config = await loadSlaConfig(pool, ctx.accountId);
    const stats = await responseStats(pool, ctx.accountId, range, config);
    // Open SLAs now (the partial index of the clock in use).
    const col = `sla_since_${slaVariant(config.settings)}`;
    let open = { overdue: 0, due_soon: 0, on_track: 0 };
    if (config.enabled) {
      const { rows } = await pool.query(
        `SELECT ${col} AS since, sla_dismissed_at, last_type FROM conversations WHERE sub_account_id = $1 AND ${col} IS NOT NULL ORDER BY ${col} LIMIT 20000`,
        [ctx.accountId],
      );
      for (const r of rows) {
        const s = slaState({ since: r.since, dismissedAt: r.sla_dismissed_at, channel: r.last_type }, config);
        if (open[s.status] !== undefined) open[s.status] += 1;
      }
    }
    return { ...stats, sla_enabled: config.enabled, open_sla: open };
  });

  api.get("/accounts/:accountId/conversations/:key/activities", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const k = M.parseConversationKey(req.params.key);
    if (!k.contactId) return { activities: [] };
    return { activities: await threadActivities(pool, ctx.accountId, k.contactId, { limit: req.query?.limit, payments: await seesPayments(pool, ctx, k.contactId) }) };
  });
}
