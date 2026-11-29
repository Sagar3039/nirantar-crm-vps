-- Admin modules on the VPS (docs/vps/ADMIN.md): the audit log, team invitations, verification codes for the main
-- email / phone of a sub-account, custom values, report roll-ups, audit CSV exports, and the bell (columns on the
-- workflows module's staff_notifications). Tenancy writes themselves use the tables of 003_tenancy.sql.

-- AuditLog/{id}: one entry per thing someone did (functions/src/audit/model.js, vendored in src/admin/vendor).
-- Ids: the Firestore document id for imported entries; "ob_<outbox id>_<n>" for entries built from outbox events (a
-- redelivered event writes nothing twice); a random id for explicit entries (tenancy writes, exports, ...).
-- The older low-level change log `audit_log` (002_outbox.sql, one row per outbox event) stays as it is.
--
-- Size: 448k entries today, about +1k a day. Plain B-tree indexes serve every screen query (tenant + optional one of
-- module / action / actor / document + created_at DESC) as an index range scan; a partitioned table would only pay off
-- at tens of millions of rows. Retention: the worker deletes entries whose expires_at has passed, in batches
-- (AUDIT_RETENTION_DAYS, default 365, as the Firestore TTL policy on AuditLog.expires_at).
CREATE TABLE audit_entries (
  id             text PRIMARY KEY,
  agency_id      text,                      -- "platform" for platform-level entries
  sub_account_id text,                      -- null for agency-level entries
  module         text NOT NULL,
  action         text NOT NULL,
  action_label   text,
  category       text,
  document_id    text,
  document_name  text,
  target_type    text,
  actor          jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_key      text NOT NULL,
  actor_type     text,
  actor_uid      text,
  actor_email    text,
  summary        text,
  changes        jsonb NOT NULL DEFAULT '[]'::jsonb,
  links          jsonb,
  request        jsonb,
  metadata       jsonb,
  event_id       bigint,                    -- the outbox event it was built from (null otherwise)
  created_at     timestamptz NOT NULL,
  expires_at     timestamptz
);
CREATE INDEX audit_entries_sub ON audit_entries (sub_account_id, created_at DESC, id DESC) WHERE sub_account_id IS NOT NULL;
CREATE INDEX audit_entries_agency ON audit_entries (agency_id, created_at DESC, id DESC);
CREATE INDEX audit_entries_sub_module ON audit_entries (sub_account_id, module, created_at DESC) WHERE sub_account_id IS NOT NULL;
CREATE INDEX audit_entries_sub_action ON audit_entries (sub_account_id, action, created_at DESC) WHERE sub_account_id IS NOT NULL;
CREATE INDEX audit_entries_sub_actor ON audit_entries (sub_account_id, actor_key, created_at DESC) WHERE sub_account_id IS NOT NULL;
CREATE INDEX audit_entries_document ON audit_entries (document_id, created_at DESC) WHERE document_id IS NOT NULL;
CREATE INDEX audit_entries_agency_module ON audit_entries (agency_id, module, created_at DESC);
CREATE INDEX audit_entries_agency_actor ON audit_entries (agency_id, actor_key, created_at DESC);
CREATE INDEX audit_entries_expires ON audit_entries (expires_at) WHERE expires_at IS NOT NULL;

-- AuditExport/{id}: "Export" on the Audit Logs screen (CSV in the files store under audit-exports/<scope>/<id>.csv).
CREATE TABLE audit_exports (
  id             text PRIMARY KEY,
  scope_key      text NOT NULL,             -- "<sub_account_id|agency_id>:<id>" of the page it is listed on
  scope_field    text NOT NULL,
  scope_value    text NOT NULL,
  agency_id      text,
  sub_account_id text,
  filters        jsonb NOT NULL DEFAULT '{}'::jsonb,
  time_zone      text,
  status         text NOT NULL DEFAULT 'queued',   -- queued | ready | failed
  row_count      integer NOT NULL DEFAULT 0,
  truncated      boolean NOT NULL DEFAULT false,
  error          text,
  file           jsonb,                     -- { path, name, size }
  created_by     jsonb,
  created_at     timestamptz NOT NULL DEFAULT now(),
  completed_at   timestamptz,
  expires_at     timestamptz
);
CREATE INDEX audit_exports_scope ON audit_exports (scope_key, created_at DESC);

-- SubAccountInvitations/{id}: invite links (createSubAccountInvite) and the one-use invitations sent to someone who
-- already belongs to another agency (kind "existing_login"). The token is a secret: it is only shown to admins.
CREATE TABLE sub_account_invitations (
  id               text PRIMARY KEY,
  token            text NOT NULL UNIQUE,
  sub_account_id   text NOT NULL,
  agency_id        text,
  role             text NOT NULL,
  permissions      jsonb NOT NULL DEFAULT '{}'::jsonb,
  status           text NOT NULL DEFAULT 'active',  -- active | exhausted | revoked
  max_uses         integer NOT NULL DEFAULT 1,      -- 0 = unlimited
  used_count       integer NOT NULL DEFAULT 0,
  used_by          jsonb NOT NULL DEFAULT '[]'::jsonb,
  restrict_email   citext,
  expires_at       timestamptz,
  kind             text,
  label            text,
  created_by_uid   text,
  data             jsonb NOT NULL DEFAULT '{}'::jsonb, -- sub_account_name, created_by_name, revoked_at, any other field
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sub_account_invitations_sub ON sub_account_invitations (sub_account_id, created_at DESC);

-- One-time codes and one-use change tokens (functions/src/lib/loginCodes.js + subAccountContact.js). Only hashes are
-- stored. purpose: "sa_contact_email" | "sa_contact_sms" | "sa_contact_token".
CREATE TABLE verification_codes (
  key          text PRIMARY KEY,            -- purpose|account|uid (codes) or purpose|sha256(token) (tokens)
  purpose      text NOT NULL,
  code_hash    text NOT NULL,
  data         jsonb NOT NULL DEFAULT '{}'::jsonb,
  tries        integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  expires_at   timestamptz NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX verification_codes_expires ON verification_codes (expires_at);

-- CustomValue/{id}: the sub-account's merge values ({{custom_values.<key>}}).
CREATE TABLE custom_values (
  id              text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  agency_id       text,
  name            text NOT NULL,
  key             text,
  value           text NOT NULL DEFAULT '',
  folder          text,
  data            jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX custom_values_sub ON custom_values (sub_account_id, lower(name));

-- ReportRollup/{acc}_{key}: running totals per sub-account and UTC day / quarter hour (functions/src/reporting/rollup.js,
-- vendored). `data` is the Firestore document without its key fields (contacts, calls, messages, appointments).
-- Rebuilt from contacts / activities / appointments by the worker, kept current from outbox events.
CREATE TABLE report_rollups (
  sub_account_id text NOT NULL,
  grain          text NOT NULL,             -- day | slot
  key            text NOT NULL,             -- YYYYMMDD | YYYYMMDDHHmm | 00000000 (undated)
  agency_id      text,
  data           jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (sub_account_id, grain, key)
);
-- {acc}_meta: when the totals were last rebuilt (version = ROLLUP_VERSION); state building while the worker rebuilds.
CREATE TABLE report_rollup_meta (
  sub_account_id text PRIMARY KEY,
  version        integer NOT NULL,
  state          text NOT NULL DEFAULT 'ready',   -- ready | building | stale
  records        jsonb,
  built_at       timestamptz,
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- Notification/{id} (the bell): the workflows module created the table; these are the fields the Firestore documents
-- also carry (read_at; anything else in `data`).
ALTER TABLE staff_notifications ADD COLUMN IF NOT EXISTS read_at timestamptz;
ALTER TABLE staff_notifications ADD COLUMN IF NOT EXISTS data jsonb NOT NULL DEFAULT '{}'::jsonb;
CREATE INDEX IF NOT EXISTS staff_notifications_unread ON staff_notifications (user_id, created_at DESC) WHERE NOT read;
