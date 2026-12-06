#!/bin/sh
# PostgreSQL archive_command (postgresql.conf): archive_command = '/etc/postgresql/wal/archive-wal.sh %p'
# Configured (walg.env present): wal-push the segment to object storage; any failure returns non-zero, PostgreSQL keeps
# the segment in pg_wal and retries, and health.sh raises CRIT (pg_stat_archiver).
# Not configured: exit 0 = the same as archiving off (segments are recycled as before). docs/vps/PITR.md.
ENV_FILE=${WALG_ENV_FILE:-/etc/walg/walg.env}
[ -r "$ENV_FILE" ] || exit 0
exec "$(dirname "$0")/walg-run.sh" wal-push "$1"
