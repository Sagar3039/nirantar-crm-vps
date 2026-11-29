-- Per-sub-account email sender identities (EmailSettings + EmailDomain of the Firebase version, platform SES mode):
-- the From address / name / Reply-To a workspace wants, and the domains it claimed and verified in the platform's
-- Amazon SES account (Easy DKIM CNAMEs + a TXT ownership token). A From on a domain that is verified AND owned by the
-- workspace is used as is; anything else goes out from the platform sender with the wanted address as Reply-To.

CREATE TABLE email_sender_settings (
  sub_account_id  text PRIMARY KEY,               -- a sub-account id or agency_default:<agencyId>
  agency_id       text,
  from_email      text,
  sender_name     text,
  reply_to        text,
  domain          text,
  updated_by      text,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE email_domains (
  domain          text PRIMARY KEY,               -- lower case
  owner_key       text NOT NULL,                  -- sub-account id or agency_default:<agencyId>
  sub_account_id  text,
  agency_id       text,
  token           text NOT NULL,                  -- _nirantar.<domain> TXT "nirantar-verify=<token>"
  verified        boolean NOT NULL DEFAULT false,
  ses_verified    boolean NOT NULL DEFAULT false,
  ownership_ok    boolean NOT NULL DEFAULT false,
  dkim_status     text,                           -- SES DkimAttributes.Status (PENDING | SUCCESS | FAILED | TEMPORARY_FAILURE | NOT_STARTED)
  dkim_tokens     text[] NOT NULL DEFAULT '{}',
  claimed_by      text,
  claimed_at      timestamptz NOT NULL DEFAULT now(),
  checked_at      timestamptz,
  verified_at     timestamptz,
  last_error      text,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX email_domains_owner ON email_domains (owner_key);
-- the worker re-checks unverified domains (status polling)
CREATE INDEX email_domains_pending ON email_domains (checked_at) WHERE NOT verified;
