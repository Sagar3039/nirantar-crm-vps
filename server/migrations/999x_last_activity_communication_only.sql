-- "Last activity" is communication only (owner request, 2026-12): contacts.last_activity_at / last_activity_type move
-- on a text, e-mail, WhatsApp, call or other conversation message (Facebook, Instagram, Google Business, live chat),
-- either direction. Creating / importing a contact, edits, tags, notes, tasks, payments, documents, opportunities,
-- forms and workflow bookkeeping still log their timeline rows but no longer touch it.
--
-- This migration only adds what the rule and its backfill need; it does not rewrite contacts itself (one statement
-- over 170k+ contacts per sub-account would hold locks for minutes). The backfill (src/ops/lastActivityBackfill.js)
-- recomputes every contact in chunks of 5,000, resumably; the worker runs it once after this deploy, or run it by
-- hand: `npm run backfill:last-activity` (server/). See docs/vps/LAST_ACTIVITY.md.

-- The same rule as src/lib/lastActivityRule.cjs lastActivityKind (server/test/lastActivity.test.js keeps them in step):
-- the last_activity_type an activities row sets, or NULL when it is not communication.
CREATE OR REPLACE FUNCTION crm_last_activity_kind(p_type text, p_direction text, p_status text, p_data jsonb)
  RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE
    WHEN coalesce(j -> 'system', 'null'::jsonb) = 'true'::jsonb
      OR coalesce(j -> 'dnd_event', 'null'::jsonb) NOT IN ('null'::jsonb, 'false'::jsonb, '""'::jsonb, '0'::jsonb)
      OR j ->> 'visibility' = 'system' THEN NULL
    WHEN d = 'outbound' AND s IN ('failed', 'undelivered', 'bounced', 'error', 'rejected', 'canceled', 'cancelled') THEN NULL
    WHEN t IN ('call', 'voicemail', 'missed_call') THEN CASE
      WHEN t = 'voicemail' OR s = 'voicemail' THEN 'voicemail'
      WHEN t = 'missed_call' OR (d <> 'outbound' AND s IN ('missed', 'no-answer', 'no_answer', 'busy')) THEN 'call_missed'
      WHEN d IN ('inbound', 'outbound') THEN 'call_' || d
      ELSE NULL END
    WHEN d NOT IN ('inbound', 'outbound') THEN NULL
    ELSE (CASE t
      WHEN 'sms' THEN 'sms' WHEN 'mms' THEN 'sms' WHEN 'whatsapp' THEN 'whatsapp' WHEN 'email' THEN 'email'
      WHEN 'live_chat' THEN 'chat' WHEN 'chat' THEN 'chat' WHEN 'facebook' THEN 'facebook' WHEN 'instagram' THEN 'instagram'
      WHEN 'gmb' THEN 'gmb' WHEN 'google_business' THEN 'gmb' END) || '_' || d
  END
  FROM (SELECT lower(btrim(coalesce(p_type, ''))) AS t,
               lower(btrim(coalesce(nullif(p_direction, ''), p_data ->> 'direction', ''))) AS d,
               lower(btrim(coalesce(nullif(p_status, ''), p_data ->> 'status', ''))) AS s,
               coalesce(p_data, '{}'::jsonb) AS j) v
$$;

-- The backfill walks one sub-account's contacts in id order (keyset, 5,000 at a time).
CREATE INDEX IF NOT EXISTS contacts_account_id ON contacts (sub_account_id, id);

-- Backfill progress per sub-account: resumes from `cursor` (the last contact id done) after a restart; done_at set when
-- every contact was recomputed under `rule_version`. Bumping the version in lastActivityBackfill.js runs it again.
CREATE TABLE IF NOT EXISTS last_activity_backfill (
  sub_account_id text PRIMARY KEY,
  rule_version   integer NOT NULL,
  cursor         text NOT NULL DEFAULT '',
  scanned        integer NOT NULL DEFAULT 0,
  changed        integer NOT NULL DEFAULT 0,
  started_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  done_at        timestamptz
);
