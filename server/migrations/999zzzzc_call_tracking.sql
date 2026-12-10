-- Call tracking (src/phone/callTracking.js): a name and a source for a phone number of the sub-account, and number pools
-- (a website visitor is shown one number of the pool; a call to it is matched to that visit).
CREATE TABLE IF NOT EXISTS phone_number_labels (
  sub_account_id  text NOT NULL,
  digits          text NOT NULL,                    -- the number's last 10 digits
  phone_number    text NOT NULL,
  name            text NOT NULL DEFAULT '',
  source          text NOT NULL DEFAULT '',          -- where calls to it come from ("Google Ads"); '' = the contact's own source
  campaign        text NOT NULL DEFAULT '',
  pool_id         text,
  updated_by      text,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (sub_account_id, digits)
);
CREATE INDEX IF NOT EXISTS phone_number_labels_pool ON phone_number_labels (pool_id) WHERE pool_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS call_number_pools (
  id              text PRIMARY KEY,                  -- in the website snippet
  sub_account_id  text NOT NULL,
  name            text NOT NULL,
  swap_number     text NOT NULL,                     -- the number written on the website, replaced by the visitor's one
  domains         text[] NOT NULL DEFAULT '{}',      -- sites that may ask for a number
  active          boolean NOT NULL DEFAULT true,
  created_by      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS call_number_pools_account ON call_number_pools (sub_account_id);

-- Which visit a pool number belongs to now. One row per number: the newest visit that was given it.
CREATE TABLE IF NOT EXISTS call_pool_leases (
  pool_id         text NOT NULL REFERENCES call_number_pools (id) ON DELETE CASCADE,
  digits          text NOT NULL,
  sub_account_id  text NOT NULL,
  session         text NOT NULL,
  visit           jsonb NOT NULL DEFAULT '{}'::jsonb, -- source, medium, campaign, keyword, landing_page, referrer
  leased_at       timestamptz NOT NULL DEFAULT now(),
  seen_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (pool_id, digits)
);
CREATE INDEX IF NOT EXISTS call_pool_leases_session ON call_pool_leases (pool_id, session);
