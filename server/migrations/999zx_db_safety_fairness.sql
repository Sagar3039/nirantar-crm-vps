-- Per-tenant fairness of the job runner (src/jobs/runner.js, docs/vps/DB_SAFETY.md "Per-tenant fairness"):
-- when a job last got a time slice. The runner takes the next job from the sub-account served least recently.
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS last_slice_at timestamptz;
CREATE INDEX IF NOT EXISTS jobs_account_slice ON jobs (sub_account_id, last_slice_at DESC);
-- Email dispatcher round robin (src/email/dispatcher.js claim): due rows of one sub-account in send order.
CREATE INDEX IF NOT EXISTS campaign_recipients_due_account ON campaign_recipients (sub_account_id, send_after, id) WHERE status = 'pending';
