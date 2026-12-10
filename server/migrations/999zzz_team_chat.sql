-- Team chat (Conversations > Team Chat): the people of one sub-account message each other inside the CRM.
-- Direct messages (kind 'dm', one per pair of people) and named channels (kind 'channel'). Only the people in
-- team_chat_members may read or post: checked by server/src/conversations/teamChat.js on every request, on top of the
-- sub-account access check (a person removed from the sub-account is stopped by that one, their member row stays).
-- Messages are numbered per chat (seq, given out under a lock on the chat row), so "read up to" and paging are plain
-- number comparisons. Nothing here is copied to the outbox: the live stream gets the chat id only, never a text.
CREATE TABLE IF NOT EXISTS team_chats (
  id              text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('dm', 'channel')),
  name            text NOT NULL DEFAULT '',
  dm_key          text,                                  -- the two uids, sorted (JSON list); one DM per pair
  last_seq        bigint NOT NULL DEFAULT 0,
  last_message_at timestamptz,
  created_by      text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'dm') = (dm_key IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS team_chats_dm ON team_chats (sub_account_id, dm_key) WHERE dm_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS team_chat_members (
  chat_id         text NOT NULL REFERENCES team_chats (id) ON DELETE CASCADE,
  user_id         text NOT NULL,
  sub_account_id  text NOT NULL,
  last_read_seq   bigint NOT NULL DEFAULT 0,
  added_by        text,
  joined_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (chat_id, user_id)
);
CREATE INDEX IF NOT EXISTS team_chat_members_user ON team_chat_members (sub_account_id, user_id);

CREATE TABLE IF NOT EXISTS team_chat_messages (
  chat_id         text NOT NULL REFERENCES team_chats (id) ON DELETE CASCADE,
  seq             bigint NOT NULL,
  id              text NOT NULL UNIQUE,
  sub_account_id  text NOT NULL,
  sender_id       text NOT NULL,
  sender_name     text NOT NULL DEFAULT '',
  body            text NOT NULL DEFAULT '',
  mentions        text[] NOT NULL DEFAULT '{}',
  attachments     jsonb NOT NULL DEFAULT '[]'::jsonb,    -- [{ path, name, content_type, size }] (accounts/<a>/teamchat/<chat>/...)
  created_at      timestamptz NOT NULL DEFAULT now(),
  edited_at       timestamptz,
  deleted_at      timestamptz,                           -- body / mentions / attachments are emptied too
  PRIMARY KEY (chat_id, seq)
);
