-- Account records (docs/vps/FIRESTORE_LEFTOVERS.md): the small per-sub-account Firestore collections that had no VPS
-- table yet, kept as Firestore-shaped documents so the pages can read and write them through one REST API
-- (server/src/records/routes.js) instead of Firestore:
--   SmartList, SmsTemplate, Snippet, SnippetFolder, Folder (workflow folders only; custom field folders are
--   custom_field_folders), Task, CountdownTimer, AdCampaign, Affiliate, VersionSnapshot
-- One table for all of them: (collection, id) is the Firestore path, `doc` the document as Firestore stores it (times as
-- ISO strings), `sub_account_id` the tenant (never taken from the browser: the route's sub-account).
-- Writes produce outbox rows `record.created | record.updated | record.deleted` with entity_type `record` and
-- entity_id `<collection>:<id>` (ids + changed top-level keys only), so open pages refresh through the SSE stream.

CREATE TABLE account_records (
  collection     text NOT NULL,
  id             text NOT NULL,
  sub_account_id text NOT NULL,
  agency_id      text,
  doc            jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (collection, id)
);
CREATE INDEX account_records_account ON account_records (sub_account_id, collection, created_at DESC);
CREATE INDEX account_records_doc ON account_records USING gin (doc jsonb_path_ops);

CREATE OR REPLACE FUNCTION crm_account_record_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  chg text[] := '{}';
  t   text;
  r   record;
BEGIN
  IF current_setting('crm.suppress_outbox', true) = 'on' THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'DELETE' THEN r := OLD; ELSE r := NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    t := 'record.created';
  ELSIF TG_OP = 'UPDATE' THEN
    SELECT coalesce(array_agg(k ORDER BY k), '{}') INTO chg
      FROM (SELECT jsonb_object_keys(NEW.doc) AS k UNION SELECT jsonb_object_keys(OLD.doc)) keys
     WHERE (NEW.doc -> k) IS DISTINCT FROM (OLD.doc -> k) AND k NOT IN ('updated_at', 'updated_date');
    IF cardinality(chg) = 0 THEN
      RETURN NULL;
    END IF;
    t := 'record.updated';
  ELSE
    t := 'record.deleted';
  END IF;
  INSERT INTO outbox (sub_account_id, topic, entity_type, entity_id, changed, before, after, actor)
  VALUES (r.sub_account_id, t, 'record', r.collection || ':' || r.id, chg, NULL,
          jsonb_build_object('id', r.id, 'collection', r.collection, 'sub_account_id', r.sub_account_id),
          crm_actor());
  RETURN NULL;
END $$;

CREATE TRIGGER account_records_outbox AFTER INSERT OR UPDATE OR DELETE ON account_records
  FOR EACH ROW EXECUTE FUNCTION crm_account_record_outbox();
