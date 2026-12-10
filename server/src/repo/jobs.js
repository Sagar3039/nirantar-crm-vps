/**
 * Server jobs (migrations/004_jobs.sql): creation, rows upload, commit, cancel, reads. The worker side (claiming and
 * running chunks) is src/jobs/runner.js; what each type does per chunk is src/jobs/handlers.js.
 *
 * A job row read through the API (jobDoc) has the shape of the Firebase `BulkAction` record the Bulk Actions tray
 * and tab already show (functions/src/lib/bulkActionRecord.js): schema_version 2, type, title, status, total, stats,
 * errors, created_by, timestamps as ISO strings, runner "server".
 */
import { newId } from "../lib/ids.js";
import { InputError } from "../lib/contactModel.js";

export const ERROR_SAMPLE_MAX = 200;
export const PART_MAX_ROWS = 1000;
export const MAX_JOB_ITEMS = 200000;
export const RUNNING = ["preparing", "queued", "scheduled", "in_progress"];
export const FINAL = ["completed", "completed_with_errors", "failed", "cancelled"];

/**
 * Per-tenant caps on heavy jobs (master plan 1.6, docs/vps/DB_SAFETY.md "Per-tenant fairness"): how many unfinished
 * jobs of a class one sub-account / one agency may have at once. Over the cap a new one is refused with 429
 * ("resource-exhausted") until one finishes. JOB_QUOTA_<CLASS>_ACCOUNT / _AGENCY override (e.g. JOB_QUOTA_IMPORT_ACCOUNT).
 */
export const JOB_QUOTAS = Object.freeze({
  import: { account: 3, agency: 10, label: "imports" },
  export: { account: 3, agency: 10, label: "exports" },
  bulk_send: { account: 5, agency: 20, label: "bulk sends" },
});
const UNFINISHED = ["preparing", "queued", "scheduled", "in_progress", "paused"];

/** "import" | "export" | "bulk_send" | null (not capped). */
export function jobClass(type) {
  const t = String(type || "");
  if (/_import$/.test(t)) return "import";
  if (/_export$/.test(t)) return "export";
  if (/^send_/.test(t)) return "bulk_send";
  return null;
}

export class QuotaError extends InputError {
  constructor(message) {
    super(message);
    this.statusCode = 429;
    this.code = "resource-exhausted";
  }
}

const quotaOf = (cls, env) => {
  const q = JOB_QUOTAS[cls];
  const n = (v, d) => (v !== undefined && v !== "" && Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.floor(Number(v)) : d);
  return { account: n(env[`JOB_QUOTA_${cls.toUpperCase()}_ACCOUNT`], q.account), agency: n(env[`JOB_QUOTA_${cls.toUpperCase()}_AGENCY`], q.agency), label: q.label };
};

/** Throws QuotaError when the sub-account / agency already has its cap of unfinished jobs of this class. */
export async function assertJobQuota(db, { accountId, agencyId = null, type, env = process.env }) {
  const cls = jobClass(type);
  if (!cls) return;
  const q = quotaOf(cls, env);
  const { rows: [c] } = await db.query(
    `SELECT count(*) FILTER (WHERE sub_account_id = $1)::int AS account,
            count(*) FILTER (WHERE $2::text IS NOT NULL AND agency_id = $2)::int AS agency
       FROM jobs WHERE (sub_account_id = $1 OR ($2::text IS NOT NULL AND agency_id = $2)) AND status = ANY ($3::text[]) AND type LIKE $4`,
    [accountId, agencyId, UNFINISHED, CLASS_PATTERN[cls]],
  );
  if (c.account >= q.account) throw new QuotaError(`This sub-account already has ${c.account} ${q.label} running or waiting (at most ${q.account} at once). Wait for one to finish, or cancel one in Bulk Actions.`);
  if (agencyId && c.agency >= q.agency) throw new QuotaError(`This agency already has ${c.agency} ${q.label} running or waiting across its sub-accounts (at most ${q.agency} at once). Wait for one to finish.`);
}

/** LIKE patterns of the classes (same as jobClass). */
const CLASS_PATTERN = { import: "%\\_import", export: "%\\_export", bulk_send: "send\\_%" };

const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);
const PROBLEM_RANK = { failed: 0, warning: 1, skipped: 2 };

/** Problems first, then warnings, then skips (stable), capped. */
export function capErrors(list) {
  return [...list].sort((a, b) => (PROBLEM_RANK[a.outcome] ?? 0) - (PROBLEM_RANK[b.outcome] ?? 0)).slice(0, ERROR_SAMPLE_MAX);
}

export const cleanProblem = (e) => ({
  ...(Number.isFinite(Number(e?.row)) && e?.row !== null && e?.row !== undefined ? { row: Number(e.row) } : {}),
  ...(e?.contact_id ? { contact_id: String(e.contact_id).slice(0, 128) } : {}),
  ...(e?.label ? { label: String(e.label).slice(0, 120) } : {}),
  reason: String(e?.reason || "Unknown error").slice(0, 300),
  outcome: ["failed", "warning", "skipped"].includes(e?.outcome) ? e.outcome : "failed",
});

/** A job row as the app's BulkAction record. */
export function jobDoc(row) {
  if (!row) return null;
  const running = RUNNING.includes(row.status);
  return {
    id: row.id,
    schema_version: 2,
    backend: "postgres",
    runner: "server",
    sub_account_id: row.sub_account_id,
    agency_id: row.agency_id,
    type: row.type,
    module: String(row.type || "").startsWith("opportunities") ? "opportunities" : "contacts",
    title: row.title,
    status: row.status,
    total: row.total,
    stats: row.stats || {},
    errors: row.errors || [],
    error_count: row.error_count,
    params: row.params || {},
    file_name: row.file_name,
    created_by: row.created_by,
    created_by_uid: row.created_by_uid,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    heartbeat_at: iso(row.updated_at),
    started_at: iso(row.started_at),
    completed_at: iso(row.completed_at),
    duration_ms: row.completed_at && row.started_at ? Math.max(0, row.completed_at - row.started_at) : null,
    cancellable: running,
    ...(row.cancel_requested_at ? { cancel_requested_at: iso(row.cancel_requested_at) } : {}),
    ...(row.last_error ? { last_error: row.last_error } : {}),
    ...(String(row.type || "").startsWith("send_") ? messagingFields(row, running || row.status === "paused") : {}),
  };
}

/**
 * Bulk SMS / WhatsApp / email: what the Bulk Actions tab shows for a message job (bulkActionModel.normalizeAction reads
 * these top-level fields): channel, mode and schedule (sub-account time zone), next batch time, batch progress,
 * why it is paused, the consent, the content.
 */
function messagingFields(row, running) {
  const p = row.params || {};
  return {
    channel: p.channel || null,
    mode: p.mode || null,
    schedule: p.schedule_raw || null,
    ...(running && row.run_after ? { next_run_at: iso(row.run_after) } : {}),
    ...(p.batch_progress ? { batch_progress: p.batch_progress } : {}),
    ...(p.paused_reason ? { paused_reason: p.paused_reason } : {}),
    ...(p.consent ? { consent: p.consent } : {}),
    content: p.content || null,
    action_name: p.action_name || row.title,
  };
}

/**
 * New job. items: { ids } (contact ids, in that order) | { sql, values } (an `SELECT id FROM contacts c WHERE ...`
 * whose ids become the items) | null (rows come later with addRows; status "preparing").
 * -> the job row
 */
export async function createJob(db, { accountId, agencyId = null, type, title, params = {}, createdBy, items = null, stats = {}, errors = [], errorCount = 0, totalExtra = 0, fileName = null, runAfter = null }) {
  await assertJobQuota(db, { accountId, agencyId, type });
  const id = `job_${newId()}`;
  const preparing = items === null;
  const { rows } = await db.query(
    `INSERT INTO jobs (id, sub_account_id, agency_id, type, title, status, params, stats, errors, error_count, file_name, created_by, created_by_uid, run_after, total)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, coalesce($14::timestamptz, now()), $15) RETURNING *`,
    [id, accountId, agencyId, type, String(title || type).slice(0, 200), preparing ? "preparing" : "queued", params, { processed: 0, succeeded: 0, failed: 0, skipped: 0, ...stats },
      JSON.stringify(capErrors(errors.map(cleanProblem))), errorCount, fileName, createdBy || null, createdBy?.uid || null, runAfter, totalExtra],
  );
  if (preparing) return rows[0];
  let n = 0;
  if (items.ids) {
    const r = await db.query(
      "INSERT INTO job_items (job_id, seq, data) SELECT $1, (o - 1)::int, to_jsonb(i) FROM unnest($2::text[]) WITH ORDINALITY AS u(i, o)",
      [id, items.ids],
    );
    n = r.rowCount;
  } else if (items.sql) {
    const at = items.values.length + 1;
    const r = await db.query(
      `INSERT INTO job_items (job_id, seq, data) SELECT $${at}, (row_number() OVER (ORDER BY q.id) - 1)::int, to_jsonb(q.id) FROM (${items.sql}) AS q`,
      [...items.values, id],
    );
    n = r.rowCount;
  }
  if (n > MAX_JOB_ITEMS) throw new InputError(`At most ${MAX_JOB_ITEMS.toLocaleString("en-US")} contacts in one bulk action.`);
  const done = await db.query("UPDATE jobs SET total = total + $2, status = CASE WHEN $2 = 0 THEN 'completed' ELSE status END, completed_at = CASE WHEN $2 = 0 THEN now() END WHERE id = $1 RETURNING *", [id, n]);
  return done.rows[0];
}

export async function getJob(db, accountId, id, { forUpdate = false } = {}) {
  const { rows } = await db.query(`SELECT * FROM jobs WHERE sub_account_id = $1 AND id = $2${forUpdate ? " FOR UPDATE" : ""}`, [accountId, id]);
  return rows[0] || null;
}

export async function findJobAccount(db, id) {
  const { rows } = await db.query("SELECT sub_account_id FROM jobs WHERE id = $1", [id]);
  return rows[0]?.sub_account_id || null;
}

/** Newest first. running: only the ones still going. createdBy: only this person's. */
export async function listJobs(db, accountId, { limit = 50, running = false, createdBy = null, types = null, before = null } = {}) {
  const size = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const values = [accountId];
  let where = "sub_account_id = $1";
  if (running) where += ` AND status = ANY ($${values.push(RUNNING)}::text[])`;
  if (createdBy) where += ` AND created_by_uid = $${values.push(createdBy)}`;
  // Import history: only these job types; "before" pages on (older than that job's time).
  if (Array.isArray(types) && types.length) where += ` AND type = ANY ($${values.push(types)}::text[])`;
  if (before) where += ` AND created_at < $${values.push(before)}::timestamptz`;
  const { rows } = await db.query(`SELECT * FROM jobs WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ${size}`, values);
  return rows;
}

/** One part of an import's rows (part i holds rows i*PART_MAX_ROWS ...). Sending a part twice changes nothing. */
export async function addRows(db, job, part, rows) {
  if (job.status !== "preparing") throw new InputError("This import is no longer taking rows.");
  const p = Number(part);
  if (!Number.isInteger(p) || p < 0 || p > MAX_JOB_ITEMS / PART_MAX_ROWS) throw new InputError("part must be a whole number.");
  if (!Array.isArray(rows) || !rows.length) throw new InputError("rows must be a non-empty list.");
  if (rows.length > PART_MAX_ROWS) throw new InputError(`At most ${PART_MAX_ROWS} rows per part.`);
  if (rows.some((r) => !r || typeof r !== "object" || Array.isArray(r))) throw new InputError("Every row must be an object.");
  const r = await db.query(
    `INSERT INTO job_items (job_id, seq, data) SELECT $1, ($2 * ${PART_MAX_ROWS} + o - 1)::int, d FROM jsonb_array_elements($3::jsonb) WITH ORDINALITY AS u(d, o)
     ON CONFLICT (job_id, seq) DO NOTHING`,
    [job.id, p, JSON.stringify(rows)],
  );
  await db.query("UPDATE jobs SET updated_at = now() WHERE id = $1", [job.id]);
  return r.rowCount;
}

/** All parts arrived: the job goes live. `parts` is how many the browser sent (a missing one is an error). */
export async function commitImport(db, job, parts) {
  if (job.status !== "preparing") throw new InputError("This import was already started or stopped.");
  const { rows: c } = await db.query(
    `SELECT count(*)::int AS n, count(DISTINCT seq / ${PART_MAX_ROWS})::int AS parts FROM job_items WHERE job_id = $1`,
    [job.id],
  );
  if (Number(parts) !== c[0].parts) throw new InputError(`Only ${c[0].parts} of ${Number(parts)} parts of the file arrived. Send the file again.`);
  const { rows } = await db.query(
    `UPDATE jobs SET status = CASE WHEN $2 = 0 THEN 'completed' ELSE 'queued' END, total = total + $2, updated_at = now(),
            completed_at = CASE WHEN $2 = 0 THEN now() END WHERE id = $1 RETURNING *`,
    [job.id, c[0].n],
  );
  return rows[0];
}

/**
 * Cancel: a job that has not started (or is still receiving rows) stops at once; a running one stops after the chunk
 * it is on (the runner checks cancel_requested_at before every chunk).
 */
export async function cancelJob(db, job) {
  if (FINAL.includes(job.status)) return job;
  const now = job.status === "preparing" || job.status === "queued" || job.status === "scheduled";
  const { rows } = await db.query(
    `UPDATE jobs SET cancel_requested_at = coalesce(cancel_requested_at, now()), updated_at = now()
            ${now ? ", status = 'cancelled', completed_at = now(), lease_owner = NULL, lease_until = NULL" : ""}
            ${job.type === "hubspot_import" ? ", run_after = now()" /* one waiting for HubSpot's rate limit ends at once */ : ""}
      WHERE id = $1 RETURNING *`,
    [job.id],
  );
  if (now) await db.query("DELETE FROM job_items WHERE job_id = $1", [job.id]);
  return rows[0];
}

/** Imports whose rows never all arrived (tab closed while sending): failed after `minutes`, rows dropped. */
export async function closeStaleUploads(db, { minutes = 30 } = {}) {
  const { rows } = await db.query(
    `UPDATE jobs SET status = 'failed', completed_at = now(), updated_at = now(),
            last_error = 'The file was not completely sent (the tab was closed or went offline). Nothing was imported: import the file again.'
      WHERE status = 'preparing' AND updated_at < now() - make_interval(mins => $1) RETURNING id`,
    [minutes],
  );
  if (rows.length) await db.query("DELETE FROM job_items WHERE job_id = ANY ($1::text[])", [rows.map((r) => r.id)]);
  return rows.length;
}
