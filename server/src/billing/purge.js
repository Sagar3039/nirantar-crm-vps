/**
 * Data purge after the retention period (port of lifecycle.purgeSubAccount / purgeAgency, PostgreSQL side): every
 * table with a `sub_account_id` column loses the sub-account's rows, in batches, with the outbox suppressed (a purge
 * starts no workflows), then the tenancy rows go. Discovered from information_schema, so tables added by other modules
 * are covered without a list to maintain. Accounting records are KEPT (as in Firebase): billing_*, wallet_transactions,
 * usage_events, payment_webhook_events, audit_log, outbox.
 *
 * Runs only when the sweep is called with purge on (BILLING_PURGE=on in the worker's environment). Not done here (Firebase
 * does it): deleting the Firebase Auth logins (the VPS has no Admin credentials, DECISIONS.md #8/#9) and media files
 * under /srv/nirantar/files (the files route is not built yet).
 */
const KEEP = new Set(["billing_accounts", "billing_config", "usage_events", "billing_usage", "wallet_transactions", "billing_invoices", "billing_number_series",
  "billing_events", "billing_notices", "payment_webhook_events", "audit_log", "outbox", "outbox_deliveries", "import_doc_versions", "schema_migrations"]);
const BATCH = 5000;

async function tenantTables(db) {
  const { rows } = await db.query(
    `SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema = 'public' AND c.column_name = 'sub_account_id' AND t.table_type = 'BASE TABLE' ORDER BY c.table_name`,
  );
  return rows.map((r) => r.table_name).filter((t) => !KEEP.has(t) && /^[a-z0-9_]+$/.test(t));
}

async function deleteBatch(pool, table, accountId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('crm.suppress_outbox', 'on', true)");
    const r = await client.query(`DELETE FROM ${table} WHERE ctid IN (SELECT ctid FROM ${table} WHERE sub_account_id = $1 LIMIT ${BATCH})`, [accountId]);
    await client.query("COMMIT");
    return r.rowCount;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Deletes one sub-account's data and its tenancy rows. -> { complete, deleted: { table: n }, blocked: [table] } */
export async function purgeSubAccount(pool, accountId, { log = () => {}, keepSubAccountRow = false } = {}) {
  const tables = await tenantTables(pool);
  const deleted = {};
  let pending = tables;
  // Foreign keys between module tables: a table refused now (23503) is retried after the others are empty.
  for (let pass = 0; pass < 5 && pending.length; pass++) {
    const blocked = [];
    for (const t of pending) {
      try {
        for (;;) {
          const n = await deleteBatch(pool, t, accountId);
          deleted[t] = (deleted[t] || 0) + n;
          if (n < BATCH) break;
        }
      } catch (err) {
        if (err.code === "23503") blocked.push(t);
        else throw err;
      }
    }
    pending = blocked;
  }
  if (pending.length) log(`[purge] ${accountId}: still referenced: ${pending.join(", ")}`);
  if (!pending.length && !keepSubAccountRow) {
    await pool.query("DELETE FROM user_subaccount_access WHERE sub_account_id = $1", [accountId]);
    await pool.query("DELETE FROM tenant_locks WHERE id = $1 OR id = $2", [accountId, `${accountId}__all`]);
    await pool.query("UPDATE users SET assigned_subaccounts = array_remove(assigned_subaccounts, $1) WHERE $1 = ANY(assigned_subaccounts)", [accountId]);
    await pool.query("DELETE FROM sub_accounts WHERE id = $1", [accountId]);
  }
  for (const k of Object.keys(deleted)) if (!deleted[k]) delete deleted[k];
  return { complete: pending.length === 0, deleted, blocked: pending };
}

/**
 * Deletes an agency: all its sub-accounts' data, the sub-accounts, the agency's users (not platform admins) and the
 * agency row. Billing records stay. -> { complete, sub_accounts, users }
 */
export async function purgeAgency(pool, agencyId, { log = () => {} } = {}) {
  const { rows } = await pool.query("SELECT id FROM sub_accounts WHERE agency_id = $1", [agencyId]);
  let complete = true;
  for (const s of rows) {
    const r = await purgeSubAccount(pool, s.id, { log });
    if (!r.complete) complete = false;
  }
  if (!complete) return { complete, sub_accounts: rows.length };
  const users = await pool.query("DELETE FROM users WHERE agency_id = $1 AND role IS DISTINCT FROM 'platform_admin' RETURNING id", [agencyId]);
  await pool.query("DELETE FROM tenant_locks WHERE id = $1", [`agency_${agencyId}`]);
  await pool.query("DELETE FROM agencies WHERE id = $1", [agencyId]);
  return { complete: true, sub_accounts: rows.length, users: users.rowCount, auth_logins_left: users.rows.map((u) => u.id) };
}
