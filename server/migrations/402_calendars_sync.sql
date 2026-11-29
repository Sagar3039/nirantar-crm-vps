-- Google / Outlook two-way sync and Cal.com / Calendly imports (port of functions/src/calendarSync.js), behind
-- CALENDAR_SYNC_ENABLED (off by default). No outbox trigger on these tables: they hold sealed provider tokens.

-- CalendarConnections/{uid}_{accountId}_{provider}
CREATE TABLE calendar_connections (
  id                      text PRIMARY KEY,
  sub_account_id          text NOT NULL,
  uid                     text NOT NULL,
  provider                text NOT NULL CHECK (provider IN ('google', 'outlook', 'calcom', 'calendly')),
  email                   text NOT NULL DEFAULT '',
  display_name            text NOT NULL DEFAULT '',
  status                  text NOT NULL DEFAULT 'connected',   -- connected | error | needs_reauth
  last_error              text,
  -- AES-256-GCM with CREDENTIALS_KEY (src/lib/secretBox.js); never returned to the browser.
  refresh_token_enc       text,
  access_token_enc        text,
  access_token_expires_at bigint,                               -- ms since epoch
  api_key_enc             text,
  user_uri                text,
  sync_mode               text NOT NULL DEFAULT 'two_way' CHECK (sync_mode IN ('one_way', 'two_way', 'disabled_triggers')),
  write_calendar_id       text,
  read_calendar_ids       text[] NOT NULL DEFAULT '{}',
  all_day_blocks          boolean NOT NULL DEFAULT true,
  push_enabled            boolean NOT NULL DEFAULT true,
  can_list_calendars      boolean NOT NULL DEFAULT true,
  sync_tokens             jsonb NOT NULL DEFAULT '{}',
  sync_lock_until         timestamptz,
  last_synced_at          timestamptz,
  last_sync_summary       jsonb,
  connected_at            timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  extra                   jsonb NOT NULL DEFAULT '{}',
  UNIQUE (uid, sub_account_id, provider)
);
CREATE INDEX calendar_connections_account ON calendar_connections (sub_account_id, uid);
CREATE INDEX calendar_connections_due ON calendar_connections (status) WHERE status IN ('connected', 'error');

-- OAuthStates (kind "calendar"): single-use, 10 minutes.
CREATE TABLE calendar_oauth_states (
  state           text PRIMARY KEY,
  uid             text NOT NULL,
  sub_account_id  text NOT NULL,
  provider        text NOT NULL,
  code_verifier   text NOT NULL,
  redirect_uri    text NOT NULL,
  return_url      text NOT NULL,
  expires_at      timestamptz NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- Appointment writes to mirror to the owner's Google / Outlook calendar (appointmentCalendarPush). The outbox handler
-- queues them inside its transaction (exactly once); the worker's calendar loop calls the provider outside any
-- transaction and deletes the row.
CREATE TABLE calendar_push_queue (
  id              bigserial PRIMARY KEY,
  event_id        bigint UNIQUE,                 -- outbox id
  sub_account_id  text NOT NULL,
  appointment_id  text NOT NULL,
  before          jsonb,
  after           jsonb,
  attempts        integer NOT NULL DEFAULT 0,
  available_at    timestamptz NOT NULL DEFAULT now(),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX calendar_push_queue_due ON calendar_push_queue (available_at, id);
