-- What each row of a file import became (Bulk Actions > Statistics > "Bulk import stats", "Show imported").
-- Only the record's id is kept for a row that was saved (its email / name is read from the record itself); a row that
-- failed or was skipped keeps its label and the reason, as jobs.errors does, but for every row instead of a sample.
CREATE TABLE IF NOT EXISTS job_row_results (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_id          text NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
  sub_account_id  text NOT NULL,
  line            integer,                               -- the row's line in the file
  object          text NOT NULL,                         -- contact | company | opportunity
  outcome         text NOT NULL CHECK (outcome IN ('created', 'updated', 'skipped', 'failed')),
  record_id       text,
  label           text,
  reason          text,                                  -- why it failed / was skipped
  warning         text                                   -- saved, but a value was left out
);
CREATE INDEX IF NOT EXISTS job_row_results_job ON job_row_results (job_id, id);
CREATE INDEX IF NOT EXISTS job_row_results_record ON job_row_results (record_id) WHERE record_id IS NOT NULL;
