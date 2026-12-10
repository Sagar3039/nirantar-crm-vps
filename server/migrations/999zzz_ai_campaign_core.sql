-- AI campaigns (src/aiCampaigns): an AI agent starts a text conversation with a set of
-- contacts and answers their replies until a goal or a stop rule. The texts themselves are ordinary bulk SMS jobs
-- (jobs / job_items / campaign_recipients, one job per step: job_<campaign id>_s<step>, 0 = the opening message).

CREATE TABLE IF NOT EXISTS ai_campaigns (
  id              text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  agency_id       text,
  name            text NOT NULL DEFAULT '',
  agent_id        text,
  channel         text NOT NULL DEFAULT 'sms',
  -- draft | scheduled | running | paused | completed | cancelled
  status          text NOT NULL DEFAULT 'draft',
  pause_reason    text,                                -- user | ai_cap | ai_failures | send_failures | wallet | account | agent_off | job_failed
  params          jsonb NOT NULL DEFAULT '{}',         -- audience, opening, schedule, follow-ups, stop rules (model.js)
  stats           jsonb NOT NULL DEFAULT '{}',         -- counts per contact state, kept by the worker
  audience_size   integer NOT NULL DEFAULT 0,
  ai_messages     integer NOT NULL DEFAULT 0,          -- model calls used so far, never above ai_cap
  ai_cap          integer NOT NULL DEFAULT 0,
  ai_failures     integer NOT NULL DEFAULT 0,          -- in a row
  created_by      jsonb,
  created_by_uid  text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  started_at      timestamptz,
  resumed_at      timestamptz,
  completed_at    timestamptz,
  synced_at       timestamptz
);
CREATE INDEX IF NOT EXISTS ai_campaigns_account ON ai_campaigns (sub_account_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS ai_campaigns_live ON ai_campaigns (synced_at) WHERE status IN ('scheduled', 'running', 'paused');

CREATE TABLE IF NOT EXISTS ai_campaign_contacts (
  campaign_id     text NOT NULL,
  contact_id      text NOT NULL,
  sub_account_id  text NOT NULL,
  contact_name    text NOT NULL DEFAULT '',
  -- live: pending (opening not sent) | active (texted, no reply) | engaged (replied, the agent answers)
  -- ended: goal | handed_off | stopped | no_reply | finished | skipped | failed | cancelled
  state           text NOT NULL DEFAULT 'pending',
  reason          text,
  step            integer NOT NULL DEFAULT -1,         -- last step done (0 = opening, 1.. = follow-ups)
  queued_step     integer NOT NULL DEFAULT 0,          -- last step handed to its bulk job
  next_at         timestamptz,                         -- when the next follow-up is due
  messages        integer NOT NULL DEFAULT 0,          -- texts sent to this contact by the campaign and its agent
  texts           jsonb NOT NULL DEFAULT '{}',         -- AI-written texts by step
  gen_claimed_at  timestamptz,
  gen_attempts    integer NOT NULL DEFAULT 0,
  sent_at         timestamptz,
  replied_at      timestamptz,
  ended_at        timestamptz,
  last_at         timestamptz,                         -- last message either way
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (campaign_id, contact_id)
);
-- a contact is in at most one live campaign of its sub-account
CREATE UNIQUE INDEX IF NOT EXISTS ai_campaign_contacts_live ON ai_campaign_contacts (sub_account_id, contact_id) WHERE state IN ('pending', 'active', 'engaged');
CREATE INDEX IF NOT EXISTS ai_campaign_contacts_contact ON ai_campaign_contacts (sub_account_id, contact_id);
CREATE INDEX IF NOT EXISTS ai_campaign_contacts_state ON ai_campaign_contacts (campaign_id, state, contact_id);

-- What one campaign's AI messages cost (usage_events.doc.meta.ai_campaign_id, written by the AI metering).
CREATE INDEX IF NOT EXISTS usage_events_ai_campaign ON usage_events ((doc -> 'meta' ->> 'ai_campaign_id')) WHERE doc -> 'meta' ->> 'ai_campaign_id' IS NOT NULL;
