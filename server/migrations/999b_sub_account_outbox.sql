-- Sub-account settings changes reach open pages (docs/vps/FIRESTORE_LEFTOVERS.md, "SubAccount settings"): every
-- write to a sub_accounts row puts an outbox row `sub_account.updated` (entity_type sub_account, entity_id = the id) on
-- that sub-account's stream, so the SSE hub tells the browsers that have it open to read it again (src/lib/tenancyWrites.js
-- watchSubAccount). Like every outbox row: ids and changed field names only, never values (the browser reads the
-- document through GET /v1/accounts/:id with its own permissions). The importer's tenancy load runs with
-- crm.suppress_outbox = on and writes none.

CREATE OR REPLACE FUNCTION crm_sub_account_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  a   jsonb;
  b   jsonb;
  chg text[] := '{}';
  t   text;
  r   record;
BEGIN
  IF current_setting('crm.suppress_outbox', true) = 'on' THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'DELETE' THEN r := OLD; ELSE r := NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    t := 'sub_account.created';
  ELSIF TG_OP = 'UPDATE' THEN
    -- the row's columns and the keys of `data` (where most Firestore fields live), as Firestore field names
    a := (to_jsonb(NEW) - 'data') || coalesce(NEW.data, '{}'::jsonb);
    b := (to_jsonb(OLD) - 'data') || coalesce(OLD.data, '{}'::jsonb);
    SELECT coalesce(array_agg(k ORDER BY k), '{}') INTO chg
      FROM (SELECT jsonb_object_keys(a) AS k UNION SELECT jsonb_object_keys(b)) keys
     WHERE (a -> k) IS DISTINCT FROM (b -> k) AND k NOT IN ('updated_at', 'updated_date');
    IF cardinality(chg) = 0 THEN
      RETURN NULL;
    END IF;
    t := 'sub_account.updated';
  ELSE
    t := 'sub_account.deleted';
  END IF;
  INSERT INTO outbox (sub_account_id, topic, entity_type, entity_id, changed, before, after, actor)
  VALUES (r.id, t, 'sub_account', r.id, chg, NULL, jsonb_build_object('id', r.id), crm_actor());
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS sub_accounts_outbox ON sub_accounts;
CREATE TRIGGER sub_accounts_outbox AFTER INSERT OR UPDATE OR DELETE ON sub_accounts
  FOR EACH ROW EXECUTE FUNCTION crm_sub_account_outbox();
