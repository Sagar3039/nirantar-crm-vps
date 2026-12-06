#!/usr/bin/env bash
# Monthly restore drill (nirantar-restore-drill.timer, first Sunday 04:15 IST). Run as root.
#   1. restore.sh test: newest nightly dump into a scratch DB, row counts vs live, files archive vs live, cleaned up.
#   2. pitr/walg.sh restore-test, when point-in-time recovery is configured (docs/vps/PITR.md).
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
ALERT_EMAIL=
# shellcheck disable=SC1091
[ -f "$HEALTH_ENV" ] && . "$HEALTH_ENV"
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
