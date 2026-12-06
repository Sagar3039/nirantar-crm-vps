#!/bin/sh
# PostgreSQL archive_command (postgresql.conf): archive_command = '/etc/postgresql/wal/archive-wal.sh %p'
# Runs in the data directory. docs/vps/PITR.md.
#
# Not configured (no walg.env): exit 0 = the same as archiving off (segments are recycled as before).
# Configured: wal-push the segment (at most WALG_PUSH_TIMEOUT s, default 120). On failure PostgreSQL keeps the segment
# in pg_wal and retries, and health.sh raises CRIT (pg_stat_archiver).
#
# Disk guard: while B2 is unreachable, unarchived segments pile up in pg_wal (3.5 GB/day measured). Once they pass
# WALG_BACKLOG_CAP_MB (default 10240 = 10 GB; the disk has ~170 GB free), a segment that still fails is GIVEN UP:
# exit 0, PostgreSQL recycles it, and the gap is recorded in pitr_gap (in the data directory). The database never stops
# for lack of disk; point-in-time recovery has a hole until the next FULL base backup, which walg.sh backup then takes
# and which clears pitr_gap. health.sh raises CRIT while pitr_gap exists.
# Overrides for tests: WALG_ENV_FILE, WALG_BIN (walg-run.sh), WALG_PG_WAL (default pg_wal), WALG_GAP_FILE.
ENV_FILE=${WALG_ENV_FILE:-/etc/walg/walg.env}
[ -r "$ENV_FILE" ] || exit 0
PG_WAL=${WALG_PG_WAL:-pg_wal}
GAP=${WALG_GAP_FILE:-pitr_gap}
CAP_MB=${WALG_BACKLOG_CAP_MB:-10240}
SEG_MB=16

timeout "${WALG_PUSH_TIMEOUT:-120}" "$(dirname "$0")/walg-run.sh" wal-push "$1"
rc=$?
[ "$rc" -eq 0 ] && exit 0
ready=$(find "$PG_WAL/archive_status" -maxdepth 1 -name '*.ready' 2>/dev/null | wc -l)
if [ $((ready * SEG_MB)) -ge "$CAP_MB" ]; then
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) gave up $1 (wal-push exit $rc, $ready segments waiting >= ${CAP_MB} MB)" >> "$GAP"
  echo "archive-wal: backlog ${ready} segments >= ${CAP_MB} MB, $1 dropped from the archive (see $GAP)" >&2
  exit 0
fi
exit "$rc"
