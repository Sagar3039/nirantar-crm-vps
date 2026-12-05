-- Help center (knowledge base) and the support assistant: master plan Phase 5, docs/vps/HELP_CENTER.md,
-- server/src/support/kb. Platform content: no agency / sub-account columns (every agency reads the same articles).
--
--   kb_categories        top level of the help center (Getting Started, Contacts, ...)
--   kb_sections          groups inside a category
--   kb_articles          one row per article: the working draft (title, summary, body) and the published copy
--                        (published_*), status, internal flag, plans that may read it, tags, related articles,
--                        counters; search_vector covers the PUBLISHED copy only, so drafts are never found
--   kb_article_versions  every saved draft and every publish (restore copies one back into the draft)
--   kb_article_votes     "Was this helpful?" (one per signed-in person or per visitor address and day)
--   kb_article_views     views per article per day (reports)
--   kb_searches          help center / widget / assistant searches with their result count (no-result report)
--   kb_deflections       one row per in-app support form visit that showed article suggestions
--   kb_bot_sessions      assistant conversations: transcript, outcome (resolved / handed off), the case it became

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE kb_categories (
  id          text PRIMARY KEY,
  slug        text NOT NULL UNIQUE,
  name        text NOT NULL,
  description text NOT NULL DEFAULT '',
  icon        text NOT NULL DEFAULT 'book',
  position    integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE kb_sections (
  id          text PRIMARY KEY,
  category_id text NOT NULL REFERENCES kb_categories (id) ON DELETE CASCADE,
  slug        text NOT NULL,
  name        text NOT NULL,
  description text NOT NULL DEFAULT '',
  position    integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (category_id, slug)
);

CREATE TABLE kb_articles (
  id                 text PRIMARY KEY,
  slug               text NOT NULL UNIQUE,
  category_id        text REFERENCES kb_categories (id) ON DELETE SET NULL,
  section_id         text REFERENCES kb_sections (id) ON DELETE SET NULL,
  status             text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','in_review','published','retired')),
  internal           boolean NOT NULL DEFAULT false,         -- agents only: never on the help center or in the assistant
  plans              text[] NOT NULL DEFAULT '{}',           -- empty: everyone (visitors too); else signed-in people on these plans
  tags               text[] NOT NULL DEFAULT '{}',
  related_ids        text[] NOT NULL DEFAULT '{}',
  module             text NOT NULL DEFAULT 'other',
  position           integer NOT NULL DEFAULT 0,
  -- the working draft
  title              text NOT NULL DEFAULT '',
  summary            text NOT NULL DEFAULT '',
  body_html          text NOT NULL DEFAULT '',
  body_text          text NOT NULL DEFAULT '',
  version            integer NOT NULL DEFAULT 1,             -- version number of the draft
  has_changes        boolean NOT NULL DEFAULT true,          -- the draft differs from the published copy
  -- what readers see
  published_title    text,
  published_summary  text,
  published_html     text,
  published_text     text,
  published_version  integer,
  published_at       timestamptz,
  first_published_at timestamptz,
  stale_after        timestamptz,                            -- 180 days after a publish: "needs review"
  retired_at         timestamptz,
  successor_id       text,
  source_case_id     text,                                   -- "Create article from case"
  owner_uid          text,
  owner_name         text,
  updated_by         text,
  views              integer NOT NULL DEFAULT 0,
  helpful_yes        integer NOT NULL DEFAULT 0,
  helpful_no         integer NOT NULL DEFAULT 0,
  search_vector      tsvector NOT NULL DEFAULT ''::tsvector,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX kb_articles_search ON kb_articles USING gin (search_vector);
CREATE INDEX kb_articles_title_trgm ON kb_articles USING gin (published_title gin_trgm_ops) WHERE status = 'published';
CREATE INDEX kb_articles_tags ON kb_articles USING gin (tags);
CREATE INDEX kb_articles_category ON kb_articles (category_id, section_id, position) WHERE status = 'published';
CREATE INDEX kb_articles_status ON kb_articles (status, updated_at DESC);

-- The search document is the PUBLISHED copy: title (A), tags + summary (B), body (C). A draft that was never published
-- has an empty vector, so search cannot find it.
CREATE OR REPLACE FUNCTION kb_articles_search_vector() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'published' AND NEW.published_title IS NOT NULL THEN
    NEW.search_vector :=
      setweight(to_tsvector('english', coalesce(NEW.published_title, '')), 'A') ||
      setweight(to_tsvector('english', coalesce(array_to_string(NEW.tags, ' '), '')), 'B') ||
      setweight(to_tsvector('english', coalesce(NEW.published_summary, '')), 'B') ||
      setweight(to_tsvector('english', left(coalesce(NEW.published_text, ''), 200000)), 'C');
  ELSE
    NEW.search_vector := ''::tsvector;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER kb_articles_search_vector BEFORE INSERT OR UPDATE ON kb_articles FOR EACH ROW EXECUTE FUNCTION kb_articles_search_vector();

CREATE TABLE kb_article_versions (
  article_id text NOT NULL REFERENCES kb_articles (id) ON DELETE CASCADE,
  version    integer NOT NULL,
  title      text NOT NULL,
  summary    text NOT NULL DEFAULT '',
  body_html  text NOT NULL DEFAULT '',
  published  boolean NOT NULL DEFAULT false,
  saved_by   text,
  saved_name text,
  note       text NOT NULL DEFAULT '',
  saved_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (article_id, version)
);

CREATE TABLE kb_article_votes (
  article_id text NOT NULL REFERENCES kb_articles (id) ON DELETE CASCADE,
  voter      text NOT NULL,                                  -- "u:<uid>" or "v:<ip hash>:<day>"
  helpful    boolean NOT NULL,
  comment    text NOT NULL DEFAULT '',
  at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (article_id, voter)
);
CREATE INDEX kb_article_votes_at ON kb_article_votes (at);

CREATE TABLE kb_article_views (
  article_id text NOT NULL REFERENCES kb_articles (id) ON DELETE CASCADE,
  day        date NOT NULL,
  views      integer NOT NULL DEFAULT 0,
  PRIMARY KEY (article_id, day)
);
CREATE INDEX kb_article_views_day ON kb_article_views (day);

CREATE TABLE kb_searches (
  id      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at      timestamptz NOT NULL DEFAULT now(),
  query   text NOT NULL,
  results integer NOT NULL,
  source  text NOT NULL CHECK (source IN ('help_center','widget','assistant')),
  uid     text
);
CREATE INDEX kb_searches_at ON kb_searches (at);
CREATE INDEX kb_searches_uid ON kb_searches (uid) WHERE uid IS NOT NULL;

CREATE TABLE kb_deflections (
  id         text PRIMARY KEY,                               -- random id of one visit of the support form
  uid        text NOT NULL,
  tier       text NOT NULL DEFAULT 'gold',
  query      text NOT NULL DEFAULT '',
  shown      integer NOT NULL DEFAULT 0,                     -- articles suggested (largest list shown)
  opened     text[] NOT NULL DEFAULT '{}',                   -- articles opened from the suggestions
  solved     boolean NOT NULL DEFAULT false,                 -- "Yes, this answers my question"
  case_id    text,                                           -- the form was sent anyway
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX kb_deflections_created ON kb_deflections (created_at);
CREATE INDEX kb_deflections_uid ON kb_deflections (uid);

CREATE TABLE kb_bot_sessions (
  id              text PRIMARY KEY,                          -- random, also the visitor's handle on the help center
  uid             text,                                      -- null: a visitor of the public help center
  channel         text NOT NULL CHECK (channel IN ('in_app','help_center')),
  tier            text,
  ip_hash         text,
  transcript      jsonb NOT NULL DEFAULT '[]',
  turns           integer NOT NULL DEFAULT 0,
  ai_turns        integer NOT NULL DEFAULT 0,
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','handed_off')),
  feedback        text CHECK (feedback IN ('helpful','not_helpful')),
  handoff_case_id text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX kb_bot_sessions_created ON kb_bot_sessions (created_at);
CREATE INDEX kb_bot_sessions_uid ON kb_bot_sessions (uid) WHERE uid IS NOT NULL;

-- Assistant hand-offs are a channel of their own on the desk.
ALTER TABLE support_cases DROP CONSTRAINT IF EXISTS support_cases_channel_check;
ALTER TABLE support_cases ADD CONSTRAINT support_cases_channel_check CHECK (channel IN ('widget','email','web_form','phone','chat'));

-- Starting categories (the docs site's sections). Editors rename, reorder or delete them in the Knowledge Base tab.
INSERT INTO kb_categories (id, slug, name, description, icon, position) VALUES
  ('getting-started', 'getting-started', 'Getting Started', 'Sign in, agencies and sub-accounts, your team and finding your way.', 'rocket', 1),
  ('contacts', 'contacts', 'Contacts', 'Managing, importing and tagging contacts, and bulk actions.', 'users', 2),
  ('conversations', 'conversations', 'Conversations', 'The inbox, channels, sending numbers and AI assist.', 'message', 3),
  ('phone-system', 'phone-system', 'Phone System', 'Twilio numbers, call handling, recordings and SMS compliance.', 'phone', 4),
  ('calendars', 'calendars', 'Calendars', 'Calendars, booking pages and appointments.', 'calendar', 5),
  ('opportunities', 'opportunities', 'Opportunities', 'Pipelines and opportunities.', 'target', 6),
  ('workflows', 'workflows', 'Workflows', 'Building workflows, triggers and actions.', 'workflow', 7),
  ('marketing', 'marketing', 'Marketing', 'Email campaigns, bulk e-mail and SMS, media and trigger links.', 'megaphone', 8),
  ('sites', 'sites', 'Sites', 'Funnels, websites, forms and surveys.', 'globe', 9),
  ('payments', 'payments', 'Payments', 'Invoices, payments and documents.', 'card', 10),
  ('settings', 'settings', 'Settings & Billing', 'Sub-account and agency settings, e-mail sending and billing.', 'settings', 11),
  ('help', 'help', 'Troubleshooting', 'Common problems and frequently asked questions.', 'lifebuoy', 12)
ON CONFLICT (id) DO NOTHING;
