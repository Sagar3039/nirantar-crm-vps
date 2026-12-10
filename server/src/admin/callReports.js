/**
 * The Reporting page's call, appointment and agent reports (GoHighLevel "Call report", "Appointment report" and agent
 * performance), counted by PostgreSQL. Everyone with access to the sub-account sees the calls and appointments (as in
 * Conversations and Calendars); people limited to "only assigned data" see only themselves in the agent report.
 *
 *   GET /v1/accounts/:a/reports/calls?from&to&tz&number&agent&direction&status&disposition&source&first_time&min_seconds
 *   GET /v1/accounts/:a/reports/calls/list?(same)&page&page_size      one page of calls, newest first
 *   GET /v1/accounts/:a/reports/appointments?from&to&by=created|start&calendar&owner
 *   GET /v1/accounts/:a/reports/appointments/list?(same)&status&page&page_size
 *   GET /v1/accounts/:a/reports/agents?from&to
 *
 * A call counts as answered, missed, voicemail, busy, no-answer, failed, cancelled or open (still ringing). Its source is
 * the tracking number's / visit's (src/phone/callTracking.js), else the contact's.
 */
import { requireAccountAccess, fail } from "./people.js";
import { seesOnlyAssigned } from "../auth/permissions.js";
import { M } from "./reports.js";

const MAX_SPAN = 20 * 366 * 86400000;
const OPEN_FOR = "1 hour"; // a call that is still "ringing" after this never got its final status: missed / no answer
export const CALL_STATUSES = ["answered", "missed", "voicemail", "no-answer", "busy", "failed", "cancelled", "open"];

const one = (v, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const digits10 = (v) => one(v, 40).replace(/\D/g, "").slice(-10);

export function reportRange(q = {}, now = Date.now()) {
  const from = q.from ? Date.parse(String(q.from)) : Math.max(0, now - MAX_SPAN + 86400000);
  const to = q.to ? Date.parse(String(q.to)) : now;
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || to - from > MAX_SPAN + 400 * 86400000) throw fail("invalid-argument", "The date range is not valid. Pick the dates again.");
  let tz = one(q.tz, 60) || "UTC";
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); } catch { tz = "UTC"; }
  return { from: new Date(from), to: new Date(to), tz };
}

const paging = (q, max = 500) => {
  const size = Math.min(Math.max(Math.floor(Number(q.page_size)) || 50, 1), max);
  const page = Math.min(Math.max(Math.floor(Number(q.page)) || 1, 1), 100000);
  return { size, page, offset: (page - 1) * size };
};

/** The calls of a range with their outcome, our number, agent, source and whether it is the number's first call. */
function callsSql(accountId, q, range) {
  const p = [accountId, range.from, range.to];
  const add = (v) => { p.push(v); return `$${p.length}`; };
  const where = [];
  const dir = q.direction === "inbound" || q.direction === "outbound" ? q.direction : null;
  if (dir) where.push(`direction = ${add(dir)}`);
  if (digits10(q.number)) where.push(`our_digits = ${add(digits10(q.number))}`);
  if (one(q.agent)) where.push(`agent = ${add(one(q.agent))}`);
  if (CALL_STATUSES.includes(q.status)) where.push(`outcome = ${add(q.status)}`);
  if (one(q.disposition)) where.push(`disposition = ${add(one(q.disposition))}`);
  if (one(q.source)) where.push(`source = ${add(one(q.source))}`);
  if (q.first_time === "1") where.push("first_time");
  if (Number(q.min_seconds) > 0) where.push(`seconds >= ${add(Math.floor(Number(q.min_seconds)))}`);
  const sql = `
    WITH raw AS (
      SELECT a.id, a.created_at, CASE WHEN a.direction = 'inbound' THEN 'inbound' ELSE 'outbound' END AS direction, a.contact_id, a.party_digits,
             a.from_number, a.to_number, a.data, a.provider_sid,
             lower(coalesce(nullif(a.data ->> 'call_status', ''), a.status, '')) AS st,
             CASE WHEN coalesce(a.data ->> 'duration_seconds', a.data ->> 'duration', '') ~ '^[0-9]{1,7}([.][0-9]+)?$'
                  THEN coalesce(a.data ->> 'duration_seconds', a.data ->> 'duration')::numeric::int ELSE 0 END AS seconds,
             CASE WHEN a.direction = 'inbound' THEN nullif(a.data ->> 'answered_by', '') ELSE coalesce(a.sender_id, nullif(a.data ->> 'agent_uid', '')) END AS agent
        FROM activities a
       WHERE a.sub_account_id = $1 AND a.type = 'call' AND a.created_at >= $2 AND a.created_at < $3
    ), calls AS (
      SELECT r.*, right(crm_digits(CASE WHEN r.direction = 'inbound' THEN r.to_number ELSE r.from_number END), 10) AS our_digits,
             coalesce(nullif(btrim(r.data ->> 'disposition'), ''), '') AS disposition,
             CASE WHEN r.st IN ('completed', 'answered') THEN 'answered'
                  WHEN r.st = 'voicemail' THEN 'voicemail'
                  WHEN r.st IN ('ringing', 'initiated', 'queued', 'in-progress') AND r.created_at > now() - interval '${OPEN_FOR}' THEN 'open'
                  WHEN r.direction = 'inbound' THEN 'missed'
                  WHEN r.st = 'busy' THEN 'busy'
                  WHEN r.st IN ('failed', 'error') THEN 'failed'
                  WHEN r.st IN ('canceled', 'cancelled') THEN 'cancelled'
                  ELSE 'no-answer' END AS outcome,
             coalesce(r.party_digits, '') <> '' AND NOT EXISTS (
               SELECT 1 FROM activities b WHERE b.sub_account_id = $1 AND b.party_digits = r.party_digits AND b.type = 'call'
                  AND (b.created_at, b.id) < (r.created_at, r.id)) AS first_time
        FROM raw r
    ), rows AS (
      SELECT c.*, l.name AS number_name, ct.first_name, ct.last_name,
             coalesce(nullif(c.data #>> '{tracking,source}', ''), CASE WHEN c.direction = 'inbound' THEN nullif(l.source, '') END, nullif(btrim(ct.source), ''), 'Unknown') AS source
        FROM calls c
        LEFT JOIN phone_number_labels l ON l.sub_account_id = $1 AND l.digits = c.our_digits
        LEFT JOIN contacts ct ON ct.sub_account_id = $1 AND ct.id = c.contact_id
    ), picked AS (SELECT * FROM rows${where.length ? ` WHERE ${where.join(" AND ")}` : ""})`;
  return { sql, p, add };
}

function apptSql(accountId, q, range) {
  const p = [accountId, range.from, range.to];
  const add = (v) => { p.push(v); return `$${p.length}`; };
  const col = q.by === "start" ? "start_time" : "created_at";
  const where = [`a.sub_account_id = $1`, `a.${col} >= $2`, `a.${col} < $3`, "coalesce(a.type, '') <> 'blocked'", "lower(coalesce(a.status, '')) <> 'blocked'"];
  if (one(q.calendar)) where.push(`coalesce(a.booking_calendar_id, a.calendar_id) = ${add(one(q.calendar))}`);
  if (one(q.owner)) where.push(`a.owner_uid = ${add(one(q.owner))}`);
  const status = "CASE lower(coalesce(a.status, 'scheduled')) WHEN 'completed' THEN 'showed' WHEN 'canceled' THEN 'cancelled' WHEN 'no-show' THEN 'no_show' WHEN 'noshow' THEN 'no_show' ELSE lower(coalesce(a.status, 'scheduled')) END";
  if (one(q.status)) where.push(`${status} = ${add(one(q.status))}`);
  const sql = `WITH appts AS (
      SELECT a.id, a.title, a.start_time, a.created_at, a.contact_id, a.contact_name, a.owner_uid, coalesce(a.booking_calendar_id, a.calendar_id) AS calendar,
             coalesce(nullif(a.source, ''), 'manual') AS channel, coalesce(nullif(btrim(c.source), ''), 'Unknown') AS source, ${status} AS status
        FROM appointments a LEFT JOIN contacts c ON c.sub_account_id = $1 AND c.id = a.contact_id
       WHERE ${where.join(" AND ")})`;
  return { sql, p, add };
}

export function createCallReports({ pool }) {
  const nameOf = (r) => r.full_name || r.display_name || [r.first_name, r.last_name].filter(Boolean).join(" ") || r.email || r.id;
  /** uid -> name of the people who can be in this sub-account's reports. */
  async function names(uids) {
    const ids = [...new Set(uids.filter(Boolean))];
    if (!ids.length) return {};
    const { rows } = await pool.query("SELECT id, full_name, display_name, first_name, last_name, email FROM users WHERE id = ANY ($1::text[])", [ids]);
    return Object.fromEntries(rows.map((r) => [r.id, String(nameOf(r))]));
  }

  async function calls(req, accountId) {
    await requireAccountAccess(pool, req, accountId);
    const q = req.query || {};
    const range = reportRange(q);
    const { sql, p, add } = callsSql(accountId, q, range);
    const tz = add(range.tz);
    const { rows: [x] } = await pool.query(`${sql}
      SELECT
        (SELECT coalesce(jsonb_agg(t), '[]') FROM (SELECT direction, outcome, first_time, count(*)::int AS n, sum(seconds)::int AS seconds, count(*) FILTER (WHERE seconds > 0)::int AS talked FROM picked GROUP BY 1, 2, 3) t) AS buckets,
        (SELECT coalesce(jsonb_agg(t), '[]') FROM (SELECT p.source, p.direction, count(*)::int AS n, sum(p.seconds)::int AS seconds, count(*) FILTER (WHERE p.seconds > 0)::int AS talked,
            (SELECT count(*)::int FROM deals d WHERE d.sub_account_id = $1 AND d.status = 'won' AND d.contact_id = ANY (array_agg(DISTINCT p.contact_id))) AS won
            FROM picked p GROUP BY 1, 2 ORDER BY 3 DESC, 1 LIMIT 40) t) AS sources,
        (SELECT coalesce(jsonb_agg(t), '[]') FROM (SELECT to_char(created_at AT TIME ZONE ${tz}::text, 'YYYY-MM-DD') AS day, count(*) FILTER (WHERE direction = 'inbound')::int AS inbound,
            count(*) FILTER (WHERE direction = 'outbound')::int AS outbound, count(*) FILTER (WHERE outcome = 'missed')::int AS missed FROM picked GROUP BY 1 ORDER BY 1 DESC LIMIT 400) t) AS days,
        (SELECT coalesce(jsonb_agg(t), '[]') FROM (SELECT agent, count(*)::int AS n, count(*) FILTER (WHERE outcome = 'answered')::int AS answered, sum(seconds)::int AS seconds FROM picked WHERE agent IS NOT NULL GROUP BY 1 ORDER BY 2 DESC LIMIT 50) t) AS agents,
        (SELECT coalesce(jsonb_agg(t), '[]') FROM (SELECT disposition, count(*)::int AS n FROM picked WHERE disposition <> '' GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 50) t) AS dispositions,
        (SELECT coalesce(jsonb_agg(t), '[]') FROM (SELECT our_digits AS digits, max(coalesce(CASE WHEN direction = 'inbound' THEN to_number ELSE from_number END, '')) AS number, max(number_name) AS name, count(*)::int AS n
            FROM rows WHERE our_digits <> '' GROUP BY 1 ORDER BY 4 DESC LIMIT 100) t) AS numbers`, p);
    const people = await names(x.agents.map((a) => a.agent));
    return {
      buckets: x.buckets, sources: x.sources, days: x.days.reverse(), dispositions: x.dispositions, numbers: x.numbers.filter((n) => /^\+?[0-9]/.test(n.number)),
      agents: x.agents.map((a) => ({ ...a, name: people[a.agent] || "" })),
    };
  }

  async function callList(req, accountId) {
    await requireAccountAccess(pool, req, accountId);
    const q = req.query || {};
    const { sql, p, add } = callsSql(accountId, q, reportRange(q));
    const { size, page, offset } = paging(q);
    const { rows } = await pool.query(`${sql} SELECT *, count(*) OVER ()::int AS total FROM picked ORDER BY created_at DESC, id DESC LIMIT ${add(size)} OFFSET ${add(offset)}`, p);
    const people = await names(rows.map((r) => r.agent));
    return {
      page, pageSize: size, total: rows[0]?.total ?? (page > 1 ? null : 0),
      calls: rows.map((r) => ({
        id: r.id, created_at: new Date(r.created_at).toISOString(), direction: r.direction, status: r.outcome, seconds: r.seconds, first_time: r.first_time,
        contact_id: r.first_name !== null || r.last_name !== null ? r.contact_id : null,
        contact_name: [r.first_name, r.last_name].filter(Boolean).join(" ") || r.data?.contact_name || "",
        contact_number: (r.direction === "inbound" ? r.from_number : r.to_number) || "", number: (r.direction === "inbound" ? r.to_number : r.from_number) || "",
        number_name: r.number_name || "", source: r.source, campaign: r.data?.tracking?.campaign || "", keyword: r.data?.tracking?.keyword || "",
        landing_page: r.data?.tracking?.landing_page || "", disposition: r.disposition, agent: r.agent, agent_name: people[r.agent] || "",
        recording_sid: r.data?.last_recording_sid || null, recording_kind: r.data?.recording_kind || null,
      })),
    };
  }

  async function appointments(req, accountId) {
    await requireAccountAccess(pool, req, accountId);
    const q = req.query || {};
    const { sql, p } = apptSql(accountId, { ...q, status: "" }, reportRange(q));
    const { rows: [x] } = await pool.query(`${sql}
      SELECT (SELECT coalesce(jsonb_object_agg(status, n), '{}') FROM (SELECT status, count(*)::int AS n FROM appts GROUP BY 1) t) AS status,
        (SELECT coalesce(jsonb_agg(t), '[]') FROM (SELECT channel AS name, count(*)::int AS n FROM appts GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 12) t) AS channels,
        (SELECT coalesce(jsonb_agg(t), '[]') FROM (SELECT source AS name, count(*)::int AS n FROM appts GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 12) t) AS sources,
        (SELECT coalesce(jsonb_agg(t), '[]') FROM (SELECT a.calendar AS id, max(b.name) AS name, count(*)::int AS n, count(*) FILTER (WHERE a.status = 'showed')::int AS showed, count(*) FILTER (WHERE a.status = 'no_show')::int AS no_show
            FROM appts a LEFT JOIN booking_calendars b ON b.id = a.calendar AND b.sub_account_id = $1 GROUP BY 1 ORDER BY 3 DESC LIMIT 50) t) AS calendars,
        (SELECT coalesce(jsonb_agg(t), '[]') FROM (SELECT owner_uid AS id, count(*)::int AS n, count(*) FILTER (WHERE status = 'showed')::int AS showed, count(*) FILTER (WHERE status = 'no_show')::int AS no_show,
            count(*) FILTER (WHERE status = 'cancelled')::int AS cancelled FROM appts GROUP BY 1 ORDER BY 2 DESC LIMIT 50) t) AS owners`, p);
    const people = await names(x.owners.map((o) => o.id));
    const cals = (await pool.query("SELECT id, name FROM booking_calendars WHERE sub_account_id = $1 ORDER BY lower(name) LIMIT 300", [accountId])).rows;
    return { status: x.status, total: Object.values(x.status).reduce((a, b) => a + b, 0), channels: x.channels, sources: x.sources, byCalendar: x.calendars, owners: x.owners.map((o) => ({ ...o, name: people[o.id] || "" })), calendars: cals };
  }

  async function appointmentList(req, accountId) {
    await requireAccountAccess(pool, req, accountId);
    const q = req.query || {};
    const { sql, p, add } = apptSql(accountId, q, reportRange(q));
    const { size, page, offset } = paging(q);
    const { rows } = await pool.query(`${sql} SELECT a.*, b.name AS calendar_name, count(*) OVER ()::int AS total FROM appts a LEFT JOIN booking_calendars b ON b.id = a.calendar AND b.sub_account_id = $1
      ORDER BY a.start_time DESC NULLS LAST, a.id LIMIT ${add(size)} OFFSET ${add(offset)}`, p);
    const people = await names(rows.map((r) => r.owner_uid));
    return {
      page, pageSize: size, total: rows[0]?.total ?? (page > 1 ? null : 0),
      appointments: rows.map((r) => ({
        id: r.id, title: r.title, start_time: r.start_time ? new Date(r.start_time).toISOString() : null, created_at: new Date(r.created_at).toISOString(), contact_id: r.contact_id,
        contact_name: r.contact_name || "", owner: people[r.owner_uid] || "", calendar: r.calendar_name || "", channel: r.channel, source: r.source, status: r.status,
      })),
    };
  }

  /** One row per person: calls, talk time, messages, appointments and opportunities of the range. */
  async function agents(req, accountId) {
    const c = await requireAccountAccess(pool, req, accountId);
    const q = req.query || {};
    const range = reportRange(q);
    const only = seesOnlyAssigned({ uid: c.uid, profile: c.profile, accountId, subAccount: c.subAccount }) ? c.uid : null;
    const { sql, p } = callsSql(accountId, {}, range);
    const R = [accountId, range.from, range.to];
    const closedAt = "coalesce(CASE status WHEN 'won' THEN won_at WHEN 'lost' THEN lost_at END, last_status_change, updated_at)";
    const [calls_, msgs, appts, deals, members] = await Promise.all([
      pool.query(`${sql} SELECT agent AS uid, count(*) FILTER (WHERE direction = 'outbound')::int AS outbound, count(*) FILTER (WHERE direction = 'outbound' AND outcome = 'answered')::int AS connected,
        count(*) FILTER (WHERE direction = 'inbound')::int AS inbound, sum(seconds)::int AS seconds, count(*) FILTER (WHERE seconds > 0)::int AS talked FROM picked WHERE agent IS NOT NULL GROUP BY 1`, p),
      pool.query(`SELECT sender_id AS uid, count(*) FILTER (WHERE type <> 'email')::int AS texts, count(*) FILTER (WHERE type = 'email')::int AS emails FROM activities
        WHERE sub_account_id = $1 AND type IN ('sms', 'whatsapp', 'email') AND direction = 'outbound' AND sender_id IS NOT NULL AND created_at >= $2 AND created_at < $3 GROUP BY 1`, R),
      pool.query(`SELECT owner_uid AS uid, count(*)::int AS appointments, count(*) FILTER (WHERE lower(status) IN ('showed', 'completed'))::int AS showed, count(*) FILTER (WHERE lower(status) IN ('no_show', 'no-show'))::int AS no_show
        FROM appointments WHERE sub_account_id = $1 AND owner_uid IS NOT NULL AND coalesce(type, '') <> 'blocked' AND lower(coalesce(status, '')) NOT IN ('blocked', 'cancelled', 'canceled') AND start_time >= $2 AND start_time < $3 GROUP BY 1`, R),
      pool.query(`SELECT owner_id AS uid, count(*) FILTER (WHERE status = 'won')::int AS won, count(*) FILTER (WHERE status = 'lost')::int AS lost, coalesce(sum(value) FILTER (WHERE status = 'won'), 0)::float AS won_value
        FROM deals WHERE sub_account_id = $1 AND owner_id IS NOT NULL AND status IN ('won', 'lost') AND ${closedAt} >= $2 AND ${closedAt} < $3 GROUP BY 1`, R),
      pool.query("SELECT id AS uid FROM users WHERE status = 'active' AND $1 = ANY (assigned_subaccounts) LIMIT 500", [accountId]),
    ]);
    const rows = new Map();
    for (const list of [members.rows, calls_.rows, msgs.rows, appts.rows, deals.rows]) for (const r of list) if (r.uid && (!only || r.uid === only)) rows.set(r.uid, { ...(rows.get(r.uid) || {}), ...r });
    if (only && !rows.has(only)) rows.set(only, { uid: only });
    const people = await names([...rows.keys()]);
    const n = (v) => Number(v) || 0;
    const out = [...rows.values()].filter((r) => people[r.uid]).map((r) => ({
      uid: r.uid, name: people[r.uid], outbound: n(r.outbound), connected: n(r.connected), inbound: n(r.inbound), seconds: n(r.seconds), talked: n(r.talked), texts: n(r.texts), emails: n(r.emails),
      appointments: n(r.appointments), showed: n(r.showed), no_show: n(r.no_show), won: n(r.won), lost: n(r.lost), won_value: n(r.won_value),
    }));
    out.sort((a, b) => (b.outbound + b.inbound) - (a.outbound + a.inbound) || (b.texts + b.emails) - (a.texts + a.emails) || a.name.localeCompare(b.name));
    return { agents: out, only_me: Boolean(only), currency: M.currencyOf(c.subAccount) };
  }

  return { calls, callList, appointments, appointmentList, agents };
}

export function callReportRoutes(api, { pool, run, acc }) {
  const r = createCallReports({ pool });
  api.get("/accounts/:accountId/reports/calls", run((req) => r.calls(req, acc(req))));
  api.get("/accounts/:accountId/reports/calls/list", run((req) => r.callList(req, acc(req))));
  api.get("/accounts/:accountId/reports/appointments", run((req) => r.appointments(req, acc(req))));
  api.get("/accounts/:accountId/reports/appointments/list", run((req) => r.appointmentList(req, acc(req))));
  api.get("/accounts/:accountId/reports/agents", run((req) => r.agents(req, acc(req))));
}
