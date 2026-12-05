-- Platform events, system workflows and broadcasts (docs/vps/PLATFORM_EVENTS.md, server/src/platformEvents).
--
--   platform_events            one row per catalogue event (account.invited, ticket.resolved, trial.ending, ...), written
--                              IN THE SAME TRANSACTION as the change, like the outbox (002_outbox.sql): by
--                              crm_platform_event() from the API (emitPlatformEvent) and by the support triggers below.
--                              dedupe_key makes a repeated occurrence (a sweep that runs twice) one event.
--   platform_event_deliveries  per-handler delivery log (the outbox worker, src/events/worker.js, run on this table).
--   system_workflow_rules      Platform Settings > System workflows: WHEN event (+ conditions) THEN actions.
--   platform_broadcasts        Platform Settings > Broadcasts: maintenance / offer / feature / newsletter.
--   platform_messages          the delivery log: one row per person, channel and message (queued / sent / failed /
--                              skipped / read), also the in-app pop-ups and highlights people see.
--   platform_notification_prefs per-person choices (which categories by email / in the app) + newsletter unsubscribe.
-- Platform-level: these rows are not a sub-account's data (no outbox row, no SSE); agency_id / sub_account_id say what
-- the event or message is about.

CREATE TABLE IF NOT EXISTS platform_events (
  id             bigserial PRIMARY KEY,
  topic          text NOT NULL,                 -- the catalogue type, e.g. account.invited (src/platformEvents/catalogue.js)
  agency_id      text,
  sub_account_id text,
  user_id        text,                          -- the person the event is about (invitee, disabled user, requester)
  payload        jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor          jsonb,
  dedupe_key     text UNIQUE,                   -- NULL = every call is an occurrence
  created_at     timestamptz NOT NULL DEFAULT now(),
  available_at   timestamptz NOT NULL DEFAULT now(),
  attempts       integer NOT NULL DEFAULT 0,
  last_error     text,
  processed_at   timestamptz
);
CREATE INDEX IF NOT EXISTS platform_events_pending ON platform_events (available_at, id) WHERE processed_at IS NULL;
CREATE INDEX IF NOT EXISTS platform_events_topic ON platform_events (topic, created_at DESC);
CREATE INDEX IF NOT EXISTS platform_events_agency ON platform_events (agency_id, created_at DESC);

CREATE TABLE IF NOT EXISTS platform_event_deliveries (
  event_id     bigint NOT NULL REFERENCES platform_events (id) ON DELETE CASCADE,
  handler      text NOT NULL,
  delivered_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, handler)
);

-- crm_platform_event('account.invited', agency, sub, user, payload, key) -> the event id (NULL when the key was seen).
CREATE OR REPLACE FUNCTION crm_platform_event(p_topic text, p_agency text, p_sub text, p_user text, p_payload jsonb DEFAULT '{}',
                                              p_key text DEFAULT NULL) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE
  out_id bigint;
BEGIN
  INSERT INTO platform_events (topic, agency_id, sub_account_id, user_id, payload, actor, dedupe_key)
  VALUES (p_topic, p_agency, p_sub, p_user, coalesce(p_payload, '{}'::jsonb), crm_actor(), p_key)
  ON CONFLICT (dedupe_key) DO NOTHING
  RETURNING id INTO out_id;
  IF out_id IS NOT NULL THEN
    PERFORM pg_notify('crm_platform_events', p_topic);
  END IF;
  RETURN out_id;
END $$;

-- Support requests (999_support_ideas.sql, the apps document store): ticket events from the row changes themselves, so
-- every path (the support callable, a psql fix, the support desk) emits them in its own transaction.
--   request INSERT                      ticket.created (+ ticket.open)
--   status -> solved / resolved         ticket.resolved
--   status -> closed                    ticket.closed
--   solved / closed -> anything else    ticket.reopened
--   status -> open (from answered, ...) ticket.open
--   a requester message, same status    ticket.updated
--   message INSERT kind team, public    ticket.replied
CREATE OR REPLACE FUNCTION crm_support_platform_events() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  d      jsonb;
  o      jsonb;
  st     text;
  was    text;
  link   text;
  pay    jsonb;
  req    jsonb;
BEGIN
  IF current_setting('crm.suppress_outbox', true) = 'on' THEN
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME = 'app_support_messages' THEN
    IF TG_OP <> 'INSERT' OR coalesce(NEW.doc->>'kind', '') <> 'team' OR coalesce((NEW.doc->>'internal')::boolean, false) THEN
      RETURN NULL;
    END IF;
    SELECT doc INTO req FROM app_support_requests WHERE id = NEW.doc->>'request_id' LIMIT 1;
    IF req IS NULL THEN
      RETURN NULL;
    END IF;
    link := CASE WHEN coalesce(req->>'sub_account_id', '') <> '' THEN '/account/' || (req->>'sub_account_id') || '/support' ELSE '/support' END;
    PERFORM crm_platform_event('ticket.replied', req->>'agency_id', nullif(req->>'sub_account_id', ''), req->>'created_by',
      jsonb_build_object('ticket', jsonb_build_object('id', NEW.doc->>'request_id', 'subject', req->>'subject', 'status', req->>'status',
        'link', link, 'reply', left(coalesce(NEW.doc->>'body', ''), 300)), 'replied_by', NEW.doc->>'created_by_name'),
      'ticket.replied:' || NEW.id);
    RETURN NULL;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN NULL;
  END IF;
  d := NEW.doc;
  st := lower(coalesce(d->>'status', ''));
  link := CASE WHEN coalesce(d->>'sub_account_id', NEW.sub_account_id, '') <> '' THEN '/account/' || coalesce(d->>'sub_account_id', NEW.sub_account_id) || '/support' ELSE '/support' END;
  pay := jsonb_build_object('ticket', jsonb_build_object('id', NEW.id, 'subject', d->>'subject', 'topic', d->>'topic', 'status', st, 'link', link,
    'priority', d->>'priority'), 'requester', jsonb_build_object('name', d#>>'{requester,name}', 'email', d#>>'{requester,email}'));
  IF TG_OP = 'INSERT' THEN
    PERFORM crm_platform_event('ticket.created', d->>'agency_id', coalesce(nullif(d->>'sub_account_id', ''), NEW.sub_account_id), d->>'created_by', pay, NULL);
    RETURN NULL;
  END IF;
  o := OLD.doc;
  was := lower(coalesce(o->>'status', ''));
  pay := pay || jsonb_build_object('previous_status', was);
  IF st IS DISTINCT FROM was THEN
    IF st IN ('solved', 'resolved') THEN
      PERFORM crm_platform_event('ticket.resolved', d->>'agency_id', coalesce(nullif(d->>'sub_account_id', ''), NEW.sub_account_id), d->>'created_by', pay, NULL);
    ELSIF st = 'closed' THEN
      PERFORM crm_platform_event('ticket.closed', d->>'agency_id', coalesce(nullif(d->>'sub_account_id', ''), NEW.sub_account_id), d->>'created_by', pay, NULL);
    ELSIF was IN ('solved', 'resolved', 'closed') THEN
      PERFORM crm_platform_event('ticket.reopened', d->>'agency_id', coalesce(nullif(d->>'sub_account_id', ''), NEW.sub_account_id), d->>'created_by', pay, NULL);
    ELSIF st = 'open' THEN
      PERFORM crm_platform_event('ticket.open', d->>'agency_id', coalesce(nullif(d->>'sub_account_id', ''), NEW.sub_account_id), d->>'created_by', pay, NULL);
    END IF;
  END IF;
  IF st IS NOT DISTINCT FROM was AND coalesce(d->>'last_from', '') = 'user' AND (d->>'message_count') IS DISTINCT FROM (o->>'message_count') THEN
    PERFORM crm_platform_event('ticket.updated', d->>'agency_id', coalesce(nullif(d->>'sub_account_id', ''), NEW.sub_account_id), d->>'created_by', pay, NULL);
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS app_support_requests_platform_events ON app_support_requests;
CREATE TRIGGER app_support_requests_platform_events AFTER INSERT OR UPDATE ON app_support_requests
  FOR EACH ROW EXECUTE FUNCTION crm_support_platform_events();
DROP TRIGGER IF EXISTS app_support_messages_platform_events ON app_support_messages;
CREATE TRIGGER app_support_messages_platform_events AFTER INSERT ON app_support_messages
  FOR EACH ROW EXECUTE FUNCTION crm_support_platform_events();

CREATE TABLE IF NOT EXISTS system_workflow_rules (
  id             text PRIMARY KEY,
  default_key    text UNIQUE,                   -- shipped rules (src/platformEvents/model.js DEFAULT_RULES); NULL = made by an admin
  name           text NOT NULL,
  event_type     text NOT NULL,
  enabled        boolean NOT NULL DEFAULT true,
  conditions     jsonb NOT NULL DEFAULT '{}'::jsonb,  -- { roles, agency_ids, exclude_actor, match: [{ field, op, value }] }
  actions        jsonb NOT NULL DEFAULT '[]'::jsonb,  -- [{ id, channel, to, subject, title, body, link, cta_label, ... }]
  delay_minutes  integer NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     text
);
CREATE INDEX IF NOT EXISTS system_workflow_rules_event ON system_workflow_rules (event_type) WHERE enabled;

CREATE TABLE IF NOT EXISTS platform_broadcasts (
  id              text PRIMARY KEY,
  type            text NOT NULL,                -- maintenance | offer | feature | newsletter
  title           text NOT NULL DEFAULT '',
  body            text NOT NULL DEFAULT '',
  cta_label       text,
  cta_url         text,
  channels        text[] NOT NULL DEFAULT '{}', -- email | in_app | popup | highlight
  audience        jsonb NOT NULL DEFAULT '{}'::jsonb,
  options         jsonb NOT NULL DEFAULT '{}'::jsonb, -- popup_mode, highlight_style, menu_path, email_subject
  status          text NOT NULL DEFAULT 'draft', -- draft | scheduled | sending | sent | cancelled
  send_at         timestamptz,
  starts_at       timestamptz,                  -- maintenance window
  ends_at         timestamptz,
  recipients      integer,
  created_by      text,
  created_by_name text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz,
  cancelled_at    timestamptz
);
CREATE INDEX IF NOT EXISTS platform_broadcasts_due ON platform_broadcasts (send_at) WHERE status = 'scheduled';
CREATE INDEX IF NOT EXISTS platform_broadcasts_window ON platform_broadcasts (ends_at) WHERE type = 'maintenance';

CREATE TABLE IF NOT EXISTS platform_messages (
  id             text PRIMARY KEY,
  dedupe_key     text NOT NULL UNIQUE,
  source         text NOT NULL,                 -- rule | broadcast | test
  rule_id        text,
  broadcast_id   text,
  event_id       bigint,
  category       text NOT NULL,                 -- account | trial | support | billing | maintenance | offer | feature | newsletter
  channel        text NOT NULL,                 -- email | in_app | popup | highlight
  user_id        text,
  email          citext,
  agency_id      text,
  sub_account_id text,
  status         text NOT NULL DEFAULT 'queued', -- queued | sent | failed | skipped | read
  title          text NOT NULL DEFAULT '',
  body           text NOT NULL DEFAULT '',
  link           text,
  cta_label      text,
  options        jsonb NOT NULL DEFAULT '{}'::jsonb,
  send_at        timestamptz NOT NULL DEFAULT now(),
  sent_at        timestamptz,
  read_at        timestamptz,
  clicked_at     timestamptz,
  dismissed_at   timestamptz,
  expires_at     timestamptz,
  attempts       integer NOT NULL DEFAULT 0,
  error          text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS platform_messages_due ON platform_messages (send_at) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS platform_messages_inbox ON platform_messages (user_id, channel) WHERE status IN ('sent', 'read') AND dismissed_at IS NULL;
CREATE INDEX IF NOT EXISTS platform_messages_broadcast ON platform_messages (broadcast_id, status);
CREATE INDEX IF NOT EXISTS platform_messages_rule ON platform_messages (rule_id, created_at DESC);
CREATE INDEX IF NOT EXISTS platform_messages_recent ON platform_messages (created_at DESC);

CREATE TABLE IF NOT EXISTS platform_notification_prefs (
  user_id     text PRIMARY KEY,
  prefs       jsonb NOT NULL DEFAULT '{}'::jsonb, -- { <category>: { email: bool, in_app: bool } }
  updated_at  timestamptz NOT NULL DEFAULT now()
);
