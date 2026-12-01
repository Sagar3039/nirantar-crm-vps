-- A workspace's own email account on the VPS (Firebase EmailSettings mode "own": its own AWS SES keys or its own
-- SendGrid API key; src/email/ownProviders.js). Keys are sealed with CREDENTIALS_KEY (src/lib/secretBox.js, "v1.")
-- and never leave the server. mode: NULL = not chosen (a sub-account inherits its agency's own account, like
-- credentialsStore.getEmailSettingsDoc), 'platform' = the platform sender, 'own' = provider below.
ALTER TABLE email_sender_settings
  ADD COLUMN IF NOT EXISTS mode                  text,
  ADD COLUMN IF NOT EXISTS provider              text,   -- ses | sendgrid
  ADD COLUMN IF NOT EXISTS sendgrid_key_enc      text,
  ADD COLUMN IF NOT EXISTS ses_key_id_enc        text,
  ADD COLUMN IF NOT EXISTS ses_secret_enc        text,
  ADD COLUMN IF NOT EXISTS ses_region            text,
  ADD COLUMN IF NOT EXISTS ses_configuration_set text,
  ADD COLUMN IF NOT EXISTS ses_identity_domain   text;

ALTER TABLE email_sender_settings DROP CONSTRAINT IF EXISTS email_sender_settings_sealed;
ALTER TABLE email_sender_settings ADD CONSTRAINT email_sender_settings_sealed CHECK (
  (sendgrid_key_enc IS NULL OR sendgrid_key_enc LIKE 'v1.%') AND (ses_key_id_enc IS NULL OR ses_key_id_enc LIKE 'v1.%') AND (ses_secret_enc IS NULL OR ses_secret_enc LIKE 'v1.%'));

-- Whose account carried an email: 'platform' (the platform's SES: its 24-hour quota and pacing) or 'own'.
ALTER TABLE email_messages ADD COLUMN IF NOT EXISTS carrier text;
