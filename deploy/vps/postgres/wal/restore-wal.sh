#!/bin/sh
# restore_command for a recovery (walg.sh restore-test / restore-to): restore_command = '/etc/postgresql/wal/restore-wal.sh %f %p'
exec "$(dirname "$0")/walg-run.sh" wal-fetch "$1" "$2"
