-- Trigger links ({{trigger_link.<key>}} merge tag, functions/src/tracking.js trackLink parity). TriggerLink /
-- TriggerLinkClick. A click (GET /v1/hooks/links/:key?c=<contact>) adds a trigger_link_clicks row; its outbox row
-- (entity link_click) starts "Trigger link clicked" workflows (src/workflows/sources.js link_click).

CREATE TABLE trigger_links (
  id                  text PRIMARY KEY,
  sub_account_id      text NOT NULL,
  agency_id           text,
  key                 text NOT NULL,             -- 12 hex characters, lower case
  name                text NOT NULL DEFAULT '',
  target_url          text NOT NULL,
  click_count         integer NOT NULL DEFAULT 0,
  unique_click_count  integer NOT NULL DEFAULT 0,
  last_clicked_at     timestamptz,
  data                jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX trigger_links_key ON trigger_links (lower(key));
CREATE INDEX trigger_links_account ON trigger_links (sub_account_id);

CREATE TABLE trigger_link_clicks (
  id              text PRIMARY KEY,
  link_id         text NOT NULL,
  link_key        text NOT NULL,
  link_name       text,
  sub_account_id  text NOT NULL,
  contact_id      text,
  contact_name    text,
  "unique"        boolean NOT NULL DEFAULT false,
  clicked_at      timestamptz NOT NULL DEFAULT now(),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX trigger_link_clicks_link ON trigger_link_clicks (link_id, contact_id);
CREATE INDEX trigger_link_clicks_account ON trigger_link_clicks (sub_account_id, clicked_at DESC);

CREATE TRIGGER trigger_link_clicks_outbox AFTER INSERT ON trigger_link_clicks
  FOR EACH ROW EXECUTE FUNCTION crm_outbox_row('link_click');
