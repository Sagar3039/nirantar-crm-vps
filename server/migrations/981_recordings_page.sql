-- Call recordings page on PostgreSQL (functions/src/recordings.js + lib/callRecording.js parity): list / filter /
-- stats, delete (Twilio first), legal hold, the daily retention sweep and the stuck-recording reconcile.
-- The settings stay on sub_accounts.settings (call_recording_mode / _notice / _notice_text / _retention_days).

-- Last 10 digits of the two numbers (callRecording.phoneKeys: >= 7 digits, client: / sip: identities ignored), so a
-- phone search is one index lookup like Firestore's `phone_keys array-contains`.
ALTER TABLE call_recordings ADD COLUMN phone_keys text[] GENERATED ALWAYS AS (array_remove(ARRAY[
  CASE WHEN coalesce(from_number, '') !~* '^(client|sip):' AND length(regexp_replace(coalesce(from_number, ''), '\D', '', 'g')) >= 7
       THEN right(regexp_replace(from_number, '\D', '', 'g'), 10) END,
  CASE WHEN coalesce(to_number, '') !~* '^(client|sip):' AND length(regexp_replace(coalesce(to_number, ''), '\D', '', 'g')) >= 7
       THEN right(regexp_replace(to_number, '\D', '', 'g'), 10) END
], NULL)) STORED;

CREATE INDEX call_recordings_phone_keys ON call_recordings USING gin (phone_keys);
CREATE INDEX call_recordings_kind ON call_recordings (sub_account_id, kind, created_at DESC);
CREATE INDEX call_recordings_contact ON call_recordings (sub_account_id, contact_id, created_at DESC) WHERE contact_id IS NOT NULL;
CREATE INDEX call_recordings_agent ON call_recordings (sub_account_id, agent_uid, created_at DESC) WHERE agent_uid IS NOT NULL;
-- reconcileStuckRecordings: pending statuses older than 24 h
CREATE INDEX call_recordings_pending ON call_recordings (updated_at) WHERE status IN ('in-progress', 'paused', 'processing');
-- the retention sweep pages one sub-account by (created_at, recording_sid)
CREATE INDEX call_recordings_sweep ON call_recordings (sub_account_id, created_at, recording_sid);

-- Small named cursors / state documents of the messaging workers (CallRecordingMarker/sweep_retention, ...).
CREATE TABLE IF NOT EXISTS messaging_state (
  id          text PRIMARY KEY,
  data        jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
