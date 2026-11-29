-- SMS provider per sub-account: Twilio (default) or MSG91 with India DLT templates (functions/src/sms/*).
-- Firestore SmsProviderConfig / DltRegistry / DltTemplate / SmsQueue / SmsMessageLog. Server only: the browser reads
-- them through the smsSettings callable. The MSG91 auth key and the webhook token are sealed with CREDENTIALS_KEY
-- (src/lib/secretBox.js; Firebase kept them in clear) and never returned (the key is shown masked).

CREATE TABLE sms_provider_configs (
  sub_account_id        text PRIMARY KEY,
  agency_id             text,
  provider              text NOT NULL DEFAULT 'twilio',      -- twilio | msg91
  msg91_auth_key_enc    text,
  default_country_code  text NOT NULL DEFAULT '91',
  webhook_token_enc     text,
  webhook_token_hash    text,                                -- sha256 hex of the token (lookup without opening)
  data                  jsonb NOT NULL DEFAULT '{}'::jsonb,  -- msg91_key_saved_at, last_test { ok, at, message }
  updated_by            text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE dlt_registry (
  sub_account_id  text PRIMARY KEY,
  agency_id       text,
  entity_id       text,                          -- DLT principal entity id
  headers         text[] NOT NULL DEFAULT '{}',  -- 6-character sender ids
  updated_by      text,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- DltTemplate/{sub}_{dltTemplateId}
CREATE TABLE dlt_templates (
  id                 text PRIMARY KEY,
  sub_account_id     text NOT NULL,
  agency_id          text,
  template_id        text NOT NULL,             -- the DLT template id
  name               text NOT NULL DEFAULT '',
  content            text NOT NULL DEFAULT '',  -- with {#var#} placeholders
  category           text NOT NULL DEFAULT 'service_implicit',
  headers            text[] NOT NULL DEFAULT '{}',
  msg91_template_id  text,
  msg91_vars         text[] NOT NULL DEFAULT '{}',
  active             boolean NOT NULL DEFAULT true,
  source             text NOT NULL DEFAULT 'manual',  -- manual | csv
  updated_by         text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (sub_account_id, template_id)
);
CREATE INDEX dlt_templates_account ON dlt_templates (sub_account_id, active);

-- Promotional DLT texts held for the 10:00-21:00 IST window (SmsQueue). placeholder_sid "dltq_<id>" is the
-- provider_sid of the waiting message in `activities` until it is sent.
CREATE TABLE sms_queue (
  id                text PRIMARY KEY,
  sub_account_id    text NOT NULL,
  provider          text NOT NULL DEFAULT 'msg91',
  contact_id        text,
  to_number         text NOT NULL,
  body              text NOT NULL,
  template_doc_id   text,
  dlt_template_id   text,
  category          text,
  header            text,
  send_after        timestamptz NOT NULL,
  status            text NOT NULL DEFAULT 'queued',  -- queued | sending | sent | failed | cancelled
  attempts          integer NOT NULL DEFAULT 0,
  placeholder_sid   text NOT NULL,
  lease_until       timestamptz,
  request_id        text,
  sent_at           timestamptz,
  error             text,
  last_error        text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sms_queue_due ON sms_queue (send_after) WHERE status IN ('queued', 'sending');
CREATE INDEX sms_queue_account ON sms_queue (sub_account_id, status);

-- SmsMessageLog/msg91_<requestId>: what MSG91 accepted, and its delivery reports.
CREATE TABLE sms_message_log (
  id                   text PRIMARY KEY,
  sub_account_id       text NOT NULL,
  agency_id            text,
  provider             text NOT NULL DEFAULT 'msg91',
  request_id           text NOT NULL,
  to_number            text,
  template_doc_id      text,
  dlt_template_id      text,
  msg91_template_id    text,
  category             text,
  header               text,
  status               text NOT NULL DEFAULT 'sent',
  status_code          text,
  failure_reason       text,
  reported_at          timestamptz,
  needs_activity_sync  boolean NOT NULL DEFAULT false,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sms_message_log_sync ON sms_message_log (updated_at) WHERE needs_activity_sync;
