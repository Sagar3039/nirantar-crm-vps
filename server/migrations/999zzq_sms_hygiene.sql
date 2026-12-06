-- SMS list hygiene (docs/vps/EMAIL_DELIVERABILITY.md "SMS list hygiene", src/conversations/smsHygiene.js).
--
-- sms_number_health: what we know about one phone number in one sub-account (last 10 digits, like the opt-out rules):
--   * its line type, from Twilio's answers to our own sends (21614 / 21635 landline: free) or from a
--     Twilio Lookup the sub-account allowed (paid, lookup_at set: counted against the monthly cap);
--   * its run of failed deliveries in a row (30003 unreachable, 30005 unknown, 30006 landline / carrier can't
--     deliver), reset by a delivery; at the sub-account's threshold the contact gets SMS Do Not Disturb (auto_dnd_at).
-- sms_hygiene_settings: per sub-account. Paid lookups are OFF until the sub-account turns them on.
CREATE TABLE IF NOT EXISTS sms_number_health (
  sub_account_id    text NOT NULL,
  phone_digits      text NOT NULL,                 -- last 10 digits
  line_type         text,                          -- mobile | landline | voip | toll_free | invalid | other
  line_type_source  text,                          -- lookup | twilio_error
  line_type_at      timestamptz,
  lookup_at         timestamptz,                   -- a paid Twilio Lookup was made (cost cap)
  fail_streak       integer NOT NULL DEFAULT 0,
  last_error_code   text,
  last_failed_sid   text,
  last_failed_at    timestamptz,
  auto_dnd_at       timestamptz,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (sub_account_id, phone_digits)
);
CREATE INDEX IF NOT EXISTS sms_number_health_lookups ON sms_number_health (sub_account_id, lookup_at) WHERE lookup_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS sms_hygiene_settings (
  sub_account_id      text PRIMARY KEY,
  lookup_enabled      boolean NOT NULL DEFAULT false,
  lookup_monthly_cap  integer NOT NULL DEFAULT 1000,
  auto_dnd_enabled    boolean NOT NULL DEFAULT true,
  auto_dnd_threshold  integer NOT NULL DEFAULT 3,
  updated_by          text,
  updated_at          timestamptz NOT NULL DEFAULT now()
);
