#!/usr/bin/env bash
# Restore a backup set made by backup.sh. Run as root on the VPS.
#
#   restore.sh test  [SET_DIR]          restore into a scratch DB, compare row counts with live, drop it
#   restore.sh into  SET_DIR DB TARGET  restore DB's dump into a NEW database TARGET (live DB untouched)
#
# SET_DIR defaults to the newest /srv/nirantar/backups/daily/*. Replacing the live DB is
# deliberately manual -- see README.md "Restore".
set -euo pipefail
ROOT=/srv/nirantar/backups
COMPOSE_DIR=/opt/nirantar/deploy
PG() { docker compose -f "$COMPOSE_DIR/docker-compose.yml" exec -T postgres "$@"; }
log() { printf '[restore] %s\n' "$*"; }
newest() { ls -1d "$ROOT"/daily/*/ | sort | tail -1 | sed 's:/$::'; }

restore_into() { # set db target
  local dump="$1/$2.dump"
  [ -f "$dump" ] || { echo "no $dump" >&2; exit 1; }
  ( cd "$1" && sha256sum -c --quiet SHA256SUMS ) || { echo "checksum mismatch in $1" >&2; exit 1; }
  PG psql -U postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"$3\" TEMPLATE template0"
  # --no-owner: objects owned by postgres in the scratch DB; roles come from globals.sql.gz
  PG pg_restore -U postgres -d "$3" --no-owner --exit-on-error -j 1 < "$dump"
}

counts() { # db -> "schema.table count" lines (exact counts)
  PG psql -U postgres -d "$1" -At -v ON_ERROR_STOP=1 <<'EOSQL'
SELECT format('SELECT %L || '' '' || count(*) FROM %I.%I;', n.nspname||'.'||c.relname, n.nspname, c.relname)
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE c.relkind IN ('r','p') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%'
 ORDER BY 1 \gexec
EOSQL
}

case "${1:-}" in
  test)
    SET="${2:-$(newest)}"
    DB=nirantar
    TGT="restore_test_$(date +%Y%m%d%H%M%S)"
    log "set=$SET db=$DB scratch=$TGT"
    t0=$(date +%s)
    restore_into "$SET" "$DB" "$TGT"
    log "restored in $(( $(date +%s) - t0 ))s"
    counts "$DB"  > /tmp/restore-live.txt
    counts "$TGT" > /tmp/restore-copy.txt
    if diff -q /tmp/restore-live.txt /tmp/restore-copy.txt >/dev/null; then
      RESULT="PASS ($(wc -l < /tmp/restore-copy.txt) tables, row counts identical)"
    else
      RESULT="DIFF (live changed since backup, or restore incomplete):"; diff /tmp/restore-live.txt /tmp/restore-copy.txt | head -20 || true
    fi
    PG psql -U postgres -d "$TGT" -Atc "SELECT 'extensions: '||string_agg(extname, ',' ORDER BY extname) FROM pg_extension"
    PG psql -U postgres -c "DROP DATABASE \"$TGT\"" >/dev/null
    log "$RESULT; scratch DB dropped"
    ;;
  into)
    [ $# -eq 4 ] || { echo "usage: $0 into SET_DIR DB TARGET" >&2; exit 2; }
    restore_into "$2" "$3" "$4"
    log "restored $3 from $2 into new database $4"
    ;;
  *) sed -n '2,9p' "$0"; exit 2 ;;
esac
