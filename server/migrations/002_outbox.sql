-- Outbox: every contact / company / activity write produces an event row IN THE SAME TRANSACTION, written by triggers
-- (so a psql fix, a migration script or a future module cannot forget it). The worker (src/worker.js) delivers them to
-- the handlers that replace the Firestore-triggered Cloud Functions (audit log, workflows, counters, ...); the SSE hub
-- (src/events/hub.js) tells open browsers what changed.
--
-- Who did it: the API sets `crm.actor` (JSON { type, id, name, source }) with set_config(..., true) per transaction.
-- `crm.suppress_outbox = on` (the one-time Firestore import only) writes no events, like skip_automation on imports.

CREATE TABLE outbox (
  id             bigserial PRIMARY KEY,
  sub_account_id text NOT NULL,
  topic          text NOT NULL,          -- contact.created | contact.updated | contact.deleted | contact.restored | contact.purged | company.* | activity.created
  entity_type    text NOT NULL,          -- contact | company | activity
  entity_id      text NOT NULL,
  changed        text[] NOT NULL DEFAULT '{}',
  before         jsonb,
  after          jsonb,
  actor          jsonb,
  created_at     timestamptz NOT NULL DEFAULT now(),
  available_at   timestamptz NOT NULL DEFAULT now(),  -- next attempt (backoff)
  attempts       integer NOT NULL DEFAULT 0,
  last_error     text,
  processed_at   timestamptz
);
CREATE INDEX outbox_pending ON outbox (available_at, id) WHERE processed_at IS NULL;
CREATE INDEX outbox_account ON outbox (sub_account_id, id);

-- Per-handler delivery log so a handler that already ran for an event is not run twice when another one failed.
CREATE TABLE outbox_deliveries (
  event_id     bigint NOT NULL REFERENCES outbox (id) ON DELETE CASCADE,
  handler      text NOT NULL,
  delivered_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, handler)
);

-- Audit log (what functions/src/wave/audit.js writes to Firestore today), filled by the worker's audit handler.
CREATE TABLE audit_log (
  id             bigserial PRIMARY KEY,
  event_id       bigint UNIQUE,
  sub_account_id text NOT NULL,
  entity_type    text NOT NULL,
  entity_id      text NOT NULL,
  action         text NOT NULL,
  changed        text[] NOT NULL DEFAULT '{}',
  actor          jsonb,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_entity ON audit_log (sub_account_id, entity_type, entity_id, created_at DESC);
CREATE INDEX audit_log_account ON audit_log (sub_account_id, created_at DESC);

CREATE OR REPLACE FUNCTION crm_actor() RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN coalesce(current_setting('crm.actor', true), '') = '' THEN '{"type":"system"}'::jsonb
              ELSE current_setting('crm.actor', true)::jsonb END
$$;

-- Columns that change on every write and are not "a change" by themselves.
CREATE OR REPLACE FUNCTION crm_ignored_keys() RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['updated_at', 'updated_by', 'updated_by_source', 'version', 'tag_keys', 'email_key', 'phone_tail', 'search_text', 'name_key']
$$;

CREATE OR REPLACE FUNCTION crm_outbox_row() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  kind    text := TG_ARGV[0];
  b       jsonb;
  a       jsonb;
  chg     text[] := '{}';
  t       text;
  account text;
  eid     text;
BEGIN
  IF current_setting('crm.suppress_outbox', true) = 'on' THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'INSERT' THEN
    a := to_jsonb(NEW); t := kind || '.created'; account := NEW.sub_account_id; eid := NEW.id;
  ELSIF TG_OP = 'UPDATE' THEN
    b := to_jsonb(OLD); a := to_jsonb(NEW); account := NEW.sub_account_id; eid := NEW.id;
    SELECT coalesce(array_agg(k ORDER BY k), '{}') INTO chg
      FROM jsonb_object_keys(a) AS k
     WHERE (a -> k) IS DISTINCT FROM (b -> k) AND NOT (k = ANY (crm_ignored_keys()));
    IF cardinality(chg) = 0 THEN
      RETURN NULL;
    END IF;
    IF b ? 'deleted_at' AND (b ->> 'deleted_at') IS NULL AND (a ->> 'deleted_at') IS NOT NULL THEN
      t := kind || '.deleted';
    ELSIF b ? 'deleted_at' AND (b ->> 'deleted_at') IS NOT NULL AND (a ->> 'deleted_at') IS NULL THEN
      t := kind || '.restored';
    ELSE
      t := kind || '.updated';
    END IF;
  ELSE
    b := to_jsonb(OLD); t := kind || '.purged'; account := OLD.sub_account_id; eid := OLD.id;
  END IF;
  INSERT INTO outbox (sub_account_id, topic, entity_type, entity_id, changed, before, after, actor)
  VALUES (account, t, kind, eid, chg, b, a, crm_actor());
  RETURN NULL;
END $$;

-- One NOTIFY per sub-account per transaction (PostgreSQL folds identical payloads), however many rows it wrote:
-- a bulk tag of 79,000 contacts wakes the SSE hub and the worker once, and they read the outbox from where they were.
CREATE OR REPLACE FUNCTION crm_outbox_notify() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('crm_outbox', NEW.sub_account_id);
  RETURN NULL;
END $$;

CREATE TRIGGER contacts_outbox AFTER INSERT OR UPDATE OR DELETE ON contacts
  FOR EACH ROW EXECUTE FUNCTION crm_outbox_row('contact');
CREATE TRIGGER companies_outbox AFTER INSERT OR UPDATE OR DELETE ON companies
  FOR EACH ROW EXECUTE FUNCTION crm_outbox_row('company');
CREATE TRIGGER activities_outbox AFTER INSERT ON contact_activities
  FOR EACH ROW EXECUTE FUNCTION crm_outbox_row('activity');
CREATE TRIGGER outbox_notify AFTER INSERT ON outbox
  FOR EACH ROW EXECUTE FUNCTION crm_outbox_notify();

-- Bookkeeping for the migration runner.
CREATE TABLE IF NOT EXISTS schema_migrations (
  name       text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
