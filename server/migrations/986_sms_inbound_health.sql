-- Hourly inbound SMS recovery (functions/src/sms/inboundHealth.js parity). One row per Twilio account (AccountSid):
-- when it was checked, a key / reachability problem, and per number its state and the `checked_until` cursor.
-- The VPS never changes a number's webhooks (unlike Firebase's repair): a number pointing elsewhere is reported only.
CREATE TABLE sms_inbound_health (
  account_sid  text PRIMARY KEY,
  checked_at   timestamptz,
  error        text,                              -- null | keys_refused | unreachable
  numbers      jsonb NOT NULL DEFAULT '{}'::jsonb, -- { "+1555..." | "whatsapp:+1...": { state, url_host, checked_until } }
  updated_at   timestamptz NOT NULL DEFAULT now()
);
