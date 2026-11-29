-- Firestore-shaped module tables (docs/vps/APPS.md): documents & contracts, reputation, live chat, AI agents,
-- WhatsApp / Meta. Their Firebase logic is vendored unchanged and talks to these tables through the small
-- Firestore-compatible store in server/src/apps/docStore.cjs.
--
-- Every table has the same shape:
--   parent_id       ''  for a top-level collection, the parent document id for a subcollection (ChatSession/<id>/messages)
--   id              the Firestore document id (kept on import)
--   sub_account_id  the tenant (from doc.sub_account_id, or the parent's)
--   doc             the document exactly as Firestore stores it (times as ISO strings)
-- GIN (doc jsonb_path_ops) serves every equality / array-contains query; (sub_account_id, created_at) the lists.
-- Writes produce small outbox rows (<kind>.created | updated | purged, ids + changed top-level keys only), so open
-- pages refresh through the SSE stream; workflow events are emitted explicitly through crm_workflow_event().

CREATE OR REPLACE FUNCTION crm_docstore_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  kind    text := TG_ARGV[0];
  account text;
  chg     text[] := '{}';
  t       text;
  r       record;
BEGIN
  IF current_setting('crm.suppress_outbox', true) = 'on' THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'DELETE' THEN r := OLD; ELSE r := NEW; END IF;
  account := r.sub_account_id;
  IF account IS NULL THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'INSERT' THEN
    t := kind || '.created';
  ELSIF TG_OP = 'UPDATE' THEN
    SELECT coalesce(array_agg(k ORDER BY k), '{}') INTO chg
      FROM (SELECT jsonb_object_keys(NEW.doc) AS k UNION SELECT jsonb_object_keys(OLD.doc)) keys
     WHERE (NEW.doc -> k) IS DISTINCT FROM (OLD.doc -> k) AND k <> 'updated_at';
    IF cardinality(chg) = 0 THEN
      RETURN NULL;
    END IF;
    t := kind || '.updated';
  ELSE
    t := kind || '.purged';
  END IF;
  INSERT INTO outbox (sub_account_id, topic, entity_type, entity_id, changed, before, after, actor)
  VALUES (account, t, kind, r.id, chg, NULL,
          jsonb_build_object('id', r.id, 'sub_account_id', account, 'parent_id', nullif(r.parent_id, '')),
          crm_actor());
  RETURN NULL;
END $$;

-- crm_docstore_create('app_documents', 'document'): the table, its indexes and the outbox trigger.
CREATE OR REPLACE FUNCTION crm_docstore_create(tbl text, kind text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format($f$
    CREATE TABLE %1$I (
      parent_id      text NOT NULL DEFAULT '',
      id             text NOT NULL,
      sub_account_id text,
      doc            jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at     timestamptz NOT NULL DEFAULT now(),
      updated_at     timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (parent_id, id)
    )$f$, tbl);
  EXECUTE format('CREATE INDEX %1$I ON %2$I (sub_account_id, created_at DESC)', tbl || '_account', tbl);
  EXECUTE format('CREATE INDEX %1$I ON %2$I USING gin (doc jsonb_path_ops)', tbl || '_doc', tbl);
  EXECUTE format('CREATE TRIGGER %1$I AFTER INSERT OR UPDATE OR DELETE ON %2$I FOR EACH ROW EXECUTE FUNCTION crm_docstore_outbox(%3$L)',
                 tbl || '_outbox', tbl, kind);
END $$;
