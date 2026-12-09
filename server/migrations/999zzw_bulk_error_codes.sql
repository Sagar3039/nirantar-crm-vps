-- Bulk SMS / WhatsApp "Undelivered by reason" (src/conversations/bulkErrorCodes.js): the recipients that failed to send or
-- were reported undelivered, by job + error code (the job breakdown, the per-code list paged by id, its CSV) and by
-- sub-account + time (the 30-day breakdown). Partial: only the problem rows, a small share of a 170k-recipient job.
CREATE INDEX IF NOT EXISTS campaign_recipients_problem_code ON campaign_recipients (campaign_id, (coalesce(delivery_error_code, '')), id)
  WHERE parent_collection = 'BulkAction' AND (status = 'failed' OR delivery_status = 'undelivered');
CREATE INDEX IF NOT EXISTS campaign_recipients_problem_account ON campaign_recipients (sub_account_id, created_at)
  WHERE parent_collection = 'BulkAction' AND (status = 'failed' OR delivery_status = 'undelivered');
