#!/usr/bin/env bash
# Creates /etc/nirantar/*.env with generated secrets. Idempotent: a file or a key that already
# exists is kept as it is (only missing keys are added). Never prints secret values. Run as root.
#
#   postgres.env         POSTGRES_PASSWORD (superuser), APP_DB_PASSWORD (owner role nirantar)
#   db-roles.env         API_DB_PASSWORD, STAGING_OWNER_DB_PASSWORD, STAGING_API_DB_PASSWORD
#   api.env              production api + worker (runtime role nirantar_api)
#   migrate.env          production migrations (owner role nirantar)
#   staging-api.env      staging api + worker (runtime role nirantar_staging_api, PORT=8081)
#   staging-migrate.env  staging migrations (owner role nirantar_staging)
#   backup.env           off-server backup settings
set -euo pipefail
umask 077
DIR=/etc/nirantar
SITE=${SITE_ADDRESS:-srv2214325.hstgr.cloud}
install -d -m 700 -o root -g root "$DIR"
gen() { openssl rand -hex 32; }
get() { [ -f "$1" ] && sed -n "s/^$2=//p" "$1" | tail -1; }
# ensure FILE KEY VALUE: add KEY=VALUE when FILE has no KEY line (an existing value is never changed)
ensure() {
  touch "$1"
  if ! grep -q "^$2=" "$1"; then printf '%s=%s\n' "$2" "$3" >> "$1"; echo "added $2 to $1"; fi
}

if [ ! -f "$DIR/postgres.env" ]; then
  printf '# PostgreSQL superuser + owner role passwords (generated %s)\n' "$(date -Is)" > "$DIR/postgres.env"
fi
ensure "$DIR/postgres.env" POSTGRES_PASSWORD "$(gen)"
ensure "$DIR/postgres.env" APP_DB_PASSWORD "$(gen)"

[ -f "$DIR/db-roles.env" ] || printf '# Passwords of the other database roles (see deploy/vps/postgres/roles.sh)\n' > "$DIR/db-roles.env"
ensure "$DIR/db-roles.env" API_DB_PASSWORD "$(gen)"
ensure "$DIR/db-roles.env" STAGING_OWNER_DB_PASSWORD "$(gen)"
ensure "$DIR/db-roles.env" STAGING_API_DB_PASSWORD "$(gen)"

APP_PW=$(get "$DIR/postgres.env" APP_DB_PASSWORD)
API_PW=$(get "$DIR/db-roles.env" API_DB_PASSWORD)
STG_OWNER_PW=$(get "$DIR/db-roles.env" STAGING_OWNER_DB_PASSWORD)
STG_API_PW=$(get "$DIR/db-roles.env" STAGING_API_DB_PASSWORD)

# api.env (server/.env.example). Earlier versions pointed DATABASE_URL at the owner role:
# move it to the DML-only runtime role.
[ -f "$DIR/api.env" ] || printf '# Environment for the api + worker containers (see server/.env.example)\n' > "$DIR/api.env"
if grep -q '^DATABASE_URL=postgres://nirantar:' "$DIR/api.env"; then
  sed -i "s|^DATABASE_URL=postgres://nirantar:[^@]*@|DATABASE_URL=postgres://nirantar_api:$API_PW@|" "$DIR/api.env"
  echo "api.env: DATABASE_URL now uses the runtime role nirantar_api"
fi
ensure "$DIR/api.env" PORT 8080
ensure "$DIR/api.env" HOST 0.0.0.0
ensure "$DIR/api.env" DATABASE_URL "postgres://nirantar_api:$API_PW@postgres:5432/nirantar"
ensure "$DIR/api.env" PG_POOL_MAX 20
ensure "$DIR/api.env" CORS_ORIGINS "https://$SITE"
ensure "$DIR/api.env" LOG_LEVEL info
ensure "$DIR/api.env" NODE_ENV production
# Firebase Auth stays the identity provider: ID tokens are verified with Google's public keys (read-only).
ensure "$DIR/api.env" FIREBASE_PROJECT_ID nirantarcrm
ensure "$DIR/api.env" STREAM_SECRET "$(gen)"
ensure "$DIR/api.env" METRICS_TOKEN "$(gen)"
ensure "$DIR/api.env" RESTRICT_ASSIGNED_CONTACTS false
# Conversations: AES-256-GCM key for the Twilio secrets stored in PostgreSQL (never rotate by overwriting: see
# server/src/lib/secretBox.js), and the public URL Twilio calls (webhook signatures are checked against it).
ensure "$DIR/api.env" CREDENTIALS_KEY "$(gen)"
ensure "$DIR/api.env" PUBLIC_BASE_URL "https://$SITE"
# Public URL of this API (inbound workflow webhook URLs shown in the builder).
ensure "$DIR/api.env" PUBLIC_API_URL "https://$SITE/api"
# Browser push (Web Push / VAPID, server/src/push): one P-256 key pair per environment, made here once and kept (a new
# public key makes every browser switch push on again). VAPID_SUBJECT: the platform owner's contact for the push services.
b64u() { base64 -w0 | tr '+/' '-_' | tr -d '='; }
vapid() {
  if grep -q '^VAPID_PRIVATE_KEY=' "$1"; then return; fi
  if grep -q '^VAPID_PUBLIC_KEY=' "$1"; then echo "$1 has VAPID_PUBLIC_KEY without VAPID_PRIVATE_KEY: fix it by hand" >&2; return; fi
  local pem
  pem=$(openssl ecparam -name prime256v1 -genkey -noout)
  ensure "$1" VAPID_PRIVATE_KEY "$(printf '%s\n' "$pem" | openssl ec -outform DER 2>/dev/null | tail -c +8 | head -c 32 | b64u)"
  ensure "$1" VAPID_PUBLIC_KEY "$(printf '%s\n' "$pem" | openssl ec -pubout -outform DER 2>/dev/null | tail -c 65 | b64u)"
}
vapid "$DIR/api.env"
ensure "$DIR/api.env" VAPID_SUBJECT "mailto:${VAPID_CONTACT:-admin@$SITE}"

[ -f "$DIR/migrate.env" ] || printf '# Production migrations (owner role)\n' > "$DIR/migrate.env"
ensure "$DIR/migrate.env" DATABASE_URL "postgres://nirantar:$APP_PW@postgres:5432/nirantar"

[ -f "$DIR/staging-api.env" ] || printf '# Environment for the STAGING api + worker containers\n' > "$DIR/staging-api.env"
ensure "$DIR/staging-api.env" PORT 8081
ensure "$DIR/staging-api.env" HOST 0.0.0.0
ensure "$DIR/staging-api.env" DATABASE_URL "postgres://nirantar_staging_api:$STG_API_PW@postgres:5432/nirantar_staging"
ensure "$DIR/staging-api.env" PG_POOL_MAX 5
ensure "$DIR/staging-api.env" CORS_ORIGINS "https://$SITE,http://localhost:5173"
ensure "$DIR/staging-api.env" LOG_LEVEL info
ensure "$DIR/staging-api.env" NODE_ENV staging
# Staging-only test sign-in for load tests (server/src/auth/stagingTestAuth.js): off until STAGING_TEST_AUTH_UIDS names uids.
ensure "$DIR/staging-api.env" STAGING_TEST_AUTH_SECRET "$(gen)"
ensure "$DIR/staging-api.env" STAGING_TEST_AUTH_UIDS ""
ensure "$DIR/staging-api.env" FIREBASE_PROJECT_ID nirantarcrm
ensure "$DIR/staging-api.env" STREAM_SECRET "$(gen)"
ensure "$DIR/staging-api.env" METRICS_TOKEN "$(gen)"
ensure "$DIR/staging-api.env" RESTRICT_ASSIGNED_CONTACTS false
ensure "$DIR/staging-api.env" CREDENTIALS_KEY "$(gen)"
ensure "$DIR/staging-api.env" PUBLIC_BASE_URL "https://$SITE/staging"
ensure "$DIR/staging-api.env" PUBLIC_API_URL "https://$SITE/staging/api"
vapid "$DIR/staging-api.env"
ensure "$DIR/staging-api.env" VAPID_SUBJECT "mailto:${VAPID_CONTACT:-admin@$SITE}"
# Staging holds a copy of real customer data and real Twilio / SES credentials: workflows, scheduled messages and
# form notifications never text or email anyone from here (a person's own send from the staging inbox still works).
ensure "$DIR/staging-api.env" AUTOMATED_SENDS off

[ -f "$DIR/staging-migrate.env" ] || printf '# Staging migrations (owner role)\n' > "$DIR/staging-migrate.env"
ensure "$DIR/staging-migrate.env" DATABASE_URL "postgres://nirantar_staging:$STG_OWNER_PW@postgres:5432/nirantar_staging"

if [ ! -f "$DIR/backup.env" ]; then
  cat > "$DIR/backup.env" <<'EOF'
# Off-server backup copy. Leave RCLONE_REMOTE empty to keep backups local only.
# Example after `rclone config` (config lives in /root/.config/rclone/rclone.conf):
#   RCLONE_REMOTE=b2:nirantar-backups/pg
RCLONE_REMOTE=
KEEP_DAILY=14
KEEP_WEEKLY=8
EOF
  echo "created $DIR/backup.env"
fi
chown root:root "$DIR"/*.env
chmod 600 "$DIR"/*.env
ls -l "$DIR"
