#!/usr/bin/env bash
# Creates /etc/nirantar/*.env with generated secrets, ONLY if they don't exist.
# Never prints secret values. Run as root on the VPS.
set -euo pipefail
umask 077
DIR=/etc/nirantar
install -d -m 700 -o root -g root "$DIR"
gen() { openssl rand -hex 32; }

if [ ! -f "$DIR/postgres.env" ]; then
  APP_PW=$(gen)
  cat > "$DIR/postgres.env" <<EOF
# PostgreSQL superuser + application role passwords (generated $(date -Is))
POSTGRES_PASSWORD=$(gen)
APP_DB_PASSWORD=$APP_PW
EOF
  echo "created $DIR/postgres.env"
else
  echo "kept existing $DIR/postgres.env"
fi

if [ ! -f "$DIR/api.env" ]; then
  APP_PW=$(sed -n 's/^APP_DB_PASSWORD=//p' "$DIR/postgres.env")
  cat > "$DIR/api.env" <<EOF
# Environment for the api container (see server/src/config.js)
PORT=8080
HOST=0.0.0.0
DATABASE_URL=postgres://nirantar:$APP_PW@postgres:5432/nirantar
PG_POOL_MAX=20
CORS_ORIGINS=https://srv2214325.hstgr.cloud
LOG_LEVEL=info
NODE_ENV=production
# FIREBASE_PROJECT_ID=...           (read-only identity during migration)
# GOOGLE_APPLICATION_CREDENTIALS=/run/secrets/firestore-reader.json
EOF
  echo "created $DIR/api.env"
else
  echo "kept existing $DIR/api.env"
fi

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
chmod 600 "$DIR"/*.env
ls -l "$DIR"
