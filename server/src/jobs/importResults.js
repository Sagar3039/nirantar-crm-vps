/**
 * What each row of a file import became (migrations/999zzzz_import_row_results.sql): written with the chunk that
 * imported the rows, read by Bulk Actions > Statistics ("Bulk import stats": created / updated / skipped / failed).
 *   recordRows(object, run)  a chunk handler that also records its rows
 *   saveRowResults           rows refused before the import ran (no email or phone, ...)
 *   readRowResults           one page of them, with the counts
 */
const OBJECTS = { contacts_import: "contact", companies_import: "company", opportunities_import: "opportunity" };
export const importObject = (type) => OBJECTS[type] || null;

const cut = (v, n) => (v === null || v === undefined || v === "" ? null : String(v).slice(0, n));
const lineOf = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
const SAVED = new Set(["created", "updated"]);

/** The rows of a chunk from its handler's onSaved calls and its problems. */
export function rowResults(saved, problems) {
  const out = saved.filter((s) => SAVED.has(s.outcome)).map((s) => ({ line: lineOf(s.row?._row), outcome: s.outcome, record_id: s.id }));
  const byLine = new Map(out.filter((r) => r.line).map((r) => [r.line, r]));
  const left = new Map(saved.filter((s) => !SAVED.has(s.outcome) && lineOf(s.row?._row)).map((s) => [lineOf(s.row._row), s.id]));
  for (const p of problems) {
    const line = lineOf(p.row);
    if (p.outcome === "warning") {
      const r = byLine.get(line);
      if (r) r.warning = r.warning ? `${r.warning}; ${p.reason}` : p.reason;
    } else out.push({ line, outcome: p.outcome === "skipped" ? "skipped" : "failed", record_id: (line && left.get(line)) || null, label: p.label, reason: p.reason });
  }
  return out.sort((a, b) => (a.line ?? Infinity) - (b.line ?? Infinity));
}

export async function saveRowResults(tx, job, object, rows) {
  if (!rows.length) return;
  const data = rows.map((r) => ({ line: r.line ?? null, outcome: r.outcome, record_id: r.record_id || null, label: cut(r.label, 120), reason: cut(r.reason, 300), warning: cut(r.warning, 300) }));
  await tx.query(
    `INSERT INTO job_row_results (job_id, sub_account_id, object, line, outcome, record_id, label, reason, warning)
     SELECT $1, $2, $3, r.line, r.outcome, r.record_id, r.label, r.reason, r.warning
       FROM jsonb_to_recordset($4::jsonb) AS r (line integer, outcome text, record_id text, label text, reason text, warning text)`,
    [job.id, job.sub_account_id, object, JSON.stringify(data)],
  );
}

export const recordRows = (object, run) => async (tx, job, items) => {
  const saved = [];
  const r = await run(tx, job, items, { onSaved: (row, id, outcome) => saved.push({ row, id, outcome }) });
  await saveRowResults(tx, job, object, rowResults(saved, r.problems || []));
  return r;
};

/** Takes the rows of one status: success = created or updated, warning = saved with a value left out. */
export const ROW_STATUS = Object.freeze({
  success: "r.outcome IN ('created', 'updated')",
  created: "r.outcome = 'created'",
  updated: "r.outcome = 'updated'",
  skipped: "r.outcome = 'skipped'",
  error: "r.outcome = 'failed'",
  warning: "r.warning IS NOT NULL",
});

const IDENTIFIER = {
  contact: ["LEFT JOIN contacts x ON x.id = r.record_id AND x.sub_account_id = r.sub_account_id", "coalesce(x.email, x.phone, nullif(btrim(concat_ws(' ', x.first_name, x.last_name)), ''), r.label)"],
  company: ["LEFT JOIN companies x ON x.id = r.record_id AND x.sub_account_id = r.sub_account_id", "coalesce(x.name, r.label)"],
  opportunity: ["LEFT JOIN deals x ON x.id = r.record_id AND x.sub_account_id = r.sub_account_id", "coalesce(x.title, r.label)"],
};

/** -> { rows: [{ id, line, object, outcome, record_id, identifier, deleted, reason, warning }], next, counts } */
export async function readRowResults(db, job, { status = "", after = 0, limit = 500 } = {}) {
  const object = importObject(job.type);
  const [join, identifier] = IDENTIFIER[object];
  const { rows } = await db.query(
    `SELECT r.id, r.line, r.object, r.outcome, r.record_id, r.reason, r.warning, ${identifier} AS identifier,
            (r.record_id IS NOT NULL AND (x.id IS NULL${object === "contact" ? " OR x.deleted_at IS NOT NULL" : ""})) AS deleted
       FROM job_row_results r ${join}
      WHERE r.job_id = $1 AND r.sub_account_id = $2 AND r.id > $3 ${status ? `AND ${ROW_STATUS[status]}` : ""}
      ORDER BY r.id LIMIT $4`,
    [job.id, job.sub_account_id, after, limit + 1],
  );
  const { rows: [counts] } = await db.query(
    `SELECT count(*)::int AS total, ${Object.entries(ROW_STATUS).map(([k, sql]) => `count(*) FILTER (WHERE ${sql})::int AS ${k}`).join(", ")}
       FROM job_row_results r WHERE r.job_id = $1 AND r.sub_account_id = $2`,
    [job.id, job.sub_account_id],
  );
  const page = rows.slice(0, limit).map((r) => ({ ...r, id: Number(r.id) }));
  return { rows: page, next: rows.length > limit ? page[page.length - 1].id : null, counts };
}
