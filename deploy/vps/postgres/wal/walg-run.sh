#!/bin/sh
# Runs wal-g inside the postgres container with its settings (mounted read-only from /etc/nirantar/walg on the host).
#   walg-run.sh <wal-g arguments>          exit 3 = PITR not configured (no settings file)
# WALG_ENV_FILE / WALG_BIN override the paths (tests only).
set -e
ENV_FILE=${WALG_ENV_FILE:-/etc/walg/walg.env}
BIN=${WALG_BIN:-/opt/walg/wal-g}
[ -r "$ENV_FILE" ] || { echo "wal-g: not configured ($ENV_FILE missing)" >&2; exit 3; }
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a
exec "$BIN" "$@"
