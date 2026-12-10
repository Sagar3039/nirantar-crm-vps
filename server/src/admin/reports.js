/**
 * Reporting on PostgreSQL: the Firebase roll-ups and figures from the same pure code (src/admin/vendor/report*.cjs =
 * functions/src/reporting/{math,rollup,report}.js), with PostgreSQL loaders instead of Firestore ones.
 *
 *   report_rollups / report_rollup_meta   ReportRollup day / slot documents (`data` = the document's figures)
 *   rebuildRollups(db, accountId)         recomputed from contacts (live, not in the Recycle Bin), activities of the
 *                                         counted types and appointments, through the vendored contribution()
 *   rollupHandler                         outbox contact.* / message.* / appointment.* -> deltaForWrite applied to the
 *                                         affected docs (row-locked read-modify-write; skipped while a rebuild is due)
 *   ensureRollups                         rebuild when missing / old version (in the request, like the callable)
 *   reportSummary(req, data)              the reportSummary callable (same answer shape; access as the Firebase one)
 *   dashboard(req, accountId)             the dashboard widgets' numbers in one call (contacts by status, new contacts
 *                                         30 days vs the 30 before, pending tasks, messages / calls, open deals)
 *   agencyDashboard(req, agencyId, ids)   the same numbers of several PostgreSQL sub-accounts, summed (agency Dashboard)
 */
import { assignedTransactionsSql } from "../payments/service.js";
import { createRequire } from "node:module";
import { withTx } from "../db/tx.js";
import * as tenancy from "../repo/tenancy.js";
import { contactDoc } from "../lib/contactModel.js";
import { dealDoc, pipelineDoc } from "../lib/dealModel.js";
import { activityDoc } from "../conversations/model.js";
import { appointmentDoc, calendarDoc } from "../calendars/model.js";
import { campaignDoc } from "../email/routes.js";
import { checkStaffBox, checkAccountAccess, isAdminOf, isPlatformAdmin, isAgencyOwner, isSuspendedInSubAccount } from "../auth/permissions.js";
import { fail, activeCaller, requireAccountAccess, assignedOf } from "./people.js";
import { isId } from "../lib/ids.js";

const require = createRequire(import.meta.url);
export const M = require("./vendor/reportMath.cjs");
export const R = require("./vendor/reportRollup.cjs");
export const report = require("./vendor/report.cjs");

const MAX_ACCOUNTS = 300;
const PAGE = 2000;
const PARTIAL = "Some report data could not be loaded. Showing what is available.";
const META_KEYS = new Set(["sub_account_id", "agency_id", "grain", "key", "updated_at"]);

/** Rows -> the documents the contribution functions read (a contact in the Recycle Bin counts as gone, as on Firebase). */
export const KINDS = {
  contact: ["Contact", (r) => (r && !r.deleted_at ? contactDoc(r) : null)],
  message: ["Activity", (r) => (r ? activityDoc(r) : null)],
  activity: ["Activity", (r) => (r ? activityDoc(r) : null)],
  appointment: ["Appointment", (r) => (r ? appointmentDoc(r) : null)],
};

const docData = (doc) => Object.fromEntries(Object.entries(doc).filter(([k]) => !META_KEYS.has(k)));
const rowToDoc = (r) => ({ ...r.data, sub_account_id: r.sub_account_id, agency_id: r.agency_id, grain: r.grain, key: r.key });

/** Reads a table page by page (keyset on id). */
async function scan(db, sql, args, onRow) {
  let last = "";
  let n = 0;
  for (;;) {
    const { rows } = await db.query(`${sql} AND id > $${args.length + 1} ORDER BY id LIMIT ${PAGE}`, [...args, last]);
    for (const r of rows) onRow(r);
    n += rows.length;
    if (rows.length < PAGE) return n;
    last = rows[rows.length - 1].id;
  }
}

/** Recomputes a sub-account's roll-ups from its records, replacing what was there. -> { contacts, activities, appointments, docs } */
export async function rebuildRollups(pool, accountId, { client = null } = {}) {
  const delta = new Map();
  const add = (kind, toDoc) => (r) => R.addContribution(delta, R.contribution(kind, toDoc(r)), +1);
  const counts = {};
  counts.contacts = await scan(pool, "SELECT * FROM contacts WHERE sub_account_id = $1 AND deleted_at IS NULL", [accountId], add("Contact", contactDoc));
  counts.activities = await scan(pool, "SELECT * FROM activities WHERE sub_account_id = $1 AND type = ANY($2::text[])", [accountId, R.ACTIVITY_TYPES], add("Activity", activityDoc));
  counts.appointments = await scan(pool, "SELECT * FROM appointments WHERE sub_account_id = $1", [accountId], add("Appointment", appointmentDoc));
  const docs = R.applyDelta(new Map(), delta);
  const inTx = (fn) => (client ? (async () => { await client.query("BEGIN"); try { await fn(client); await client.query("COMMIT"); } catch (e) { await client.query("ROLLBACK").catch(() => {}); throw e; } })() : withTx(pool, { type: "system", name: "Report roll-ups" }, fn));
  await inTx(async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`rollups:${accountId}`]);
    await db.query("DELETE FROM report_rollups WHERE sub_account_id = $1", [accountId]);
    const list = [...docs.values()];
    for (let i = 0; i < list.length; i += 500) {
      const part = list.slice(i, i + 500).map((d) => ({ sub_account_id: accountId, grain: d.grain, key: d.key, agency_id: d.agency_id || null, data: docData(d) }));
      await db.query(
        `INSERT INTO report_rollups (sub_account_id, grain, key, agency_id, data)
         SELECT x.sub_account_id, x.grain, x.key, x.agency_id, x.data FROM jsonb_to_recordset($1::jsonb) AS x(sub_account_id text, grain text, key text, agency_id text, data jsonb)`,
        [JSON.stringify(part)],
      );
    }
    await db.query(
      `INSERT INTO report_rollup_meta (sub_account_id, version, state, records, built_at, updated_at) VALUES ($1, $2, 'ready', $3, now(), now())
       ON CONFLICT (sub_account_id) DO UPDATE SET version = EXCLUDED.version, state = 'ready', records = EXCLUDED.records, built_at = now(), updated_at = now()`,
      [accountId, R.ROLLUP_VERSION, JSON.stringify(counts)],
    );
  });
  return { ...counts, docs: docs.size };
}

/** "ready" | "rebuilt" (missing or older version: rebuilt now) | "stale" (build: false). */
export async function ensureRollups(pool, accountId, { build = true } = {}) {
  const { rows } = await pool.query("SELECT version, state FROM report_rollup_meta WHERE sub_account_id = $1", [accountId]);
  if (rows[0] && rows[0].version === R.ROLLUP_VERSION && rows[0].state === "ready") return "ready";
  if (!build) return "stale";
  await rebuildRollups(pool, accountId);
  return "rebuilt";
}

/** Applies one write's delta (R.deltaForWrite) to the stored docs, in `db` (the outbox transaction). */
export async function applyDelta(db, accountId, delta) {
  if (!delta.size) return 0;
  const meta = (await db.query("SELECT version, state FROM report_rollup_meta WHERE sub_account_id = $1", [accountId])).rows[0];
  if (!meta || meta.version !== R.ROLLUP_VERSION || meta.state !== "ready") return 0; // the next rebuild counts it
  await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`rollups:${accountId}`]);
  const keys = [...delta.values()].map((d) => [d.meta.grain, d.meta.key]);
  const { rows } = await db.query(
    "SELECT * FROM report_rollups WHERE sub_account_id = $1 AND (grain, key) IN (SELECT * FROM unnest($2::text[], $3::text[])) FOR UPDATE",
    [accountId, keys.map((k) => k[0]), keys.map((k) => k[1])],
  );
  const store = new Map();
  for (const r of rows) store.set(R.docIdFor(accountId, r.grain, r.key), rowToDoc(r));
  R.applyDelta(store, delta);
  for (const id of delta.keys()) {
    const d = store.get(id);
    await db.query(
      `INSERT INTO report_rollups (sub_account_id, grain, key, agency_id, data, updated_at) VALUES ($1, $2, $3, $4, $5, now())
       ON CONFLICT (sub_account_id, grain, key) DO UPDATE SET data = EXCLUDED.data, agency_id = coalesce(report_rollups.agency_id, EXCLUDED.agency_id), updated_at = now()`,
      [accountId, d.grain, d.key, d.agency_id || null, JSON.stringify(docData(d))],
    );
  }
  return delta.size;
}

export const rollupHandler = {
  name: "report_rollups",
  topics: ["contact.*", "message.*", "appointment.*"],
  async handle(ev, tx) {
    const k = KINDS[ev.entity_type];
    if (!k) return;
    const [kind, toDoc] = k;
    const delta = R.deltaForWrite(kind, toDoc(ev.before), toDoc(ev.after));
    for (const accountId of new Set([...delta.values()].map((d) => d.meta.sub_account_id))) {
      const mine = new Map([...delta].filter(([, d]) => d.meta.sub_account_id === accountId));
      await applyDelta(tx, accountId, mine);
    }
  },
};

/** The roll-up docs a range needs (report.loadRollups on PostgreSQL). */
export async function loadRollups(db, accountId, range) {
  const plan = R.planRange(range);
  const out = [];
  if (plan.allTime) {
    out.push(...(await db.query("SELECT * FROM report_rollups WHERE sub_account_id = $1 AND grain = 'day'", [accountId])).rows);
  } else {
    if (plan.days && (plan.days[1] === null || plan.days[0] <= plan.days[1])) {
      out.push(...(await db.query("SELECT * FROM report_rollups WHERE sub_account_id = $1 AND grain = 'day' AND key >= $2 AND ($3::text IS NULL OR key <= $3)", [accountId, plan.days[0], plan.days[1]])).rows);
    }
    for (const [a, b] of plan.slots) out.push(...(await db.query("SELECT * FROM report_rollups WHERE sub_account_id = $1 AND grain = 'slot' AND key >= $2 AND key <= $3", [accountId, a, b])).rows);
  }
  return out.map(rowToDoc);
}

async function loadDeals(db, accountId, restrictedTo) {
  const { rows } = restrictedTo
    ? await db.query("SELECT * FROM deals WHERE sub_account_id = $1 AND (owner_id = $2 OR $2 = ANY(follower_ids))", [accountId, restrictedTo])
    : await db.query("SELECT * FROM deals WHERE sub_account_id = $1", [accountId]);
  return rows.map(dealDoc);
}

async function loadTransactions(db, accountId, range, restrictedTo = null) {
  const { rows } = await db.query(
    `SELECT id, status, amount_cents, doc, created_at FROM pay_transactions WHERE sub_account_id = $1
       AND ($2::timestamptz IS NULL OR created_at >= $2) AND ($3::timestamptz IS NULL OR created_at <= $3)${restrictedTo ? ` AND ${assignedTransactionsSql(4)}` : ""}`,
    [accountId, range.from === null ? null : new Date(range.from), range.to === null ? null : new Date(range.to), ...(restrictedTo ? [restrictedTo] : [])],
  );
  return rows.map((r) => ({ ...(r.doc || {}), id: r.id, status: r.status, amount_cents: Number(r.amount_cents), created_at: new Date(r.created_at).toISOString() }));
}

/** report.loadAccount on PostgreSQL: one sub-account's inputs, a failed part never hides the others. */
export async function loadAccount(db, accountId, { range, tz, access = {}, wantPayments = true }) {
  const failed = [];
  const part = (name, p, fallback) => p.catch(() => { failed.push(name); return fallback; });
  const [rollups, deals, campaigns, pipelines, calendars, transactions] = await Promise.all([
    part("rollups", loadRollups(db, accountId, range), []),
    part("deals", loadDeals(db, accountId, access.restrictedTo || null), []),
    part("campaigns", db.query("SELECT * FROM campaigns WHERE sub_account_id = $1", [accountId]).then((r) => r.rows.map(campaignDoc)), []),
    part("pipelines", db.query("SELECT * FROM pipelines WHERE sub_account_id = $1", [accountId]).then((r) => r.rows.map(pipelineDoc)), []),
    part("calendars", db.query("SELECT * FROM booking_calendars WHERE sub_account_id = $1", [accountId]).then((r) => r.rows.map(calendarDoc)), []),
    access.payments && wantPayments ? part("payments", loadTransactions(db, accountId, range, access.restrictedTo || null), null) : Promise.resolve(null),
  ]);
  return { sums: R.addDocs(R.emptySums(), rollups, tz), deals, campaigns, pipelines, calendars, transactions, failed };
}

const STATUSES = ["lead", "prospect", "customer", "churned", "unqualified"];

/** Several sub-accounts' dashboard numbers summed (contacts, statuses, new contacts, tasks, 30-day activity, deals). */
export function sumNumbers(parts) {
  const out = { contacts: { total: 0, byStatus: Object.fromEntries(STATUSES.map((k) => [k, 0])), new30: 0, prev30: 0 }, tasks: { pending: 0 }, activity30: {}, deals: {} };
  for (const p of parts) {
    out.contacts.total += p.contacts.total;
    out.contacts.new30 += p.contacts.new30;
    out.contacts.prev30 += p.contacts.prev30;
    for (const k of STATUSES) out.contacts.byStatus[k] += p.contacts.byStatus[k] || 0;
    out.tasks.pending += p.tasks.pending;
    for (const [t, ch] of Object.entries(p.activity30)) {
      const o = (out.activity30[t] ||= { inbound: 0, outbound: 0, total: 0 });
      o.inbound += ch.inbound;
      o.outbound += ch.outbound;
      o.total += ch.total;
    }
    for (const [st, d] of Object.entries(p.deals)) {
      const o = (out.deals[st] ||= { count: 0, value: 0 });
      o.count += d.count;
      o.value += d.value;
    }
  }
  return out;
}

function cleanRange(raw) {
  const v = (x) => (x === null || x === undefined || x === "" ? null : Number(x));
  const from = v(raw?.from);
  const to = v(raw?.to);
  if ((from !== null && !Number.isFinite(from)) || (to !== null && !Number.isFinite(to)) || (from !== null && to !== null && from > to)) {
    throw fail("invalid-argument", "The date range is not valid. Pick the dates again.");
  }
  return { from, to };
}

/** guard.canReachSubAccount. */
function canReach(profile, sub, uid) {
  if (!profile || profile.status !== "active" || !sub) return false;
  if (isPlatformAdmin(profile)) return true;
  const ag = sub.agency_id || null;
  if (!profile.agency_id || isSuspendedInSubAccount(profile, sub.id, ag)) return false;
  if ((sub.owner_uid && sub.owner_uid === uid) || profile.subaccount_access?.[sub.id]) return true;
  if (!ag || ag !== profile.agency_id) return false;
  return isAgencyOwner(profile) || assignedOf(profile).includes(sub.id);
}

export function createReports({ pool, log = () => {} }) {
  /** reportSummary({ scope: "account" | "agency", accountId | accountIds, range, tz, perAccount }). */
  async function reportSummary(req, data = {}) {
    const range = cleanRange(data.range);
    const tz = M.validTimeZone(data.tz) ? data.tz : "UTC";
    const agency = data.scope === "agency";
    const c = agency ? await activeCaller(pool, req) : await requireAccountAccess(pool, req, data.accountId);
    const subs = new Map();
    if (agency) {
      const ids = [...new Set((Array.isArray(data.accountIds) ? data.accountIds : []).filter((x) => typeof x === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(x)))];
      if (ids.length > MAX_ACCOUNTS) throw fail("invalid-argument", `Reports cover up to ${MAX_ACCOUNTS} sub-accounts at once. Pick one sub-account.`);
      for (const id of ids) {
        const s = await tenancy.getSubAccountDoc(pool, id);
        if (!s || s.deleted_at) continue;
        if (!canReach(c.profile, s, c.uid)) throw fail("permission-denied", "You do not have access to one of these sub-accounts.");
        subs.set(id, s);
      }
    } else {
      if (!c.subAccount) throw fail("not-found", "Sub-account not found.");
      subs.set(c.accountId, c.subAccount);
    }
    const ids = [...subs.keys()];
    const single = ids.length === 1;
    const wantPayments = !agency || single;
    let partial = false;
    const parts = [];
    for (const id of ids) {
      const sub = subs.get(id);
      let ok = true;
      try {
        const state = await ensureRollups(pool, id);
        ok = state === "ready" || state === "rebuilt";
      } catch (err) {
        log(`[reporting] roll-ups of ${id} could not be built: ${err.message}`);
        ok = false;
      }
      const ctx = { uid: c.uid, profile: c.profile, accountId: id, subAccount: sub };
      const access = {
        restrictedTo: c.profile?.restrict_assigned_data === true && !isAdminOf(c.profile, c.uid, id, sub) ? c.uid : null,
        payments: checkStaffBox(ctx, "payments", "view_payments", "view payments").ok,
      };
      const p = await loadAccount(pool, id, { range, tz, access, wantPayments });
      if (!ok) p.sums = R.emptySums();
      if (!ok || p.failed.some((f) => f !== "deals")) partial = true;
      parts.push({ id, sub, ...p });
    }
    const out = report.assembleReport({
      sums: R.mergeSums(parts.map((p) => p.sums)), deals: parts.flatMap((p) => p.deals), campaigns: parts.flatMap((p) => p.campaigns),
      pipelines: parts.flatMap((p) => p.pipelines), calendars: parts.flatMap((p) => p.calendars), transactions: wantPayments && single ? parts[0].transactions : null, range, tz,
    });
    const dealFailures = parts.filter((p) => p.failed.includes("deals")).length;
    return {
      ...out,
      currency: agency ? M.sharedCurrency([...subs.values()]) : M.currencyOf(subs.get(ids[0])),
      ...(agency ? { transactionsHint: single ? "No access to payments" : "Choose one sub-account" } : {}),
      dealsError: !dealFailures ? "" : agency ? `Opportunities of ${dealFailures} of ${ids.length} sub-account${ids.length === 1 ? "" : "s"} could not be loaded, so the opportunity figures leave them out. Refresh to try again.` : "Opportunities could not be loaded. Refresh to try again.",
      loadError: partial ? PARTIAL : "",
      perAccount: agency && data.perAccount === true ? parts.map((p) => report.accountRow({ id: p.id, subAccount: p.sub, sums: p.sums, deals: p.deals, campaigns: p.campaigns, range })) : [],
      timezone: tz,
    };
  }

  /** One sub-account's dashboard numbers (same rules as lib/accountStats.js); `restricted` = uid limited to own deals. */
  async function accountNumbers(accountId, restricted, now) {
    const DAY = 86400000;
    const [status, created, tasks, activity, deals] = await Promise.all([
      pool.query(`SELECT coalesce(lower(status), 'lead') AS s, count(*)::int AS n FROM contacts WHERE sub_account_id = $1 AND deleted_at IS NULL GROUP BY 1`, [accountId]),
      pool.query(`SELECT count(*) FILTER (WHERE created_at > $2)::int AS cur, count(*) FILTER (WHERE created_at > $3 AND created_at <= $2)::int AS prev
                    FROM contacts WHERE sub_account_id = $1 AND deleted_at IS NULL AND created_at > $3`, [accountId, new Date(now - 30 * DAY), new Date(now - 60 * DAY)]),
      pool.query(`SELECT count(*)::int AS n FROM activities WHERE sub_account_id = $1 AND type = 'task' AND coalesce(status, data->>'status', 'pending') NOT IN ('completed', 'done')`, [accountId]),
      pool.query(`SELECT type, direction, count(*)::int AS n FROM activities WHERE sub_account_id = $1 AND type = ANY($2::text[]) AND created_at > $3 GROUP BY 1, 2`, [accountId, R.ACTIVITY_TYPES, new Date(now - 30 * DAY)]),
      pool.query(`SELECT status, count(*)::int AS n, coalesce(sum(value), 0)::float AS total FROM deals WHERE sub_account_id = $1 ${restricted ? "AND (owner_id = $2 OR $2 = ANY(follower_ids))" : ""} GROUP BY 1`, restricted ? [accountId, restricted] : [accountId]),
    ]);
    const byStatus = Object.fromEntries(STATUSES.map((k) => [k, 0]));
    let total = 0;
    for (const x of status.rows) { total += x.n; byStatus[STATUSES.includes(x.s) ? x.s : "lead"] += x.n; }
    const channels = {};
    for (const x of activity.rows) {
      const ch = (channels[x.type] ||= { inbound: 0, outbound: 0, total: 0 });
      ch.total += x.n;
      if (x.direction === "inbound" || x.direction === "outbound") ch[x.direction] += x.n;
    }
    const dealsBy = {};
    for (const x of deals.rows) {
      const d = (dealsBy[x.status || "open"] ||= { count: 0, value: 0 });
      d.count += x.n;
      d.value += x.total;
    }
    return {
      contacts: { total, byStatus, new30: created.rows[0].cur, prev30: created.rows[0].prev },
      tasks: { pending: tasks.rows[0].n },
      activity30: channels,
      deals: dealsBy,
    };
  }

  /**
   * The dashboard widgets that follow the date range (GHL dashboard): opportunities created / won / lost in the range
   * (value, conversion), the open pipeline funnel per stage, lead sources of the contacts / opportunities created in
   * the range, tasks (overdue / due today / upcoming, open), appointments in the range by status and the next five.
   * All counted by SQL; nothing is downloaded to the browser.
   */
  async function rangeNumbers(accountId, restricted, { from, to, tz, now, pipelineId = null }) {
    // "only assigned data": the person's own / followed deals ($R is the uid, appended as the last parameter)
    const own = () => (restricted ? "AND (owner_id = $R OR $R = ANY(follower_ids))" : "");
    const q = (sql, params) => (restricted ? pool.query(sql.replaceAll("$R", `$${params.length + 1}`), [...params, restricted]) : pool.query(sql, params));
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
    const pipes = (await pool.query("SELECT id, name, is_default, stages FROM pipelines WHERE sub_account_id = $1 ORDER BY is_default DESC, created_at, id", [accountId])).rows;
    const pipe = pipes.find((p) => p.id === pipelineId) || pipes[0] || null;
    const closedAt = "coalesce(CASE status WHEN 'won' THEN won_at WHEN 'lost' THEN lost_at END, last_status_change, updated_at)";
    const [made, closed, funnel, sources, dealSources, tasks, appts, upcoming] = await Promise.all([
      q(`SELECT count(*)::int AS n, coalesce(sum(value), 0)::float AS v FROM deals WHERE sub_account_id = $1 AND created_at >= $2 AND created_at < $3 ${own()}`, [accountId, from, to]),
      q(`SELECT status, count(*)::int AS n, coalesce(sum(value), 0)::float AS v FROM deals
          WHERE sub_account_id = $1 AND status IN ('won', 'lost', 'abandoned') AND ${closedAt} >= $2 AND ${closedAt} < $3 ${own()} GROUP BY 1`, [accountId, from, to]),
      pipe ? q(`SELECT stage_id, count(*)::int AS n, coalesce(sum(value), 0)::float AS v FROM deals WHERE sub_account_id = $1 AND status = 'open'
                 AND (pipeline_id = $2 OR ($3 AND pipeline_id IS NULL)) ${own()} GROUP BY 1`, [accountId, pipe.id, pipe.is_default === true]) : { rows: [] },
      pool.query(`SELECT coalesce(nullif(btrim(source), ''), 'Unknown') AS source, count(*)::int AS n FROM contacts
                   WHERE sub_account_id = $1 AND deleted_at IS NULL AND created_at >= $2 AND created_at < $3 GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 10`, [accountId, from, to]),
      q(`SELECT coalesce(nullif(btrim(source), ''), 'Unknown') AS source, count(*)::int AS n, coalesce(sum(value), 0)::float AS v,
                count(*) FILTER (WHERE status = 'won')::int AS won FROM deals
          WHERE sub_account_id = $1 AND created_at >= $2 AND created_at < $3 ${own()} GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 10`, [accountId, from, to]),
      pool.query(`SELECT count(*) FILTER (WHERE d < $2)::int AS overdue, count(*) FILTER (WHERE d = $2)::int AS today,
                         count(*) FILTER (WHERE d > $2)::int AS upcoming, count(*) FILTER (WHERE d IS NULL)::int AS undated, count(*)::int AS open
                    FROM (SELECT CASE WHEN coalesce(data ->> 'due_date', '') ~ $4 THEN data ->> 'due_date'
                                      WHEN due_at IS NOT NULL THEN to_char(due_at AT TIME ZONE $3::text, 'YYYY-MM-DD') END AS d
                            FROM activities WHERE sub_account_id = $1 AND type = 'task' AND NOT crm_task_done(status, data)) t`, [accountId, today, tz, "^[0-9]{4}-[0-9]{2}-[0-9]{2}$"]),
      pool.query(`SELECT lower(coalesce(status, 'scheduled')) AS s, count(*)::int AS n FROM appointments
                   WHERE sub_account_id = $1 AND coalesce(type, '') <> 'blocked' AND coalesce(status, '') <> 'blocked' AND start_time >= $2 AND start_time < $3 GROUP BY 1`, [accountId, from, to]),
      pool.query(`SELECT id, title, start_time, status, contact_id, contact_name FROM appointments
                   WHERE sub_account_id = $1 AND coalesce(type, '') <> 'blocked' AND lower(coalesce(status, 'scheduled')) IN ('scheduled', 'confirmed', 'rescheduled')
                     AND start_time >= $2 ORDER BY start_time, id LIMIT 5`, [accountId, new Date(now)]),
    ]);
    const closedBy = Object.fromEntries(closed.rows.map((x) => [x.status, { count: x.n, value: x.v }]));
    const won = closedBy.won?.count || 0;
    const lost = closedBy.lost?.count || 0;
    const counts = Object.fromEntries(funnel.rows.map((x) => [x.stage_id || "", x]));
    const stages = (Array.isArray(pipe?.stages) ? pipe.stages : []).slice().sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
    const apptBy = Object.fromEntries(appts.rows.map((x) => [x.s, x.n]));
    return {
      from: from.toISOString(), to: to.toISOString(), timezone: tz,
      opportunities: {
        created: { count: made.rows[0].n, value: made.rows[0].v },
        won: closedBy.won || { count: 0, value: 0 }, lost: closedBy.lost || { count: 0, value: 0 }, abandoned: closedBy.abandoned || { count: 0, value: 0 },
        conversion: won + lost ? Math.round((won / (won + lost)) * 1000) / 10 : null,
      },
      funnel: pipe ? {
        pipeline: { id: pipe.id, name: pipe.name },
        pipelines: pipes.map((p) => ({ id: p.id, name: p.name })),
        stages: stages.map((st) => ({ id: st.id, name: st.name, show_in_funnel: st.show_in_funnel !== false, show_in_pie: st.show_in_pie !== false, count: counts[st.id]?.n || 0, value: counts[st.id]?.v || 0 })),
      } : null,
      leadSources: sources.rows.map((x) => ({ source: x.source, contacts: x.n })),
      dealSources: dealSources.rows.map((x) => ({ source: x.source, count: x.n, value: x.v, won: x.won })),
      tasks: { ...tasks.rows[0], date: today },
      appointments: {
        total: Object.values(apptBy).reduce((a, b) => a + b, 0), byStatus: apptBy,
        upcoming: upcoming.rows.map((x) => ({ id: x.id, title: x.title, start_time: x.start_time ? new Date(x.start_time).toISOString() : null, status: x.status, contact_id: x.contact_id, contact_name: x.contact_name })),
      },
    };
  }

  /** GET /v1/accounts/:a/dashboard: the AccountDashboard widgets' numbers (same rules as lib/accountStats.js). */
  async function dashboard(req, accountId, { now = Date.now() } = {}) {
    const c = await requireAccountAccess(pool, req, accountId);
    const r = checkAccountAccess({ uid: c.uid, profile: c.profile, accountId, subAccount: c.subAccount });
    if (!r.ok) throw fail(r.code, r.message);
    const restricted = c.profile?.restrict_assigned_data === true && !isAdminOf(c.profile, c.uid, accountId, c.subAccount) ? c.uid : null;
    const out = { ...(await accountNumbers(accountId, restricted, now)), generatedAt: new Date(now).toISOString() };
    // ?from=&to= (the range picker, ISO) adds the range widgets; ?tz= the viewer's zone for "due today"; ?pipeline_id= the funnel's pipeline
    const query = req.query || {};
    if (query.from || query.to) {
      const from = Date.parse(String(query.from || ""));
      const to = query.to ? Date.parse(String(query.to)) : now;
      if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) throw fail("invalid-argument", "from / to must be ISO dates, from before to.");
      if (to - from > 3 * 366 * 86400000) throw fail("invalid-argument", "The range can be at most three years.");
      let tz = String(query.tz || c.subAccount?.timezone || "UTC");
      try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); } catch { tz = "UTC"; }
      out.range = await rangeNumbers(accountId, restricted, { from: new Date(from), to: new Date(to), tz, now, pipelineId: query.pipeline_id ? String(query.pipeline_id) : null });
    }
    return out;
  }

  /** The sub-accounts backend_config puts on PostgreSQL, or null = every one ('*'). */
  async function pgAccountSet() {
    const { rows } = await pool.query("SELECT pg_accounts FROM backend_config WHERE id = 'default'");
    const list = (rows[0]?.pg_accounts || []).map(String);
    return list.includes("*") ? null : new Set(list);
  }

  /**
   * GET /v1/agencies/:agencyId/dashboard?accounts=a,b: the agency Dashboard's numbers of the sub-accounts that run on
   * PostgreSQL (backend_config.pg_accounts), per sub-account and summed; the browser adds the Firestore ones. Only
   * sub-accounts the caller may open count (checkAccountAccess, like every /v1/accounts route); the others are listed
   * under `skipped` with the reason ("access" | "not-found" | "firestore"). `agencyId` must be the caller's agency (any
   * agency for platform admins); a sub-account reached through an invitation / ownership may sit in another agency.
   */
  async function agencyDashboard(req, agencyId, accountsParam, { now = Date.now() } = {}) {
    const c = await activeCaller(pool, req);
    if (!isPlatformAdmin(c.profile) && c.profile?.agency_id !== agencyId) throw fail("permission-denied", "You do not have access to this agency.");
    if (!isId(String(agencyId || ""))) throw fail("invalid-argument", "agencyId is required.");
    const ids = [...new Set(String(accountsParam || "").split(",").map((s) => s.trim()).filter(isId))];
    if (ids.length > MAX_ACCOUNTS) throw fail("invalid-argument", `The dashboard covers up to ${MAX_ACCOUNTS} sub-accounts at once.`);
    const onPg = await pgAccountSet();
    const accounts = [];
    const skipped = [];
    for (const id of ids) {
      if (onPg && !onPg.has(id)) { skipped.push({ id, reason: "firestore" }); continue; }
      const sub = await tenancy.getSubAccountDoc(pool, id);
      if (!sub || sub.deleted_at) { skipped.push({ id, reason: "not-found" }); continue; }
      if (!checkAccountAccess({ uid: c.uid, profile: c.profile, accountId: id, subAccount: sub }).ok) { skipped.push({ id, reason: "access" }); continue; }
      const restricted = c.profile?.restrict_assigned_data === true && !isAdminOf(c.profile, c.uid, id, sub) ? c.uid : null;
      accounts.push({ id, restricted: Boolean(restricted), ...(await accountNumbers(id, restricted, now)) });
    }
    return { accounts, totals: sumNumbers(accounts), skipped, generatedAt: new Date(now).toISOString() };
  }

  return { reportSummary, dashboard, agencyDashboard };
}

/** Worker: rebuilds the roll-ups of sub-accounts with none / an older version (a few per run). */
export async function rebuildStaleRollups(pool, { max = 5, log = () => {} } = {}) {
  const { rows } = await pool.query(
    `SELECT s.id FROM sub_accounts s LEFT JOIN report_rollup_meta m ON m.sub_account_id = s.id
      WHERE m.sub_account_id IS NULL OR m.version <> $1 OR m.state <> 'ready' ORDER BY s.id LIMIT $2`,
    [R.ROLLUP_VERSION, max],
  );
  for (const r of rows) {
    try { await rebuildRollups(pool, r.id); } catch (err) { log(`[reporting] rebuild ${r.id}: ${err.message}`); }
  }
  return rows.length;
}
