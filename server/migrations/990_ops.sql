-- Operations: worker heartbeats (health.sh, GET /v1/admin/status) and the runtime backend switch (which sub-accounts
-- the web app serves from PostgreSQL; GET /v1/public/backend-config, docs/vps/CUTOVER.md). No customer data here.
CREATE TABLE IF NOT EXISTS worker_heartbeats (
  name        text PRIMARY KEY,                 -- "worker" (one row per worker process name)
  host        text,
  pid         integer,
  started_at  timestamptz,
  beat_at     timestamptz NOT NULL DEFAULT now(),
  info        jsonb NOT NULL DEFAULT '{}'::jsonb
);

-- One row ("default"). pg_accounts: sub-account ids whose modules ALL run on PostgreSQL ('*' = every sub-account).
-- platform_billing: platform billing (agency plans, wallet) read from PostgreSQL. Changed by deploy/vps/cutover.sh.
CREATE TABLE IF NOT EXISTS backend_config (
  id                text PRIMARY KEY,
  pg_accounts       text[] NOT NULL DEFAULT '{}',
  frozen_accounts   text[] NOT NULL DEFAULT '{}',  -- write freeze announced (the app shows a banner, writes refused)
  platform_billing  boolean NOT NULL DEFAULT false,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  updated_by        text,
  note              text
);
INSERT INTO backend_config (id) VALUES ('default') ON CONFLICT (id) DO NOTHING;

-- Timings of each cutover step (deploy/vps/cutover.sh), so dry runs and real cutovers can be compared.
CREATE TABLE IF NOT EXISTS cutover_log (
  id              bigserial PRIMARY KEY,
  sub_account_id  text NOT NULL,
  step            text NOT NULL,
  started_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  ok              boolean,
  info            jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS cutover_log_account ON cutover_log (sub_account_id, started_at DESC);

-- Dead outbox rows of the last day (status page / health check) without scanning the whole outbox.
CREATE INDEX IF NOT EXISTS outbox_failed_recent ON outbox (created_at) WHERE last_error IS NOT NULL AND processed_at IS NOT NULL;
