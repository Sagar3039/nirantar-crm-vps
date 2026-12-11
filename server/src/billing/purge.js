/**
 * Data purge after the retention period / the undo window (port of lifecycle.purgeSubAccount / purgeAgency,
 * PostgreSQL side): every table with a `sub_account_id` column loses the sub-account's rows, in batches, with the
 * outbox suppressed (a purge starts no workflows), then the tenancy rows go. Discovered from information_schema, so
 * tables added by other modules are covered without a list to maintain (support requests / messages, queued
 * notification e-mails, files rows, records, workflows, conversations, ...). Accounting records are KEPT (as in
 * Firebase): billing_*, wallet_transactions, usage_events, payment_webhook_events, the audit log (audit_log, audit_entries:
 * expired by their own retention), outbox.
 *
 * Uploaded files: with opts.files (the files store config, src/files/store.js) the sub-account's folders on the VPS
 * disk go too, the Firebase storagePrefixes: accounts/<id>/, exports/<id>/, support/<id>/.
 *
 * Who calls it: src/billing/accountDeletion.js (the deletion sweep: grace checked, audited, dry run unless
 * BILLING_PURGE=on). The people removed lose their VPS rows and every session (auth_sessions). Their Firebase Auth
 * logins stay (the VPS has no admin credential; such a login reaches no data any more) and are returned as
 * auth_logins_left; with an optional service-account key they are deleted too.
 */
import { rm } from "node:fs/promises";
import { diskPath } from "../files/store.js";
import { sharedAuthAdmin } from "../auth/firebaseAdmin.js";
import { revokeNow } from "../auth/sessions.js";

const KEEP = new Set(["billing_accounts", "billing_config", "usage_events", "billing_usage", "wallet_transactions", "billing_invoices", "billing_number_series",
  "billing_events", "billing_notices", "payment_webhook_events", "audit_log", "audit_entries", "outbox", "outbox_deliveries", "import_doc_versions", "schema_migrations"]);
const BATCH = 5000;
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const PLATFORM_ADMIN_ROLES = ["platform_admin", "platformAdmin"];
const AGENCY_ROLES = ["agency_owner", "agency_admin"];

/** functions/src/billing/lifecycle.js storagePrefixes: where a sub-account's uploaded files live. */
export const storagePrefixes = (accountId) => (SAFE_ID.test(String(accountId || "")) ? [`accounts/${accountId}/`, `exports/${accountId}/`, `support/${accountId}/`] : []);

/** Removes the sub-account's file folders (lifecycle.purgeUploadedFiles). -> { prefixes, failed } | null (no files store) */
export async function purgeUploadedFiles(files, accountId, { log = () => {} } = {}) {
  if (!files?.dir) return null;
  const prefixes = storagePrefixes(accountId);
  const failed = [];
  for (const prefix of prefixes) {
    try {
      await rm(diskPath(files, prefix.replace(/\/$/, "")), { recursive: true, force: true });
    } catch (err) {
      failed.push(prefix);
      log(`[purge] ${accountId}: files under ${prefix} were not deleted: ${err.message}`);
    }
  }
  return { prefixes: prefixes.length - failed.length, failed: failed.length };
}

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

/**
 * Deletes one sub-account's data and its tenancy rows. -> { complete, deleted: { table: n }, blocked: [table], files? }
 * Safe to repeat: a run that stopped half-way carries on (the sub_accounts row goes last).
 */
export async function purgeSubAccount(pool, accountId, { log = () => {}, keepSubAccountRow = false, files = null } = {}) {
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
  const fileResult = !pending.length && !keepSubAccountRow ? await purgeUploadedFiles(files, accountId, { log }) : null;
  if (!pending.length && !keepSubAccountRow) {
    await pool.query("DELETE FROM user_subaccount_access WHERE sub_account_id = $1", [accountId]);
    await pool.query("DELETE FROM tenant_locks WHERE id = $1 OR id = $2", [accountId, `${accountId}__all`]);
    await pool.query("UPDATE users SET assigned_subaccounts = array_remove(assigned_subaccounts, $1) WHERE $1 = ANY(assigned_subaccounts)", [accountId]);
    await pool.query("DELETE FROM sub_accounts WHERE id = $1", [accountId]);
  }
  for (const k of Object.keys(deleted)) if (!deleted[k]) delete deleted[k];
  return { complete: pending.length === 0, deleted, blocked: pending, ...(fileResult ? { files: fileResult } : {}) };
}

/**
 * Deletes an agency (lifecycle.purgeAgency): all its sub-accounts' data, the sub-accounts, the agency's own settings
 * (rows keyed "agency_default:<agencyId>"), its users, the agency row. Billing records stay. Users, as on Firebase:
 * platform admins are never touched; someone who still holds a role in another agency's sub-account keeps their
 * profile and moves to that agency (agency owner / admin -> staff); everyone else leaves support and the suggestions
 * board (opts.eraseLogin(uid), src/support eraseLoginFromSupport) and their profile goes.
 * -> { complete, sub_accounts, users, users_kept_elsewhere, auth_logins_left }
 */
export async function purgeAgency(pool, agencyId, { log = () => {}, files = null, eraseLogin = null, authAdmin = sharedAuthAdmin() } = {}) {
  const { rows } = await pool.query("SELECT id FROM sub_accounts WHERE agency_id = $1", [agencyId]);
  const gone = new Set(rows.map((r) => r.id));
  let complete = true;
  for (const s of rows) {
    const r = await purgeSubAccount(pool, s.id, { log, files });
    if (!r.complete) complete = false;
  }
  if (!complete) return { complete, sub_accounts: rows.length };
  await purgeSubAccount(pool, `agency_default:${agencyId}`, { log, keepSubAccountRow: true });
  const { rows: people } = await pool.query(
    `SELECT u.id, u.role, u.assigned_subaccounts, coalesce(array_agg(a.sub_account_id) FILTER (WHERE a.sub_account_id IS NOT NULL), '{}') AS access
       FROM users u LEFT JOIN user_subaccount_access a ON a.user_id = u.id WHERE u.agency_id = $1 GROUP BY u.id`,
    [agencyId],
  );
  let removed = 0;
  let kept = 0;
  const loginsLeft = [];
  for (const u of people) {
    if (PLATFORM_ADMIN_ROLES.includes(u.role)) continue;
    const elsewhere = [...new Set([...(u.assigned_subaccounts || []), ...(u.access || [])])].filter((id) => !gone.has(id));
    if (elsewhere.length) {
      const home = (await pool.query("SELECT agency_id FROM sub_accounts WHERE id = ANY($1::text[]) AND agency_id IS NOT NULL ORDER BY array_position($1::text[], id) LIMIT 1", [elsewhere])).rows[0]?.agency_id || null;
      await pool.query(
        "UPDATE users SET agency_id = $2, role = CASE WHEN role = ANY($3::text[]) THEN 'staff' ELSE role END, assigned_subaccounts = $4, updated_at = now() WHERE id = $1",
        [u.id, home, AGENCY_ROLES, elsewhere],
      );
      kept++;
      continue;
    }
    if (eraseLogin) await eraseLogin(u.id);
    await pool.query("DELETE FROM users WHERE id = $1", [u.id]);
    let loginGone = String(u.id).startsWith("pending_"); // a placeholder never had a login
    if (!loginGone) await revokeNow(pool, u.id).catch(() => null); // open sessions end now (no admin credential needed)
    if (!loginGone && authAdmin?.enabled) {
      try {
        await authAdmin.revokeTokens(u.id);
        await authAdmin.deleteUser(u.id);
        loginGone = true;
      } catch (err) {
        log(`[purge] login ${u.id} not deleted: ${err?.message || err}`);
      }
    }
    if (!loginGone) loginsLeft.push(u.id);
    removed++;
  }
  await pool.query("DELETE FROM tenant_locks WHERE id = $1", [`agency_${agencyId}`]);
  // Its billing record stays (accounting), retired: the daily sweep neither bills it again nor writes to its old owner.
  await pool.query(
    `UPDATE billing_accounts SET status = 'incomplete', version = version + 1, updated_at = now(),
            doc = doc || jsonb_build_object('status', 'incomplete', 'next_retry_at', NULL, 'past_due_since', NULL, 'purged_at', now()::text) WHERE id = $1`,
    [`agency_${agencyId}`],
  );
  await pool.query("DELETE FROM agencies WHERE id = $1", [agencyId]);
  return { complete: true, sub_accounts: rows.length, users: removed, users_kept_elsewhere: kept, auth_logins_left: loginsLeft };
}
