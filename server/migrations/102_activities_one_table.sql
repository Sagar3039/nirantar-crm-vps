-- One table for the Firestore Activity collection. Migration 001 created `contact_activities` (notes and the activity
-- the contact page needed) before the conversations module brought `activities` (101), the full Activity collection
-- with messages, calls, notes and tasks. Two tables for one collection meant two copies of a note, two outbox topics
-- and an importer that loaded only part of the history. From here on `activities` is the only source of truth:
--   * rows of contact_activities move into activities (same ids; no outbox events for the move);
--   * contact_activities becomes a VIEW over activities with its old columns (created_by = sender_id, the author), so
--     code written against it (a module on another branch, a psql query) keeps working, inserts included: an INSERT
--     into the view is an INSERT into activities and fires activities' triggers (conversation summary, outbox
--     message.*, so workflows see notes, tasks and form / lead-ad entries exactly like messages);
--   * no foreign key to contacts (as in 101): history stays when a contact is purged, as in the Firebase version.

DO $$
BEGIN
  PERFORM set_config('crm.suppress_outbox', 'on', true);
  IF to_regclass('public.contact_activities') IS NOT NULL
     AND (SELECT relkind FROM pg_class WHERE oid = 'public.contact_activities'::regclass) = 'r' THEN
    INSERT INTO activities (id, sub_account_id, agency_id, contact_id, type, direction, status, title, body, from_number, to_number,
                            provider_sid, sender_id, data, created_at, updated_at)
    SELECT ca.id, ca.sub_account_id, nullif(ca.data ->> 'agency_id', ''), ca.contact_id, ca.type,
           nullif(ca.data ->> 'direction', ''), nullif(ca.data ->> 'status', ''), nullif(ca.data ->> 'title', ''),
           coalesce(ca.body, ca.data ->> 'description'),
           nullif(ca.data ->> 'from_number', ''), nullif(ca.data ->> 'to_number', ''), nullif(ca.data ->> 'provider_sid', ''),
           coalesce(ca.created_by, nullif(ca.data ->> 'sender_id', '')),
           ca.data - ARRAY['agency_id', 'direction', 'status', 'title', 'description', 'from_number', 'to_number', 'provider_sid', 'sender_id'],
           ca.created_at, ca.created_at
      FROM contact_activities ca
    ON CONFLICT (id) DO NOTHING;
    DROP TABLE contact_activities;
  END IF;
  PERFORM set_config('crm.suppress_outbox', 'off', true);
END $$;

CREATE OR REPLACE VIEW contact_activities AS
  SELECT id, sub_account_id, contact_id, type, body, data, created_at, sender_id AS created_by
    FROM activities;
COMMENT ON VIEW contact_activities IS 'Compatibility view (migration 102): activities is the table; writes go through to it.';

-- The contact page's timeline: newest first per contact (activities_contact covers it); notes by author for edits.
CREATE INDEX IF NOT EXISTS activities_contact_type ON activities (sub_account_id, contact_id, type) WHERE contact_id IS NOT NULL;

-- Workflow SMS / WhatsApp sends (src/conversations/workflowSms.js): one row per idempotency key (<run>:<node>:<seq>),
-- written before Twilio is called and closed after, so a step repeated after a crash never texts twice.
CREATE TABLE message_send_keys (
  key             text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  status          text NOT NULL DEFAULT 'sending',   -- sending | sent
  activity_id     text,
  result          jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX message_send_keys_age ON message_send_keys (created_at);
