-- Row-level security, phase 1 (master plan 1.7, docs/vps/DB_SAFETY.md "Row-level security"): a second tenant wall
-- under the API's own checks, on the core tables contacts, conversations, activities (messages) and deals
-- (opportunities).
--
-- This migration only CREATES the policies. They do nothing until row-level security is switched on for the tables,
-- which is a separate, owner-run step (node src/db/rls.js enable; default OFF in production) - see the rollout plan.
--
-- Rule (crm_rls_allows), once switched on, for every role that is not the table owner / superuser / BYPASSRLS:
--   app.sub_account_id set (SET LOCAL by the API for a request's sub-account, src/db/tx.js)  -> only that sub-account's rows
--   app.rls_system = 'on' (worker / webhook code that works across sub-accounts on purpose)  -> every row
--   neither: every row while crm.rls_strict is not 'on' (phase 1: code paths not migrated yet keep working);
--            no row once it is (phase 2: ALTER DATABASE ... SET crm.rls_strict = 'on')
-- Writes are checked the same way (WITH CHECK): a request of one sub-account cannot insert / move rows into another.
CREATE OR REPLACE FUNCTION crm_rls_allows(row_sub text) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT CASE
    WHEN coalesce(current_setting('app.sub_account_id', true), '') <> '' THEN row_sub = current_setting('app.sub_account_id', true)
    WHEN current_setting('app.rls_system', true) = 'on' THEN true
    ELSE coalesce(current_setting('crm.rls_strict', true), '') <> 'on'
  END
$$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['contacts', 'conversations', 'activities', 'deals'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS crm_tenant_isolation ON %I', t);
    EXECUTE format('CREATE POLICY crm_tenant_isolation ON %I USING (crm_rls_allows(sub_account_id)) WITH CHECK (crm_rls_allows(sub_account_id))', t);
  END LOOP;
END $$;
