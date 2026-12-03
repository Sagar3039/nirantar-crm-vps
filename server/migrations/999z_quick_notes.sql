-- Quick Notes (the floating notepad and the dialer's "save to Quick Notes"): a person's own notes. Firestore QuickNote
-- (owner_uid) before Firebase-zero; server/src/records/quickNotes.js.
CREATE TABLE IF NOT EXISTS quick_notes (
  id          text PRIMARY KEY,
  owner_uid   text NOT NULL,
  text        text NOT NULL,
  data        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS quick_notes_owner ON quick_notes (owner_uid, created_at DESC);
