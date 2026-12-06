-- Domains already verified in the platform's own Amazon SES account (src/email/identities.js): a platform admin may
-- claim one for a workspace without the _nirantar TXT record. ownership_waived records that it was claimed that way.
-- sending_alert_at: when the platform admins were told the domain is not on the send-only IAM user's From list yet.
ALTER TABLE email_domains ADD COLUMN IF NOT EXISTS ownership_waived boolean NOT NULL DEFAULT false;
ALTER TABLE email_domains ADD COLUMN IF NOT EXISTS sending_alert_at timestamptz;
