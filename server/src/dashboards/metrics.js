/**
 * The numbers behind the dashboard widgets (src/dashboards/model.js METRICS), counted by PostgreSQL: grouped counts
 * and sums of one sub-account, never lists of records. Each metric answers one of
 *
 *   { kind: "number", unit, value, count?, amounts? }         unit: count | money | percent (value null = nothing to show)
 *   { kind: "series", unit, bucket, points: [{ t: "YYYY-MM-DD", value }] }       every step of the range, zeros included
 *   { kind: "rows", columns, main, rows: [{ key, label, <column>: number }], pipeline? }   label null = named by the web
 *
 * Who sees what: the module's own "view" permission, "view payments" for payments, and for people limited to their
 * assigned data only their own / followed opportunities, the contacts assigned to them (and those contacts' messages
 * and payments), their own calls, messages, tasks and appointments.
 */
import { checkPermission, checkStaffBox, seesOnlyAssigned } from "../auth/permissions.js";
import { assignedTransactionsSql } from "../payments/service.js";
import { INBOX_MESSAGE_TYPES } from "../conversations/model.js";
import { todayIn } from "../records/tasks.js";
import { userName } from "../records/assignees.js";
import { bucketOf } from "./model.js";

/** A widget that has no answer, with the reason the web explains (the message is for API readers). */
export class WidgetError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const MAX_ROWS = 50;
const MAX_PIPELINE_STAGES = 100;
const CHANNELS = INBOX_MESSAGE_TYPES.filter((t) => t !== "call" && t !== "note");
const CLOSED_AT = "coalesce(CASE d.status WHEN 'won' THEN d.won_at WHEN 'lost' THEN d.lost_at END, d.last_status_change, d.updated_at)";
const CONTACT_STATUS = "CASE WHEN lower(c.status) IN ('prospect', 'customer', 'churned', 'unqualified') THEN lower(c.status) ELSE 'lead' END";
const APPOINTMENT_STATUS = `CASE lower(coalesce(nullif(p.status, ''), 'scheduled')) WHEN 'canceled' THEN 'cancelled' WHEN 'no-show' THEN 'no_show' WHEN 'noshow' THEN 'no_show'
  WHEN 'show' THEN 'showed' ELSE lower(coalesce(nullif(p.status, ''), 'scheduled')) END`;
const CALL_STATUS = `CASE WHEN a.status = 'completed' THEN 'answered' WHEN a.status IN ('missed', 'no-answer', 'no_answer') THEN 'missed' WHEN a.status = 'busy' THEN 'busy'
  WHEN a.status = 'voicemail' THEN 'voicemail' WHEN a.status IN ('failed', 'canceled', 'cancelled') THEN 'failed' ELSE 'other' END`;
/** Who made the call / sent the message. */
const ACTOR = "coalesce(nullif(a.sender_id, ''), nullif(a.data ->> 'answered_by', ''), nullif(a.data ->> 'agent_uid', ''))";
const TASK_ASSIGNEE = "lower(coalesce(nullif(a.data ->> 'assignee_id', ''), nullif(a.data ->> 'assigned_to', ''), nullif(a.data ->> 'owner_email', '')))";
/** What was kept of a payment: the amount less its refunds, in the currency's main unit. */
const PAID_AMOUNT = "(amount_cents - CASE WHEN doc ->> 'refunded_cents' ~ '^[0-9]{1,15}$' THEN (doc ->> 'refunded_cents')::bigint ELSE 0 END) / 100.0";
const STATUS_ORDER = {
  opportunity: ["open", "won", "lost", "abandoned"],
  contact: ["lead", "prospect", "customer", "churned", "unqualified"],
  appointment: ["scheduled", "confirmed", "rescheduled", "showed", "completed", "no_show", "cancelled", "invalid"],
  call: ["answered", "missed", "voicemail", "busy", "failed", "other"],
};

/** Numbered parameters of one query ($1 = the sub-account). */
function query(accountId) {
  const params = [accountId];
  return { params, add: (v) => { params.push(v); return `$${params.length}`; } };
}

/**
 * @param scope { pool, ctx (the guard's), range: { from, to, tz }, currency, now }
 * @param w     a clean widget (model.cleanWidget)
 */
export async function widgetData(scope, w) {
  const { ctx } = scope;
  const spec = RUN[w.metric];
  const may = spec.module ? checkPermission(ctx, spec.module, "view") : spec.payments ? checkStaffBox(ctx, "payments", "view_payments", "view payments") : { ok: true };
  if (!may.ok) throw new WidgetError("permission-denied", may.message);
  return spec.run({ ...scope, accountId: ctx.accountId, only: seesOnlyAssigned(ctx) ? ctx.uid : null }, w);
}

/* ---- row filters ------------------------------------------------------------------------------------------------ */

const myContact = (contactSql, u) => `EXISTS (SELECT 1 FROM contacts mc WHERE mc.sub_account_id = $1 AND mc.id = ${contactSql} AND mc.assigned_to = ${u} AND mc.deleted_at IS NULL)`;

function contactsWhere(s, w, q) {
  const where = ["c.sub_account_id = $1", "c.deleted_at IS NULL", `c.created_at >= ${q.add(s.range.from)}`, `c.created_at < ${q.add(s.range.to)}`];
  if (w.owner_id) where.push(`c.assigned_to = ${q.add(w.owner_id)}`);
  if (s.only) where.push(`c.assigned_to = ${q.add(s.only)}`);
  return where.join(" AND ");
}

/** `date`: the column the range applies to, null = no range (the board as it is now). */
function dealsWhere(s, w, q, date = "d.created_at") {
  const where = ["d.sub_account_id = $1"];
  if (date) where.push(`${date} >= ${q.add(s.range.from)}`, `${date} < ${q.add(s.range.to)}`);
  if (w.pipeline_id) {
    const p = q.add(w.pipeline_id);
    // opportunities without a pipeline belong to the default one
    where.push(`(d.pipeline_id = ${p} OR (d.pipeline_id IS NULL AND EXISTS (SELECT 1 FROM pipelines dp WHERE dp.id = ${p} AND dp.sub_account_id = $1 AND dp.is_default)))`);
  }
  if (w.owner_id) where.push(`d.owner_id = ${q.add(w.owner_id)}`);
  if (s.only) { const u = q.add(s.only); where.push(`(d.owner_id = ${u} OR ${u} = ANY (d.follower_ids))`); }
  return where.join(" AND ");
}

function appointmentsWhere(s, w, q) {
  const where = ["p.sub_account_id = $1", "coalesce(p.type, '') <> 'blocked'", "coalesce(p.status, '') <> 'blocked'", `p.start_time >= ${q.add(s.range.from)}`, `p.start_time < ${q.add(s.range.to)}`];
  if (w.owner_id) { const o = q.add(w.owner_id); where.push(`(p.owner_uid = ${o} OR ${o} = ANY (p.member_uids))`); }
  if (s.only) { const u = q.add(s.only); where.push(`(p.owner_uid = ${u} OR ${u} = ANY (p.member_uids) OR ${myContact("p.contact_id", u)})`); }
  return where.join(" AND ");
}

function activitiesWhere(s, w, q, types) {
  const where = ["a.sub_account_id = $1", `a.type = ANY (${q.add(types)}::text[])`, `a.created_at >= ${q.add(s.range.from)}`, `a.created_at < ${q.add(s.range.to)}`];
  if (w.owner_id) where.push(`${ACTOR} = ${q.add(w.owner_id)}`);
  if (s.only) { const u = q.add(s.only); where.push(`(${ACTOR} = ${u} OR ${myContact("a.contact_id", u)})`); }
  return where.join(" AND ");
}

/* ---- shapes ----------------------------------------------------------------------------------------------------- */

/** A total per day / week / month in the viewer's zone, with a zero for every step in between. */
async function series(s, q, { from, where, date, value = "count(*)", unit = "count" }) {
  const step = bucketOf(s.range);
  const tz = q.add(s.range.tz);
  const a = q.add(s.range.from);
  const b = q.add(s.range.to);
  const { rows } = await s.pool.query(
    `WITH n AS (SELECT to_char(date_trunc('${step}', ${date} AT TIME ZONE ${tz}::text), 'YYYY-MM-DD') AS t, ${value} AS v FROM ${from} WHERE ${where} GROUP BY 1)
     SELECT to_char(g, 'YYYY-MM-DD') AS t, coalesce(n.v, 0)::float AS v
       FROM generate_series(date_trunc('${step}', ${a}::timestamptz AT TIME ZONE ${tz}::text), (${b}::timestamptz - interval '1 millisecond') AT TIME ZONE ${tz}::text, interval '1 ${step}') g
       LEFT JOIN n ON n.t = to_char(g, 'YYYY-MM-DD') ORDER BY 1`,
    q.params,
  );
  return { kind: "series", unit, bucket: step, points: rows.map((r) => ({ t: r.t, value: r.v })) };
}

const table = (main, columns, rows, extra = {}) => ({ kind: "rows", main, columns, rows, ...extra });
const inOrder = (order) => (a, b) => ((order.indexOf(a.key) + 1) || 99) - ((order.indexOf(b.key) + 1) || 99) || String(a.key).localeCompare(String(b.key));

/** Totals per group of one table. -> [{ key, count }] */
async function grouped(s, q, from, where, key) {
  return (await s.pool.query(`SELECT ${key} AS key, count(*)::int AS count FROM ${from} WHERE ${where} GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT ${MAX_ROWS}`, q.params)).rows;
}

/** A counted thing as a number, over time, or per group. */
async function counted(s, w, q, { from, where, date, key, order, seriesOn = ["line"] }) {
  if (w.chart === "number") return { kind: "number", unit: "count", value: (await s.pool.query(`SELECT count(*)::int AS n FROM ${from} WHERE ${where}`, q.params)).rows[0].n };
  if (seriesOn.includes(w.chart)) return series(s, q, { from, where, date });
  const rows = await grouped(s, q, from, where, key);
  return table("count", ["count"], rows.sort(inOrder(order)).map((r) => ({ key: r.key, label: null, count: r.count })));
}

/** Opportunities as a number or over time (count or value). */
async function dealTrend(s, w, { date, status = null }) {
  const q = query(s.accountId);
  const where = dealsWhere(s, w, q, date) + (status ? ` AND d.status = ${q.add(status)}` : "");
  const money = w.measure === "value";
  if (w.chart !== "number") return series(s, q, { from: "deals d", where, date, ...(money ? { value: "sum(d.value)", unit: "money" } : {}) });
  const { rows: [r] } = await s.pool.query(`SELECT count(*)::int AS n, coalesce(sum(d.value), 0)::float AS v FROM deals d WHERE ${where}`, q.params);
  return { kind: "number", unit: money ? "money" : "count", value: money ? r.v : r.n, count: r.n };
}

/** Opportunities created in the range, by what they are now. */
async function dealsByStatus(s, w, main) {
  const q = query(s.accountId);
  const { rows } = await s.pool.query(`SELECT d.status AS key, count(*)::int AS count, coalesce(sum(d.value), 0)::float AS amount FROM deals d WHERE ${dealsWhere(s, w, q)} GROUP BY 1`, q.params);
  return table(main, main === "amount" ? ["amount", "count"] : ["count", "amount"], rows.sort(inOrder(STATUS_ORDER.opportunity)).map((r) => ({ ...r, label: null })));
}

/** The widget's pipeline (its stages in order): the chosen one, else the default / first one. */
async function pipelineOf(s, w) {
  const { rows: [p] } = await s.pool.query(
    "SELECT id, name, is_default, stages FROM pipelines WHERE sub_account_id = $1 AND ($2::text IS NULL OR id = $2) ORDER BY is_default DESC, created_at, id LIMIT 1",
    [s.accountId, w.pipeline_id || null],
  );
  if (!p) throw new WidgetError("not-found", w.pipeline_id ? "This pipeline does not exist any more." : "There is no pipeline yet.");
  const stages = (Array.isArray(p.stages) ? p.stages : []).filter((x) => x && typeof x === "object").sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0)).slice(0, MAX_PIPELINE_STAGES);
  return { ...p, stages };
}
function stageIndex(stages, r) {
  const byId = stages.findIndex((x) => x.id && x.id === r.stage_id);
  return byId >= 0 ? byId : stages.findIndex((x) => r.stage && String(x.name || "").toLowerCase() === String(r.stage).toLowerCase());
}
/** The pipeline's stages as empty rows; `flag` (show_in_funnel / show_in_pie) false = `hidden`. */
const stageRows = (stages, flag) => stages.map((st) => ({ hidden: st[flag] === false, row: { key: String(st.id || st.name || ""), label: String(st.name || ""), count: 0, amount: 0 } }));
const shown = (rows) => rows.filter((x) => !x.hidden).map((x) => x.row);
const addTo = (row, r) => { row.count += r.n; row.amount += r.v; };

/* ---- the metrics ------------------------------------------------------------------------------------------------ */

const RUN = {
  contacts_new: {
    module: "contacts",
    run(s, w) {
      const q = query(s.accountId);
      return counted(s, w, q, { from: "contacts c", where: contactsWhere(s, w, q), date: "c.created_at", seriesOn: ["line", "bar"] });
    },
  },
  contacts_status: {
    module: "contacts",
    run(s, w) {
      const q = query(s.accountId);
      return counted(s, w, q, { from: "contacts c", where: contactsWhere(s, w, q), key: CONTACT_STATUS, order: STATUS_ORDER.contact, seriesOn: [] });
    },
  },
  lead_sources: {
    module: "contacts",
    async run(s, w) {
      const q = query(s.accountId);
      const rows = await grouped(s, q, "contacts c", contactsWhere(s, w, q), "coalesce(btrim(c.source), '')");
      return table("count", ["count"], rows.map((r) => ({ ...r, label: r.key || null })));
    },
  },

  opportunities_new: { module: "opportunities", run: (s, w) => dealTrend(s, w, { date: "d.created_at" }) },
  opportunities_won: { module: "opportunities", run: (s, w) => dealTrend(s, w, { date: CLOSED_AT, status: "won" }) },
  opportunity_status: { module: "opportunities", run: (s, w) => dealsByStatus(s, w, "count") },
  opportunity_value: {
    module: "opportunities",
    run: (s, w) => (w.chart === "number" ? dealTrend(s, { ...w, measure: "value" }, { date: "d.created_at" }) : dealsByStatus(s, w, "amount")),
  },
  conversion_rate: {
    module: "opportunities",
    async run(s, w) {
      const q = query(s.accountId);
      const { rows: [r] } = await s.pool.query(
        `SELECT count(*) FILTER (WHERE d.status = 'won')::int AS won, count(*)::int AS n FROM deals d WHERE d.status IN ('won', 'lost') AND ${dealsWhere(s, w, q, CLOSED_AT)}`, q.params);
      return { kind: "number", unit: "percent", value: r.n ? Math.round((r.won / r.n) * 1000) / 10 : null, won: r.won, count: r.n };
    },
  },
  /** Opportunities created in the range that reached each stage (as in Forecast): a won one reached them all. */
  funnel: {
    module: "opportunities",
    async run(s, w) {
      const pipe = await pipelineOf(s, w);
      const q = query(s.accountId);
      const { rows } = await s.pool.query(
        `SELECT d.stage_id, d.stage, d.status = 'won' AS won, count(*)::int AS n, coalesce(sum(d.value), 0)::float AS v
           FROM deals d WHERE ${dealsWhere(s, { ...w, pipeline_id: pipe.id }, q)} GROUP BY 1, 2, 3`, q.params);
      const stages = stageRows(pipe.stages, "show_in_funnel");
      const won = { key: "__won", label: null, count: 0, amount: 0 };
      for (const r of rows) {
        const furthest = r.won ? stages.length - 1 : Math.max(0, stageIndex(pipe.stages, r));
        stages.slice(0, furthest + 1).forEach((x) => addTo(x.row, r));
        if (r.won) addTo(won, r);
      }
      return table("count", ["count", "amount"], [...shown(stages), won], { pipeline: pipe.name });
    },
  },
  /** Open opportunities in each stage now (not limited to the range). */
  stage_distribution: {
    module: "opportunities",
    async run(s, w) {
      const pipe = await pipelineOf(s, w);
      const q = query(s.accountId);
      const { rows } = await s.pool.query(
        `SELECT d.stage_id, d.stage, count(*)::int AS n, coalesce(sum(d.value), 0)::float AS v
           FROM deals d WHERE d.status = 'open' AND ${dealsWhere(s, { ...w, pipeline_id: pipe.id }, q, null)} GROUP BY 1, 2`, q.params);
      const stages = stageRows(pipe.stages, "show_in_pie");
      const none = { key: "__none", label: null, count: 0, amount: 0 };
      for (const r of rows) addTo(stages[stageIndex(pipe.stages, r)]?.row || none, r);
      const main = w.measure === "value" ? "amount" : "count";
      return table(main, main === "amount" ? ["amount", "count"] : ["count", "amount"], [...shown(stages), ...(none.count ? [none] : [])], { pipeline: pipe.name });
    },
  },
  opportunity_sources: {
    module: "opportunities",
    async run(s, w) {
      const q = query(s.accountId);
      const { rows } = await s.pool.query(
        `SELECT coalesce(btrim(d.source), '') AS key, count(*)::int AS count, count(*) FILTER (WHERE d.status = 'won')::int AS won, coalesce(sum(d.value), 0)::float AS amount
           FROM deals d WHERE ${dealsWhere(s, w, q)} GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT ${MAX_ROWS}`, q.params);
      return table("count", ["count", "won", "amount"], rows.map((r) => ({ ...r, label: r.key || null })));
    },
  },

  /** Open tasks by when they are due (not limited to the range). */
  tasks: {
    async run(s, w) {
      const q = query(s.accountId);
      const day = `CASE WHEN coalesce(a.data ->> 'due_date', '') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN a.data ->> 'due_date'
                        WHEN a.due_at IS NOT NULL THEN to_char(a.due_at AT TIME ZONE ${q.add(s.range.tz)}::text, 'YYYY-MM-DD') END`;
      const today = q.add(todayIn(s.range.tz, new Date(s.now)));
      const where = ["a.sub_account_id = $1", "a.type = 'task'", "NOT crm_task_done(a.status, a.data)"];
      // tasks name their assignee by uid or by e-mail
      for (const uid of new Set([w.owner_id, s.only].filter(Boolean))) {
        const u = q.add(uid);
        where.push(`${TASK_ASSIGNEE} IN (SELECT lower(${u}::text) UNION SELECT lower(x.email::text) FROM users x WHERE x.id = ${u} AND x.email IS NOT NULL)`);
      }
      const { rows: [r] } = await s.pool.query(
        `SELECT count(*) FILTER (WHERE d < ${today})::int AS overdue, count(*) FILTER (WHERE d = ${today})::int AS today, count(*) FILTER (WHERE d > ${today})::int AS upcoming,
                count(*) FILTER (WHERE d IS NULL)::int AS undated, count(*)::int AS open
           FROM (SELECT ${day} AS d FROM activities a WHERE ${where.join(" AND ")}) t`, q.params);
      if (w.chart === "number") return { kind: "number", unit: "count", value: r.open };
      return table("count", ["count"], ["overdue", "today", "upcoming", "undated"].map((key) => ({ key, label: null, count: r[key] })));
    },
  },
  appointments: {
    module: "calendars",
    run(s, w) {
      const q = query(s.accountId);
      return counted(s, w, q, { from: "appointments p", where: appointmentsWhere(s, w, q), date: "p.start_time", key: APPOINTMENT_STATUS, order: STATUS_ORDER.appointment });
    },
  },
  calls: {
    module: "conversations",
    run(s, w) {
      const q = query(s.accountId);
      return counted(s, w, q, { from: "activities a", where: activitiesWhere(s, w, q, ["call"]), date: "a.created_at", key: CALL_STATUS, order: STATUS_ORDER.call });
    },
  },
  messages: {
    module: "conversations",
    async run(s, w) {
      const q = query(s.accountId);
      const where = `${activitiesWhere(s, w, q, CHANNELS)} AND a.direction IN ('inbound', 'outbound')`;
      if (w.chart === "number" || w.chart === "line") return counted(s, w, q, { from: "activities a", where, date: "a.created_at" });
      const { rows } = await s.pool.query(
        `SELECT a.type AS key, count(*) FILTER (WHERE a.direction = 'inbound')::int AS inbound, count(*) FILTER (WHERE a.direction = 'outbound')::int AS outbound, count(*)::int AS count
           FROM activities a WHERE ${where} GROUP BY 1 ORDER BY 4 DESC, 1`, q.params);
      return table("count", ["inbound", "outbound", "count"], rows.map((r) => ({ ...r, label: null })));
    },
  },

  /** Per team member: opportunities won (closed in the range), calls made, messages sent, appointments in the range. */
  agent_performance: {
    module: "opportunities",
    async run(s, w) {
      // uid -> row; null when the person may not see that module. People limited to their own data see one line: their own.
      const part = async (module, uidSql, build) => {
        if (!checkPermission(s.ctx, module, "view").ok) return null;
        const q = query(s.accountId);
        const { columns, from, where } = build(q);
        const me = s.only ? ` AND ${uidSql} = ${q.add(s.only)}` : "";
        const { rows } = await s.pool.query(`SELECT ${uidSql} AS uid, count(*)::int AS n${columns || ""} FROM ${from} WHERE ${where} AND ${uidSql} <> ''${me} GROUP BY 1`, q.params);
        return new Map(rows.map((r) => [r.uid, r]));
      };
      const activity = (types) => part("conversations", ACTOR, (q) => ({ from: "activities a", where: `${activitiesWhere(s, w, q, types)} AND a.direction = 'outbound'` }));
      const [won, calls, messages, appointments] = await Promise.all([
        part("opportunities", "d.owner_id", (q) => ({ columns: ", coalesce(sum(d.value), 0)::float AS v", from: "deals d", where: `d.status = 'won' AND ${dealsWhere(s, w, q, CLOSED_AT)}` })),
        activity(["call"]),
        activity(CHANNELS),
        part("calendars", "p.owner_uid", (q) => ({ from: "appointments p", where: `${appointmentsWhere(s, { ...w, owner_id: null }, q)}${w.owner_id ? ` AND p.owner_uid = ${q.add(w.owner_id)}` : ""}` })),
      ]);
      const extra = Object.entries({ calls, messages, appointments }).filter(([, m]) => m);
      const uids = [...new Set([won, ...extra.map(([, m]) => m)].flatMap((m) => [...m.keys()]))];
      const { rows: people } = await s.pool.query("SELECT id, email, display_name, full_name, first_name, last_name FROM users WHERE id = ANY ($1::text[])", [uids]);
      // someone (or something, e.g. "system") without a user row is not a team member
      const rows = people.map((p) => ({ key: p.id, label: userName(p), won: won.get(p.id)?.n || 0, amount: won.get(p.id)?.v || 0, ...Object.fromEntries(extra.map(([k, m]) => [k, m.get(p.id)?.n || 0])) }))
        .sort((a, b) => b.amount - a.amount || b.won - a.won || (b.calls || 0) - (a.calls || 0) || a.label.localeCompare(b.label));
      return table("amount", ["won", "amount", ...extra.map(([k]) => k)], rows.slice(0, MAX_ROWS));
    },
  },

  /** Payments collected: succeeded ones less their refunds; test and duplicate payments left out. One currency per figure. */
  payments: {
    payments: true,
    async run(s, w) {
      const q = query(s.accountId);
      let where = `sub_account_id = $1 AND status IN ('succeeded', 'partially_refunded') AND created_at >= ${q.add(s.range.from)} AND created_at < ${q.add(s.range.to)}
        AND coalesce(doc ->> 'mode', '') <> 'test' AND coalesce(doc ->> 'livemode', '') <> 'false' AND coalesce(doc ->> 'duplicate_payment', '') <> 'true'`;
      if (s.only) { q.add(s.only); where += ` AND ${assignedTransactionsSql(q.params.length)}`; }
      const home = String(s.currency || "USD").toUpperCase();
      const currency = `upper(coalesce(nullif(doc ->> 'currency', ''), ${q.add(home)}))`;
      const { rows } = await s.pool.query(
        `SELECT ${currency} AS key, count(*)::int AS count, coalesce(sum(${PAID_AMOUNT}), 0)::float AS amount FROM pay_transactions WHERE ${where} GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT ${MAX_ROWS}`, q.params);
      if (w.chart === "table") return table("amount", ["count", "amount"], rows.map((r) => ({ ...r, label: r.key, currency: r.key })));
      const main = rows[0]?.key || home;
      if (w.chart === "number") return { kind: "number", unit: "money", value: rows[0]?.amount || 0, count: rows.reduce((n, r) => n + r.count, 0), currency: main, amounts: rows.map((r) => ({ currency: r.key, value: r.amount })) };
      // amounts of different currencies are never added together: the chart shows the one with the most payments
      where += ` AND ${currency} = ${q.add(main)}`;
      return { ...(await series(s, q, { from: "pay_transactions", where, date: "created_at", value: `sum(${PAID_AMOUNT})`, unit: "money" })), currency: main, left_out: rows.slice(1).map((r) => r.key) };
    },
  },

  text: { run: async () => ({ kind: "text" }) },
};
