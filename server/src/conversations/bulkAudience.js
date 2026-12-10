/**
 * Who a bulk SMS / WhatsApp / email goes to, worked out INSIDE PostgreSQL so a sub-account of 170,000 contacts is
 * never read into memory (GoHighLevel "Select all: N" on a filtered list, then Send SMS / Send email).
 *
 *   readSelection(body, { db, accountId }) -> { kind: "ids", ids } | { kind: "filters", filters }
 *       body.contactIds (the rows ticked by hand, at most MAX_BULK_RECIPIENTS); or body.spec: the Contacts list's
 *       filter spec, exactly what POST /contacts/query { action: "ids", spec } takes ("Select all N": search, quick
 *       filters, smart list, every condition-group operator); or body.filters: the query shape of GET / POST
 *       /contacts. Both are resolved by the contacts filter engine (repo/contactQuery.js specFilters / resolveFilters ->
 *       repo/contacts.js whereFor), so a bulk send goes to exactly the list shown.
 *   audienceCounts(db, accountId, selection, channel, opts) -> { total, eligible, skippedBy }
 *   insertSmsAudience(db, { jobId, accountId, selection, channel, plan, sched })   recipient rows + job items
 *   insertEmailAudience(db, { jobId, accountId, selection, plan, sched })           recipient rows
 *   skippedSample(db, jobId, labels, limit) -> the first skipped rows as job problems (Bulk Actions drawer)
 *
 * Skip reasons (same names as bulk.js classifyPhone / email/sending.js classify, which run again for each recipient
 * at send time): contact_not_found, no_phone / invalid_phone, opted_out_sms / opted_out_whatsapp (the number replied
 * STOP on that channel: messaging_opt_events of the job's channel; named before DND, which a STOP also turns on), dnd_<channel> (DND all or that
 * channel, or the legacy bare dnd = true), duplicate_address
 * (same last 10 digits / same email as an earlier contact in the list); email: no_valid_email,
 * unsubscribed_or_dnd_email, suppressed (email_suppressions).
 */
import { whereFor } from "../repo/contacts.js";
import { resolveFilters, specFilters } from "../repo/contactQuery.js";

export const MAX_BULK_RECIPIENTS = 250000;

export class SelectionError extends Error {}

const isIdish = (v) => typeof v === "string" && v.length > 0 && v.length <= 200;

/** The selection of a start / preview request. Throws SelectionError (400) when there is none or it is too big. */
export async function readSelection(body = {}, { db, accountId } = {}) {
  const plain = (v) => v && typeof v === "object" && !Array.isArray(v);
  if (plain(body.spec)) {
    // the list's filter spec, resolved like POST /contacts/query resolves it
    const s = specFilters(body.spec);
    if (s.none) throw new SelectionError("No contacts match this list.");
    const filters = await resolveFilters(db, accountId, s.filters, { listId: s.listId, tz: s.tz ?? body.tz });
    return { kind: "filters", filters };
  }
  if (plain(body.filters)) {
    // the query shape of the Contacts list (app.js is loaded by then: no cycle)
    const { filtersFromQuery } = await import("../app.js");
    const filters = filtersFromQuery(body.filters);
    delete filters.deleted;
    delete filters.ids;
    await resolveFilters(db, accountId, filters, { listId: body.filters.list_id || null, tz: body.filters.tz ?? body.tz });
    return { kind: "filters", filters };
  }
  const raw = Array.isArray(body.contactIds) ? body.contactIds : [];
  if (raw.length > MAX_BULK_RECIPIENTS * 2) throw new SelectionError(`A bulk action can include at most ${MAX_BULK_RECIPIENTS.toLocaleString("en-US")} contacts. Filter the list.`);
  const ids = [...new Set(raw.map(String).filter(isIdish))];
  if (!ids.length) throw new SelectionError("Select at least one contact.");
  if (ids.length > MAX_BULK_RECIPIENTS) throw new SelectionError(`A bulk action can include at most ${MAX_BULK_RECIPIENTS.toLocaleString("en-US")} contacts. Filter the list.`);
  return { kind: "ids", ids };
}

/**
 * The selected contacts, one row each: ord (send order), cid (null when the id is not a live contact of this
 * sub-account), contact_id, phone, email, dnd, dnd_settings, names. Values start at $1 = accountId.
 */
function sourceSql(accountId, selection, onlyAssignedUid) {
  if (selection.kind === "ids") {
    const values = [accountId, selection.ids];
    const only = onlyAssignedUid ? ` AND c.assigned_to = $${values.push(onlyAssignedUid)}` : "";
    return {
      values,
      sql: `SELECT u.ord::int AS ord, u.id AS contact_id, c.id AS cid, c.phone, c.email, c.dnd, c.dnd_settings, c.first_name, c.last_name
              FROM unnest($2::text[]) WITH ORDINALITY AS u(id, ord)
              LEFT JOIN contacts c ON c.sub_account_id = $1 AND c.id = u.id AND c.deleted_at IS NULL${only}`,
    };
  }
  // the filter of the list: its own placeholders come first ($1 = the account), so it is built with whereFor's params
  const { sql, p } = whereFor(accountId, selection.filters, undefined, { onlyAssignedUid });
  return {
    values: p.values,
    sql: `SELECT row_number() OVER (ORDER BY c.created_at DESC, c.id DESC)::int AS ord, c.id AS contact_id, c.id AS cid, c.phone, c.email, c.dnd,
                 c.dnd_settings, c.first_name, c.last_name
            FROM contacts c WHERE ${sql}`,
  };
}

const truthy = (expr) => `coalesce(${expr}, 'false') NOT IN ('false', '0', '')`;
const dndSql = (channel, t = "k") => `(${t}.dnd IS TRUE OR ${truthy(`${t}.dnd_settings ->> 'all'`)} OR ${truthy(`${t}.dnd_settings ->> '${channel}'`)})`;

/** WITH ... e: every selected row with `why` (null = eligible) and `rank` (1.. among the eligible, in send order). */
function classifiedSql(accountId, selection, channel, { onlyAssignedUid = null } = {}) {
  const src = sourceSql(accountId, selection, onlyAssignedUid);
  const v = src.values;
  const acc = "$1";
  let sql;
  if (channel === "email") {
    sql = `src AS (${src.sql}),
      k AS (SELECT s.*, lower(btrim(coalesce(s.email, ''))) AS addr FROM src s),
      r1 AS (
        SELECT k.*, CASE
          WHEN k.cid IS NULL THEN 'contact_not_found'
          WHEN k.addr !~ '^[^[:space:]@]+@[^[:space:]@]+\\.[^[:space:]@]+$' THEN 'no_valid_email'
          WHEN ${dndSql("email")} THEN 'unsubscribed_or_dnd_email'
          WHEN EXISTS (SELECT 1 FROM email_suppressions x WHERE x.sub_account_id = ${acc} AND x.email_key = k.addr) THEN 'suppressed'
        END AS reason
        FROM k),`;
  } else {
    // the latest opt event of THIS channel (sms / whatsapp) per number of this sub-account, read ONCE and hash-joined
    // (not one lookup per contact); an SMS STOP never skips a WhatsApp recipient and the other way round
    const optChannel = channel === "sms" || channel === "whatsapp" ? channel : null;
    sql = `src AS (${src.sql}),
      k AS (SELECT s.*, regexp_replace(coalesce(s.phone, ''), '[^0-9]', '', 'g') AS digits FROM src s),
      opt AS (${optChannel
        ? `SELECT DISTINCT ON (right(o.phone_digits, 10)) right(o.phone_digits, 10) AS tail, o.keyword FROM messaging_opt_events o
             WHERE o.sub_account_id = ${acc} AND o.channel = '${optChannel}' ORDER BY right(o.phone_digits, 10), o.created_at DESC, o.id DESC`
        : "SELECT NULL::text AS tail, NULL::text AS keyword WHERE false"}),
      r1 AS (
        SELECT k.*, right(k.digits, 10) AS addr, CASE
          WHEN k.cid IS NULL THEN 'contact_not_found'
          WHEN btrim(coalesce(k.phone, '')) = '' THEN 'no_phone'
          WHEN length(k.digits) < 7 OR length(k.digits) > 15 THEN 'invalid_phone'
          WHEN opt.keyword = 'stop' THEN 'opted_out_${optChannel}'
          WHEN ${dndSql(channel)} THEN 'dnd_${channel}'
        END AS reason
        FROM k LEFT JOIN opt ON opt.tail = right(k.digits, 10) AND length(k.digits) >= 7),`;
  }
  sql += `
      r2 AS (SELECT r1.*, CASE WHEN r1.reason IS NULL AND row_number() OVER (PARTITION BY r1.reason IS NULL, r1.addr ORDER BY r1.ord) > 1 THEN 'duplicate_address' ELSE r1.reason END AS why FROM r1),
      e AS (SELECT r2.*, CASE WHEN r2.why IS NULL THEN row_number() OVER (PARTITION BY r2.why IS NULL ORDER BY r2.ord) END AS rank FROM r2)`;
  return { sql, values: v };
}

/** -> { total, eligible, skippedBy: { reason: n } } without writing anything (the dialogs' preview, the 412 check). */
export async function audienceCounts(db, accountId, selection, channel, opts = {}) {
  const { sql, values } = classifiedSql(accountId, selection, channel, opts);
  const { rows } = await db.query(`WITH ${sql} SELECT why, count(*)::int AS n FROM e GROUP BY why`, values);
  const skippedBy = {};
  let total = 0;
  let eligible = 0;
  for (const r of rows) {
    total += r.n;
    if (r.why === null) eligible += r.n;
    else skippedBy[r.why] = r.n;
  }
  return { total, eligible, skippedBy };
}

/** The first `limit` contacts of a selection, in send order, who can get it (an AI campaign's preview). -> ids */
export async function sampleEligible(db, accountId, selection, channel, { limit = 3, ...opts } = {}) {
  const { sql, values } = classifiedSql(accountId, selection, channel, opts);
  const { rows } = await db.query(`WITH ${sql} SELECT contact_id FROM e WHERE why IS NULL ORDER BY rank LIMIT ${Number(limit) || 3}`, values);
  return rows.map((r) => r.contact_id);
}

const contactNameSql = "coalesce(nullif(btrim(concat_ws(' ', e.first_name, e.last_name)), ''), e.email, e.phone, '')";
const recipientIdSql = (p) => `'r' || substr(md5(${p} || '|' || e.contact_id), 1, 24)`;

/**
 * Batch and send time of the eligible row `rank`: drip -> batch floor((rank-1)/size)+1 at plan.runs[batch-1]; else
 * batch `flat` (SMS 0, email 1) at plan.runs[0] (now when the plan has no run).
 */
function slotSql(p, { drip, size, flat }) {
  const runs = `${p.runs}::timestamptz[]`;
  if (!drip) return { batch: `${flat}`, at: `coalesce((${runs})[1], now())` };
  const b = `(((e.rank - 1) / ${p.size}) + 1)::int`;
  return { batch: b, at: `coalesce((${runs})[least(${b}, greatest(cardinality(${runs}), 1))], now())`, size };
}

/** SMS / WhatsApp: one campaign_recipients row per selected contact and one job_items row per eligible one. */
export async function insertSmsAudience(db, { jobId, accountId, selection, channel, plan, sched, onlyAssignedUid = null }) {
  const { sql, values } = classifiedSql(accountId, selection, channel, { onlyAssignedUid });
  const job = `$${values.push(jobId)}`;
  const runs = `$${values.push(plan.runs.map((t) => new Date(t).toISOString()))}`;
  const drip = sched.mode === "drip";
  const size = drip ? `$${values.push(Math.max(1, Number(sched.batch_size) || 1))}::int` : null;
  const ch = `$${values.push(channel)}`;
  const slot = slotSql({ runs, size }, { drip, flat: 0 });
  const { rows } = await db.query(
    `WITH ${sql},
      ins AS (
        INSERT INTO campaign_recipients (id, campaign_id, parent_collection, sub_account_id, contact_id, channel, phone, contact_name, status, error, batch, send_after)
        SELECT ${recipientIdSql(job)}, ${job}, 'BulkAction', $1, e.contact_id, ${ch}, e.phone, ${contactNameSql},
               CASE WHEN e.why IS NULL THEN 'pending' ELSE 'skipped' END, e.why,
               CASE WHEN e.why IS NULL THEN ${slot.batch} ELSE 0 END, CASE WHEN e.why IS NULL THEN ${slot.at} ELSE now() END
          FROM e
        RETURNING 1),
      items AS (
        INSERT INTO job_items (job_id, seq, data)
        SELECT ${job}, (e.rank - 1)::int, jsonb_build_object('rid', ${recipientIdSql(job)}) FROM e WHERE e.why IS NULL
        RETURNING 1)
     SELECT (SELECT count(*)::int FROM ins) AS rows, (SELECT count(*)::int FROM items) AS items`,
    values,
  );
  if (drip) {
    await db.query(
      `INSERT INTO bulk_action_batches (id, job_id, sub_account_id, n, slot_at, size)
       SELECT $1 || '_b' || batch, $1, $2, batch, min(send_after), count(*)::int FROM campaign_recipients
        WHERE campaign_id = $1 AND status = 'pending' GROUP BY batch`,
      [jobId, accountId],
    );
  }
  return rows[0];
}

/** Bulk email: one campaign_recipients row per selected contact (eligible ones pending, with an unsubscribe token). */
export async function insertEmailAudience(db, { jobId, accountId, selection, plan, sched, onlyAssignedUid = null }) {
  const { sql, values } = classifiedSql(accountId, selection, "email", { onlyAssignedUid });
  const job = `$${values.push(jobId)}`;
  const runs = `$${values.push(plan.runs.map((t) => new Date(t).toISOString()))}`;
  const size = sched.mode === "drip" ? `$${values.push(Math.max(1, Number(sched.batch_size) || 1))}::int` : null;
  const slot = slotSql({ runs, size }, { drip: sched.mode === "drip", flat: 1 });
  const { rows } = await db.query(
    `WITH ${sql},
      ins AS (
        INSERT INTO campaign_recipients (id, campaign_id, parent_collection, sub_account_id, contact_id, channel, email, contact_name, status, error, batch, send_after, unsub_token)
        SELECT ${recipientIdSql(job)}, ${job}, 'BulkAction', $1, e.contact_id, 'email', nullif(e.addr, ''), ${contactNameSql},
               CASE WHEN e.why IS NULL THEN 'pending' ELSE 'skipped' END, e.why,
               CASE WHEN e.why IS NULL THEN ${slot.batch} ELSE 0 END, CASE WHEN e.why IS NULL THEN ${slot.at} ELSE now() END,
               CASE WHEN e.why IS NULL THEN replace(gen_random_uuid()::text, '-', '') || substr(md5(e.contact_id || clock_timestamp()::text), 1, 4) END
          FROM e
        RETURNING 1)
     SELECT count(*)::int AS rows FROM ins`,
    values,
  );
  return rows[0];
}

/**
 * A paused job's new schedule ("Edit Schedule"): its waiting recipients get new batches and send times from `plan`, in
 * the order they were going to go (SMS / WhatsApp: the job items' order). Batches already started keep their numbers;
 * the new ones follow them. -> the number of waiting recipients.
 */
export async function replanPending(db, { jobId, accountId, plan, sched, channel }) {
  const drip = sched.mode === "drip";
  const values = [jobId];
  const runs = `$${values.push(plan.runs.map((t) => new Date(t).toISOString()))}`;
  const size = drip ? `$${values.push(Math.max(1, Number(sched.batch_size) || 1))}::int` : null;
  const { rows: b } = await db.query("SELECT coalesce(max(n), 0)::int AS n FROM bulk_action_batches WHERE job_id = $1 AND started_at IS NOT NULL", [jobId]);
  const base = channel === "email" ? 0 : b[0].n;
  const slot = slotSql({ runs, size }, { drip, flat: channel === "email" ? 1 : 0 });
  const order = channel === "email"
    ? "SELECT r.id, row_number() OVER (ORDER BY r.batch, r.send_after, r.id) AS rank FROM campaign_recipients r WHERE r.campaign_id = $1 AND r.status = 'pending'"
    : `SELECT r.id, row_number() OVER (ORDER BY i.seq) AS rank FROM campaign_recipients r
         JOIN job_items i ON i.job_id = r.campaign_id AND i.data ->> 'rid' = r.id
        WHERE r.campaign_id = $1 AND r.status = 'pending' AND i.seq > (SELECT cursor FROM jobs WHERE id = $1)`;
  const { rowCount } = await db.query(
    `WITH e AS (${order})
     UPDATE campaign_recipients r SET batch = ${drip ? `${slot.batch} + ${base}` : slot.batch}, send_after = ${slot.at}, updated_at = now()
       FROM e WHERE r.id = e.id`,
    values,
  );
  if (channel !== "email") {
    await db.query("DELETE FROM bulk_action_batches WHERE job_id = $1 AND started_at IS NULL", [jobId]);
    if (drip) {
      await db.query(
        `INSERT INTO bulk_action_batches (id, job_id, sub_account_id, n, slot_at, size)
         SELECT $1 || '_b' || batch, $1, $2, batch, min(send_after), count(*)::int FROM campaign_recipients
          WHERE campaign_id = $1 AND status = 'pending' GROUP BY batch
         ON CONFLICT (id) DO UPDATE SET slot_at = EXCLUDED.slot_at, size = bulk_action_batches.size + EXCLUDED.size, finished_at = NULL, updated_at = now()`,
        [jobId, accountId],
      );
    }
  }
  return rowCount;
}

/** The first `limit` skipped recipients of a job as problems for the Bulk Actions drawer (outcome "skipped"). */
export async function skippedSample(db, jobId, labels, limit = 200) {
  const { rows } = await db.query(
    "SELECT contact_id, contact_name, error FROM campaign_recipients WHERE campaign_id = $1 AND status = 'skipped' ORDER BY batch, id LIMIT $2",
    [jobId, limit],
  );
  return rows.map((r) => ({ contact_id: r.contact_id, label: r.contact_name || "", reason: labels[r.error] || r.error, outcome: "skipped" }));
}

/** "2 × No phone number, 1 × Same phone number as another contact in the list" */
export const describeSkips = (skippedBy, labels) => Object.entries(skippedBy || {}).map(([k, n]) => `${n} × ${labels[k] || k}`).join(", ");
