-- "Import from HubSpot" (server/src/hubspot): a sub-account's HubSpot connection, which record each HubSpot object was
-- imported as (a second run updates instead of duplicating), and where a running import is in HubSpot's pages.

-- The private app access token, sealed with CREDENTIALS_KEY (src/lib/secretBox.js). Never in clear, never sent out.
CREATE TABLE IF NOT EXISTS hubspot_connections (
  sub_account_id    text PRIMARY KEY,
  agency_id         text,
  token_enc         text NOT NULL,
  portal_id         text NOT NULL,                     -- HubSpot's account ("Hub ID")
  connected_by      text,
  connected_by_name text,
  connected_at      timestamptz NOT NULL DEFAULT now()
);

-- owned: the import created or updated the record, so a later import updates it again. false: it only matched an
-- existing record that was left alone (used to link companies and opportunities to it).
CREATE TABLE IF NOT EXISTS hubspot_refs (
  sub_account_id text NOT NULL,
  portal_id      text NOT NULL,
  object_type    text NOT NULL,                        -- contacts | companies | deals
  hubspot_id     text NOT NULL,
  record_id      text NOT NULL,
  owned          boolean NOT NULL DEFAULT true,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (sub_account_id, portal_id, object_type, hubspot_id)
);
CREATE INDEX IF NOT EXISTS hubspot_refs_record ON hubspot_refs (sub_account_id, object_type, record_id);

-- One row per hubspot_import job: what to import (config: the checked mapping) and the place in HubSpot's pages. Kept
-- apart from jobs.params, which the browser reads.
CREATE TABLE IF NOT EXISTS hubspot_imports (
  job_id         text PRIMARY KEY REFERENCES jobs (id) ON DELETE CASCADE,
  sub_account_id text NOT NULL,
  portal_id      text NOT NULL,
  config         jsonb NOT NULL,
  phase          text NOT NULL,                        -- companies | contacts | deals | done
  after          text,                                 -- HubSpot's paging cursor of the next page
  next_seq       integer NOT NULL DEFAULT 0,           -- the next job_items.seq
  retries        integer NOT NULL DEFAULT 0            -- failed requests in a row
);
CREATE INDEX IF NOT EXISTS hubspot_imports_account ON hubspot_imports (sub_account_id);
