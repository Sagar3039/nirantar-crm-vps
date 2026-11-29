-- Lead ads Page access tokens are sealed at rest with CREDENTIALS_KEY (src/lib/secretBox.js, AES-256-GCM, "v1.<iv>.<tag>.<data>"),
-- like the Twilio secrets: page_token (clear text, as in Firestore) is replaced by page_token_enc. The key lives only in
-- the environment, so SQL cannot re-seal existing rows: they lose their token here and the importer step `intake`
-- loads them again sealed (staging: migration/importer/to-vps.sh <export> --only intake). Production has no rows yet.
-- Rollback note: an older API finds no clear token and answers "the Page is no longer connected" (lead ads ingestion
-- is not live on the VPS yet).
ALTER TABLE lead_ads_pages ADD COLUMN IF NOT EXISTS page_token_enc text;
ALTER TABLE lead_ads_pages DROP COLUMN IF EXISTS page_token;
ALTER TABLE lead_ads_pages ADD CONSTRAINT lead_ads_pages_token_sealed CHECK (page_token_enc IS NULL OR page_token_enc LIKE 'v1.%');

-- form staff notification emails: the email dispatcher claims pending rows (src/events/formNotify.js)
CREATE INDEX IF NOT EXISTS form_submissions_notification ON form_submissions (created_at) WHERE notification IN ('pending', 'sending');
