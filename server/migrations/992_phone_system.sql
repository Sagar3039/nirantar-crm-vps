-- Phone System on the VPS (docs/vps/PHONE_SYSTEM.md): webhook health per number, Twilio account health, round-robin
-- position of inbound call routing. No secrets here (credentials stay in twilio_credentials, sealed).

-- Last webhook check of each number a VPS sub-account owns (hourly worker + "Refresh numbers").
-- state: ok | repaired | firebase (still points at the Firebase functions) | elsewhere (another system) |
--        messaging_service (a Messaging Service that does not defer to the number takes its texts) | missing
CREATE TABLE IF NOT EXISTS phone_webhook_health (
  sub_account_id  text NOT NULL,
  digits          text NOT NULL,
  phone_number    text NOT NULL,
  account_sid     text,
  state           text NOT NULL,
  detail          jsonb NOT NULL DEFAULT '{}'::jsonb,   -- sms_host, voice_host, messaging_service {sid, name, inbound_url}
  checked_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (sub_account_id, digits)
);

-- Per Twilio account: whether Twilio accepted the stored keys at the last check.
CREATE TABLE IF NOT EXISTS twilio_account_health (
  account_sid  text PRIMARY KEY,
  error        text,                                    -- null | keys_refused | unreachable
  checked_at   timestamptz NOT NULL DEFAULT now(),
  info         jsonb NOT NULL DEFAULT '{}'::jsonb
);

-- Round robin: the next person to ring first, per sub-account (and IVR option).
CREATE TABLE IF NOT EXISTS call_routing_state (
  sub_account_id  text NOT NULL,
  route_key       text NOT NULL DEFAULT 'main',
  next_index      integer NOT NULL DEFAULT 0,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (sub_account_id, route_key)
);

-- What the API changed at Twilio (numbers bought / released / repointed, apps, keys): who, when, before -> after.
CREATE TABLE IF NOT EXISTS twilio_change_log (
  id              bigserial PRIMARY KEY,
  sub_account_id  text,
  account_sid     text,
  action          text NOT NULL,     -- configure_number | buy_number | release_number | voice_app | api_key | subaccount | repoint | rollback
  target          text,              -- PN... / AP... / SK... / AC... / phone number
  before          jsonb,
  after           jsonb,
  actor           text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS twilio_change_log_account ON twilio_change_log (sub_account_id, created_at DESC);
