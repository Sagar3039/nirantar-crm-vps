#!/usr/bin/env bash
# Staging's database in its own capped container, and staging on demand (docs/vps/STAGING.md). Run as root on the VPS.
#
#   staging-db.sh status          where nirantar_staging lives, sizes, containers, paused or not (read-only)
#   staging-db.sh move            copy nirantar_staging from production's postgres into staging-postgres
#                                 (staging/docker-compose.yml, 1 GB / 1.5 CPU cap) and point staging at it.
#                                 Staging is down for the copy (~5-10 min for 2.6 GB); production is untouched
#                                 apart from one pg_dump read of the staging database.
#   staging-db.sh back            undo `move`: staging uses production's copy again (writes made since `move` stay
#                                 only in staging-postgres). Only with a staging compose file that still has
#                                 production's "backend" network: the isolated one (health/staging-isolation) cannot
#                                 reach production's postgres at all, so revert that first.
#   staging-db.sh drop-old --yes  after `move` has run for a while: drop the old nirantar_staging in production's
#                                 cluster (frees ~2.6 GB of disk and its pg_stat_statements entries). Not undoable.
#   staging-db.sh pause           stop staging (api, worker and, once moved, its postgres): 0 CPU / RAM while unused
#   staging-db.sh resume          start it again and wait until /staging/api/healthz answers
#
# Secrets stay in /etc/nirantar (never printed). Passwords go to psql on stdin through postgres/roles.sh.
set -euo pipefail
# SDB_*: tests only (server/test/staging-db.test.js)
DEPLOY=${SDB_DEPLOY:-/opt/nirantar/deploy}
ETC=${SDB_ETC:-/etc/nirantar}
STATE_DIR=${SDB_STATE_DIR:-/var/lib/nirantar}
DATA=${SDB_DATA:-/srv/nirantar/pg-staging/data}
WAIT=${SDB_WAIT:-180}
MARK=$ETC/staging-own-pg
PAUSED=$STATE_DIR/staging.paused
ENVS=("$ETC/staging-api.env" "$ETC/staging-migrate.env")
DB=nirantar_staging

log() { printf '[staging-db] %s\n' "$*"; }
die() { printf '[staging-db] %s\n' "$*" >&2; exit 1; }
prod() { docker compose -f "$DEPLOY/docker-compose.yml" "$@"; }
stg() { docker compose -f "$DEPLOY/staging/docker-compose.yml" --profile ownpg "$@"; }
PROD_PSQL() { prod exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U postgres "$@"; }
STG_PSQL() { stg exec -T staging-postgres psql -X -q -v ON_ERROR_STOP=1 -U postgres "$@"; }
own() { [ -e "$MARK" ]; }
# the staging compose file no longer joins production's backend network (docs/vps/STAGING.md "Network isolation")
isolated() { ! grep -q 'name: nirantar_backend' "$DEPLOY/staging/docker-compose.yml"; }

wait_healthy() { # compose-fn service
  local i id st
  for ((i = 0; i < WAIT; i += 2)); do
    id=$("$1" ps -q "$2" | head -1)
    st=$([ -n "$id" ] && docker inspect --format '{{.State.Health.Status}}' "$id" 2>/dev/null || true)
    [ "$st" = healthy ] && return 0
    sleep 2
  done
  return 1
}

# row counts of the biggest tables + number of tables, to compare the copy with the original
fingerprint() { # psql-fn
  "$1" -d "$DB" -At <<'EOSQL'
SELECT 'tables ' || count(*) FROM pg_tables WHERE schemaname = 'public';
SELECT 'migrations ' || count(*) FROM public.schema_migrations;
SELECT 'contacts ' || count(*) FROM public.contacts;
SELECT 'activities ' || count(*) FROM public.activities;
SELECT 'audit_entries ' || count(*) FROM public.audit_entries;
EOSQL
}

# staging env files: postgres:5432 <-> staging-postgres:5432 in DATABASE_URL (values never printed)
check_env() { # host
  local f
  for f in "${ENVS[@]}"; do
    [ -f "$f" ] || die "missing $f"
    grep -q "^DATABASE_URL=.*@$1:5432/$DB" "$f" || die "$f: DATABASE_URL does not point at $1:5432/$DB; nothing changed"
  done
}
point_env() { # from-host to-host
  local f
  check_env "$1"
  for f in "${ENVS[@]}"; do
    cp -p "$f" "$f.before-$2"
    sed -i "s#^\(DATABASE_URL=.*@\)$1:5432/$DB#\1$2:5432/$DB#" "$f"
  done
}

restart_staging() {
  stg up -d --no-deps --force-recreate staging-api staging-worker >/dev/null
  wait_healthy stg staging-api || die "staging-api not healthy after ${WAIT}s (journalctl -t staging-api)"
}

cmd_status() {
  if own; then echo "nirantar_staging: own container staging-postgres ($DATA)"; else echo "nirantar_staging: in production's postgres"; fi
  [ -e "$PAUSED" ] && echo "staging: PAUSED since $(cat "$PAUSED")" || echo "staging: running"
  stg ps --format 'table {{.Name}}\t{{.Status}}' || true
  if own; then STG_PSQL -d postgres -Atc "SELECT 'staging-postgres size ' || pg_size_pretty(pg_database_size('$DB'))" || true; fi
  PROD_PSQL -d postgres -Atc "SELECT 'production cluster copy ' || coalesce((SELECT pg_size_pretty(pg_database_size('$DB')) FROM pg_database WHERE datname = '$DB'), 'none')" || true
}

cmd_move() {
  own && die "already moved ($MARK exists); see: staging-db.sh status"
  [ -e "$PAUSED" ] && die "staging is paused; run staging-db.sh resume first"
  check_env postgres
  if isolated; then
    docker network inspect nirantar_staging_web >/dev/null 2>&1       || die "network nirantar_staging_web is missing: push the compose files first (deploy/vps/push.sh); nothing changed"
  fi
  local before after
  local owner=${SDB_DATA_OWNER-999}   # postgres uid in the image; empty in tests
  mkdir -p "$DATA"
  chmod 700 "$DATA" 2>/dev/null || true
  [ -z "$owner" ] || chown "$owner:$owner" "$DATA"
  [ -z "$(ls -A "$DATA" 2>/dev/null)" ] || die "$DATA is not empty (an earlier attempt?); move it away first"

  log "stopping staging-api and staging-worker (staging is down until the end)"
  stg stop staging-api staging-worker >/dev/null
  before=$(fingerprint PROD_PSQL) || die "cannot read $DB in production's postgres (staging-db.sh resume to start staging again)"
  log "starting staging-postgres"
  stg up -d staging-postgres >/dev/null
  wait_healthy stg staging-postgres || die "staging-postgres not healthy after ${WAIT}s; staging still points at production's copy (staging-db.sh resume)"

  log "roles + empty database in staging-postgres"
  STG_PSQL -d postgres <<EOSQL
SELECT format('CREATE ROLE %I LOGIN', r) FROM unnest(ARRAY['nirantar_staging','nirantar_staging_api']) r
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) \gexec
CREATE DATABASE $DB OWNER nirantar_staging TEMPLATE template0;
EOSQL
  log "copying $DB (pg_dump from production's postgres | pg_restore into staging-postgres)"
  local t0; t0=$(date +%s)
  set +e
  prod exec -T postgres pg_dump -U postgres -Fc -Z 1 "$DB" | stg exec -T staging-postgres pg_restore -U postgres -d "$DB" --exit-on-error -j 1
  local rc=("${PIPESTATUS[@]}")
  set -e
  [ "${rc[0]}" = 0 ] && [ "${rc[1]}" = 0 ] || die "copy failed (pg_dump ${rc[0]}, pg_restore ${rc[1]}); staging still points at production's copy. Clean up: docker compose -f staging/docker-compose.yml --profile ownpg rm -sf staging-postgres; rm -rf $DATA; then staging-db.sh resume"
  log "copied in $(( $(date +%s) - t0 ))s"
  STG_PSQL -d "$DB" -c "ANALYZE" >/dev/null

  after=$(fingerprint STG_PSQL)
  [ "$before" = "$after" ] || die "copy differs from the original:
$(diff <(echo "$before") <(echo "$after") || true)
staging still points at production's copy"
  echo "$after" | sed 's/^/  /'

  log "passwords + grants (roles.sh, staging part in staging-postgres)"
  ROLES_STAGING_OWN=1 "$DEPLOY/postgres/roles.sh"

  log "pointing staging at staging-postgres"
  point_env postgres staging-postgres
  touch "$MARK"
  restart_staging
  log "done: staging runs on staging-postgres. Production's old copy stays until: staging-db.sh drop-old --yes"
}

cmd_back() {
  own || die "not moved; nothing to undo"
  isolated && die "staging is isolated from production's network and could not reach production's postgres; deploy a staging compose file with the backend network first (git revert of health/staging-isolation), then run back"
  [ -e "$PAUSED" ] && die "staging is paused; run staging-db.sh resume first"
  PROD_PSQL -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname = '$DB'" | grep -q 1 \
    || die "production's postgres has no $DB any more (drop-old ran); restore it from a backup first"
  point_env staging-postgres postgres
  rm -f "$MARK"
  restart_staging
  stg stop staging-postgres >/dev/null
  log "staging uses production's copy again; staging-postgres stopped (data kept in $DATA)"
}

cmd_drop_old() {
  own || die "staging still uses production's copy; refusing"
  [ "${1:-}" = --yes ] || die "this drops $DB in production's postgres for good; run: staging-db.sh drop-old --yes"
  local age; age=$(( ($(date +%s) - $(stat -c %Y "$MARK")) / 86400 ))
  [ "$age" -ge "${SDB_MIN_DAYS:-7}" ] || die "moved only $age day(s) ago; wait ${SDB_MIN_DAYS:-7} days so 'back' stays possible"
  PROD_PSQL -d postgres -Atc "SELECT pg_size_pretty(pg_database_size('$DB'))" | sed "s/^/[staging-db] dropping $DB in production's postgres: /"
  PROD_PSQL -d postgres -c "DROP DATABASE IF EXISTS $DB WITH (FORCE)"
  log "dropped; staging roles stay in production's cluster with CONNECT on nothing"
}

cmd_pause() {
  [ -e "$PAUSED" ] && { log "already paused since $(cat "$PAUSED")"; return 0; }
  mkdir -p "$STATE_DIR"
  date -Is > "$PAUSED"
  stg stop staging-api staging-worker >/dev/null
  own && stg stop staging-postgres >/dev/null
  log "staging paused (health.sh reports it as paused, not down). staging-db.sh resume to start it"
}

cmd_resume() {
  own || ! isolated || die "staging is isolated but its database is still in production's postgres: run staging-db.sh move"
  if own; then
    stg up -d staging-postgres >/dev/null
    wait_healthy stg staging-postgres || die "staging-postgres not healthy after ${WAIT}s"
  fi
  stg up -d --no-deps staging-api staging-worker >/dev/null
  wait_healthy stg staging-api || die "staging-api not healthy after ${WAIT}s"
  rm -f "$PAUSED"
  log "staging running"
}

case "${1:-}" in
  status) cmd_status ;;
  move) cmd_move ;;
  back) cmd_back ;;
  drop-old) cmd_drop_old "${2:-}" ;;
  pause) cmd_pause ;;
  resume) cmd_resume ;;
  *) sed -n '2,17p' "$0"; exit 2 ;;
esac
