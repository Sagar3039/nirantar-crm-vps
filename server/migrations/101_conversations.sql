-- Conversations, SMS / MMS / WhatsApp through Twilio, calls, voicemail and recordings on PostgreSQL (DESIGN.md
-- phase 3). The Firebase version keeps all of this in Firestore `Activity` (+ ConversationState, SmsInboundSeen,
-- ScheduledMessage, TwilioCredentials, CallRecording); the tables below hold the same documents, loaded by the importer
-- from the read-only export and written by the VPS webhooks once a sub-account's Twilio numbers point here.
--
-- Ids stay the Firestore ids. Twilio-driven records keep the Firebase convention for idempotency:
--   msg_<MessageSid>   an inbound text (a second delivery of the same webhook is a no-op)
--   call_<CallSid>     a call (outbound: the browser leg; inbound: the caller's leg)
--
-- Not partitioned by month (DESIGN.md said "messages partitioned by month"): a partitioned table cannot have a
-- unique key without the partition key, and the deterministic ids above ARE the dedupe. 400k-2M rows per sub-account
-- are served by the keyset indexes below; partition (or archive) when the table passes ~50M rows.

-- Inbox message types (src/lib/conversationChannels.js INBOX_MESSAGE_TYPES).
CREATE OR REPLACE FUNCTION crm_inbox_types() RETURNS text[] LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT ARRAY['sms', 'whatsapp', 'email', 'call', 'note', 'live_chat', 'facebook', 'instagram']
$$;

-- The other party's number of a message, as its last 10 digits ("" when unknown): inbound = from, else = to.
CREATE OR REPLACE FUNCTION crm_party_digits(direction text, from_number text, to_number text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT right(crm_digits(CASE WHEN direction = 'inbound' THEN coalesce(nullif(from_number, ''), to_number)
                               ELSE coalesce(nullif(to_number, ''), from_number) END), 10)
$$;

-- Firestore Activity/{id}: messages, calls, notes, tasks and the rest of a contact's timeline.
CREATE TABLE activities (
  id              text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  agency_id       text,
  contact_id      text,                       -- no FK: history may point at contacts that are not loaded / purged
  type            text NOT NULL,              -- sms | whatsapp | email | call | note | live_chat | facebook | instagram | voicemail | task | ...
  direction       text,                       -- inbound | outbound | internal
  status          text,                       -- sent | delivered | failed | completed | ringing | missed | voicemail | ...
  title           text,
  body            text,                       -- Firestore `description`
  from_number     text,
  to_number       text,
  provider_sid    text,                       -- Twilio MessageSid / CallSid (status callbacks match on it)
  sender_id       text,                       -- team member uid for outbound messages
  data            jsonb NOT NULL DEFAULT '{}', -- every other Firestore field (attachments, sent_at, read, ...)
  created_at      timestamptz NOT NULL DEFAULT now(),   -- Firestore created_date
  updated_at      timestamptz NOT NULL DEFAULT now(),
  party_digits    text GENERATED ALWAYS AS (crm_party_digits(direction, from_number, to_number)) STORED,
  -- The conversation it belongs to: its contact, else "n:" + the other party's digits (inboxWindow.messageKey).
  conv_key        text GENERATED ALWAYS AS (coalesce(contact_id, 'n:' || nullif(crm_party_digits(direction, from_number, to_number), ''))) STORED
);
-- The inbox window: newest messages of the sub-account (and newest customer messages).
CREATE INDEX activities_inbox ON activities (sub_account_id, created_at DESC, id DESC) WHERE type = ANY (crm_inbox_types());
CREATE INDEX activities_inbound ON activities (sub_account_id, created_at DESC, id DESC) WHERE direction = 'inbound' AND type = ANY (crm_inbox_types());
-- One conversation (thread): by contact, or by number for messages without a contact.
CREATE INDEX activities_thread ON activities (sub_account_id, conv_key, created_at DESC, id DESC);
CREATE INDEX activities_contact ON activities (sub_account_id, contact_id, created_at DESC, id DESC) WHERE contact_id IS NOT NULL;
CREATE INDEX activities_party ON activities (sub_account_id, party_digits, created_at DESC, id DESC);
-- Status callbacks and the "contact this sub-account texted" fallback of inbound matching.
CREATE INDEX activities_provider_sid ON activities (provider_sid) WHERE provider_sid IS NOT NULL;
CREATE INDEX activities_type ON activities (sub_account_id, type, created_at DESC);

-- One row per conversation, kept by triggers: the inbox list is a keyset scan of this table, not of 400k+ messages.
CREATE TABLE conversations (
  sub_account_id    text NOT NULL,
  conv_key          text NOT NULL,
  contact_id        text,
  party_digits      text,
  last_message_id   text,
  last_message_at   timestamptz,
  last_type         text,
  last_direction    text,
  last_status       text,
  last_preview      text,
  last_inbound_at   timestamptz,               -- newest message the customer sent (not notes)
  last_reply_at     timestamptz,               -- newest message a PERSON on the team sent (not workflow / bulk: data.automated)
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (sub_account_id, conv_key)
);
CREATE INDEX conversations_recent ON conversations (sub_account_id, last_message_at DESC, conv_key DESC);
CREATE INDEX conversations_inbound ON conversations (sub_account_id, last_inbound_at DESC, conv_key DESC) WHERE last_inbound_at IS NOT NULL;
CREATE INDEX conversations_contact ON conversations (sub_account_id, contact_id) WHERE contact_id IS NOT NULL;

CREATE OR REPLACE FUNCTION crm_conversation_recompute(acc text, key text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  last activities%ROWTYPE;
  inbound_at timestamptz;
  outbound_at timestamptz;
BEGIN
  IF key IS NULL THEN RETURN; END IF;
  SELECT * INTO last FROM activities
   WHERE sub_account_id = acc AND conv_key = key AND type = ANY (crm_inbox_types())
   ORDER BY created_at DESC, id DESC LIMIT 1;
  IF NOT FOUND THEN
    DELETE FROM conversations WHERE sub_account_id = acc AND conv_key = key;
    RETURN;
  END IF;
  SELECT max(created_at) INTO inbound_at FROM (SELECT created_at FROM activities
    WHERE sub_account_id = acc AND conv_key = key AND direction = 'inbound' AND type = ANY (crm_inbox_types()) AND type <> 'note'
    ORDER BY created_at DESC, id DESC LIMIT 1) x;
  SELECT max(created_at) INTO outbound_at FROM (SELECT created_at FROM activities
    WHERE sub_account_id = acc AND conv_key = key AND direction = 'outbound' AND type = ANY (crm_inbox_types())
      AND coalesce(data ->> 'automated', '') <> 'true'
    ORDER BY created_at DESC, id DESC LIMIT 1) y;
  INSERT INTO conversations AS c (sub_account_id, conv_key, contact_id, party_digits, last_message_id, last_message_at, last_type,
                                  last_direction, last_status, last_preview, last_inbound_at, last_reply_at, updated_at)
  VALUES (acc, key, last.contact_id, last.party_digits, last.id, last.created_at, last.type, last.direction, last.status,
          left(coalesce(last.body, last.title, ''), 200), inbound_at, outbound_at, now())
  ON CONFLICT (sub_account_id, conv_key) DO UPDATE SET
    contact_id = EXCLUDED.contact_id, party_digits = EXCLUDED.party_digits, last_message_id = EXCLUDED.last_message_id,
    last_message_at = EXCLUDED.last_message_at, last_type = EXCLUDED.last_type, last_direction = EXCLUDED.last_direction,
    last_status = EXCLUDED.last_status, last_preview = EXCLUDED.last_preview, last_inbound_at = EXCLUDED.last_inbound_at,
    last_reply_at = EXCLUDED.last_reply_at, updated_at = now();
END $$;

-- Row trigger for inserts and updates (cheap: an insert only moves the summary forward).
CREATE OR REPLACE FUNCTION crm_conversation_row() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  inbox boolean := NEW.type = ANY (crm_inbox_types());
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.conv_key IS DISTINCT FROM NEW.conv_key OR OLD.created_at IS DISTINCT FROM NEW.created_at OR OLD.type IS DISTINCT FROM NEW.type
       OR OLD.direction IS DISTINCT FROM NEW.direction THEN
      PERFORM crm_conversation_recompute(OLD.sub_account_id, OLD.conv_key);
      IF NEW.conv_key IS DISTINCT FROM OLD.conv_key THEN PERFORM crm_conversation_recompute(NEW.sub_account_id, NEW.conv_key); END IF;
    ELSIF inbox THEN
      UPDATE conversations SET last_status = NEW.status, last_preview = left(coalesce(NEW.body, NEW.title, ''), 200), updated_at = now()
       WHERE sub_account_id = NEW.sub_account_id AND conv_key = NEW.conv_key AND last_message_id = NEW.id
         AND (last_status IS DISTINCT FROM NEW.status OR last_preview IS DISTINCT FROM left(coalesce(NEW.body, NEW.title, ''), 200));
    END IF;
    RETURN NULL;
  END IF;
  IF NOT inbox OR NEW.conv_key IS NULL THEN RETURN NULL; END IF;
  INSERT INTO conversations AS c (sub_account_id, conv_key, contact_id, party_digits, last_message_id, last_message_at, last_type,
                                  last_direction, last_status, last_preview, last_inbound_at, last_reply_at, updated_at)
  VALUES (NEW.sub_account_id, NEW.conv_key, NEW.contact_id, NEW.party_digits, NEW.id, NEW.created_at, NEW.type, NEW.direction,
          NEW.status, left(coalesce(NEW.body, NEW.title, ''), 200),
          CASE WHEN NEW.direction = 'inbound' AND NEW.type <> 'note' THEN NEW.created_at END,
          CASE WHEN NEW.direction = 'outbound' AND coalesce(NEW.data ->> 'automated', '') <> 'true' THEN NEW.created_at END, now())
  ON CONFLICT (sub_account_id, conv_key) DO UPDATE SET
    last_message_id = CASE WHEN (EXCLUDED.last_message_at, EXCLUDED.last_message_id) >= (c.last_message_at, c.last_message_id) THEN EXCLUDED.last_message_id ELSE c.last_message_id END,
    last_type       = CASE WHEN (EXCLUDED.last_message_at, EXCLUDED.last_message_id) >= (c.last_message_at, c.last_message_id) THEN EXCLUDED.last_type ELSE c.last_type END,
    last_direction  = CASE WHEN (EXCLUDED.last_message_at, EXCLUDED.last_message_id) >= (c.last_message_at, c.last_message_id) THEN EXCLUDED.last_direction ELSE c.last_direction END,
    last_status     = CASE WHEN (EXCLUDED.last_message_at, EXCLUDED.last_message_id) >= (c.last_message_at, c.last_message_id) THEN EXCLUDED.last_status ELSE c.last_status END,
    last_preview    = CASE WHEN (EXCLUDED.last_message_at, EXCLUDED.last_message_id) >= (c.last_message_at, c.last_message_id) THEN EXCLUDED.last_preview ELSE c.last_preview END,
    last_message_at = greatest(c.last_message_at, EXCLUDED.last_message_at),
    last_inbound_at = greatest(c.last_inbound_at, EXCLUDED.last_inbound_at),
    last_reply_at = greatest(c.last_reply_at, EXCLUDED.last_reply_at),
    updated_at = now();
  RETURN NULL;
END $$;

-- Statement trigger for deletes: one recompute per conversation however many of its messages a statement removed
-- (the "Delete conversation" job removes them in chunks of hundreds).
CREATE OR REPLACE FUNCTION crm_conversation_deleted() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT DISTINCT sub_account_id, conv_key FROM old_rows WHERE conv_key IS NOT NULL AND type = ANY (crm_inbox_types()) LOOP
    PERFORM crm_conversation_recompute(r.sub_account_id, r.conv_key);
  END LOOP;
  RETURN NULL;
END $$;

CREATE TRIGGER activities_conversation AFTER INSERT OR UPDATE ON activities
  FOR EACH ROW EXECUTE FUNCTION crm_conversation_row();
CREATE TRIGGER activities_conversation_delete AFTER DELETE ON activities
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION crm_conversation_deleted();
-- Outbox: message.created / message.updated / message.purged (workflows "Customer replied", SSE inbox updates, last activity).
CREATE TRIGGER activities_outbox AFTER INSERT OR UPDATE OR DELETE ON activities
  FOR EACH ROW EXECUTE FUNCTION crm_outbox_row('message');

-- Firestore ConversationState/{accountId}_{contactId}: team read receipts, manual unread, personal stars.
CREATE TABLE conversation_states (
  id              text PRIMARY KEY,             -- `${sub_account_id}_${contact_id}` (the Firestore id)
  sub_account_id  text NOT NULL,
  contact_id      text NOT NULL,                -- the conversation key (a contact id, or the raw key of a contact-less thread)
  read_by         jsonb NOT NULL DEFAULT '{}',  -- { uid: ms }: "I have seen everything up to this message time"
  last_read_at    bigint NOT NULL DEFAULT 0,    -- ms; 0 = marked unread / never read
  last_read_by    text,
  manual_unread_at bigint,                      -- ms; someone marked it unread (cleared when read)
  starred_by      text[] NOT NULL DEFAULT '{}',
  data            jsonb NOT NULL DEFAULT '{}',
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (sub_account_id, contact_id)
);
CREATE INDEX conversation_states_recent ON conversation_states (sub_account_id, updated_at DESC);
CREATE INDEX conversation_states_starred ON conversation_states USING gin (starred_by);
CREATE TRIGGER conversation_states_outbox AFTER INSERT OR UPDATE OR DELETE ON conversation_states
  FOR EACH ROW EXECUTE FUNCTION crm_outbox_row('conversation_state');

-- Firestore SmsInboundSeen/{MessageSid}: a text that was saved here once is never saved (or recovered) again, even when
-- someone deleted its Activity since. Kept 120 days (worker housekeeping).
CREATE TABLE sms_inbound_seen (
  message_sid     text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  seen_at         timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL DEFAULT now() + interval '120 days'
);
CREATE INDEX sms_inbound_seen_expiry ON sms_inbound_seen (expires_at);

-- Twilio webhook deliveries already handled (I-Twilio-Idempotency-Token), per endpoint. Kept 2 days.
CREATE TABLE webhook_receipts (
  endpoint    text NOT NULL,
  token       text NOT NULL,
  meta        jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (endpoint, token)
);
CREATE INDEX webhook_receipts_age ON webhook_receipts (created_at);

-- Firestore ScheduledMessage: "Schedule send" in the composer; the worker sends due ones through the live send path.
CREATE TABLE scheduled_messages (
  id               text PRIMARY KEY,
  sub_account_id   text NOT NULL,
  agency_id        text,
  contact_id       text NOT NULL,
  contact_name     text,
  channel          text NOT NULL,               -- sms | whatsapp | email
  to_address       text NOT NULL,
  from_number      text,
  subject          text,
  body             text NOT NULL DEFAULT '',
  attachments      jsonb NOT NULL DEFAULT '[]',
  send_at          timestamptz NOT NULL,
  status           text NOT NULL DEFAULT 'scheduled',   -- scheduled | sending | sent | failed | canceled
  error            text,
  activity_id      text,
  rate_limited     integer NOT NULL DEFAULT 0,
  created_by       text NOT NULL,
  created_by_name  text,
  created_by_email text,
  canceled_by      text,
  updated_by       text,
  data             jsonb NOT NULL DEFAULT '{}',
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  claimed_at       timestamptz,
  sent_at          timestamptz,
  failed_at        timestamptz
);
CREATE INDEX scheduled_messages_due ON scheduled_messages (send_at) WHERE status = 'scheduled';
CREATE INDEX scheduled_messages_contact ON scheduled_messages (sub_account_id, contact_id, send_at);
CREATE INDEX scheduled_messages_stuck ON scheduled_messages (claimed_at) WHERE status = 'sending';
CREATE TRIGGER scheduled_messages_outbox AFTER INSERT OR UPDATE OR DELETE ON scheduled_messages
  FOR EACH ROW EXECUTE FUNCTION crm_outbox_row('scheduled_message');

-- Firestore TwilioCredentials: one row per credentials key, i.e. a sub-account id, "agency_default:<agencyId>" or the
-- legacy platform "agency_default". Secrets (auth token, API key secret) are encrypted at rest with AES-256-GCM
-- (src/lib/secretBox.js, key CREDENTIALS_KEY in /etc/nirantar/api.env); they are never returned by the API.
CREATE TABLE twilio_credentials (
  id                   text PRIMARY KEY,         -- the Firestore document id
  cred_key             text NOT NULL UNIQUE,     -- Firestore `sub_account_id` (sub-account id or agency default key)
  sub_account_id       text GENERATED ALWAYS AS (CASE WHEN cred_key LIKE 'agency\_default%' THEN NULL ELSE cred_key END) STORED,
  agency_id            text,
  account_sid          text,                     -- AC... (not secret; several sub-accounts may share one)
  auth_token_enc       text,                     -- secretBox ciphertext
  api_key_sid          text,                     -- SK...
  api_secret_enc       text,                     -- secretBox ciphertext
  twiml_app_sid        text,                     -- AP... (browser dialer)
  default_number       text,
  whatsapp_number      text,
  default_country_code text,
  assigned_numbers     text[] NOT NULL DEFAULT '{}',
  phone_numbers        jsonb NOT NULL DEFAULT '[]', -- cached list of the Twilio account's numbers (not all are this sub-account's)
  data                 jsonb NOT NULL DEFAULT '{}', -- other non-secret fields
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX twilio_credentials_account_sid ON twilio_credentials (account_sid);

-- Phone System: which sub-account owns which number (from assigned_numbers / default_number / whatsapp_number), so an
-- incoming text or call is routed with one index lookup on (Twilio account, number). A number may be assigned to more
-- than one sub-account of a shared Twilio account (then the sender's contact decides, as in the Firebase version).
CREATE TABLE phone_number_assignments (
  sub_account_id  text NOT NULL,
  digits          text NOT NULL,                 -- all digits of the number (E.164 without "+")
  phone_number    text NOT NULL,                 -- as stored
  account_sid     text,
  is_default      boolean NOT NULL DEFAULT false,
  is_whatsapp     boolean NOT NULL DEFAULT false,
  assigned        boolean NOT NULL DEFAULT true, -- false: only the default / WhatsApp number, not in assigned_numbers
  -- Where Twilio sends this number's webhooks, as last seen / set by the cutover (informational: firebase | vps).
  webhook_target  text NOT NULL DEFAULT 'firebase',
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (sub_account_id, digits)
);
CREATE INDEX phone_number_assignments_route ON phone_number_assignments (account_sid, digits);

-- Firestore CallRecording/{RecordingSid}: call recordings and voicemails (the audio stays at Twilio, proxied).
CREATE TABLE call_recordings (
  recording_sid     text PRIMARY KEY,
  sub_account_id    text NOT NULL,
  call_sid          text,
  kind              text NOT NULL DEFAULT 'call',    -- call | voicemail
  trigger           text,                            -- auto | manual | voicemail
  status            text,                            -- in-progress | paused | processing | completed | failed | absent
  source            text,
  direction         text,
  from_number       text,
  to_number         text,
  contact_id        text,
  contact_name      text,
  agent_uid         text,
  agent_email       text,
  recording_notice  boolean,
  channels          integer,
  duration_seconds  integer,
  twilio_account_sid text,
  legal_hold        boolean NOT NULL DEFAULT false,
  data              jsonb NOT NULL DEFAULT '{}',
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX call_recordings_account ON call_recordings (sub_account_id, created_at DESC);
CREATE INDEX call_recordings_call ON call_recordings (call_sid);

-- Opt-out / opt-in keywords (STOP / START and the sub-account's own words) as they arrived: the audit trail behind
-- contacts.dnd_settings, kept even when the contact or the conversation is deleted.
CREATE TABLE messaging_opt_events (
  id              bigserial PRIMARY KEY,
  sub_account_id  text NOT NULL,
  contact_id      text,
  phone_digits    text,
  channel         text NOT NULL,                 -- sms | whatsapp
  keyword         text NOT NULL,                 -- stop | start
  body            text,
  message_sid     text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX messaging_opt_events_account ON messaging_opt_events (sub_account_id, created_at DESC);
CREATE INDEX messaging_opt_events_phone ON messaging_opt_events (sub_account_id, phone_digits, created_at DESC);
