-- Public intake (DESIGN.md phases 7, 8, 10 for the parts that write contacts): form / survey / site-form submissions,
-- the public REST API's keys, Meta lead ads, and the fixed-window rate limits they share (Firestore RateLimits).
-- Form definitions, custom field definitions and the lead-ads Page connections are loaded from the read-only
-- Firestore export (server/src/repo/intake.js upsert*Doc) until their editors move to the VPS.

-- CustomField/{id}: only what intake needs (a form's / lead form's "cf:<id>" mapping must name a field of the account).
CREATE TABLE custom_field_defs (
  id              text PRIMARY KEY,
  sub_account_id  text,                          -- NULL = shared by every sub-account (as in Firestore)
  object_type     text,                          -- contact | opportunity | ...
  name            text,
  field_type      text,
  data            jsonb NOT NULL DEFAULT '{}',
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX custom_field_defs_account ON custom_field_defs (sub_account_id);

-- Form/{id} (kind "survey" or several steps = a survey; there is no separate Survey collection).
CREATE TABLE forms (
  id                  text PRIMARY KEY,
  sub_account_id      text NOT NULL,
  agency_id           text,
  name                text,
  kind                text,
  status              text,                      -- "draft" refuses submissions
  archived            boolean NOT NULL DEFAULT false,
  steps               jsonb NOT NULL DEFAULT '[]',
  settings            jsonb NOT NULL DEFAULT '{}',
  submission_count    integer NOT NULL DEFAULT 0,
  last_submission_at  timestamptz,
  data                jsonb NOT NULL DEFAULT '{}',
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX forms_account ON forms (sub_account_id);

-- FormSubmission/{id}
CREATE TABLE form_submissions (
  id                  text PRIMARY KEY,
  sub_account_id      text NOT NULL,
  agency_id           text,
  form_id             text NOT NULL,
  form_name           text,
  form_kind           text NOT NULL DEFAULT 'form',   -- form | survey
  contact_id          text,
  contact_created     boolean NOT NULL DEFAULT false,
  answers             jsonb NOT NULL DEFAULT '{}',
  answers_labelled    jsonb NOT NULL DEFAULT '[]',
  contact_fields      jsonb NOT NULL DEFAULT '{}',
  email               text,
  phone               text,
  tags_applied        text[] NOT NULL DEFAULT '{}',
  utm                 jsonb NOT NULL DEFAULT '{}',
  page                jsonb NOT NULL DEFAULT '{}',
  ip_hash             text,
  user_agent          text,
  notification        text,                          -- pending | sent | failed (staff e-mail; sent by a later handler)
  notification_error  text,
  notification_at     timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX form_submissions_form ON form_submissions (sub_account_id, form_id, created_at DESC);
CREATE INDEX form_submissions_contact ON form_submissions (sub_account_id, contact_id) WHERE contact_id IS NOT NULL;

-- RateLimits/{bucket}_{key}_{minute}: fixed one-minute windows. Refused calls count too (like the Firebase version).
CREATE TABLE rate_limits (
  bucket        text NOT NULL,
  key           text NOT NULL,
  window_start  timestamptz NOT NULL,
  count         integer NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, key, window_start)
);
CREATE INDEX rate_limits_old ON rate_limits (window_start);

-- ApiKey/{id}: `nnt_live_<48 hex>`, shown once; only the sha256 is kept.
CREATE TABLE api_keys (
  id              text PRIMARY KEY,
  agency_id       text NOT NULL,
  sub_account_id  text,                          -- optional: the key only works for this sub-account
  name            text NOT NULL DEFAULT 'Default API Key',
  prefix          text NOT NULL,
  last4           text NOT NULL,
  key_hash        text NOT NULL UNIQUE,
  permissions     text[] NOT NULL DEFAULT '{*}',
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      text,
  revoked_at      timestamptz,
  revoked_by      text,
  last_used_at    timestamptz
);
CREATE INDEX api_keys_agency ON api_keys (agency_id, created_at DESC);

-- Meta lead ads. MetaConnection/{pageId} (lead-ads part: which sub-account a Page belongs to, its Page token),
-- LeadAdsForm/{pageId}_{formId}, LeadAdsLead/{leadgenId} (the dedupe key and the lead log).
CREATE TABLE lead_ads_pages (
  page_id            text PRIMARY KEY,
  sub_account_id     text NOT NULL,
  agency_id          text,
  page_name          text,
  page_token         text,                       -- as in Firestore (not encrypted there either)
  status             text,
  leads_permission   boolean,
  leads_subscribed   boolean,
  leads_error        text,
  leads_last_at      timestamptz,
  data               jsonb NOT NULL DEFAULT '{}',
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX lead_ads_pages_account ON lead_ads_pages (sub_account_id);

CREATE TABLE lead_ads_forms (
  id                text PRIMARY KEY,            -- {pageId}_{formId}
  sub_account_id    text NOT NULL,
  agency_id         text,
  page_id           text NOT NULL,
  page_name         text,
  form_id           text NOT NULL,
  form_name         text,
  form_status       text,
  questions         jsonb NOT NULL DEFAULT '[]',
  mapping           jsonb NOT NULL DEFAULT '{}',
  tags              text[] NOT NULL DEFAULT '{}',
  pipeline_id       text,
  stage_id          text,
  enabled           boolean NOT NULL DEFAULT true,
  configured        boolean NOT NULL DEFAULT false,
  last_lead_at      timestamptz,
  import            jsonb,
  import_next_at    timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX lead_ads_forms_account ON lead_ads_forms (sub_account_id);

CREATE TABLE lead_ads_leads (
  leadgen_id       text PRIMARY KEY,
  sub_account_id   text NOT NULL,
  agency_id        text,
  page_id          text,
  page_name        text,
  form_id          text,
  form_name        text,
  ad_id            text,
  ad_name          text,
  adset_id         text,
  adset_name       text,
  campaign_id      text,
  campaign_name    text,
  platform         text,
  is_organic       boolean,
  is_test          boolean NOT NULL DEFAULT false,
  lead_created_at  timestamptz,
  source           text NOT NULL DEFAULT 'webhook',   -- webhook | import | retry
  run_workflows    boolean NOT NULL DEFAULT true,
  status           text NOT NULL DEFAULT 'received',  -- received | processing | saved | skipped | error
  attempts         integer NOT NULL DEFAULT 0,
  claimed_at       timestamptz,
  next_retry_at    timestamptz,
  error            text,
  error_code       text,
  contact_id       text,
  contact_name     text,
  contact_created  boolean,
  opportunity_id   text,
  answers          jsonb NOT NULL DEFAULT '[]',       -- [{ key, label, value }] for the workflow trigger (first 50)
  received_at      timestamptz NOT NULL DEFAULT now(),
  processed_at     timestamptz,
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX lead_ads_leads_due ON lead_ads_leads (next_retry_at) WHERE next_retry_at IS NOT NULL;
CREATE INDEX lead_ads_leads_account ON lead_ads_leads (sub_account_id, received_at DESC);

-- Outbox: form_submission.created (workflow triggers form_submitted / survey_submitted, staff notifications) and
-- lead_ad.saved (facebook_lead_form_submitted) when a lead becomes "saved".
CREATE TRIGGER form_submissions_outbox AFTER INSERT ON form_submissions
  FOR EACH ROW EXECUTE FUNCTION crm_outbox_row('form_submission');

CREATE OR REPLACE FUNCTION crm_lead_ad_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('crm.suppress_outbox', true) = 'on' THEN
    RETURN NULL;
  END IF;
  IF NEW.status = 'saved' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'saved') THEN
    INSERT INTO outbox (sub_account_id, topic, entity_type, entity_id, changed, after, actor)
    VALUES (NEW.sub_account_id, 'lead_ad.saved', 'lead_ad', NEW.leadgen_id, '{status}', to_jsonb(NEW), crm_actor());
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER lead_ads_leads_outbox AFTER INSERT OR UPDATE ON lead_ads_leads
  FOR EACH ROW EXECUTE FUNCTION crm_lead_ad_outbox();
