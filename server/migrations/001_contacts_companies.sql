-- Contacts and companies: the first module moved from Firestore to PostgreSQL.
-- Ids stay the Firestore document ids (20-char base62), so conversations, deals, notes and activities that point at a
-- contact id keep working during the strangler migration. New rows get the same kind of id (src/lib/ids.js).
-- Every table is scoped by sub_account_id; agency_id is a copy kept for agency-wide queries and is never trusted for
-- access (the SubAccount record is, exactly like firestore.rules docAgency()).

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Tag names compare like functions/src/contacts/accountTagList.js: trimmed, single-spaced, ignoring case.
CREATE OR REPLACE FUNCTION crm_tag_key(t text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE RETURNS NULL ON NULL INPUT
  AS $$ SELECT lower(regexp_replace(btrim(t), '\s+', ' ', 'g')) $$;

CREATE OR REPLACE FUNCTION crm_tag_keys(tags text[]) RETURNS text[]
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT coalesce(array_agg(DISTINCT crm_tag_key(t)) FILTER (WHERE crm_tag_key(t) <> ''), '{}') FROM unnest(coalesce(tags, '{}')) AS t $$;

CREATE OR REPLACE FUNCTION crm_digits(v text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT regexp_replace(coalesce(v, ''), '\D', '', 'g') $$;

CREATE TABLE companies (
  id              text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  agency_id       text,
  name            text NOT NULL DEFAULT '',
  website         text,
  phone           text,
  email           text,
  industry        text,
  address         jsonb NOT NULL DEFAULT '{}',
  custom_fields   jsonb NOT NULL DEFAULT '{}',
  extra           jsonb NOT NULL DEFAULT '{}',   -- any other Firestore field, kept as-is
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  created_by      text,
  updated_by      text,
  deleted_at      timestamptz,
  deleted_by      text,
  version         integer NOT NULL DEFAULT 1,
  name_key        text GENERATED ALWAYS AS (lower(btrim(name))) STORED,
  UNIQUE (sub_account_id, id)
);
CREATE INDEX companies_list ON companies (sub_account_id, created_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX companies_name ON companies (sub_account_id, name_key, id) WHERE deleted_at IS NULL;
CREATE INDEX companies_name_trgm ON companies USING gin (name_key gin_trgm_ops);

CREATE TABLE contacts (
  id                 text PRIMARY KEY,
  sub_account_id     text NOT NULL,
  agency_id          text,
  first_name         text,
  last_name          text,
  email              text,
  phone              text,
  additional_emails  text[] NOT NULL DEFAULT '{}',
  additional_phones  text[] NOT NULL DEFAULT '{}',
  company_name       text,                         -- Firestore "company"
  company_id         text,
  job_title          text,
  status             text,
  source             text,
  tags               text[] NOT NULL DEFAULT '{}',  -- first spelling of each tag, as shown
  assigned_to        text,                          -- Users uid ("only assigned data", see DESIGN.md)
  dnd                boolean NOT NULL DEFAULT false,
  dnd_settings       jsonb NOT NULL DEFAULT '{}',
  address            jsonb NOT NULL DEFAULT '{}',   -- address1, city, state, country, postal_code, timezone
  custom_fields      jsonb NOT NULL DEFAULT '{}',   -- { <CustomField id>: value }, like Firestore
  import_lists       text[] NOT NULL DEFAULT '{}',
  created_source     text,
  extra              jsonb NOT NULL DEFAULT '{}',   -- any other Firestore field, kept as-is
  last_activity_at   timestamptz,                   -- server-only (firestore.rules contactServerKeys)
  last_activity_type text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  created_by         text,
  updated_by         text,
  updated_by_source  text,
  deleted_at         timestamptz,                   -- soft delete = Recycle Bin (30 days, then purge job)
  deleted_by         text,
  deleted_via        text,                          -- manual | bulk | workflow | system
  delete_action_id   text,                          -- bulk action that deleted it ("Undo whole bulk delete")
  version            integer NOT NULL DEFAULT 1,
  -- search helpers (kept by PostgreSQL itself)
  tag_keys     text[] GENERATED ALWAYS AS (crm_tag_keys(tags)) STORED,
  email_key    text   GENERATED ALWAYS AS (lower(btrim(email))) STORED,
  phone_tail   text   GENERATED ALWAYS AS (right(crm_digits(phone), 10)) STORED,
  search_text  text   GENERATED ALWAYS AS (lower(
                 coalesce(first_name, '') || ' ' || coalesce(last_name, '') || ' ' || coalesce(email, '') || ' ' ||
                 coalesce(company_name, '') || ' ' || crm_digits(phone))) STORED,
  FOREIGN KEY (sub_account_id, company_id) REFERENCES companies (sub_account_id, id) ON DELETE SET NULL (company_id)
);

-- Lists: newest / oldest first per sub-account, keyset pagination on (created_at, id).
CREATE INDEX contacts_list ON contacts (sub_account_id, created_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX contacts_status ON contacts (sub_account_id, status, created_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX contacts_updated ON contacts (sub_account_id, updated_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX contacts_activity ON contacts (sub_account_id, (coalesce(last_activity_at, '1970-01-01 00:00:00+00'::timestamptz)) DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX contacts_first_name ON contacts (sub_account_id, (lower(coalesce(first_name, ''))), id) WHERE deleted_at IS NULL;
CREATE INDEX contacts_assigned ON contacts (sub_account_id, assigned_to, created_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX contacts_company ON contacts (sub_account_id, company_id) WHERE company_id IS NOT NULL;
-- Exact lookups (duplicates, imports, inbound SMS / email matching)
CREATE INDEX contacts_email ON contacts (sub_account_id, email_key) WHERE deleted_at IS NULL;
CREATE INDEX contacts_phone ON contacts (sub_account_id, phone_tail) WHERE deleted_at IS NULL;
-- Tags and search
CREATE INDEX contacts_tags ON contacts USING gin (tag_keys);
CREATE INDEX contacts_search ON contacts USING gin (search_text gin_trgm_ops);
-- Recycle Bin
CREATE INDEX contacts_bin ON contacts (sub_account_id, deleted_at DESC, id DESC) WHERE deleted_at IS NOT NULL;

-- The sub-account's tag list (Settings > Tags and tag suggestions), kept in the same transaction as the contact write.
CREATE TABLE account_tags (
  sub_account_id text NOT NULL,
  tag_key        text NOT NULL,
  name           text NOT NULL,
  color          text NOT NULL DEFAULT '#64748B',
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (sub_account_id, tag_key)
);

-- Notes and activities the contact page needs (the rest of the Activity collection moves with its own module).
CREATE TABLE contact_activities (
  id             text PRIMARY KEY,
  sub_account_id text NOT NULL,
  contact_id     text NOT NULL REFERENCES contacts (id) ON DELETE CASCADE,
  type           text NOT NULL,                 -- note | task | call | email | sms | ...
  body           text,
  data           jsonb NOT NULL DEFAULT '{}',
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     text
);
CREATE INDEX contact_activities_contact ON contact_activities (contact_id, created_at DESC, id DESC);
CREATE INDEX contact_activities_account ON contact_activities (sub_account_id, created_at DESC, id DESC);
