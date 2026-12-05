/**
 * Read-only database safety facts of the connection (GET /v1/admin/status "dbSafety", docs/vps/DB_SAFETY.md):
 * who the API is connected as, the timeouts in force for it, whether that role could escape row-level security
 * (superuser / BYPASSRLS) and how many tables it owns (the runtime role must own none: owning a table lets a role
 * ALTER / DROP it and switch its row-level security off).
 */
export async function dbSafety(db) {
  const { rows: [r] } = await db.query(`
    SELECT current_user AS role,
           current_setting('statement_timeout') AS statement_timeout,
           current_setting('idle_in_transaction_session_timeout') AS idle_in_transaction_session_timeout,
           (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser,
           (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS bypass_rls,
           (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND pg_get_userbyid(c.relowner) = current_user) AS owned_tables`);
  return {
    role: r.role,
    statementTimeout: r.statement_timeout,
    idleInTransactionTimeout: r.idle_in_transaction_session_timeout,
    superuser: Boolean(r.superuser),
    bypassRls: Boolean(r.bypass_rls),
    ownedTables: r.owned_tables,
  };
}
