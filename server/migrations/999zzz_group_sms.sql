-- Group text messages (Conversations > Group Messages): one thread with 2 to 9 contacts over Twilio Conversations
-- (group MMS, United States / Canada numbers only). server/src/conversations/groupSms.js.
-- Kept apart from `activities`, so nothing of a group lands in the contacts' 1:1 threads. OFF until a sub-account
-- admin turns it on (group_sms_settings). Like Team Chat, messages are numbered per thread (seq) and the live stream
-- gets the thread id only.
CREATE TABLE IF NOT EXISTS group_sms_settings (
  sub_account_id  text PRIMARY KEY,
  enabled         boolean NOT NULL DEFAULT false,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      text
);

CREATE TABLE IF NOT EXISTS group_sms_threads (
  id               text PRIMARY KEY,
  sub_account_id   text NOT NULL,
  account_sid      text NOT NULL,                        -- the Twilio account the group lives on
  conversation_sid text NOT NULL UNIQUE,                 -- Twilio CH...
  name             text NOT NULL DEFAULT '',
  from_number      text NOT NULL,                        -- our number in the group, E.164
  member_key       text NOT NULL,                        -- our number + the people's numbers, sorted
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
  last_seq         bigint NOT NULL DEFAULT 0,
  last_message_at  timestamptz,
  created_by       text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS group_sms_threads_list ON group_sms_threads (sub_account_id, (coalesce(last_message_at, created_at)) DESC);
-- Twilio allows one group per set of numbers; so do we.
CREATE UNIQUE INDEX IF NOT EXISTS group_sms_threads_members ON group_sms_threads (sub_account_id, member_key) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS group_sms_participants (
  id              text PRIMARY KEY,
  thread_id       text NOT NULL REFERENCES group_sms_threads (id) ON DELETE CASCADE,
  sub_account_id  text NOT NULL,
  contact_id      text,
  name            text NOT NULL DEFAULT '',
  phone           text NOT NULL,                         -- E.164
  participant_sid text NOT NULL,                         -- Twilio MB...
  removed_at      timestamptz
);
CREATE INDEX IF NOT EXISTS group_sms_participants_thread ON group_sms_participants (thread_id);

CREATE TABLE IF NOT EXISTS group_sms_messages (
  thread_id       text NOT NULL REFERENCES group_sms_threads (id) ON DELETE CASCADE,
  seq             bigint NOT NULL,
  id              text NOT NULL UNIQUE,
  sub_account_id  text NOT NULL,
  direction       text NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  provider_sid    text NOT NULL UNIQUE,                  -- Twilio IM... (or MM... when it came in on the number's own webhook)
  sender_id       text,                                  -- outbound: the person who sent it
  participant_id  text,                                  -- inbound: group_sms_participants.id
  sender_name     text NOT NULL DEFAULT '',
  body            text NOT NULL DEFAULT '',
  attachments     jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (thread_id, seq)
);

-- one row per person an outbound message went to
CREATE TABLE IF NOT EXISTS group_sms_deliveries (
  message_id      text NOT NULL REFERENCES group_sms_messages (id) ON DELETE CASCADE,
  participant_id  text NOT NULL,
  sub_account_id  text NOT NULL,
  status          text NOT NULL DEFAULT 'sent',
  error_code      text,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, participant_id)
);

CREATE TABLE IF NOT EXISTS group_sms_reads (
  thread_id       text NOT NULL REFERENCES group_sms_threads (id) ON DELETE CASCADE,
  user_id         text NOT NULL,
  sub_account_id  text NOT NULL,
  last_read_seq   bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (thread_id, user_id)
);
