-- Email on the VPS: templates, campaigns, the recipient rows that campaigns / bulk email / workflow emails share
-- (Firestore CampaignRecipient), the send log, the suppression list, SES event receipts and (disabled by default)
-- connected Gmail / Outlook mailboxes. Code: src/email/*. The Firebase version: functions/src/marketing.js,
-- bulkMessaging.js, tracking.js, growth/emailEvents.js, growth/sesEvents.js, mailbox.js.

-- Email Templates (Firestore EmailTemplate; plain text, or block-builder HTML with body_format = 'html').
CREATE TABLE email_templates (
  id             text PRIMARY KEY,
  sub_account_id text NOT NULL,
  agency_id      text,
  name           text NOT NULL DEFAULT '',
  subject        text NOT NULL DEFAULT '',
  body           text NOT NULL DEFAULT '',
  body_format    text NOT NULL DEFAULT 'plain',          -- plain | html
  from_name      text,
  from_email     text,
  extra          jsonb NOT NULL DEFAULT '{}',            -- blocks / design / snapshot_id / created_via ...
  created_by     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX email_templates_account ON email_templates (sub_account_id, updated_at DESC);

-- Campaigns (Firestore Campaign: email and SMS campaigns; the social planner's posts share the collection there and
-- are loaded too, type 'social', but only email campaigns are sent by this server).
CREATE TABLE campaigns (
  id                 text PRIMARY KEY,
  sub_account_id     text NOT NULL,
  agency_id          text,
  type               text NOT NULL DEFAULT 'email',      -- email | sms | social ...
  name               text NOT NULL DEFAULT '',
  -- draft | scheduled | sending | paused | completed | failed (| active: legacy "sent")
  status             text NOT NULL DEFAULT 'draft',
  subject            text,
  preview_text       text,
  from_name          text,
  from_email         text,
  content            text,
  target             jsonb NOT NULL DEFAULT '{}',        -- { mode: all | tagged | ids, tag, contactIds }
  ab_test            jsonb,
  ab_status          text,
  scheduled_at       timestamptz,
  owner_uid          text,
  sender             jsonb,                              -- who pressed Send (Firestore CampaignDispatch), server only
  total_recipients   integer NOT NULL DEFAULT 0,
  sent_count         integer NOT NULL DEFAULT 0,
  failed_count       integer NOT NULL DEFAULT 0,
  skipped_count      integer NOT NULL DEFAULT 0,
  delivered_count    integer NOT NULL DEFAULT 0,
  open_count         integer NOT NULL DEFAULT 0,
  click_count        integer NOT NULL DEFAULT 0,
  bounce_count       integer NOT NULL DEFAULT 0,
  hard_bounce_count  integer NOT NULL DEFAULT 0,
  spam_count         integer NOT NULL DEFAULT 0,
  unsubscribe_count  integer NOT NULL DEFAULT 0,
  sending_started_at timestamptz,
  audience_at        timestamptz,
  last_dispatched_at timestamptz,
  paused_reason      text,
  last_error         text,
  extra              jsonb NOT NULL DEFAULT '{}',        -- content_blocks, design, editor, channels, caption, ...
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX campaigns_account ON campaigns (sub_account_id, created_at DESC);
CREATE INDEX campaigns_due ON campaigns (scheduled_at) WHERE status = 'scheduled';

-- One row per (campaign | bulk action | workflow email, contact): Firestore CampaignRecipient, same field names.
-- parent_collection says whose row it is: Campaign (campaign_id = campaigns.id), BulkAction (campaign_id = jobs.id),
-- Automation (a workflow email; campaign_id = the automation id). The row is claimed (pending -> sending) in its
-- own committed statement before the email goes out, so a crash never sends it twice (a row left in "sending" is
-- settled as failed / interrupted, or as sent when SES reports about it).
CREATE TABLE campaign_recipients (
  id                  text PRIMARY KEY,
  campaign_id         text NOT NULL,
  parent_collection   text NOT NULL DEFAULT 'Campaign',
  sub_account_id      text NOT NULL,
  contact_id          text,
  channel             text NOT NULL DEFAULT 'email',
  email               text,
  contact_name        text,
  -- pending | held_for_winner | sending | sent | failed | skipped | cancelled
  status              text NOT NULL DEFAULT 'pending',
  variant             text,
  batch               integer NOT NULL DEFAULT 0,
  send_after          timestamptz NOT NULL DEFAULT now(),
  attempts            integer NOT NULL DEFAULT 0,
  claimed_at          timestamptz,
  claimed_by          text,
  unsub_token         text UNIQUE,
  links               jsonb,
  subject             text,
  provider            text,
  provider_message_id text,
  email_account       text,
  automation_id       text,
  error               text,
  interrupted         boolean NOT NULL DEFAULT false,
  rejected            boolean NOT NULL DEFAULT false,
  accepted_at         timestamptz,
  sent_at             timestamptz,
  delivered           boolean NOT NULL DEFAULT false,
  delivered_at        timestamptz,
  delayed_at          timestamptz,
  opened              boolean NOT NULL DEFAULT false,
  open_count          integer NOT NULL DEFAULT 0,
  opened_at           timestamptz,
  last_opened_at      timestamptz,
  clicked             boolean NOT NULL DEFAULT false,
  click_count         integer NOT NULL DEFAULT 0,
  clicked_at          timestamptz,
  last_clicked_at     timestamptz,
  bounced             boolean NOT NULL DEFAULT false,
  hard_bounced        boolean NOT NULL DEFAULT false,
  bounced_at          timestamptz,
  bounce_type         text,
  bounce_sub_type     text,
  bounce_reason       text,
  spam_reported       boolean NOT NULL DEFAULT false,
  spam_reported_at    timestamptz,
  unsubscribed        boolean NOT NULL DEFAULT false,
  unsubscribed_at     timestamptz,
  extra               jsonb NOT NULL DEFAULT '{}',
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX campaign_recipients_parent ON campaign_recipients (campaign_id, status);
CREATE INDEX campaign_recipients_due ON campaign_recipients (send_after, id) WHERE status = 'pending';
CREATE INDEX campaign_recipients_sending ON campaign_recipients (claimed_at) WHERE status = 'sending';
CREATE INDEX campaign_recipients_message ON campaign_recipients (provider_message_id) WHERE provider_message_id IS NOT NULL;
CREATE INDEX campaign_recipients_contact ON campaign_recipients (sub_account_id, contact_id);

-- Workflow triggers "email opened / clicked / bounced" (engine.detectCampaignRecipientEvents): only those three flags
-- produce an outbox event, not every counter change or the bulk insert of a campaign's audience.
CREATE TRIGGER campaign_recipients_outbox AFTER UPDATE ON campaign_recipients
  FOR EACH ROW WHEN (OLD.opened IS DISTINCT FROM NEW.opened OR OLD.clicked IS DISTINCT FROM NEW.clicked OR OLD.bounced IS DISTINCT FROM NEW.bounced)
  EXECUTE FUNCTION crm_outbox_row('campaign_recipient');

-- Every email this server handed to the provider (campaigns, bulk, workflows, notifications, tests): the 24-hour
-- quota, SES events of email without a recipient row, and idempotent sends (idempotency_key).
CREATE TABLE email_messages (
  id                  text PRIMARY KEY,
  sub_account_id      text,
  category            text NOT NULL DEFAULT 'other',     -- campaign | bulk | workflow | notification | test | conversation | other
  idempotency_key     text UNIQUE,
  recipient_id        text,
  to_email            text NOT NULL,
  from_email          text,
  subject             text,
  status              text NOT NULL DEFAULT 'sending',   -- sending | sent | failed | delivered | bounced | complained | rejected
  provider            text,
  provider_message_id text,
  error               text,
  tags                jsonb NOT NULL DEFAULT '{}',
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX email_messages_recent ON email_messages (created_at);
CREATE INDEX email_messages_provider ON email_messages (provider_message_id) WHERE provider_message_id IS NOT NULL;
CREATE INDEX email_messages_account ON email_messages (sub_account_id, created_at DESC);

-- Addresses a sub-account must not email again: hard bounces, spam complaints, unsubscribes, manual entries. The
-- Firebase version kept this on the contact only (dnd_settings.email, email_bounced); here an address stays
-- suppressed even when its contact is deleted and created again. email_key = lower(trim(email)).
CREATE TABLE email_suppressions (
  sub_account_id text NOT NULL,
  email_key      text NOT NULL,
  reason         text NOT NULL,                          -- hard_bounce | complaint | unsubscribe | manual
  source         text,                                   -- ses | link | one_click | import | user
  detail         text,
  contact_id     text,
  created_by     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (sub_account_id, email_key)
);

-- SES / SNS event receipts (Firestore SendgridEvent): one row per event id, so a redelivered event counts once.
CREATE TABLE email_events (
  id             text PRIMARY KEY,
  provider       text NOT NULL DEFAULT 'ses',
  kind           text NOT NULL,
  message_id     text,
  recipient_id   text,
  sub_account_id text,
  outcome        text,
  data           jsonb NOT NULL DEFAULT '{}',
  received_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX email_events_received ON email_events (received_at);

-- Connected Gmail / Outlook mailboxes (src/email/mailbox.js; off unless MAILBOX_SYNC_ENABLED=true). Tokens are
-- AES-256-GCM encrypted with CREDENTIALS_KEY; the sync cursor is the provider's history id / delta link.
CREATE TABLE email_mailboxes (
  id             text PRIMARY KEY,
  user_id        text NOT NULL,
  sub_account_id text,
  provider       text NOT NULL,                          -- google | microsoft
  email          text NOT NULL,
  status         text NOT NULL DEFAULT 'connected',      -- connected | error | disconnected
  is_default     boolean NOT NULL DEFAULT false,
  token_enc      text,
  scopes         text[] NOT NULL DEFAULT '{}',
  sync_cursor    text,
  last_synced_at timestamptz,
  last_error     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, provider, email)
);
CREATE TABLE email_oauth_states (
  state      text PRIMARY KEY,
  user_id    text NOT NULL,
  provider   text NOT NULL,
  return_url text,
  verifier   text,
  expires_at timestamptz NOT NULL
);
