#!/usr/bin/env bash
# One-time GlitchTip set-up on the VPS (run as root, after push.sh copied deploy/vps here). Idempotent.
#   sudo bash /opt/nirantar/deploy/glitchtip/setup.sh https://errors.inasuitcase.com
# 1. database role + database "glitchtip" in the existing PostgreSQL (random password)
# 2. /etc/nirantar/glitchtip.env (root 600): SECRET_KEY, DATABASE_URL, GLITCHTIP_DOMAIN, EMAIL_URL
# 3. GLITCHTIP_SITE_ADDRESS in /opt/nirantar/deploy/.env (Caddy site block) + Caddy recreated (env change)
# 4. docker compose up -d (migrations run on first start, ~1-2 min)
# Then: create the first user (docs/vps/MONITORING.md), a project, and put its DSN into api.env as SENTRY_DSN.
# Prints no secret.
set -euo pipefail
DOMAIN=${1:?usage: setup.sh https://errors.<brand-domain>}
case "$DOMAIN" in https://*) ;; *) echo "give the full https:// address" >&2; exit 2 ;; esac
HOSTNAME_ONLY=${DOMAIN#https://}; HOSTNAME_ONLY=${HOSTNAME_ONLY%%/*}
DEPLOY=/opt/nirantar/deploy
ENVF=/etc/nirantar/glitchtip.env
PG() { docker compose -f "$DEPLOY/docker-compose.yml" exec -T postgres "$@"; }

umask 077
if [ ! -f "$ENVF" ]; then
  pw=$(openssl rand -hex 24)
  {
    echo "SECRET_KEY=$(openssl rand -hex 32)"
    echo "DATABASE_URL=postgres://glitchtip:$pw@postgres:5432/glitchtip"
    echo "GLITCHTIP_DOMAIN=$DOMAIN"
    echo "EMAIL_URL=consolemail://"
  } > "$ENVF"
  chmod 600 "$ENVF"
  echo "wrote $ENVF"
fi
pw=$(sed -n 's#^DATABASE_URL=postgres://glitchtip:\([^@]*\)@.*#\1#p' "$ENVF")
[ -n "$pw" ] || { echo "no glitchtip password in $ENVF" >&2; exit 1; }
sed -i "s#^GLITCHTIP_DOMAIN=.*#GLITCHTIP_DOMAIN=$DOMAIN#" "$ENVF"

# role + database (password sent on stdin, never on a command line)
PG psql -U postgres -v ON_ERROR_STOP=1 -q -v pw="$pw" <<'SQL'
SELECT format('CREATE ROLE glitchtip LOGIN PASSWORD %L CONNECTION LIMIT 8', :'pw') WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'glitchtip') \gexec
SELECT format('ALTER ROLE glitchtip PASSWORD %L', :'pw') \gexec
SELECT 'CREATE DATABASE glitchtip OWNER glitchtip' WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'glitchtip') \gexec
SQL
echo "database glitchtip ready"

# Caddy site block (Caddyfile: {$GLITCHTIP_SITE_ADDRESS})
touch "$DEPLOY/.env"
if grep -q '^GLITCHTIP_SITE_ADDRESS=' "$DEPLOY/.env"; then
  sed -i "s#^GLITCHTIP_SITE_ADDRESS=.*#GLITCHTIP_SITE_ADDRESS=$HOSTNAME_ONLY#" "$DEPLOY/.env"
else
  echo "GLITCHTIP_SITE_ADDRESS=$HOSTNAME_ONLY" >> "$DEPLOY/.env"
fi

cd "$DEPLOY/glitchtip"
docker compose config -q
docker compose up -d
cd "$DEPLOY"
docker compose up -d --no-deps caddy   # picks up GLITCHTIP_SITE_ADDRESS (a 1-2 s blip on https)
echo "GlitchTip starting at $DOMAIN (first start runs migrations, 1-2 min): docker compose -p nirantar-glitchtip logs -f"
