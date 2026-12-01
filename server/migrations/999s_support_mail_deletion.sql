-- Support / suggestions e-mails and customer-requested account deletion on the VPS (server/src/support,
-- server/src/billing/accountDeletion.js).
--
-- NotificationEmail (functions/src/lib/notifyEmail.js): one event for one person, waiting to be e-mailed with the
-- Firebase template (bursts become one digest). Written by the support / suggestions notifier, sent by the worker
-- every minute (support/index.js startSupportMailWorker). Same document shape as the Firestore collection;
-- sub_account_id is the workspace the e-mail is about (NULL for platform e-mails), so a purge removes them.
SELECT crm_docstore_create('app_notification_emails', 'notification_email');

-- AccountDeletionRequest/agency_{agencyId} (dataRights/deletion.js): an agency owner asked for the whole agency to be
-- deleted. Purged by the deletion sweep once purge_at (requested_at + AGENCY_DELETION_GRACE_DAYS) has passed and the
-- request is still pending. Never deleted itself: it is the record of the request (status purged / cancelled).
CREATE TABLE IF NOT EXISTS account_deletion_requests (
  id               text PRIMARY KEY,                       -- agency_<agencyId>
  scope            text NOT NULL DEFAULT 'agency',
  agency_id        text NOT NULL,
  status           text NOT NULL DEFAULT 'pending',        -- pending | cancelled | purged
  requested_at     timestamptz NOT NULL,
  requested_by     text,
  purge_at         timestamptz NOT NULL,
  purge_started_at timestamptz,
  purged_at        timestamptz,
  cancelled_at     timestamptz,
  cancelled_by     text,
  data             jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS account_deletion_requests_due ON account_deletion_requests (purge_at) WHERE status = 'pending';
