-- Tenancy extras on the VPS (docs/vps/ADMIN.md): BrandSettings, AccessRequest, AccountExport (data rights) and
-- AccountSnapshot (snapshots / sub-account templates). Same documents as Firestore, kept in `doc`.

-- BrandSettings/{sub_account_id}: the brand board (colours, voice, fonts). One per sub-account.
CREATE TABLE IF NOT EXISTS brand_settings (
  id             text PRIMARY KEY,                  -- = sub_account_id (the Firestore doc id)
  sub_account_id text NOT NULL,
  doc            jsonb NOT NULL DEFAULT '{}',
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- AccessRequest/{id}: "Request access" / "Ask to upgrade" (access/requestAccess.js). Server-written only; the
-- recipients, the requester and platform admins read them. id = <uid>_<sub-account | agency>_<kind>_<key>.
CREATE TABLE IF NOT EXISTS access_requests (
  id             text PRIMARY KEY,
  sub_account_id text,                              -- NULL = agency-level
  agency_id      text,
  requester_uid  text NOT NULL,
  status         text NOT NULL DEFAULT 'pending',   -- pending | granted | dismissed
  recipients     text[] NOT NULL DEFAULT '{}',
  doc            jsonb NOT NULL DEFAULT '{}',       -- the AccessRequest document as Firebase writes it
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS access_requests_recipients ON access_requests USING gin (recipients) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS access_requests_requester ON access_requests (requester_uid, created_at DESC);

-- AccountExport/{id}: a full workspace export job (dataRights/exportService.js); the zip is in the files store
-- under exports/<sub_account_id>/<id>/ (private path, 15-minute signed download link).
CREATE TABLE IF NOT EXISTS account_exports (
  id             text PRIMARY KEY,
  sub_account_id text NOT NULL,
  doc            jsonb NOT NULL DEFAULT '{}',
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS account_exports_account ON account_exports (sub_account_id, created_at DESC);

-- AccountSnapshot/{id}: agency snapshots (snapshots.js), a document-store table (951_apps_docstore.sql shape) so the
-- vendored snapshots service reads and writes it unchanged. Agency-level: sub_account_id stays NULL (no outbox rows).
DO $$
BEGIN
  IF to_regclass('app_account_snapshots') IS NULL THEN
    PERFORM crm_docstore_create('app_account_snapshots', 'account_snapshot');
  END IF;
END $$;

-- Folder/{id} of custom fields (Settings > Custom Fields folders; customSchema save_folder / seed_defaults). Workflow
-- folders share the Firestore collection but have no table on the VPS yet (folder_type 'workflow' stays in doc).
CREATE TABLE IF NOT EXISTS custom_field_folders (
  id             text PRIMARY KEY,
  sub_account_id text NOT NULL,
  name           text NOT NULL DEFAULT '',
  object_type    text,                              -- Contact | Opportunity | Business
  doc            jsonb NOT NULL DEFAULT '{}',       -- every other field of the document
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS custom_field_folders_account ON custom_field_folders (sub_account_id, lower(name));
CREATE INDEX IF NOT EXISTS custom_field_defs_account_name ON custom_field_defs (sub_account_id, lower(name));
