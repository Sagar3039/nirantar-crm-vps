#!/usr/bin/env bash
# Monthly restore drill (nirantar-restore-drill.timer, first Sunday 04:15 IST). Run as root.
#   1. restore.sh test: newest nightly dump into a scratch DB, row counts vs live, files archive vs live, cleaned up.
#   2. the OFF-SITE copy: the newest set on RCLONE_REMOTE (gdrive-crypt:, /etc/nirantar/backup.env) is downloaded and
#      decrypted into a scratch directory, must be the same set as the newest local one, and goes through the same
#      restore.sh test (checksums, scratch DB, files); then it is removed. Skipped (noted) when no remote is configured.
#   3. pitr/walg.sh restore-test, when point-in-time recovery is configured (docs/vps/PITR.md).
# Result: /var/lib/nirantar/restore-drill.last ("PASS|FAIL <time> <summary>", health.sh warns when it is FAIL or
# older than 40 days) and ONE e-mail to ALERT_EMAIL either way, so a drill that silently stopped running is noticed.
# Row-count differences are expected (live has moved on since 02:30) and do not fail the drill; a restore error does.
set -uo pipefail
COMPOSE_DIR=/opt/nirantar/deploy
# DRILL_* overrides: tests only (server/test/restore-drill.test.js)
STATE=${DRILL_STATE:-/var/lib/nirantar/restore-drill.last}
LOG=${DRILL_LOG:-/var/log/nirantar/restore-drill.log}
LOCKS=${DRILL_LOCK_DIR:-/run}
WALG_ENV=${DRILL_WALG_ENV:-/etc/nirantar/walg/walg.env}
HEALTH_ENV=${DRILL_HEALTH_ENV:-/etc/nirantar/health.env}
BACKUP_ENV=${DRILL_BACKUP_ENV:-/etc/nirantar/backup.env}
BACKUP_ROOT=${DRILL_BACKUP_ROOT:-/srv/nirantar/backups}
SCRATCH=${DRILL_SCRATCH:-/srv/nirantar}
RCLONE_REMOTE=
ALERT_EMAIL=
# shellcheck disable=SC1091
[ -f "$HEALTH_ENV" ] && . "$HEALTH_ENV"
# shellcheck disable=SC1090
[ -f "$BACKUP_ENV" ] && RCLONE_REMOTE=$(sed -n 's/^RCLONE_REMOTE=//p' "$BACKUP_ENV" | tail -1 | tr -d "\"'")
DIR=$(dirname "$(readlink -f "$0")")
# shellcheck source=lib/mail.sh
. "$DIR/lib/mail.sh"
mkdir -p "$(dirname "$STATE")" "$(dirname "$LOG")"

exec 9>"$LOCKS/nirantar-restore-drill.lock"
flock -n 9 || { echo "a drill is already running"; exit 0; }
# never while the nightly backup or the PITR base backup runs
for l in "$LOCKS/nirantar-backup.lock" "$LOCKS/nirantar-pitr.lock"; do [ -e "$l" ] && flock -w 3600 "$l" true; done

t0=$(date +%s)
out=$(mktemp)
result=PASS; notes=()
{
  echo "== restore.sh test ($(date -Is))"
  "$DIR/restore.sh" test
} >"$out" 2>&1
rc=$?
if [ $rc -ne 0 ]; then result=FAIL; notes+=("restore.sh test exit $rc"); fi
grep -q 'scratch DB dropped' "$out" || { result=FAIL; notes+=("database restore did not finish"); }
grep -q '\[restore\] DIFF' "$out" && notes+=("row counts moved since the backup (expected)")
grep -q 'files: DIFF' "$out" && notes+=("files changed since the backup")
db_secs=$(sed -n 's/.*restored in \([0-9]*\)s.*/\1/p' "$out" | head -1)

# off-site copy (Google Drive, encrypted): download the newest set, check it is tonight's, restore-test it
if [ -n "$RCLONE_REMOTE" ]; then
  local_newest=$(ls -1 "$BACKUP_ROOT/daily" 2>/dev/null | sort | tail -1)
  remote_newest=$(rclone lsf --dirs-only "${RCLONE_REMOTE%/}/daily/" 2>>"$out" | tr -d / | sort | tail -1)
  { echo; echo "== off-site copy ${RCLONE_REMOTE%/}/daily/${remote_newest:-?} (local newest ${local_newest:-?}) ($(date -Is))"; } >>"$out"
  if [ -z "$remote_newest" ]; then
    result=FAIL; notes+=("off-site: no set found on $RCLONE_REMOTE")
  else
    [ "$remote_newest" = "$local_newest" ] || { result=FAIL; notes+=("off-site copy behind: $remote_newest, local $local_newest"); }
    odir="$SCRATCH/.drill-offsite-$(date +%Y%m%d%H%M%S)/$remote_newest"
    mkdir -p "$odir"; chmod 700 "$(dirname "$odir")"
    o0=$(date +%s)
    if rclone copy "${RCLONE_REMOTE%/}/daily/$remote_newest" "$odir" --transfers 2 --retries 3 >>"$out" 2>&1; then
      dl=$(( $(date +%s) - o0 ))
      osize=$(du -sh "$odir" | cut -f1)
      { echo "downloaded $osize in ${dl}s"; "$DIR/restore.sh" test "$odir"; } >>"$out" 2>&1
      orc=$?
      if [ $orc -ne 0 ]; then result=FAIL; notes+=("off-site set $remote_newest: restore.sh test exit $orc")
      else notes+=("off-site set $remote_newest ($osize) downloaded in ${dl}s and restored"); fi
    else
      result=FAIL; notes+=("off-site: download of $remote_newest failed")
    fi
    rm -rf -- "$(dirname "$odir")"
  fi
else
  notes+=("no off-site remote configured, skipped")
fi

if [ -x "$DIR/pitr/walg.sh" ] && [ -s "$WALG_ENV" ]; then
  { echo; echo "== pitr/walg.sh restore-test ($(date -Is))"; "$DIR/pitr/walg.sh" restore-test; } >>"$out" 2>&1
  prc=$?
  if [ $prc -ne 0 ]; then result=FAIL; notes+=("PITR restore-test exit $prc"); else notes+=("$(grep -o 'PASS: .*' "$out" | tail -1)"); fi
else
  notes+=("PITR not configured, skipped")
fi

secs=$(( $(date +%s) - t0 ))
summary="db restore ${db_secs:-?}s, total ${secs}s; $(IFS=';'; echo "${notes[*]}")"
echo "$result $(date -Is) $summary" > "$STATE"
{ echo "$(date -Is) $result $summary"; cat "$out"; echo; } >> "$LOG"
body="$(hostname) $(date -Is): monthly restore drill $result
$summary

$(tail -n 60 "$out")

Runbook: docs/vps/RECOVERY_RUNBOOK.md. Full log: $LOG"
send_ops_mail "[Inasuitcase VPS] restore drill $result" "$body" || echo "drill mail not sent"
rm -f "$out"
echo "$result: $summary"
[ "$result" = PASS ]
