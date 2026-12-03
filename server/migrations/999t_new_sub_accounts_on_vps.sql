-- New sub-accounts are born on the VPS (docs/vps/FIRESTORE_LEFTOVERS.md "New sub-accounts are born on the VPS").
--
-- default_backend        'postgres' (default): POST /v1/callables/createSubAccount creates the sub-account here and, in
--                        the same transaction, adds its id to pg_accounts, so the web app serves it from PostgreSQL
--                        from its first second; no manual cutover. 'firestore' = the old behaviour (the endpoint
--                        refuses with reason "firestore_default" and the app falls back to the Firebase callable):
--                        a rollback switch only.
-- default_backend_since  sub-accounts created on Firebase after this moment are "late" (somebody still used the old
--                        path): the off-VPS safety net adopts them when they have no data yet, else raises an alert.
-- born_accounts          ids created on the VPS (they never had Firestore data): an open page that sees one of them
--                        appear in pg_accounts does not need to reload, and the safety net puts any of them that is
--                        missing from pg_accounts back at once.
ALTER TABLE backend_config ADD COLUMN IF NOT EXISTS default_backend text NOT NULL DEFAULT 'postgres';
ALTER TABLE backend_config ADD COLUMN IF NOT EXISTS default_backend_since timestamptz NOT NULL DEFAULT now();
ALTER TABLE backend_config ADD COLUMN IF NOT EXISTS born_accounts text[] NOT NULL DEFAULT '{}';
DO $$ BEGIN
  ALTER TABLE backend_config ADD CONSTRAINT backend_config_default_backend CHECK (default_backend IN ('postgres', 'firestore'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Sub-accounts the safety net found off the VPS (a row in sub_accounts or a Firestore copy, but not in pg_accounts).
-- Unresolved rows show on the status page / health check ("N sub-account(s) not on the VPS").
CREATE TABLE IF NOT EXISTS sub_account_backend_alerts (
  sub_account_id  text PRIMARY KEY,
  agency_id       text,
  name            text,
  reason          text NOT NULL,            -- 'not_in_pg_accounts' | 'firestore_only_with_data' | 'born_missing'
  detail          jsonb NOT NULL DEFAULT '{}'::jsonb,
  first_seen_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at    timestamptz NOT NULL DEFAULT now(),
  resolved_at     timestamptz,
  resolution      text                      -- 'adopted' | 'readded' | 'on_vps' | 'gone'
);
CREATE INDEX IF NOT EXISTS sub_account_backend_alerts_open ON sub_account_backend_alerts (first_seen_at) WHERE resolved_at IS NULL;
