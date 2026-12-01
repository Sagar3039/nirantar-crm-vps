-- SMS opt-out (STOP) as Twilio / the carrier enforces it (src/conversations/optOut.js): where each opt event came from
-- and which sender it arrived on. The latest 'sms' row per phone number of a sub-account is its opt-out state.
--   source: carrier_keyword (STOP / START / ... handled by Twilio) | custom_keyword (the sub-account's own words)
--           | twilio_opt_out_type (Advanced Opt-Out OptOutType) | twilio_21610 (a send refused: recipient unsubscribed)
--           | keyword (rows written before this migration, and WhatsApp)
ALTER TABLE messaging_opt_events ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'keyword';
ALTER TABLE messaging_opt_events ADD COLUMN IF NOT EXISTS sender text;
CREATE INDEX IF NOT EXISTS messaging_opt_events_tail ON messaging_opt_events (sub_account_id, right(phone_digits, 10), created_at DESC) WHERE channel = 'sms';
