-- Power dialer (src/conversations/powerDialer.js): one person's list of contacts to call one after another from the
-- browser phone. A session belongs to the person who made it (owner_id). Phone numbers are never copied here: they are
-- read from the contact just before each call. Sub-account deletion finds both tables by sub_account_id
-- (src/billing/purge.js); a contact deleted for good takes its rows along.
CREATE TABLE IF NOT EXISTS power_dialer_sessions (
  id              text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  owner_id        text NOT NULL,
  owner_name      text NOT NULL DEFAULT '',
  name            text NOT NULL DEFAULT '',
  status          text NOT NULL DEFAULT 'paused' CHECK (status IN ('active', 'paused', 'finished')),
  script          text NOT NULL DEFAULT '',
  settings        jsonb NOT NULL DEFAULT '{}'::jsonb,    -- { auto_next, countdown, hours_from, hours_to, recent_hours }
  excluded        jsonb NOT NULL DEFAULT '{}'::jsonb,    -- { reason: n } contacts left out when it was made
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz
);
CREATE INDEX IF NOT EXISTS power_dialer_sessions_list ON power_dialer_sessions (sub_account_id, owner_id, created_at DESC);

CREATE TABLE IF NOT EXISTS power_dialer_items (
  id              text PRIMARY KEY,
  session_id      text NOT NULL REFERENCES power_dialer_sessions (id) ON DELETE CASCADE,
  sub_account_id  text NOT NULL,
  owner_id        text NOT NULL,
  contact_id      text NOT NULL REFERENCES contacts (id) ON DELETE CASCADE,
  seq             integer NOT NULL,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'calling', 'done', 'skipped')),
  tab             text,                                  -- the browser tab that holds it while 'calling'
  attempts        integer NOT NULL DEFAULT 0,            -- calls placed; the next call must name this number
  dialed_at       timestamptz,                           -- the last call placed
  disposition     text,
  note            text NOT NULL DEFAULT '',
  skip_reason     text,
  call_sid        text,
  callback_at     timestamptz,
  done_at         timestamptz,
  UNIQUE (session_id, seq),
  UNIQUE (session_id, contact_id)
);
CREATE INDEX IF NOT EXISTS power_dialer_items_contact ON power_dialer_items (contact_id);
-- One contact at a time per person in a sub-account, whatever tab or session (the database says no to a second one).
CREATE UNIQUE INDEX IF NOT EXISTS power_dialer_items_one_call ON power_dialer_items (sub_account_id, owner_id) WHERE status = 'calling';
