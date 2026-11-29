-- Opportunities (DESIGN.md phase 2): Pipeline and Deal from Firestore, plus links of a deal to more contacts.
-- Ids stay the Firestore document ids (pipelines `${accountId}_cold` etc., deals auto ids). Every query filters by
-- sub_account_id first. Data contract as src/lib/pipelineOps.js (server mirror: server/src/lib/dealModel.js).
--
-- No foreign key from deals to pipelines or contacts on purpose: the Firestore export holds deals of deleted pipelines,
-- orphan deals (pipeline_id "" -> NULL here) and contact ids of contacts that are still in Firestore during the
-- strangler period. The deal keeps copies of the contact's name / email / phone / company (kept in step by the
-- worker's deal_contact_sync handler, like functions/src/automation/opportunityJobs.js syncContactToDeals).

-- array_to_string is only STABLE; tags of a deal joined for its search text.
CREATE OR REPLACE FUNCTION crm_join_tags(tags text[]) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT coalesce(string_agg(t, ' '), '') FROM unnest(coalesce(tags, '{}')) AS t $$;

-- Pipeline/{id}
CREATE TABLE pipelines (
  id              text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  agency_id       text,
  name            text NOT NULL DEFAULT '',
  is_default      boolean NOT NULL DEFAULT false,
  -- [{ id, name, order, color, probability, rot_days, show_in_funnel, show_in_pie }] (pipelineOps.normalizeStages)
  stages          jsonb NOT NULL DEFAULT '[]',
  lost_reasons    jsonb NOT NULL DEFAULT '[]',   -- empty = the sub-account's lost reasons
  created_via     text,
  extra           jsonb NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  created_by      text,
  updated_by      text,
  version         integer NOT NULL DEFAULT 1,
  UNIQUE (sub_account_id, id)
);
CREATE INDEX pipelines_account ON pipelines (sub_account_id, is_default DESC, created_at, name);
-- Exactly one default pipeline per sub-account (set-default clears the old one first, in the same transaction).
CREATE UNIQUE INDEX pipelines_one_default ON pipelines (sub_account_id) WHERE is_default;

-- Deal/{id} (and legacy Opportunity docs, migrated on load)
CREATE TABLE deals (
  id                 text PRIMARY KEY,
  sub_account_id     text NOT NULL,
  agency_id          text,
  pipeline_id        text,                          -- NULL = orphan (shown on the default pipeline's board)
  stage_id           text,
  stage              text,                          -- the stage name, kept with stage_id
  title              text NOT NULL DEFAULT '',
  value              numeric(18, 2) NOT NULL DEFAULT 0,
  currency           text,
  status             text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'won', 'lost', 'abandoned')),
  probability        numeric CHECK (probability IS NULL OR (probability >= 0 AND probability <= 100)), -- NULL = the stage's
  close_date         text,                          -- as stored by the app (YYYY-MM-DD or ISO); ISO strings sort as text
  owner_id           text,                          -- Users uid ("only assigned data": owner or follower)
  owner_name         text,
  follower_ids       text[] NOT NULL DEFAULT '{}',
  follower_names     text[] NOT NULL DEFAULT '{}',
  lost_reason        text,
  lost_note          text,
  source             text,
  tags               text[] NOT NULL DEFAULT '{}',
  contact_id         text,
  contact_name       text,
  contact_email      text,
  contact_phone      text,
  contact_company    text,
  contact_deleted    boolean NOT NULL DEFAULT false,
  company_id         text,
  custom_fields      jsonb NOT NULL DEFAULT '{}',
  extra              jsonb NOT NULL DEFAULT '{}',   -- any other Firestore field (automation_meta, stale_notified_for, ...)
  created_by         text,
  created_via        text,                          -- api | facebook_lead_ads | import | automation | ...
  import_batch_id    text,
  skip_automation    boolean NOT NULL DEFAULT false,
  created_bulk_action_id text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         text,
  last_stage_change  timestamptz,
  last_status_change timestamptz,
  won_at             timestamptz,
  lost_at            timestamptz,
  version            integer NOT NULL DEFAULT 1,
  tag_keys     text[] GENERATED ALWAYS AS (crm_tag_keys(tags)) STORED,
  search_text  text   GENERATED ALWAYS AS (lower(
                 coalesce(title, '') || ' ' || coalesce(contact_name, '') || ' ' || coalesce(contact_email, '') || ' ' ||
                 coalesce(contact_company, '') || ' ' || coalesce(source, '') || ' ' || crm_join_tags(tags) || ' ' ||
                 crm_digits(contact_phone))) STORED,
  UNIQUE (sub_account_id, id),
  FOREIGN KEY (sub_account_id, company_id) REFERENCES companies (sub_account_id, id) ON DELETE SET NULL (company_id)
);
-- Board: per pipeline + stage counts and sums, and each column's first page.
CREATE INDEX deals_board ON deals (sub_account_id, pipeline_id, status, stage_id);
CREATE INDEX deals_pipeline_created ON deals (sub_account_id, pipeline_id, created_at DESC, id DESC);
CREATE INDEX deals_list ON deals (sub_account_id, created_at DESC, id DESC);
CREATE INDEX deals_contact ON deals (sub_account_id, contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX deals_owner ON deals (sub_account_id, owner_id);
CREATE INDEX deals_followers ON deals USING gin (follower_ids);
CREATE INDEX deals_tags ON deals USING gin (tag_keys);
CREATE INDEX deals_search ON deals USING gin (search_text gin_trgm_ops);

-- More contacts on one deal (the deal's own contact_id is its primary contact).
CREATE TABLE deal_contacts (
  id              text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  deal_id         text NOT NULL REFERENCES deals (id) ON DELETE CASCADE,
  contact_id      text NOT NULL REFERENCES contacts (id) ON DELETE CASCADE,
  role            text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      text,
  UNIQUE (deal_id, contact_id)
);
CREATE INDEX deal_contacts_contact ON deal_contacts (sub_account_id, contact_id);

-- OpportunityView/{id}: saved board filters.
CREATE TABLE opportunity_views (
  id              text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  agency_id       text,
  owner_uid       text NOT NULL,
  name            text NOT NULL,
  shared          boolean NOT NULL DEFAULT false,
  filters         jsonb NOT NULL DEFAULT '{}',
  sort            jsonb NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX opportunity_views_account ON opportunity_views (sub_account_id, owner_uid);

-- Outbox rows for pipelines / deals / deal links (same contract as crm_outbox_row in 002_outbox.sql), plus the derived
-- topics the workflow engine listens to (functions/src/automation/engine.js detectDealEvents):
--   deal.created | deal.updated | deal.deleted                      (every change; audit, SSE)
--   deal.stage_changed   pipeline moved, or stage_id changed (both ids set), else the stage name changed.
--                        A rename that keeps the stage id is NOT a move (the rename job writes `stage` only).
--   deal.status_changed  status changed
--   deal.assigned        owner_id changed to a person
-- `after.skip_automation` tells the workflow engine to ignore deal.created of imports, like the Firebase version.
CREATE OR REPLACE FUNCTION crm_opp_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  kind    text := TG_ARGV[0];
  b       jsonb;
  a       jsonb;
  chg     text[] := '{}';
  actor   jsonb;
  moved   boolean;
BEGIN
  IF current_setting('crm.suppress_outbox', true) = 'on' THEN
    RETURN NULL;
  END IF;
  actor := crm_actor();
  IF TG_OP = 'INSERT' THEN
    INSERT INTO outbox (sub_account_id, topic, entity_type, entity_id, changed, before, after, actor)
    VALUES (NEW.sub_account_id, kind || '.created', kind, NEW.id, '{}', NULL, to_jsonb(NEW), actor);
    RETURN NULL;
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO outbox (sub_account_id, topic, entity_type, entity_id, changed, before, after, actor)
    VALUES (OLD.sub_account_id, kind || '.deleted', kind, OLD.id, '{}', to_jsonb(OLD), NULL, actor);
    RETURN NULL;
  END IF;
  b := to_jsonb(OLD);
  a := to_jsonb(NEW);
  SELECT coalesce(array_agg(k ORDER BY k), '{}') INTO chg
    FROM jsonb_object_keys(a) AS k
   WHERE (a -> k) IS DISTINCT FROM (b -> k) AND NOT (k = ANY (crm_ignored_keys()));
  IF cardinality(chg) = 0 THEN
    RETURN NULL;
  END IF;
  INSERT INTO outbox (sub_account_id, topic, entity_type, entity_id, changed, before, after, actor)
  VALUES (NEW.sub_account_id, kind || '.updated', kind, NEW.id, chg, b, a, actor);
  IF kind = 'deal' THEN
    moved := NEW.pipeline_id IS DISTINCT FROM OLD.pipeline_id
          OR (NEW.stage_id IS NOT NULL AND OLD.stage_id IS NOT NULL AND NEW.stage_id <> OLD.stage_id)
          OR ((NEW.stage_id IS NULL OR OLD.stage_id IS NULL) AND lower(btrim(coalesce(NEW.stage, ''))) <> lower(btrim(coalesce(OLD.stage, ''))));
    IF moved THEN
      INSERT INTO outbox (sub_account_id, topic, entity_type, entity_id, changed, before, after, actor)
      VALUES (NEW.sub_account_id, 'deal.stage_changed', 'deal', NEW.id, chg, b, a, actor);
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      INSERT INTO outbox (sub_account_id, topic, entity_type, entity_id, changed, before, after, actor)
      VALUES (NEW.sub_account_id, 'deal.status_changed', 'deal', NEW.id, chg, b, a, actor);
    END IF;
    IF NEW.owner_id IS DISTINCT FROM OLD.owner_id AND NEW.owner_id IS NOT NULL THEN
      INSERT INTO outbox (sub_account_id, topic, entity_type, entity_id, changed, before, after, actor)
      VALUES (NEW.sub_account_id, 'deal.assigned', 'deal', NEW.id, chg, b, a, actor);
    END IF;
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER pipelines_outbox AFTER INSERT OR UPDATE OR DELETE ON pipelines
  FOR EACH ROW EXECUTE FUNCTION crm_opp_outbox('pipeline');
CREATE TRIGGER deals_outbox AFTER INSERT OR UPDATE OR DELETE ON deals
  FOR EACH ROW EXECUTE FUNCTION crm_opp_outbox('deal');
CREATE TRIGGER deal_contacts_outbox AFTER INSERT OR DELETE ON deal_contacts
  FOR EACH ROW EXECUTE FUNCTION crm_opp_outbox('deal_contact');
