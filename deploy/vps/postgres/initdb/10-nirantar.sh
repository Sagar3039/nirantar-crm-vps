#!/usr/bin/env bash
# Runs ONCE, on first start with an empty data directory (docker-entrypoint-initdb.d).
# Creates the application role + database and the extensions the CRM uses.
# Re-runnable by hand: docker compose exec postgres bash /docker-entrypoint-initdb.d/10-nirantar.sh
set -euo pipefail
: "${APP_DB_NAME:=nirantar}" "${APP_DB_USER:=nirantar}"
: "${APP_DB_PASSWORD:?APP_DB_PASSWORD must be set (see /etc/nirantar/postgres.env)}"

psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d postgres \
  -v app_user="$APP_DB_USER" -v app_pw="$APP_DB_PASSWORD" -v app_db="$APP_DB_NAME" <<'EOSQL'
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', :'app_user', :'app_pw')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_user') \gexec
SELECT format('ALTER ROLE %I PASSWORD %L', :'app_user', :'app_pw') \gexec
SELECT format('CREATE DATABASE %I OWNER %I', :'app_db', :'app_user')
 WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = :'app_db') \gexec
EOSQL

# Extensions: in template1 (so scratch/test DBs get them) and in the app DB.
for db in template1 "$APP_DB_NAME"; do
  psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d "$db" <<'EOSQL'
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
EOSQL
done

# App role owns its public schema (PG15+ no longer grants CREATE on public to everyone).
psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d "$APP_DB_NAME" \
  -v app_user="$APP_DB_USER" <<'EOSQL'
SELECT format('ALTER SCHEMA public OWNER TO %I', :'app_user') \gexec
SELECT format('ALTER ROLE %I SET statement_timeout = %L', :'app_user', '60s') \gexec
EOSQL
echo "[initdb] nirantar role/db/extensions ready"
