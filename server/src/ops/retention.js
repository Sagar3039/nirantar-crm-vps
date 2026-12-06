/**
 * Retention: old rows deleted in small batches, so no single statement runs into the runtime role's 60 s
 * statement_timeout, holds locks for long, or writes one huge burst of WAL.
 *
 *   batchDelete(pool, { table, where, params, key, orderBy, batch, maxBatches, pauseMs }) -> rows deleted
 *     One statement per batch (autocommit): DELETE ... WHERE key IN (SELECT key ... WHERE <where> ORDER BY key LIMIT
 *     batch). Oldest ids first: for the outbox that is a primary-key walk that stops after `batch` matches, not a
 *     scan of the whole table.
 *     Stops when a batch deletes fewer than `batch` rows, or after maxBatches (the next hourly run goes on).
 *   pruneOutbox(pool, { days, deadDays })      delivered events after `days` (7), parked ones (last_error) after
 *                                              `deadDays` (30). outbox_deliveries rows go with them (ON DELETE
 *                                              CASCADE), so each batch of 2,000 events removes ~10,000 deliveries.
 *   pruneImportDocVersions(pool, { days })     import_doc_versions: Firestore createTime / updateTime of every
 *                                              document loaded by the one-time migration (migration/importer, for the
 *                                              delta pass before the 2026-11-30 cut-over). Nothing reads it since;
 *                                              rows loaded more than `days` (30) ago go. A missing table is fine.
 *
 *   purgeRecycleBin(pool, { days })            contacts in the Recycle Bin for more than `days` (30), 500 at a time
 *                                              (each delete cascades to the contact's rows; a bulk delete of 79k
 *                                              contacts would otherwise come due as one statement).
 *
 * worker.js runs these hourly through housekeeping() (src/events/handlers.js). Table names are fixed in code, never
 * from input.
 */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function batchDelete(pool, { table, where, params = [], key = "id", orderBy = true, batch = 2000, maxBatches = 100, pauseMs = 50 }) {
  let total = 0;
  for (let i = 0; i < maxBatches; i++) {
    const sql = key === "ctid"
      ? `DELETE FROM ${table} WHERE ctid = ANY(ARRAY(SELECT ctid FROM ${table} WHERE ${where} LIMIT ${Number(batch)}))`
      : `DELETE FROM ${table} WHERE ${key} IN (SELECT ${key} FROM ${table} WHERE ${where}${orderBy ? ` ORDER BY ${key}` : ""} LIMIT ${Number(batch)})`;
    const { rowCount } = await pool.query(sql, params);
    total += rowCount;
    if (rowCount < batch) break;
    if (pauseMs) await sleep(pauseMs);
  }
  return total;
}

export async function pruneOutbox(pool, { days = 7, deadDays = 30, batch = 2000, maxBatches = 100, pauseMs = 50 } = {}) {
  const delivered = await batchDelete(pool, {
    table: "outbox", where: "processed_at < now() - make_interval(days => $1) AND last_error IS NULL", params: [days], batch, maxBatches, pauseMs,
  });
  const parked = await batchDelete(pool, {
    table: "outbox", where: "processed_at < now() - make_interval(days => $1) AND last_error IS NOT NULL", params: [deadDays], batch, maxBatches, pauseMs,
  });
  return { delivered, parked };
}

export async function pruneImportDocVersions(pool, { days = 30, batch = 5000, maxBatches = 40, pauseMs = 50 } = {}) {
  const { rows: [t] } = await pool.query("SELECT to_regclass('import_doc_versions') IS NOT NULL AS ok");
  if (!t.ok) return 0;
  return batchDelete(pool, {
    table: "import_doc_versions", key: "ctid", where: "loaded_at < now() - make_interval(days => $1)", params: [days], batch, maxBatches, pauseMs,
  });
}

export async function purgeRecycleBin(pool, { days = 30, batch = 500, maxBatches = 100, pauseMs = 50 } = {}) {
  // no ORDER BY: the partial index contacts_bin (deleted_at IS NOT NULL) finds the rows; an id walk would read all contacts
  return batchDelete(pool, { table: "contacts", where: "deleted_at < now() - make_interval(days => $1)", params: [days], orderBy: false, batch, maxBatches, pauseMs });
}
