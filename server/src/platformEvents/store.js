/**
 * Platform events on PostgreSQL (999zz_platform_events.sql): system workflow rules, recipients, broadcast audiences,
 * the delivery log (platform_messages) and notification preferences. Pure decisions live in ./model.js.
 */
import { randomBytes } from "node:crypto";
import { DEFAULT_RULES, validateRule, roleGroup, render, categoryOfEvent, broadcastType, conditionsMatch, recipientAllowed, ROLE_LABELS } from "./model.js";

export const newId = (prefix) => `${prefix}_${randomBytes(9).toString("base64url")}`;
const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);
export const MAX_RECIPIENTS_PER_ACTION = 500;

/* ---- rules -------------------------------------------------------------------------------------------------- */

export function ruleDoc(r) {
  return {
    id: r.id, default_key: r.default_key, is_default: Boolean(r.default_key), name: r.name, event_type: r.event_type, enabled: r.enabled,
    conditions: r.conditions || {}, actions: r.actions || [], delay_minutes: r.delay_minutes, created_at: iso(r.created_at), updated_at: iso(r.updated_at), updated_by: r.updated_by,
  };
}

/** Puts the shipped rules in place once (an admin's edits are kept; a shipped rule can be disabled, not deleted). */
export async function ensureDefaultRules(db) {
  for (const d of DEFAULT_RULES) {
    const { rule } = validateRule(d);
    await db.query(
      `INSERT INTO system_workflow_rules (id, default_key, name, event_type, enabled, conditions, actions, delay_minutes)
       VALUES ($1, $2, $3, $4, true, $5, $6, $7) ON CONFLICT (default_key) DO NOTHING`,
      [`swr_${d.default_key}`, d.default_key, rule.name, rule.event_type, JSON.stringify(rule.conditions), JSON.stringify(rule.actions), rule.delay_minutes],
    );
  }
}

export async function listRules(db) {
  const { rows } = await db.query("SELECT * FROM system_workflow_rules ORDER BY default_key IS NULL, event_type, name, id");
  return rows.map(ruleDoc);
}

export async function getRule(db, id) {
  const { rows } = await db.query("SELECT * FROM system_workflow_rules WHERE id = $1", [id]);
  return rows[0] ? ruleDoc(rows[0]) : null;
}

export async function saveRule(db, id, rule, by) {
  const { rows } = await db.query(
    `INSERT INTO system_workflow_rules (id, name, event_type, enabled, conditions, actions, delay_minutes, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (id) DO UPDATE SET name = $2, event_type = $3, enabled = $4, conditions = $5, actions = $6, delay_minutes = $7, updated_by = $8, updated_at = now()
     RETURNING *`,
    [id, rule.name, rule.event_type, rule.enabled, JSON.stringify(rule.conditions), JSON.stringify(rule.actions), rule.delay_minutes, by],
  );
  return ruleDoc(rows[0]);
}

/* ---- people ------------------------------------------------------------------------------------------------- */

const USER_COLS = "u.id, u.email, u.role, u.status, u.agency_id, u.display_name, u.first_name, u.full_name, u.assigned_subaccounts, u.data";
const ACTIVE = "coalesce(u.status, 'active') = 'active'";
const AGENCY_ROLES = ["agency_owner", "agency_admin", "admin", "owner"];
const SUB_ADMIN_ROLES = ["sub_account_admin", "sub_account_owner", "subaccount_admin"];

function personOf(r) {
  const name = r.full_name || r.display_name || [r.first_name].filter(Boolean).join(" ") || (r.email ? String(r.email).split("@")[0] : "");
  return {
    id: r.id, email: r.email ? String(r.email) : null, role: r.role || null, status: r.status || "active", agency_id: r.agency_id || null,
    name, first_name: r.first_name || String(name).split(" ")[0] || "", subaccount_access: r.access || r.data?.subaccount_access || {},
  };
}

async function withAccess(db, rows) {
  if (!rows.length) return [];
  const { rows: acc } = await db.query("SELECT user_id, sub_account_id, role, status FROM user_subaccount_access WHERE user_id = ANY($1::text[])", [rows.map((r) => r.id)]);
  const by = new Map();
  for (const a of acc) {
    if (!by.has(a.user_id)) by.set(a.user_id, {});
    by.get(a.user_id)[a.sub_account_id] = { role: a.role, status: a.status };
  }
  return rows.map((r) => personOf({ ...r, access: by.get(r.id) || {} }));
}

async function usersWhere(db, where, args, limit = MAX_RECIPIENTS_PER_ACTION) {
  const { rows } = await db.query(`SELECT ${USER_COLS} FROM users u WHERE ${where} ORDER BY u.id LIMIT ${Number(limit) + 0}`, args);
  return withAccess(db, rows);
}

export const agencyAdmins = (db, agencyId) => (agencyId ? usersWhere(db, `u.agency_id = $1 AND u.role = ANY($2::text[]) AND ${ACTIVE}`, [agencyId, AGENCY_ROLES]) : []);

export async function subAccountAdmins(db, subId) {
  if (!subId) return [];
  return usersWhere(db,
    `${ACTIVE} AND (u.id IN (SELECT owner_uid FROM sub_accounts WHERE id = $1 AND owner_uid IS NOT NULL)
       OR u.id IN (SELECT a.user_id FROM user_subaccount_access a JOIN users x ON x.id = a.user_id
                    WHERE a.sub_account_id = $1 AND coalesce(a.status, '') <> 'suspended' AND coalesce(a.role, x.role) = ANY($2::text[]))
       OR ($1 = ANY(u.assigned_subaccounts) AND u.role = ANY($2::text[])))`,
    [subId, SUB_ADMIN_ROLES]);
}

export const platformAdmins = (db) => usersWhere(db, `u.role IN ('platform_admin', 'platformAdmin') AND ${ACTIVE}`, []);

export async function userById(db, id) {
  if (!id) return null;
  return (await usersWhere(db, "u.id = $1", [id], 1))[0] || null;
}

/** The people one action of a rule goes to, for one event (deduplicated, capped). */
/** Ticket and SLA events are about one requester: with no login they are reached by e-mail only, never via their agency's admins. */
const aboutARequester = (topic) => /^(ticket|sla)\./.test(String(topic || ""));

export async function recipientsFor(db, to, ev) {
  const out = [];
  const p = ev.payload || {};
  for (const who of to) {
    if (who === "subject") {
      const u = await userById(db, ev.user_id);
      if (u) out.push(u);
      else if (p.invitee?.email) out.push({ id: null, email: String(p.invitee.email), name: p.invitee.name || "", first_name: String(p.invitee.name || "").split(" ")[0] || "", role: null });
      else if (aboutARequester(ev.topic)) { if (p.requester?.email) out.push({ id: null, email: String(p.requester.email), name: p.requester.name || "", first_name: String(p.requester.name || "").split(" ")[0] || "", role: null }); }
      else if (ev.sub_account_id && p.scope === "sub_account") out.push(...(await subAccountAdmins(db, ev.sub_account_id)));
      else if (ev.agency_id) out.push(...(await agencyAdmins(db, ev.agency_id)));
    } else if (who === "actor") {
      if (ev.actor?.type === "user" && ev.actor.id) { const u = await userById(db, ev.actor.id); if (u) out.push(u); }
    } else if (who === "agency_admins") out.push(...(await agencyAdmins(db, ev.agency_id)));
    else if (who === "sub_account_admins") out.push(...(await subAccountAdmins(db, ev.sub_account_id)));
    else if (who === "platform_admins") out.push(...(await platformAdmins(db)));
  }
  const seen = new Set();
  return out.filter((r) => {
    const k = r.id || `@${String(r.email || "").toLowerCase()}`;
    if (!r.id && !r.email) return false;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).slice(0, MAX_RECIPIENTS_PER_ACTION);
}

/* ---- merge fields ------------------------------------------------------------------------------------------- */

async function names(db, ev) {
  const [a, s] = await Promise.all([
    ev.agency_id ? db.query("SELECT name FROM agencies WHERE id = $1", [ev.agency_id]) : { rows: [] },
    ev.sub_account_id ? db.query("SELECT name FROM sub_accounts WHERE id = $1", [ev.sub_account_id]) : { rows: [] },
  ]);
  return { agency: a.rows[0]?.name || "", sub_account: s.rows[0]?.name || "" };
}

export function varsFor(ev, recipient, { agencyName = "", subName = "", brand = "Inasuitcase", appUrl = "" } = {}) {
  const p = ev.payload || {};
  return {
    ...p,
    recipient: { first_name: recipient?.first_name || "", name: recipient?.name || "", email: recipient?.email || "" },
    agency: { name: agencyName || p.agency_name || "" },
    sub_account: { name: subName || p.sub_account_name || "" },
    place: { name: subName || agencyName || p.place_name || "" },
    actor: { name: ev.actor?.name || p.actor_name || "" },
    brand: { name: brand },
    app_url: appUrl,
  };
}

/** One action, rendered for one person. */
export function renderAction(action, vars) {
  return {
    subject: action.subject ? render(action.subject, vars) : null,
    title: render(action.title, vars).slice(0, 300),
    body: render(action.body, vars).slice(0, 10000),
    link: action.link ? render(action.link, vars).trim().slice(0, 1000) || null : null,
    cta_label: action.cta_label ? render(action.cta_label, vars).slice(0, 60) : null,
  };
}

const expiresAt = (hours, from = Date.now()) => (hours > 0 ? new Date(from + hours * 3600000).toISOString() : null);

export async function insertMessage(db, m) {
  const id = m.id || newId("pm");
  const { rows } = await db.query(
    `INSERT INTO platform_messages (id, dedupe_key, source, rule_id, broadcast_id, event_id, category, channel, user_id, email, agency_id, sub_account_id,
                                    title, body, link, cta_label, options, send_at, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, coalesce($18::timestamptz, now()), $19)
     ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
    [id, m.dedupe_key, m.source, m.rule_id || null, m.broadcast_id || null, m.event_id || null, m.category, m.channel, m.user_id || null, m.email || null,
      m.agency_id || null, m.sub_account_id || null, m.title || "", m.body || "", m.link || null, m.cta_label || null, JSON.stringify(m.options || {}), m.send_at || null, m.expires_at || null],
  );
  return rows[0]?.id || null;
}

function actionOptions(a, rendered) {
  const o = {};
  if (a.channel === "email") o.subject = rendered.subject || rendered.title;
  if (a.channel === "popup") o.popup_mode = a.popup_mode || "once";
  if (a.channel === "highlight") { o.style = a.highlight_style || "banner"; if (a.menu_path) o.menu_path = a.menu_path; }
  return o;
}

/**
 * The System workflows for one event: every enabled rule of its type whose conditions pass queues one message per
 * action and person (platform_messages, dedupe key event:rule:action:person, so a redelivered event queues nothing
 * twice). The dispatcher sends them when send_at comes (the rule's delay).
 */
export async function runRulesForEvent(db, ev, { brand = "Inasuitcase", appUrl = "", now = Date.now(), rules = null } = {}) {
  const list = rules || (await db.query("SELECT * FROM system_workflow_rules WHERE enabled AND event_type = $1 ORDER BY id", [ev.topic])).rows.map(ruleDoc);
  const label = await names(db, ev);
  let queued = 0;
  for (const rule of list) {
    if (!conditionsMatch(rule, ev)) continue;
    const sendAt = new Date(now + (Number(rule.delay_minutes) || 0) * 60000).toISOString();
    for (const action of rule.actions || []) {
      const people = (await recipientsFor(db, action.to || [], ev)).filter((r) => recipientAllowed(rule, r, ev));
      for (const r of people) {
        if (action.channel !== "email" && !r.id) continue; // in-app needs a profile
        const rendered = renderAction(action, varsFor(ev, r, { agencyName: label.agency, subName: label.sub_account, brand, appUrl }));
        const id = await insertMessage(db, {
          dedupe_key: `ev:${ev.id}:${rule.id}:${action.id}:${r.id || String(r.email).toLowerCase()}`, source: "rule", rule_id: rule.id, event_id: ev.id,
          category: categoryOfEvent(ev.topic), channel: action.channel, user_id: r.id, email: r.email, agency_id: ev.agency_id, sub_account_id: ev.sub_account_id,
          ...rendered, options: actionOptions(action, rendered), send_at: sendAt, expires_at: expiresAt(action.expires_hours, Date.parse(sendAt)),
        });
        if (id) queued += 1;
      }
    }
  }
  return queued;
}

/* ---- broadcasts --------------------------------------------------------------------------------------------- */

export function broadcastDoc(r) {
  return {
    id: r.id, type: r.type, title: r.title, body: r.body, cta_label: r.cta_label, cta_url: r.cta_url, channels: r.channels || [], audience: r.audience || {}, options: r.options || {},
    status: r.status, send_at: iso(r.send_at), starts_at: iso(r.starts_at), ends_at: iso(r.ends_at), recipients: r.recipients, created_by: r.created_by,
    created_by_name: r.created_by_name, created_at: iso(r.created_at), updated_at: iso(r.updated_at), sent_at: iso(r.sent_at), cancelled_at: iso(r.cancelled_at),
  };
}

export async function getBroadcast(db, id, { forUpdate = false } = {}) {
  const { rows } = await db.query(`SELECT * FROM platform_broadcasts WHERE id = $1 ${forUpdate ? "FOR UPDATE" : ""}`, [id]);
  return rows[0] ? broadcastDoc(rows[0]) : null;
}

/**
 * The people a broadcast audience means: active, signed-up profiles (invited people who never signed up are left out),
 * filtered by agency, sub-account (its team and its agency's owners), audience role and the agency's plan status.
 * -> SQL where + args, shared by the count, the sample and the send.
 */
export function audienceWhere(a = {}) {
  const args = [];
  const where = [ACTIVE, "coalesce((u.data->>'pending_signup')::boolean, false) = false", "u.id NOT LIKE 'pending\\_%'"];
  const arg = (v) => { args.push(v); return `$${args.length}`; };
  if (a.agency_ids?.length) where.push(`u.agency_id = ANY(${arg(a.agency_ids)}::text[])`);
  if (a.sub_account_ids?.length) {
    const s = arg(a.sub_account_ids);
    where.push(`(u.assigned_subaccounts && ${s}::text[] OR u.id IN (SELECT user_id FROM user_subaccount_access WHERE sub_account_id = ANY(${s}::text[]))
      OR (u.role = ANY(${arg(AGENCY_ROLES)}::text[]) AND u.agency_id IN (SELECT agency_id FROM sub_accounts WHERE id = ANY(${s}::text[]))))`);
  }
  if (a.roles?.length) {
    const ors = [];
    if (a.roles.includes("platform_admin")) ors.push("u.role IN ('platform_admin', 'platformAdmin')");
    if (a.roles.includes("agency_admin")) ors.push(`u.role = ANY(${arg(AGENCY_ROLES)}::text[])`);
    if (a.roles.includes("sub_account_admin")) {
      const r = arg(SUB_ADMIN_ROLES);
      ors.push(`(u.role = ANY(${r}::text[]) OR u.id IN (SELECT user_id FROM user_subaccount_access WHERE role = ANY(${r}::text[])))`);
    }
    if (a.roles.includes("staff")) ors.push("u.role IN ('staff', 'viewer')");
    where.push(`(${ors.join(" OR ") || "false"})`);
  }
  if (a.trial_status) {
    const bill = "(SELECT b.status FROM billing_accounts b WHERE b.id = 'agency_' || u.agency_id)";
    if (a.trial_status === "trialing") where.push(`${bill} = 'trialing'`);
    else if (a.trial_status === "paying") where.push(`${bill} IN ('active', 'past_due', 'paused')`);
    else if (a.trial_status === "no_plan") where.push(`u.agency_id IS NOT NULL AND coalesce(${bill}, 'incomplete') IN ('incomplete', 'none')`);
  }
  return { where: where.join(" AND "), args };
}

export async function audienceCount(db, audience) {
  const { where, args } = audienceWhere(audience);
  const { rows } = await db.query(`SELECT count(*)::int AS n FROM users u WHERE ${where}`, args);
  return rows[0].n;
}

export async function audienceSample(db, audience, limit = 8) {
  const { where, args } = audienceWhere(audience);
  const { rows } = await db.query(`SELECT ${USER_COLS} FROM users u WHERE ${where} ORDER BY u.created_at DESC NULLS LAST, u.id LIMIT ${Math.min(50, Number(limit) || 8)}`, args);
  return rows.map(personOf).map((p) => ({ id: p.id, name: p.name, email: p.email, role: ROLE_LABELS[p.role] || p.role || "" }));
}

function broadcastMessage(b, channel) {
  const t = broadcastType(b.type);
  const o = {};
  if (channel === "email") o.subject = b.options?.email_subject || b.title;
  if (channel === "popup") o.popup_mode = b.options?.popup_mode || "once";
  if (channel === "highlight") { o.style = b.options?.highlight_style || "banner"; if (b.options?.menu_path) o.menu_path = b.options.menu_path; }
  if (t?.unsubscribable) o.unsubscribable = true;
  o.broadcast_type = b.type;
  return { category: t?.category || "newsletter", title: b.title, body: b.body, link: b.cta_url || null, cta_label: b.cta_label || null, options: o };
}

/** Queues a broadcast for everyone in its audience (one message per person and channel). -> how many people. */
export async function expandBroadcast(db, b, { batch = 2000 } = {}) {
  const { where, args } = audienceWhere(b.audience);
  const expires = b.type === "maintenance" && b.ends_at ? b.ends_at : null;
  let after = "";
  let people = 0;
  for (;;) {
    const { rows } = await db.query(`SELECT ${USER_COLS} FROM users u WHERE ${where} AND u.id > $${args.length + 1} ORDER BY u.id LIMIT ${batch}`, [...args, after]);
    if (!rows.length) break;
    for (const r of rows.map(personOf)) {
      people += 1;
      for (const channel of b.channels) {
        if (channel === "email" && !r.email) continue;
        await insertMessage(db, {
          dedupe_key: `bc:${b.id}:${channel}:${r.id}`, source: "broadcast", broadcast_id: b.id, channel, user_id: r.id, email: r.email, agency_id: r.agency_id,
          ...broadcastMessage(b, channel), send_at: null, expires_at: expires, // send_at null = the database's now()
        });
      }
    }
    after = rows[rows.length - 1].id;
    if (rows.length < batch) break;
  }
  return people;
}

/** The test send: every channel of the broadcast to the caller only (source "test", never in the statistics). */
export async function queueTest(db, b, person, { now = Date.now() } = {}) {
  const ids = [];
  const stamp = `${now}`;
  for (const channel of b.channels.length ? b.channels : ["in_app"]) {
    if (channel === "email" && !person.email) continue;
    const m = broadcastMessage(b, channel);
    const id = await insertMessage(db, {
      dedupe_key: `test:${b.id || "draft"}:${channel}:${person.id}:${stamp}`, source: "test", broadcast_id: b.id || null, channel, user_id: person.id, email: person.email,
      agency_id: person.agency_id, ...m, title: `[Test] ${m.title}`, options: { ...m.options, ...(m.options.subject ? { subject: `[Test] ${m.options.subject}` } : {}), test: true }, send_at: null,
      expires_at: new Date(now + 86400000).toISOString(),
    });
    if (id) ids.push(id);
  }
  return ids;
}

/** Statistics of one broadcast: per channel, queued / sent / failed / skipped / read (+ the bell's own read flag). */
export async function broadcastStats(db, id) {
  const { rows } = await db.query(
    `SELECT m.channel,
            count(*)::int AS total,
            count(*) FILTER (WHERE m.status = 'queued')::int AS queued,
            count(*) FILTER (WHERE m.status IN ('sent', 'read'))::int AS sent,
            count(*) FILTER (WHERE m.status = 'failed')::int AS failed,
            count(*) FILTER (WHERE m.status = 'skipped')::int AS skipped,
            count(*) FILTER (WHERE m.status = 'read' OR n.read)::int AS read,
            count(*) FILTER (WHERE m.clicked_at IS NOT NULL)::int AS clicked,
            count(*) FILTER (WHERE m.dismissed_at IS NOT NULL)::int AS dismissed
       FROM platform_messages m LEFT JOIN staff_notifications n ON m.channel = 'in_app' AND n.id = 'pm_' || m.id
      WHERE m.broadcast_id = $1 AND m.source = 'broadcast' GROUP BY m.channel ORDER BY m.channel`,
    [id],
  );
  const total = { total: 0, queued: 0, sent: 0, failed: 0, skipped: 0, read: 0, clicked: 0, dismissed: 0 };
  for (const r of rows) for (const k of Object.keys(total)) total[k] += r[k];
  return { channels: rows, total };
}

/* ---- delivery log ------------------------------------------------------------------------------------------- */

export function messageDoc(r) {
  return {
    id: r.id, source: r.source, rule_id: r.rule_id, rule_name: r.rule_name || null, broadcast_id: r.broadcast_id, broadcast_title: r.broadcast_title || null, event_id: r.event_id == null ? null : Number(r.event_id),
    category: r.category, channel: r.channel, user_id: r.user_id, email: r.email ? String(r.email) : null, user_name: r.user_name || null, agency_id: r.agency_id, sub_account_id: r.sub_account_id,
    status: r.bell_read && r.status === "sent" ? "read" : r.status, title: r.title, body: r.body, link: r.link, cta_label: r.cta_label, options: r.options || {},
    send_at: iso(r.send_at), sent_at: iso(r.sent_at), read_at: iso(r.read_at || r.bell_read_at), clicked_at: iso(r.clicked_at), dismissed_at: iso(r.dismissed_at),
    expires_at: iso(r.expires_at), attempts: r.attempts, error: r.error, created_at: iso(r.created_at),
  };
}

export const LOG_STATUSES = ["queued", "sent", "failed", "skipped", "read"];

export async function deliveryLog(db, { status, channel, source, q, ruleId, broadcastId, cursor, limit = 50 } = {}) {
  const args = [];
  const where = [];
  const arg = (v) => { args.push(v); return `$${args.length}`; };
  if (LOG_STATUSES.includes(status)) where.push(status === "read" ? "(m.status = 'read' OR n.read)" : status === "sent" ? "m.status = 'sent' AND NOT coalesce(n.read, false)" : `m.status = ${arg(status)}`);
  if (["email", "in_app", "popup", "highlight"].includes(channel)) where.push(`m.channel = ${arg(channel)}`);
  if (["rule", "broadcast", "test"].includes(source)) where.push(`m.source = ${arg(source)}`);
  if (ruleId) where.push(`m.rule_id = ${arg(String(ruleId))}`);
  if (broadcastId) where.push(`m.broadcast_id = ${arg(String(broadcastId))}`);
  if (q && String(q).trim()) {
    const like = arg(`%${String(q).trim().slice(0, 100).replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    where.push(`(m.email ILIKE ${like} OR m.title ILIKE ${like} OR u.display_name ILIKE ${like} OR u.full_name ILIKE ${like})`);
  }
  if (cursor) {
    const [at, id] = String(cursor).split("|");
    if (at && id && Number.isFinite(Date.parse(at))) where.push(`(m.created_at, m.id) < (${arg(at)}::timestamptz, ${arg(id)})`);
  }
  const size = Math.max(1, Math.min(200, Number(limit) || 50));
  const { rows } = await db.query(
    `SELECT m.*, coalesce(u.full_name, u.display_name) AS user_name, r.name AS rule_name, b.title AS broadcast_title, n.read AS bell_read, n.read_at AS bell_read_at
       FROM platform_messages m
       LEFT JOIN users u ON u.id = m.user_id
       LEFT JOIN system_workflow_rules r ON r.id = m.rule_id
       LEFT JOIN platform_broadcasts b ON b.id = m.broadcast_id
       LEFT JOIN staff_notifications n ON m.channel = 'in_app' AND n.id = 'pm_' || m.id
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY m.created_at DESC, m.id DESC LIMIT ${size + 1}`,
    args,
  );
  const page = rows.slice(0, size).map(messageDoc);
  const last = rows.length > size ? rows[size - 1] : null;
  return { messages: page, nextCursor: last ? `${iso(last.created_at)}|${last.id}` : null };
}

/* ---- preferences -------------------------------------------------------------------------------------------- */

export async function getPrefs(db, userId) {
  if (!userId) return {};
  const { rows } = await db.query("SELECT prefs FROM platform_notification_prefs WHERE user_id = $1", [userId]);
  return rows[0]?.prefs || {};
}

export async function setPrefs(db, userId, prefs) {
  await db.query(
    `INSERT INTO platform_notification_prefs (user_id, prefs, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (user_id) DO UPDATE SET prefs = $2, updated_at = now()`,
    [userId, JSON.stringify(prefs)],
  );
}

/** Newsletter-style unsubscribe from an email link: that category's email off (merged into the stored choices). */
export async function unsubscribe(db, userId, category) {
  await db.query(
    `INSERT INTO platform_notification_prefs (user_id, prefs, updated_at) VALUES ($1, jsonb_build_object($2::text, jsonb_build_object('email', false)), now())
     ON CONFLICT (user_id) DO UPDATE SET prefs = platform_notification_prefs.prefs || jsonb_build_object($2::text, coalesce(platform_notification_prefs.prefs -> $2, '{}'::jsonb) || '{"email": false}'::jsonb), updated_at = now()`,
    [userId, category],
  );
}

export { roleGroup };
