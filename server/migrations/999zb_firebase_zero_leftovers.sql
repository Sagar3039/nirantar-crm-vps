-- Firebase-zero leftovers (docs/vps/FIREBASE_ZERO.md): browser push (Web Push / VAPID instead of Firebase Cloud
-- Messaging), inbound e-mail (SES receiving, SendGrid Inbound Parse, Gmail / Outlook sync) and Media Storage zips.

-- One browser that switched push on (functions/src/push PushDevice). id = sha256(endpoint), first 40 hex, so the same
-- browser is one row whoever registers it (another person switching push on there takes it over).
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id          text PRIMARY KEY,
  user_id     text NOT NULL,
  endpoint    text NOT NULL,
  p256dh      text NOT NULL,                          -- the browser's P-256 key (base64url)
  auth        text NOT NULL,                          -- the browser's auth secret (base64url)
  label       text NOT NULL DEFAULT 'Browser',
  platform    text NOT NULL DEFAULT 'other',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS push_subscriptions_user ON push_subscriptions (user_id, updated_at DESC);
-- One push implementation (Web Push / VAPID): the FCM registrations of push_devices (999z1, src/admin/push.js on
-- firebase-admin) cannot be sent to without Firebase Cloud Messaging, so the table goes. Those browsers move to Web Push
-- by themselves at the next app start (src/lib/push/pushClient.js syncPushDevice), with the permission they gave.
DROP TABLE IF EXISTS push_devices;

-- A bell entry is pushed once (src/push/index.js worker): pushed_at < created_at = not pushed yet.
ALTER TABLE staff_notifications ADD COLUMN IF NOT EXISTS pushed_at timestamptz;
CREATE INDEX IF NOT EXISTS staff_notifications_created ON staff_notifications (created_at);

-- reply+<token>@<inbound domain> -> whose conversation a reply belongs to (Firestore EmailReplyRoute/<token>). The
-- token is HMAC(INBOUND_EMAIL_WEBHOOK_KEY, account:contact), so routes the Cloud Functions wrote are found again from
-- the sender's address without importing them (src/email/inbound.js findInboundRoutes).
CREATE TABLE IF NOT EXISTS email_reply_routes (
  token          text PRIMARY KEY,
  sub_account_id text NOT NULL,
  contact_id     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- SES receiving: each SES message is processed once (SNS delivers at least once). Rows older than 7 days are pruned.
CREATE TABLE IF NOT EXISTS email_inbound_seen (
  id           text PRIMARY KEY,
  state        text NOT NULL,                          -- processing | done
  outcome      text,
  lease_until  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- Gmail / Outlook sync: one worker at a time per mailbox; sync_cursor (already there) = Gmail historyId / Graph delta link.
ALTER TABLE email_mailboxes ADD COLUMN IF NOT EXISTS sync_lease_until timestamptz;

-- Media Storage "Download as zip": the chosen files, streamed from the file store on download (src/files/mediaZip.js).
CREATE TABLE IF NOT EXISTS media_zips (
  id             text PRIMARY KEY,
  sub_account_id text NOT NULL,
  user_id        text NOT NULL,
  file_name      text NOT NULL,
  entries        jsonb NOT NULL,                       -- [{ name, path, size, mtime }]
  size_bytes     bigint NOT NULL,
  expires_at     timestamptz NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS media_zips_expires ON media_zips (expires_at);

-- Contacts by e-mail across sub-accounts (the mailbox sync and old reply addresses look a sender up this way).
CREATE INDEX IF NOT EXISTS contacts_email_key_any ON contacts (email_key) WHERE deleted_at IS NULL AND email_key IS NOT NULL;
