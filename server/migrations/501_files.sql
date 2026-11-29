-- Files on the VPS disk (DECISIONS.md #7, docs/vps/AUTH_STORAGE.md): every object keeps its Firebase Storage path
-- (accounts/<sub>/media/<folder>/<name>, users/<uid>/..., exports/..., support/...) under FILES_DIR, and is served by
-- GET /v1/files/<path> (src/files/routes.js). The bytes live on disk; this table only knows what the disk does not:
-- the content type, the size, who stored it, and a checksum. Objects copied from the Firebase mirror get their row
-- from the importer (storage manifest); a file without a row is still served (type from its extension).
CREATE TABLE stored_files (
  path           text PRIMARY KEY,                      -- object path, no leading slash, never ".."
  sub_account_id text,                                  -- accounts/<id>/... (null for users/, support/, ...)
  content_type   text NOT NULL DEFAULT 'application/octet-stream',
  size           bigint NOT NULL DEFAULT 0,
  sha256         text,
  md5            text,                                  -- Firebase mirror objects (manifest md5Hash, base64)
  created_by     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stored_files_account ON stored_files (sub_account_id, path);

-- Media Storage (Firestore MediaFolder / MediaFile, same field names in the API documents).
CREATE TABLE media_folders (
  id             text PRIMARY KEY,
  sub_account_id text NOT NULL,
  agency_id      text,
  name           text NOT NULL,
  parent         text NOT NULL DEFAULT 'root',          -- a folder id or "root"
  created_by     text,
  extra          jsonb NOT NULL DEFAULT '{}',
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX media_folders_account ON media_folders (sub_account_id, parent);

CREATE TABLE media_files (
  id               text PRIMARY KEY,
  sub_account_id   text NOT NULL,
  agency_id        text,
  name             text NOT NULL,
  folder           text NOT NULL DEFAULT 'root',
  storage_path     text,                                -- stored_files.path (the durable key)
  url              text,                                -- stable link: /api/v1/files/<storage_path> (never a signed URL)
  content_type     text NOT NULL DEFAULT 'application/octet-stream',
  size             bigint NOT NULL DEFAULT 0,
  width            integer,
  height           integer,
  duration         integer,
  poster_path      text,
  poster_url       text,
  tags             text[] NOT NULL DEFAULT '{}',
  source           text,                                -- upload | stock | url | drive | canva | ai | import
  uploaded_by      text,
  uploaded_by_name text,
  extra            jsonb NOT NULL DEFAULT '{}',         -- every other MediaFile field (attribution, drive_file_id, ...)
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX media_files_account ON media_files (sub_account_id, folder, created_at DESC);
CREATE INDEX media_files_path ON media_files (storage_path);

-- Live updates: the open Media Storage page re-reads the library when a teammate (or a server import) changes it.
CREATE TRIGGER media_files_outbox AFTER INSERT OR UPDATE OR DELETE ON media_files
  FOR EACH ROW EXECUTE FUNCTION crm_outbox_row('media_file');
CREATE TRIGGER media_folders_outbox AFTER INSERT OR UPDATE OR DELETE ON media_folders
  FOR EACH ROW EXECUTE FUNCTION crm_outbox_row('media_folder');
