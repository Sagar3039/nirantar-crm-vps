-- Media Storage outside sources on the VPS (src/files/mediaLibrary.js, the mediaLibrary callable of functions/src/media):
-- the Google Drive / Canva connection of each person in each sub-account (Firestore MediaConnection) and the OAuth
-- states of the consent popup (Firestore OAuthStates kind "media"). Tokens are sealed with CREDENTIALS_KEY
-- (src/lib/secretBox.js). The Canva app and the Picker key saved in Platform Settings live in app_platform_secrets 'media'.

CREATE TABLE IF NOT EXISTS media_connections (
  id                       text PRIMARY KEY,               -- <uid>_<sub account>_<provider>
  user_id                  text NOT NULL,
  sub_account_id           text NOT NULL,
  agency_id                text,
  provider                 text NOT NULL,                  -- drive | canva
  email                    text NOT NULL DEFAULT '',
  display_name             text NOT NULL DEFAULT '',
  status                   text NOT NULL DEFAULT 'connected', -- connected | needs_reauth
  last_error               text,
  refresh_token_enc        text,
  access_token_enc         text,
  access_token_expires_at  timestamptz,
  connected_at             timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS media_connections_account ON media_connections (sub_account_id, user_id);

CREATE TABLE IF NOT EXISTS media_oauth_states (
  state          text PRIMARY KEY,
  provider       text NOT NULL,
  user_id        text NOT NULL,
  sub_account_id text NOT NULL,
  agency_id      text,
  verifier       text NOT NULL,                          -- PKCE code verifier
  redirect_uri   text NOT NULL,
  return_url     text,
  expires_at     timestamptz NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS media_oauth_states_expires ON media_oauth_states (expires_at);
