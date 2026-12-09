-- Conversations inbox parity with GoHighLevel (docs/vps/CONVERSATIONS.md "SLA, views and filters"):
--   * SLA: the conversations summary keeps, for each way of counting a reply, when the customer started waiting
--     (sla_since_*). Which column applies depends on the sub-account's SLA settings (inbox_sla_settings):
--       sla_since_h    only a person's reply counts            (workflow / bulk / AI replies do not)
--       sla_since_hw   a person's or a workflow / bulk reply
--       sla_since_ha   a person's or an AI agent's reply
--       sla_since_hwa  any reply
--     The clock starts at the first customer message after the last counted reply and stops at the next counted
--     reply. A person can dismiss it (sla_dismissed_at) without replying.
--   * Filters / sorts: last_outbound_kind (manual | workflow | bulk | ai, "Last Outbound Message Type"),
--     last_manual_at ("Latest / Oldest - Manual Messages": newest message written by a person, either side).
--   * Saved inbox views (inbox_views), trigger link folders (trigger_link_folders, trigger_links.folder_id).
--   * Indexes: "Follower" / "Followed by me" (contacts.extra -> 'followers'), the thread's payments by contact.
-- Everything is kept by the existing activities triggers (crm_conversation_row / crm_conversation_recompute), so the
-- inbox list stays a keyset read of `conversations`, whatever the sub-account's size.

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS last_auto_reply_at timestamptz,   -- newest workflow / bulk outbound (data.automated, not AI)
  ADD COLUMN IF NOT EXISTS last_ai_reply_at   timestamptz,   -- newest AI agent outbound sent on its own
  ADD COLUMN IF NOT EXISTS last_outbound_at   timestamptz,
  ADD COLUMN IF NOT EXISTS last_outbound_kind text,          -- manual | workflow | bulk | ai
  ADD COLUMN IF NOT EXISTS sla_since_h        timestamptz,
  ADD COLUMN IF NOT EXISTS sla_since_hw       timestamptz,
  ADD COLUMN IF NOT EXISTS sla_since_ha       timestamptz,
  ADD COLUMN IF NOT EXISTS sla_since_hwa      timestamptz,
  ADD COLUMN IF NOT EXISTS sla_dismissed_at   timestamptz,   -- a person dismissed the running SLA (wait that started before)
  ADD COLUMN IF NOT EXISTS sla_dismissed_by   text;

-- What kind of reply an activity is (NULL: not an outbound message). A person who sends an AI draft is "manual".
CREATE OR REPLACE FUNCTION crm_outbound_kind(direction text, type text, data jsonb) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE
    WHEN direction IS DISTINCT FROM 'outbound' OR type = 'note' THEN NULL
    WHEN coalesce(data ->> 'automated', '') <> 'true' THEN 'manual'
    WHEN coalesce(data ->> 'ai_generated', '') = 'true' THEN 'ai'
    WHEN coalesce(data ->> 'bulk_action_id', '') <> '' THEN 'bulk'
    ELSE 'workflow'
  END
$$;

-- One step of an SLA clock: `cur` the running "waiting since", `counted` the newest reply that counts (before this
-- message), `at` this message's time. A customer message after the counted reply starts the clock (or keeps the earlier
-- start); a counted reply at or after the start stops it.
CREATE OR REPLACE FUNCTION crm_sla_step(cur timestamptz, counted timestamptz, at timestamptz, is_in boolean, counts boolean)
  RETURNS timestamptz LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE
    WHEN is_in AND at > coalesce(counted, '-infinity'::timestamptz) THEN least(coalesce(cur, at), at)
    WHEN counts AND cur IS NOT NULL AND at >= cur THEN NULL
    ELSE cur
  END
$$;

CREATE OR REPLACE FUNCTION crm_conversation_recompute(acc text, key text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  last activities%ROWTYPE;
  inbound_at timestamptz;
  outbound_at timestamptz;
  k record;
  s record;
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
  -- reply times by kind, and the newest outbound
  SELECT max(created_at) FILTER (WHERE kind IN ('workflow', 'bulk')) AS rw,
         max(created_at) FILTER (WHERE kind = 'ai') AS ra,
         max(created_at) AS lo,
         (array_agg(kind ORDER BY created_at DESC, id DESC))[1] AS lk
    INTO k
    FROM (SELECT created_at, id, crm_outbound_kind(direction, type, data) AS kind FROM activities
           WHERE sub_account_id = acc AND conv_key = key AND direction = 'outbound' AND type = ANY (crm_inbox_types())) o
   WHERE kind IS NOT NULL;
  -- each SLA clock: the first customer message after the newest reply that counts for it
  SELECT min(created_at) FILTER (WHERE created_at > coalesce(outbound_at, '-infinity'::timestamptz)) AS h,
         min(created_at) FILTER (WHERE created_at > coalesce(greatest(outbound_at, k.rw), '-infinity'::timestamptz)) AS hw,
         min(created_at) FILTER (WHERE created_at > coalesce(greatest(outbound_at, k.ra), '-infinity'::timestamptz)) AS ha,
         min(created_at) FILTER (WHERE created_at > coalesce(greatest(outbound_at, k.rw, k.ra), '-infinity'::timestamptz)) AS hwa
    INTO s
    FROM activities
   WHERE sub_account_id = acc AND conv_key = key AND direction = 'inbound' AND type = ANY (crm_inbox_types()) AND type <> 'note';
  INSERT INTO conversations AS c (sub_account_id, conv_key, contact_id, party_digits, last_message_id, last_message_at, last_type,
                                  last_direction, last_status, last_preview, last_inbound_at, last_reply_at,
                                  last_auto_reply_at, last_ai_reply_at, last_outbound_at, last_outbound_kind,
                                  sla_since_h, sla_since_hw, sla_since_ha, sla_since_hwa, updated_at)
  VALUES (acc, key, last.contact_id, last.party_digits, last.id, last.created_at, last.type, last.direction, last.status,
          left(coalesce(last.body, last.title, ''), 200), inbound_at, outbound_at,
          k.rw, k.ra, k.lo, k.lk, s.h, s.hw, s.ha, s.hwa, now())
  ON CONFLICT (sub_account_id, conv_key) DO UPDATE SET
    contact_id = EXCLUDED.contact_id, party_digits = EXCLUDED.party_digits, last_message_id = EXCLUDED.last_message_id,
    last_message_at = EXCLUDED.last_message_at, last_type = EXCLUDED.last_type, last_direction = EXCLUDED.last_direction,
    last_status = EXCLUDED.last_status, last_preview = EXCLUDED.last_preview, last_inbound_at = EXCLUDED.last_inbound_at,
    last_reply_at = EXCLUDED.last_reply_at, last_auto_reply_at = EXCLUDED.last_auto_reply_at,
    last_ai_reply_at = EXCLUDED.last_ai_reply_at, last_outbound_at = EXCLUDED.last_outbound_at,
    last_outbound_kind = EXCLUDED.last_outbound_kind, sla_since_h = EXCLUDED.sla_since_h, sla_since_hw = EXCLUDED.sla_since_hw,
    sla_since_ha = EXCLUDED.sla_since_ha, sla_since_hwa = EXCLUDED.sla_since_hwa, updated_at = now();
END $$;

-- Row trigger for inserts and updates (cheap: an insert only moves the summary forward).
CREATE OR REPLACE FUNCTION crm_conversation_row() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  inbox boolean := NEW.type = ANY (crm_inbox_types());
  is_in boolean := NEW.direction = 'inbound' AND NEW.type <> 'note';
  kind text := crm_outbound_kind(NEW.direction, NEW.type, NEW.data);
  w boolean := kind IN ('workflow', 'bulk');
  a boolean := kind = 'ai';
  h boolean := kind = 'manual';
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
                                  last_direction, last_status, last_preview, last_inbound_at, last_reply_at,
                                  last_auto_reply_at, last_ai_reply_at, last_outbound_at, last_outbound_kind,
                                  sla_since_h, sla_since_hw, sla_since_ha, sla_since_hwa, updated_at)
  VALUES (NEW.sub_account_id, NEW.conv_key, NEW.contact_id, NEW.party_digits, NEW.id, NEW.created_at, NEW.type, NEW.direction,
          NEW.status, left(coalesce(NEW.body, NEW.title, ''), 200),
          CASE WHEN is_in THEN NEW.created_at END,
          CASE WHEN h THEN NEW.created_at END,
          CASE WHEN w THEN NEW.created_at END,
          CASE WHEN a THEN NEW.created_at END,
          CASE WHEN kind IS NOT NULL THEN NEW.created_at END, kind,
          CASE WHEN is_in THEN NEW.created_at END, CASE WHEN is_in THEN NEW.created_at END,
          CASE WHEN is_in THEN NEW.created_at END, CASE WHEN is_in THEN NEW.created_at END, now())
  ON CONFLICT (sub_account_id, conv_key) DO UPDATE SET
    last_message_id = CASE WHEN (EXCLUDED.last_message_at, EXCLUDED.last_message_id) >= (c.last_message_at, c.last_message_id) THEN EXCLUDED.last_message_id ELSE c.last_message_id END,
    last_type       = CASE WHEN (EXCLUDED.last_message_at, EXCLUDED.last_message_id) >= (c.last_message_at, c.last_message_id) THEN EXCLUDED.last_type ELSE c.last_type END,
    last_direction  = CASE WHEN (EXCLUDED.last_message_at, EXCLUDED.last_message_id) >= (c.last_message_at, c.last_message_id) THEN EXCLUDED.last_direction ELSE c.last_direction END,
    last_status     = CASE WHEN (EXCLUDED.last_message_at, EXCLUDED.last_message_id) >= (c.last_message_at, c.last_message_id) THEN EXCLUDED.last_status ELSE c.last_status END,
    last_preview    = CASE WHEN (EXCLUDED.last_message_at, EXCLUDED.last_message_id) >= (c.last_message_at, c.last_message_id) THEN EXCLUDED.last_preview ELSE c.last_preview END,
    last_message_at = greatest(c.last_message_at, EXCLUDED.last_message_at),
    last_inbound_at = greatest(c.last_inbound_at, EXCLUDED.last_inbound_at),
    last_reply_at = greatest(c.last_reply_at, EXCLUDED.last_reply_at),
    last_auto_reply_at = greatest(c.last_auto_reply_at, EXCLUDED.last_auto_reply_at),
    last_ai_reply_at = greatest(c.last_ai_reply_at, EXCLUDED.last_ai_reply_at),
    last_outbound_kind = CASE WHEN kind IS NOT NULL AND NEW.created_at >= coalesce(c.last_outbound_at, '-infinity'::timestamptz) THEN kind ELSE c.last_outbound_kind END,
    last_outbound_at = greatest(c.last_outbound_at, EXCLUDED.last_outbound_at),
    -- c.* are the values before this message: the replies that count are the ones seen so far
    sla_since_h   = crm_sla_step(c.sla_since_h,   c.last_reply_at, NEW.created_at, is_in, h),
    sla_since_hw  = crm_sla_step(c.sla_since_hw,  greatest(c.last_reply_at, c.last_auto_reply_at), NEW.created_at, is_in, h OR w),
    sla_since_ha  = crm_sla_step(c.sla_since_ha,  greatest(c.last_reply_at, c.last_ai_reply_at), NEW.created_at, is_in, h OR a),
    sla_since_hwa = crm_sla_step(c.sla_since_hwa, greatest(c.last_reply_at, c.last_auto_reply_at, c.last_ai_reply_at), NEW.created_at, is_in, kind IS NOT NULL),
    updated_at = now();
  RETURN NULL;
END $$;

-- Backfill, one pass per side (set-based, no per-conversation loop).
UPDATE conversations c
   SET last_auto_reply_at = x.rw, last_ai_reply_at = x.ra, last_outbound_at = x.lo, last_outbound_kind = x.lk,
       sla_since_h = x.h, sla_since_hw = x.hw, sla_since_ha = x.ha, sla_since_hwa = x.hwa
  FROM (
    WITH k AS (
      SELECT sub_account_id, conv_key,
             max(created_at) FILTER (WHERE kind = 'manual') AS rh,
             max(created_at) FILTER (WHERE kind IN ('workflow', 'bulk')) AS rw,
             max(created_at) FILTER (WHERE kind = 'ai') AS ra,
             max(created_at) AS lo,
             (array_agg(kind ORDER BY created_at DESC, id DESC))[1] AS lk
        FROM (SELECT sub_account_id, conv_key, created_at, id, crm_outbound_kind(direction, type, data) AS kind
                FROM activities WHERE conv_key IS NOT NULL AND direction = 'outbound' AND type = ANY (crm_inbox_types())) o
       WHERE kind IS NOT NULL
       GROUP BY 1, 2
    ), s AS (
      SELECT a.sub_account_id, a.conv_key,
             min(a.created_at) FILTER (WHERE a.created_at > coalesce(k.rh, '-infinity'::timestamptz)) AS h,
             min(a.created_at) FILTER (WHERE a.created_at > coalesce(greatest(k.rh, k.rw), '-infinity'::timestamptz)) AS hw,
             min(a.created_at) FILTER (WHERE a.created_at > coalesce(greatest(k.rh, k.ra), '-infinity'::timestamptz)) AS ha,
             min(a.created_at) FILTER (WHERE a.created_at > coalesce(greatest(k.rh, k.rw, k.ra), '-infinity'::timestamptz)) AS hwa
        FROM activities a
        LEFT JOIN k ON k.sub_account_id = a.sub_account_id AND k.conv_key = a.conv_key
       WHERE a.conv_key IS NOT NULL AND a.direction = 'inbound' AND a.type = ANY (crm_inbox_types()) AND a.type <> 'note'
       GROUP BY 1, 2
    )
    SELECT coalesce(k.sub_account_id, s.sub_account_id) AS sub_account_id, coalesce(k.conv_key, s.conv_key) AS conv_key,
           k.rw, k.ra, k.lo, k.lk, s.h, s.hw, s.ha, s.hwa
      FROM k FULL JOIN s ON s.sub_account_id = k.sub_account_id AND s.conv_key = k.conv_key
  ) x
 WHERE c.sub_account_id = x.sub_account_id AND c.conv_key = x.conv_key;

-- "Latest / Oldest - Manual Messages": the newest message a person wrote (the customer, or the team by hand).
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS last_manual_at timestamptz
  GENERATED ALWAYS AS (coalesce(greatest(last_inbound_at, last_reply_at), to_timestamp(0))) STORED;
CREATE INDEX IF NOT EXISTS conversations_manual ON conversations (sub_account_id, last_manual_at DESC, conv_key DESC);
CREATE INDEX IF NOT EXISTS conversations_outbound_kind ON conversations (sub_account_id, last_outbound_kind, last_message_at DESC, conv_key DESC) WHERE last_outbound_kind IS NOT NULL;
-- Only conversations that wait on the team have a clock: small partial indexes for the SLA filter, sorts and counts.
CREATE INDEX IF NOT EXISTS conversations_sla_h ON conversations (sub_account_id, sla_since_h) WHERE sla_since_h IS NOT NULL;
CREATE INDEX IF NOT EXISTS conversations_sla_hw ON conversations (sub_account_id, sla_since_hw) WHERE sla_since_hw IS NOT NULL;
CREATE INDEX IF NOT EXISTS conversations_sla_ha ON conversations (sub_account_id, sla_since_ha) WHERE sla_since_ha IS NOT NULL;
CREATE INDEX IF NOT EXISTS conversations_sla_hwa ON conversations (sub_account_id, sla_since_hwa) WHERE sla_since_hwa IS NOT NULL;

-- "Follower" filter / "Followed by me": contacts.extra.followers is a JSON array of uids.
CREATE INDEX IF NOT EXISTS contacts_followers ON contacts USING gin ((extra -> 'followers'));
-- The thread's Activities: payments of one contact.
CREATE INDEX IF NOT EXISTS pay_transactions_contact ON pay_transactions (sub_account_id, contact_id, created_at DESC) WHERE contact_id IS NOT NULL;

-- Settings > SLA (one row per sub-account; settings jsonb is checked by server/src/conversations/sla.js).
CREATE TABLE IF NOT EXISTS inbox_sla_settings (
  sub_account_id  text PRIMARY KEY,
  enabled         boolean NOT NULL DEFAULT false,
  enabled_at      timestamptz,                      -- waits that started before SLA was switched on are not tracked
  settings        jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      text
);

-- Saved inbox views ("Create view"): a name plus the inbox's filters and sort, personal to the person who saved it.
CREATE TABLE IF NOT EXISTS inbox_views (
  id              text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  owner_uid       text NOT NULL,
  name            text NOT NULL,
  config          jsonb NOT NULL DEFAULT '{}'::jsonb,  -- { rail, tab, channel, sort, filters: { match, conditions } }
  position        integer NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inbox_views_owner ON inbox_views (sub_account_id, owner_uid, position, created_at);

-- Trigger link folders ("New Folder", "Add to Folder").
CREATE TABLE IF NOT EXISTS trigger_link_folders (
  id              text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  name            text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS trigger_link_folders_name ON trigger_link_folders (sub_account_id, lower(name));
ALTER TABLE trigger_links ADD COLUMN IF NOT EXISTS folder_id text;
CREATE INDEX IF NOT EXISTS trigger_links_folder ON trigger_links (sub_account_id, folder_id) WHERE folder_id IS NOT NULL;
