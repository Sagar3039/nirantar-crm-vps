#!/usr/bin/env bash
# Point-in-time recovery with wal-g and Backblaze B2 (docs/vps/PITR.md). Run as root on the VPS.
#
#   walg.sh install [--no-backup]  wal-g binary (pinned release, sha256 checked) into /opt/nirantar/walg, settings file
#                              /etc/nirantar/walg/walg.env from /etc/nirantar/walg-b2.env (the owner's B2 key) plus a
#                              new encryption key; then the first base backup. Idempotent.
#   walg.sh backup             base backup (full on Sunday or when none exists, delta otherwise) + retention.
#                              Run daily by nirantar-pitr-backup.timer; exits 0 quietly when PITR is not configured.
#   walg.sh status             backups in the bucket, archiver state, the newest archived segment.
#   walg.sh restore-test [TIME]  restore the newest base backup + WAL (up to TIME, e.g. "2026-12-06 14:00:00+05:30",
#                              default: everything archived) into a scratch PostgreSQL container with archiving OFF,
#                              report the last replayed transaction (= real data-loss window) and row counts vs live,
#                              then remove it. Live database untouched.
#   walg.sh restore-to DIR TIME  the same restore into a NEW data directory DIR, left stopped and ready, for a real
#                              recovery (the swap is manual: docs/vps/PITR.md "Recover to a point in time").
set -euo pipefail
WALG_VERSION=v3.0.10
WALG_ASSET=wal-g-pg-24.04-amd64
# sha256 of the release asset as published by GitHub (release digest), checked before the binary is installed
WALG_SHA256=481204eec9ca4418be345eea39da8dc6ff9cbcb16c7c259294b50477dc62f377
BIN_DIR=/opt/nirantar/walg
CONF_DIR=/etc/nirantar/walg
CONF=$CONF_DIR/walg.env
B2_ENV=/etc/nirantar/walg-b2.env
DEPLOY=/opt/nirantar/deploy
STATE=/var/lib/nirantar/pitr.last
GAP=/srv/nirantar/pg/data/pitr_gap   # written by postgres/wal/archive-wal.sh when it gave segments up (disk guard)
KEEP_FULL=${KEEP_FULL:-2}            # full backups (with their deltas) kept: 2 weekly chains = 8-14 days of PITR
PG_UID=999                           # "postgres" in the postgres:17 image
log() { printf '[pitr] %s\n' "$*"; }
die() { log "FAILED: $*"; mkdir -p "$(dirname "$STATE")"; echo "FAIL $(date -Is) $*" > "$STATE"; exit 1; }
PGX() { docker compose -f "$DEPLOY/docker-compose.yml" exec -T -u postgres postgres "$@"; }
WALG() { PGX /etc/postgresql/wal/walg-run.sh "$@"; }
configured() { [ -s "$CONF" ] && [ -x "$BIN_DIR/wal-g" ]; }

install_walg() {
  install -d -m 755 "$BIN_DIR"
  if [ -x "$BIN_DIR/wal-g" ] && [ "$(sha256sum "$BIN_DIR/wal-g" | cut -d' ' -f1)" = "$WALG_SHA256" ]; then
    log "wal-g $WALG_VERSION already installed"
  else
    local tmp; tmp=$(mktemp)
    curl -fsSL -m 300 -o "$tmp" "https://github.com/wal-g/wal-g/releases/download/$WALG_VERSION/$WALG_ASSET"
    echo "$WALG_SHA256  $tmp" | sha256sum -c --quiet - || { rm -f "$tmp"; die "wal-g download checksum mismatch"; }
    install -m 755 "$tmp" "$BIN_DIR/wal-g"; rm -f "$tmp"
    log "installed wal-g $WALG_VERSION"
  fi
  # it runs inside the postgres container (Debian, glibc): prove it starts there
  docker run --rm -u postgres -v "$BIN_DIR:/opt/walg:ro" --entrypoint /opt/walg/wal-g postgres:17 --version >/dev/null \n    || die "wal-g does not start in the postgres:17 image"

  [ -s "$B2_ENV" ] || die "$B2_ENV missing: the owner creates it (docs/vps/PITR.md, step 3)"
  # shellcheck disable=SC1090
  . "$B2_ENV"
  for v in B2_KEY_ID B2_APPLICATION_KEY B2_BUCKET B2_REGION; do [ -n "${!v:-}" ] || die "$v missing in $B2_ENV"; done
  install -d -m 700 -o $PG_UID -g $PG_UID "$CONF_DIR"
  local key
  key=$(sed -n 's/^WALG_LIBSODIUM_KEY=//p' "$CONF" 2>/dev/null || true)
  [ -n "$key" ] || key=$(openssl rand -hex 32)
  umask 077
  cat > "$CONF.new" <<EOF
# wal-g settings (walg.sh install writes this; edit $B2_ENV instead). Read inside the postgres container.
WALG_S3_PREFIX=s3://$B2_BUCKET/nirantar-pg17
AWS_ACCESS_KEY_ID=$B2_KEY_ID
AWS_SECRET_ACCESS_KEY=$B2_APPLICATION_KEY
AWS_ENDPOINT=https://s3.$B2_REGION.backblazeb2.com
AWS_REGION=$B2_REGION
AWS_S3_FORCE_PATH_STYLE=true
WALG_COMPRESSION_METHOD=zstd
WALG_LIBSODIUM_KEY=$key
WALG_LIBSODIUM_KEY_TRANSFORM=hex
WALG_DELTA_MAX_STEPS=6
WALG_UPLOAD_CONCURRENCY=4
WALG_DOWNLOAD_CONCURRENCY=4
WALG_UPLOAD_DISK_CONCURRENCY=2
PGHOST=/var/run/postgresql
PGUSER=postgres
EOF
  chown $PG_UID:$PG_UID "$CONF.new"; chmod 400 "$CONF.new"; mv -f "$CONF.new" "$CONF"
  log "wrote $CONF (encryption key kept; copy it to the password manager: sudo grep LIBSODIUM $CONF)"
  if [ "${1:-}" = --no-backup ]; then log "settings in place; no backup taken (--no-backup)"; return 0; fi
  # archiving starts with the next segment (archive_command is a no-op until walg.env exists)
  PGX psql -Atqc "SELECT pg_switch_wal()" >/dev/null
  do_backup --full
}

do_backup() {
  configured || { log "PITR not configured (walg.sh install); nothing to do"; exit 0; }
  exec 9>/run/nirantar-pitr.lock
  flock -n 9 || { log "another base backup is running"; exit 0; }
  local full=${1:-}
  # a gap in the WAL archive (archive-wal.sh gave segments up to save the disk): only a new FULL backup is usable
  [ -s "$GAP" ] && { full=--full; log "WAL archive has a gap ($(tail -1 "$GAP")): full backup"; }
  if [ -z "$full" ]; then
    if [ "$(date +%u)" = 7 ] || ! WALG backup-list 2>/dev/null | grep -q base_; then full=--full; fi
  fi
  local t0; t0=$(date +%s)
  local mark; mark=$(mktemp); touch "$mark"
  log "base backup ${full:-(delta)}"
  WALG backup-push /var/lib/postgresql/data $full || { rm -f "$mark"; die "backup-push failed"; }
  # the gap is closed by this full backup, unless a segment was given up while it ran (then the next run tries again)
  if [ "$full" = --full ] && [ -e "$GAP" ] && [ ! "$GAP" -nt "$mark" ]; then rm -f "$GAP"; log "WAL archive gap closed"; fi
  rm -f "$mark"
  WALG delete retain FULL "$KEEP_FULL" --confirm || log "warning: retention failed"
  local newest; newest=$(WALG backup-list 2>/dev/null | awk '/base_/{n=$1} END{print n}')
  mkdir -p "$(dirname "$STATE")"
  echo "OK $(date -Is) $newest ${full:+full}${full:-delta} $(( $(date +%s) - t0 ))s" > "$STATE"
  log "done: $newest in $(( $(date +%s) - t0 ))s"
}

# restore_run DIR TIME KEEP: fetch + replay in a scratch container; KEEP=1 leaves DIR (stopped) for restore-to
restore_run() {
  local dir=$1 target=${2:-} keep=${3:-0} name="nirantar-pitr-restore-$$"
  configured || die "PITR not configured"
  [ ! -e "$dir" ] || die "$dir exists; give a new directory"
  install -d -m 700 -o $PG_UID -g $PG_UID "$dir"
  local mounts=(-v "$dir:/var/lib/postgresql/data" -v "$DEPLOY/postgres/wal:/etc/postgresql/wal:ro" -v "$BIN_DIR:/opt/walg:ro" -v "$CONF_DIR:/etc/walg:ro")
  local t0; t0=$(date +%s)
  log "fetching the newest base backup into $dir"
  docker run --rm -u postgres "${mounts[@]}" --entrypoint /etc/postgresql/wal/walg-run.sh postgres:17 \
    backup-fetch /var/lib/postgresql/data LATEST || die "backup-fetch failed"
  touch "$dir/recovery.signal"; chown $PG_UID:$PG_UID "$dir/recovery.signal"
  # archive_mode OFF: a restored copy must never push WAL into the production archive
  local args=(-c archive_mode=off -c "restore_command=/etc/postgresql/wal/restore-wal.sh %f %p" -c recovery_target_action=promote
              -c shared_buffers=256MB -c max_connections=20 -c huge_pages=off -c max_wal_size=2GB -c listen_addresses=)
  [ -n "$target" ] && args+=(-c "recovery_target_time=$target")
  log "replaying WAL${target:+ up to $target}"
  docker run -d --name "$name" -u postgres --shm-size 256m --memory 1g "${mounts[@]}" postgres:17 postgres "${args[@]}" >/dev/null
  local up=0
  for _ in $(seq 1 720); do  # up to 1 h
    if docker exec "$name" psql -U postgres -Atqc "SELECT NOT pg_is_in_recovery()" 2>/dev/null | grep -q t; then up=1; break; fi
    docker inspect -f '{{.State.Running}}' "$name" 2>/dev/null | grep -q true || break
    sleep 5
  done
  if [ $up = 0 ]; then docker logs --tail 30 "$name" 2>&1 | sed 's/^/  /'; docker rm -f "$name" >/dev/null; [ "$keep" = 1 ] || rm -rf -- "$dir"; die "recovery did not finish"; fi
  local last lag
  last=$(docker exec "$name" psql -U postgres -Atqc "SELECT coalesce(pg_last_xact_replay_timestamp()::text, 'none')")
  lag=$(docker exec "$name" psql -U postgres -Atqc "SELECT coalesce(extract(epoch FROM now() - pg_last_xact_replay_timestamp())::int, -1)")
  log "recovered in $(( $(date +%s) - t0 ))s; last replayed transaction $last (${lag}s before now)"
  local q="SELECT relname||' '||n_live_tup FROM pg_stat_user_tables WHERE relname IN ('contacts','activities','conversations','opportunities','sub_accounts','agencies') ORDER BY 1"
  log "rows (restored copy, estimate) vs live:"
  join <(docker exec "$name" psql -U postgres -d nirantar -Atc "ANALYZE; $q" 2>/dev/null | sort) \
       <(PGX psql -d nirantar -Atc "$q" | sort) | awk '{printf "  %-14s %10s %10s\n", $1, $2, $3}'
  docker stop -t 60 "$name" >/dev/null; docker rm "$name" >/dev/null
  if [ "$keep" = 1 ]; then
    log "data directory ready (stopped) in $dir; next steps: docs/vps/PITR.md"
  else
    rm -rf -- "$dir"; log "scratch copy removed"
  fi
  RESTORE_RESULT="PASS: restored in $(( $(date +%s) - t0 ))s, last transaction ${lag}s before the test"
}

case "${1:-}" in
  install) install_walg "${2:-}" ;;
  backup) do_backup "${2:-}" ;;
  status)
    configured || { echo "PITR not configured"; exit 0; }
    cat "$STATE" 2>/dev/null || true
    PGX psql -Atc "SELECT 'archiver: archived='||archived_count||' last='||coalesce(last_archived_wal,'-')||' at '||coalesce(last_archived_time::text,'-')||' failed='||failed_count||' last_failed='||coalesce(last_failed_time::text,'-') FROM pg_stat_archiver"
    WALG backup-list --detail 2>/dev/null | tail -n 15 ;;
  restore-test)
    restore_run "/srv/nirantar/.pitr-test-$(date +%Y%m%d%H%M%S)" "${2:-}" 0
    echo "$RESTORE_RESULT" ;;
  restore-to)
    [ $# -ge 2 ] || { echo "usage: $0 restore-to NEW_DIR [TIME]" >&2; exit 2; }
    restore_run "$2" "${3:-}" 1 ;;
  *) sed -n '2,17p' "$0"; exit 2 ;;
esac
