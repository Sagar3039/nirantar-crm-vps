-- Bulk SMS / WhatsApp on the VPS (functions/src/bulkMessaging.js parity). The job is a `jobs` row (type send_sms /
-- send_whatsapp, run by src/jobs/runner.js), its recipients `campaign_recipients` rows (parent_collection BulkAction,
-- channel sms / whatsapp), drip batches `bulk_action_batches` (BulkActionBatch). Delivery / reply counters are kept on
-- the recipient row once each, and added to jobs.stats and the batch.

ALTER TABLE campaign_recipients
  ADD COLUMN phone                text,
  ADD COLUMN delivery_status      text,          -- delivered | undelivered (first final report wins)
  ADD COLUMN delivery_error_code  text,
  ADD COLUMN replied              boolean NOT NULL DEFAULT false,
  ADD COLUMN replied_at           timestamptz;

-- recordBulkReply: the newest bulk text sent to this contact on this channel (7-day window)
CREATE INDEX campaign_recipients_bulk_reply ON campaign_recipients (sub_account_id, contact_id, channel, sent_at DESC)
  WHERE parent_collection = 'BulkAction' AND status = 'sent' AND NOT replied;

CREATE TABLE bulk_action_batches (
  id              text PRIMARY KEY,               -- <job id>_b<n>
  job_id          text NOT NULL,
  sub_account_id  text NOT NULL,
  n               integer NOT NULL,
  slot_at         timestamptz,
  started_at      timestamptz,
  finished_at     timestamptz,
  size            integer NOT NULL DEFAULT 0,
  sent            integer NOT NULL DEFAULT 0,
  failed          integer NOT NULL DEFAULT 0,
  skipped         integer NOT NULL DEFAULT 0,
  delivered       integer NOT NULL DEFAULT 0,
  undelivered     integer NOT NULL DEFAULT 0,
  replied         integer NOT NULL DEFAULT 0,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bulk_action_batches_job ON bulk_action_batches (job_id, n);
