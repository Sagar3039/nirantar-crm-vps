-- Read-only database safety check (docs/vps/DB_SAFETY.md). SELECT / SHOW only; safe on production:
--   cd /opt/nirantar/deploy && docker compose -p nirantar exec -T postgres psql -U nirantar -d nirantar -f - < postgres/check-db-safety.sql
-- Expected: runtime roles nirantar_api / nirantar_staging_api own 0 tables, are not superuser, cannot bypass RLS, and
-- carry statement_timeout=60s + idle_in_transaction_session_timeout=2min.
SELECT rolname, rolsuper, rolbypassrls, rolconnlimit, rolconfig FROM pg_roles WHERE rolname LIKE 'nirantar%' ORDER BY 1;
SELECT r.rolname, d.datname, s.setconfig FROM pg_db_role_setting s LEFT JOIN pg_roles r ON r.oid = s.setrole LEFT JOIN pg_database d ON d.oid = s.setdatabase ORDER BY 1, 2;
SELECT pg_get_userbyid(c.relowner) AS owner, c.relkind, count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname IN ('public', 'api_shim') GROUP BY 1, 2 ORDER BY 1, 2;
SELECT c.relname, c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS rls_forced FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public' AND c.relname IN ('contacts', 'conversations', 'activities', 'deals') ORDER BY 1;
SELECT name, setting FROM pg_settings WHERE name IN ('statement_timeout', 'idle_in_transaction_session_timeout', 'lock_timeout', 'max_connections');
