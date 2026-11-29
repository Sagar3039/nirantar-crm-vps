-- Server jobs for sub-accounts on PostgreSQL: CSV imports (contacts, companies), bulk contact actions (delete, tags,
-- set a field), Recycle Bin restores / purges and tag renames. The Firebase version runs these as `bulkJobs` Cloud
-- Functions writing a `BulkAction` record; here a `jobs` row IS that record (same field names where the Bulk Actions
-- tray reads them, see src/repo/jobs.js jobDoc) and the worker (src/jobs/runner.js) works through its `job_items` in
-- chunks. Every chunk commits its writes together with the job's cursor and counters, so a crash or a restart resumes
-- exactly where it stopped, and two workers never run the same job (lease + FOR UPDATE SKIP LOCKED).

CREATE TABLE jobs (
  id                  text PRIMARY KEY,
  sub_account_id      text NOT NULL,
  agency_id           text,
  type                text NOT NULL,                  -- contacts_import | companies_import | contacts_delete | contacts_add_tags | ...
  title               text NOT NULL DEFAULT '',
  -- preparing (rows still being sent) | queued | in_progress | completed | completed_with_errors | failed | cancelled
  status              text NOT NULL DEFAULT 'queued',
  params              jsonb NOT NULL DEFAULT '{}',
  total               integer NOT NULL DEFAULT 0,
  stats               jsonb NOT NULL DEFAULT '{}',
  errors              jsonb NOT NULL DEFAULT '[]',     -- a sample (problems first), error_count has them all
  error_count         integer NOT NULL DEFAULT 0,
  cursor              integer NOT NULL DEFAULT -1,     -- the last job_items.seq that is done
  file_name           text,
  created_by          jsonb,                           -- { uid, name, email }
  created_by_uid      text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  started_at          timestamptz,
  completed_at        timestamptz,
  cancel_requested_at timestamptz,
  run_after           timestamptz NOT NULL DEFAULT now(),
  lease_owner         text,
  lease_until         timestamptz,
  attempts            integer NOT NULL DEFAULT 0,      -- failed chunk attempts in a row (reset by a chunk that works)
  last_error          text
);
CREATE INDEX jobs_account ON jobs (sub_account_id, created_at DESC, id DESC);
CREATE INDEX jobs_runnable ON jobs (run_after, created_at) WHERE status IN ('queued', 'scheduled', 'in_progress');
CREATE INDEX jobs_preparing ON jobs (created_at) WHERE status = 'preparing';

-- What a job works through, in seq order: a contact id (bulk actions) or a file row (imports).
CREATE TABLE job_items (
  job_id text NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
  seq    integer NOT NULL,
  data   jsonb NOT NULL,
  PRIMARY KEY (job_id, seq)
);

-- Live progress: a job change is an outbox event (topic job.updated, entity_type job) so the SSE hub tells the open
-- Bulk Actions tray. Only ids and the changed column names travel (never the rows), and the worker has no handler
-- for it (it is marked delivered at once).
CREATE OR REPLACE FUNCTION crm_job_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  chg text[] := '{}';
BEGIN
  IF current_setting('crm.suppress_outbox', true) = 'on' THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    SELECT coalesce(array_agg(k ORDER BY k), '{}') INTO chg FROM (
      SELECT 'status' AS k WHERE NEW.status IS DISTINCT FROM OLD.status
      UNION ALL SELECT 'stats' WHERE NEW.stats IS DISTINCT FROM OLD.stats
      UNION ALL SELECT 'total' WHERE NEW.total IS DISTINCT FROM OLD.total
      UNION ALL SELECT 'cancel_requested_at' WHERE NEW.cancel_requested_at IS DISTINCT FROM OLD.cancel_requested_at
    ) AS x;
    IF cardinality(chg) = 0 THEN
      RETURN NULL;
    END IF;
  END IF;
  -- The worker's job runner LISTENs on crm_jobs: a job that becomes runnable starts at once (it also polls).
  IF NEW.status = 'queued' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'queued') THEN
    PERFORM pg_notify('crm_jobs', NEW.id);
  END IF;
  INSERT INTO outbox (sub_account_id, topic, entity_type, entity_id, changed, after, actor)
  VALUES (NEW.sub_account_id, CASE WHEN TG_OP = 'INSERT' THEN 'job.created' ELSE 'job.updated' END, 'job', NEW.id, chg,
          jsonb_build_object('type', NEW.type, 'status', NEW.status), crm_actor());
  RETURN NULL;
END $$;

CREATE TRIGGER jobs_outbox AFTER INSERT OR UPDATE ON jobs
  FOR EACH ROW EXECUTE FUNCTION crm_job_outbox();
