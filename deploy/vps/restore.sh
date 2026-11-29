#!/usr/bin/env bash
# Restore a backup set made by backup.sh. Run as root on the VPS.
#
#   restore.sh test  [SET_DIR]          restore into a scratch DB, compare row counts with live, drop it
#   restore.sh into  SET_DIR DB TARGET  restore DB's dump into a NEW database TARGET (live DB untouched)
#   restore.sh files-test [SET_DIR]     unpack files.tar.gz into a scratch dir, compare with /srv/nirantar/files, remove it
#   restore.sh files SET_DIR TARGET     unpack files.tar.gz into a NEW directory TARGET (owners kept; live files untouched)
#
# SET_DIR defaults to the newest /srv/nirantar/backups/daily/*. Replacing the live DB is
# deliberately manual -- see README.md "Restore".
set -euo pipefail
ROOT=/srv/nirantar/backups
FILES_DIR=/srv/nirantar/files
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

files_into() { # set target-dir -> unpacks <target>/files
  local tarball="$1/files.tar.gz"
  [ -f "$tarball" ] || { echo "no $tarball (set made before files were backed up?)" >&2; exit 1; }
  ( cd "$1" && sha256sum -c --quiet SHA256SUMS ) || { echo "checksum mismatch in $1" >&2; exit 1; }
  [ ! -e "$2" ] || { echo "$2 exists; give a new directory" >&2; exit 1; }
  install -d -m 700 "$2"
  tar -C "$2" --same-owner -xpzf "$tarball"
}

files_list() { # dir -> one line per file "path<TAB>size<TAB>uid:gid<TAB>mode", then "sha256  path" lines (sorted)
  ( cd "$1" && find . -type f -printf '%P\t%s\t%U:%G\t%m\n' | LC_ALL=C sort \
      && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 -r sha256sum )
}

files_test() { # set
  local scratch="/srv/nirantar/.restore-files-test-$(date +%Y%m%d%H%M%S)"
  log "files: set=$1 scratch=$scratch"
  files_into "$1" "$scratch"
  files_list "$FILES_DIR" > /tmp/restore-files-live.txt
  files_list "$scratch/$(basename "$FILES_DIR")" > /tmp/restore-files-copy.txt
  if diff -q /tmp/restore-files-live.txt /tmp/restore-files-copy.txt >/dev/null; then
    FRESULT="PASS ($(grep -c "$(printf '	')" /tmp/restore-files-copy.txt) files, paths / sizes / owners / modes / sha256 identical)"
  else
    FRESULT="DIFF (files changed since backup, or restore incomplete):"; diff /tmp/restore-files-live.txt /tmp/restore-files-copy.txt | head -20 || true
  fi
  rm -rf -- "$scratch"
  log "files: $FRESULT; scratch dir removed"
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
    if [ -f "$SET/files.tar.gz" ]; then files_test "$SET"; fi
    ;;
  files-test)
    files_test "${2:-$(newest)}"
    ;;
  files)
    [ $# -eq 3 ] || { echo "usage: $0 files SET_DIR TARGET_DIR" >&2; exit 2; }
    files_into "$2" "$3"
    log "unpacked $2/files.tar.gz into $3 (live $FILES_DIR untouched; swap directories by hand with api + worker stopped)"
    ;;
  into)
    [ $# -eq 4 ] || { echo "usage: $0 into SET_DIR DB TARGET" >&2; exit 2; }
    restore_into "$2" "$3" "$4"
    log "restored $3 from $2 into new database $4"
    ;;
  *) sed -n '2,11p' "$0"; exit 2 ;;
esac
