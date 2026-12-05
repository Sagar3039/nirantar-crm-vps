-- Production watchdog (server/src/ops/watchdog.js, docs/vps/RELEASE_GATE.md): a daily run of cheap invariant checks on
-- rows created or changed in the last 48 hours, so bad data from a path the tests do not cover (a new import route, a
-- send path) is noticed the next day. One row per run; GET /v1/admin/watchdog and Platform Settings > Overview read the
-- newest. emailed_at: the one summary e-mail of that day went out (at most one per UTC day).
CREATE TABLE IF NOT EXISTS watchdog_runs (
  id            bigserial PRIMARY KEY,
  started_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz,
  window_hours  integer NOT NULL,
  ok            boolean,
  failing       integer NOT NULL DEFAULT 0,
  results       jsonb NOT NULL DEFAULT '[]'::jsonb,
  emailed_at    timestamptz,
  email_error   text
);
CREATE INDEX IF NOT EXISTS watchdog_runs_started ON watchdog_runs (started_at DESC);
