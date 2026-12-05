#!/usr/bin/env bash
# Nightly PostgreSQL backup (run by nirantar-backup.timer, 02:30 IST). Run as root.
#  - pg_dump custom format (-Fc, zstd compressed) of every non-template DB except 'postgres'
#  - roles/globals via pg_dumpall --globals-only (gzip)
#  - each dump is verified with pg_restore --list before it is kept
#  - the files directory (/srv/nirantar/files: Media Storage, uploads, the Storage mirror) as files.tar.gz in the same
#    set (verified with tar -t, owners / modes kept), so it rotates with the dumps
#  - rotation: KEEP_DAILY daily + KEEP_WEEKLY weekly (Sunday) sets under /srv/nirantar/backups
#  - optional off-server copy with rclone when RCLONE_REMOTE is set in /etc/nirantar/backup.env
set -euo pipefail

ROOT=/srv/nirantar/backups
FILES_DIR=/srv/nirantar/files
COMPOSE_DIR=/opt/nirantar/deploy
STATE=/var/lib/nirantar/backup.last
KEEP_DAILY=14
KEEP_WEEKLY=8
RCLONE_REMOTE=
REMOTE_KEEP_DAYS=90
# shellcheck disable=SC1091
[ -f /etc/nirantar/backup.env ] && . /etc/nirantar/backup.env

log() { printf '[backup] %s\n' "$*"; }
fail() { log "FAILED: $*"; mkdir -p "$(dirname "$STATE")"; echo "FAIL $(date -Is) $*" > "$STATE"; exit 1; }
trap 'fail "line $LINENO"' ERR

exec 9>/run/nirantar-backup.lock
flock -n 9 || { log "another backup is running"; exit 0; }

umask 077
install -d -m 700 "$ROOT/daily" "$ROOT/weekly"
PG() { docker compose -f "$COMPOSE_DIR/docker-compose.yml" exec -T postgres "$@"; }

STAMP=$(date +%Y%m%d-%H%M)
SET="$ROOT/daily/$STAMP"
TMP="$ROOT/.tmp-$STAMP"
rm -rf "$TMP"; mkdir -p "$TMP"

PG pg_isready -q -U postgres || fail "postgres not ready"

DBS=$(PG psql -U postgres -Atc "SELECT datname FROM pg_database WHERE NOT datistemplate AND datname <> 'postgres' AND datname NOT LIKE 'restore_test_%' ORDER BY 1")
[ -n "$DBS" ] || fail "no databases found"

PG pg_dumpall -U postgres --globals-only | gzip -6 > "$TMP/globals.sql.gz"

for db in $DBS; do
  out="$TMP/$db.dump"
  PG pg_dump -U postgres -d "$db" -Fc -Z zstd:6 > "$out"
  # verify the archive is readable (TOC parse) before keeping it
  PG pg_restore --list < "$out" > /dev/null || fail "pg_restore --list failed for $db"
  log "$db: $(du -h "$out" | cut -f1)"
done
# files: one tar per run (gzip); exit 1 = "a file changed while being read" (an upload during the run) is accepted
if [ -d "$FILES_DIR" ]; then
  rc=0
  tar -C "$(dirname "$FILES_DIR")" --warning=no-file-changed -czf "$TMP/files.tar.gz" "$(basename "$FILES_DIR")" || rc=$?
  [ "$rc" -le 1 ] || fail "tar of $FILES_DIR failed ($rc)"
  NFILES=$(tar -tzf "$TMP/files.tar.gz" | grep -vc '/$' || true)
  log "files: $(du -h "$TMP/files.tar.gz" | cut -f1), $NFILES files"
else
  log "files: $FILES_DIR missing, skipped"
  NFILES=0
fi
( cd "$TMP" && sha256sum -- * > SHA256SUMS )
mv "$TMP" "$SET"

# weekly: Sunday's set is hard-linked into weekly/ (no extra disk)
if [ "$(date +%u)" = 7 ]; then
  cp -al "$SET" "$ROOT/weekly/$STAMP"
fi

prune() { # dir keep
  local n=0
  for d in $(ls -1d "$1"/*/ 2>/dev/null | sort -r); do
    n=$((n+1)); [ "$n" -gt "$2" ] && rm -rf -- "$d"
  done
  return 0
}
prune "$ROOT/daily" "$KEEP_DAILY"
prune "$ROOT/weekly" "$KEEP_WEEKLY"

if [ -n "${RCLONE_REMOTE:-}" ]; then
  # Only tonight's set goes off-server (~330 MB), not every set kept locally; the remote keeps REMOTE_KEEP_DAYS.
  log "copying $SET to $RCLONE_REMOTE"
  rclone copy "$SET" "${RCLONE_REMOTE%/}/daily/$(basename "$SET")" --transfers 2 --retries 5 --low-level-retries 10 \
    || fail "rclone copy failed"
  rclone delete "$RCLONE_REMOTE" --min-age "${REMOTE_KEEP_DAYS}d" --rmdirs || log "warning: remote prune failed"
  OFFSITE="offsite=$RCLONE_REMOTE"
else
  OFFSITE="offsite=NOT-CONFIGURED"
fi

mkdir -p "$(dirname "$STATE")"
echo "OK $(date -Is) $SET $(du -sh "$SET" | cut -f1) files=$NFILES $OFFSITE" > "$STATE"
log "done: $SET ($OFFSITE)"
