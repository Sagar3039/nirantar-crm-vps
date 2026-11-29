-- Outbox rows for the records the Firebase audit triggers log but that had none on the VPS (functions/src/wave/audit.js,
-- audit/records.js COLLECTIONS): Automation, Campaign, Form, Document, CustomField, Tag. The worker's audit_entries
-- handler (src/admin/audit.js) turns them into the same AuditLog entries the Firebase triggers write; the SSE hub also
-- sees them, so open builder / list screens can refresh.
--
-- crm_outbox_audit_row(kind, id_column, ignored_columns): like crm_outbox_row (002_outbox.sql) with full before /
-- after rows, but a write that only changes bookkeeping columns (counters a send or a run keeps, timestamps) writes no
-- event, so a campaign sending 79,000 emails or a busy workflow adds no outbox rows. Rows without a sub-account (shared
-- custom fields) write none (outbox.sub_account_id is required; Firebase logs those per tenant only too).

CREATE OR REPLACE FUNCTION crm_outbox_audit_row() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  kind    text := TG_ARGV[0];
  idcol   text := TG_ARGV[1];
  ignored text[] := coalesce(TG_ARGV[2], '{}')::text[];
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
    a := to_jsonb(NEW); t := kind || '.created';
  ELSIF TG_OP = 'UPDATE' THEN
    b := to_jsonb(OLD); a := to_jsonb(NEW);
    SELECT coalesce(array_agg(k ORDER BY k), '{}') INTO chg
      FROM jsonb_object_keys(a) AS k
     WHERE (a -> k) IS DISTINCT FROM (b -> k) AND NOT (k = ANY (crm_ignored_keys())) AND NOT (k = ANY (ignored));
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
    b := to_jsonb(OLD); t := kind || '.purged';
  END IF;
  account := coalesce(a, b) ->> 'sub_account_id';
  eid := coalesce(a, b) ->> idcol;
  IF coalesce(account, '') = '' OR eid IS NULL THEN
    RETURN NULL;
  END IF;
  INSERT INTO outbox (sub_account_id, topic, entity_type, entity_id, changed, before, after, actor)
  VALUES (account, t, kind, eid, chg, b, a, crm_actor());
  RETURN NULL;
END $$;

CREATE TRIGGER automations_outbox AFTER INSERT OR UPDATE OR DELETE ON automations
  FOR EACH ROW EXECUTE FUNCTION crm_outbox_audit_row('automation', 'id',
    '{enrolled_total,enrolled_active,run_count,completed_count,failed_count,stopped_count,goal_count,last_run_at,last_run_status,published_at,trigger_types}');

CREATE TRIGGER campaigns_outbox AFTER INSERT OR UPDATE OR DELETE ON campaigns
  FOR EACH ROW EXECUTE FUNCTION crm_outbox_audit_row('campaign', 'id',
    '{total_recipients,sent_count,failed_count,skipped_count,delivered_count,open_count,click_count,bounce_count,hard_bounce_count,spam_count,unsubscribe_count,sending_started_at,audience_at,last_dispatched_at,last_error,sender}');

CREATE TRIGGER forms_outbox AFTER INSERT OR UPDATE OR DELETE ON forms
  FOR EACH ROW EXECUTE FUNCTION crm_outbox_audit_row('form', 'id', '{submission_count,last_submission_at}');

CREATE TRIGGER custom_field_defs_outbox AFTER INSERT OR UPDATE OR DELETE ON custom_field_defs
  FOR EACH ROW EXECUTE FUNCTION crm_outbox_audit_row('custom_field', 'id', '{}');

CREATE TRIGGER account_tags_outbox AFTER INSERT OR UPDATE OR DELETE ON account_tags
  FOR EACH ROW EXECUTE FUNCTION crm_outbox_audit_row('tag', 'tag_key', '{created_at}');

-- Documents (docstore table app_documents, 952_apps_documents.sql): the docstore trigger writes ids only; Document
-- audit entries need the document before and after (audit/records.js documentEntries), so this table's trigger carries
-- them. Other docstore tables keep the small rows.
CREATE OR REPLACE FUNCTION crm_docstore_outbox_full() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  kind    text := TG_ARGV[0];
  account text;
  chg     text[] := '{}';
  t       text;
  r       record;
  b       jsonb;
  a       jsonb;
BEGIN
  IF current_setting('crm.suppress_outbox', true) = 'on' THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'DELETE' THEN r := OLD; ELSE r := NEW; END IF;
  account := r.sub_account_id;
  IF account IS NULL THEN
    RETURN NULL;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    b := OLD.doc || jsonb_build_object('id', OLD.id, 'sub_account_id', OLD.sub_account_id, 'parent_id', nullif(OLD.parent_id, ''));
  END IF;
  IF TG_OP <> 'DELETE' THEN
    a := NEW.doc || jsonb_build_object('id', NEW.id, 'sub_account_id', NEW.sub_account_id, 'parent_id', nullif(NEW.parent_id, ''));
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
  VALUES (account, t, kind, r.id, chg, b, a, crm_actor());
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS app_documents_outbox ON app_documents;
CREATE TRIGGER app_documents_outbox AFTER INSERT OR UPDATE OR DELETE ON app_documents
  FOR EACH ROW EXECUTE FUNCTION crm_docstore_outbox_full('document');
