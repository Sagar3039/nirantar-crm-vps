#!/usr/bin/env bash
# Loads the Firestore export into the VPS STAGING database (nirantar_staging) through an SSH tunnel, then verifies.
# Run from Git Bash on the owner's PC (where the export lives). The production database `nirantar` is never touched:
# the target must be nirantar_staging (load.mjs --expect-db), and the owner-role URL is read from the VPS at run time
# (/etc/nirantar/staging-migrate.env) into an environment variable; it is never printed or written to disk here.
#
#   migration/importer/to-vps.sh <export-dir> [load.mjs options]       load, then verify
#   migration/importer/to-vps.sh --verify-only <export-dir> [verify.mjs options]
#   e.g. to-vps.sh C:/nirantar-migration-data/firestore/2026-11-29T02-57-15 --only tenancy,companies,contacts,tags
#   CREDENTIALS_KEY of staging is read from /etc/nirantar/staging-api.env into the environment (never printed).
# Env: KEY (ssh key, default ~/.ssh/nirantar_vps_ed25519), HOST (default deploy@189.72.185.30), LPORT (default 15432).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
KEY="${KEY:-$HOME/.ssh/nirantar_vps_ed25519}"
HOST="${HOST:-deploy@189.72.185.30}"
LPORT="${LPORT:-15432}"
ENV_FILE=/etc/nirantar/staging-migrate.env
EXPECT_DB=nirantar_staging

VERIFY_ONLY=0
if [ "${1:-}" = "--verify-only" ]; then VERIFY_ONLY=1; shift; fi
EXPORT="${1:?usage: to-vps.sh [--verify-only] <export-dir> [options]}"
shift
for a in "$@"; do
  case "$a" in
    --allow-production|--expect-db|--local-pg|--database-url-env|--via) echo "refusing option $a (this script only loads $EXPECT_DB)" >&2; exit 2 ;;
  esac
done

SSH=(ssh -i "$KEY" -o BatchMode=yes -o ConnectTimeout=20 -o ServerAliveInterval=30)

# owner-role URL for staging, straight into the environment (never echoed)
IMPORT_DATABASE_URL="$("${SSH[@]}" "$HOST" "sudo sed -n 's/^DATABASE_URL=//p' $ENV_FILE")"
case "$IMPORT_DATABASE_URL" in
  */$EXPECT_DB|*/$EXPECT_DB\?*) ;;
  *) echo "staging-migrate.env does not point at $EXPECT_DB; stopping" >&2; exit 3 ;;
esac
export IMPORT_DATABASE_URL
# staging's own CREDENTIALS_KEY (Twilio secrets are sealed with the key of the environment that will open them)
CREDENTIALS_KEY="$("${SSH[@]}" "$HOST" "sudo sed -n 's/^CREDENTIALS_KEY=//p' /etc/nirantar/staging-api.env")"
[ -n "$CREDENTIALS_KEY" ] || { echo "staging-api.env has no CREDENTIALS_KEY (run deploy/vps/init-secrets.sh on the VPS)" >&2; exit 3; }
export CREDENTIALS_KEY

# tunnel: local $LPORT -> VPS 127.0.0.1:5432 (PostgreSQL is published on the VPS loopback only); -C compresses the
# JSON batches (about 10x less to upload; an uncompressed full load is limited by the PC upload speed)
"${SSH[@]}" -C -o ExitOnForwardFailure=yes -N -L "$LPORT:127.0.0.1:5432" "$HOST" &
TUNNEL=$!
trap 'kill $TUNNEL 2>/dev/null || true; unset IMPORT_DATABASE_URL CREDENTIALS_KEY' EXIT
for _ in $(seq 1 30); do
  if node -e "const s=require('net').connect($LPORT,'127.0.0.1');s.on('connect',()=>process.exit(0));s.on('error',()=>process.exit(1))" 2>/dev/null; then break; fi
  sleep 1
done

COMMON=(--export "$EXPORT" --via "127.0.0.1:$LPORT" --expect-db "$EXPECT_DB")
# a per-sub-account load is verified for that sub-account only (verify.mjs --sub-account), not against the whole DB
SUBV=()
prev=""
for a in "$@"; do [ "$prev" = "--sub-account" ] && SUBV=(--sub-account "$a"); prev=$a; done
if [ "$VERIFY_ONLY" = 0 ]; then
  node --max-old-space-size=2048 "$HERE/load.mjs" "${COMMON[@]}" "$@"
  node --max-old-space-size=2048 "$HERE/verify.mjs" "${COMMON[@]}" "${SUBV[@]+"${SUBV[@]}"}"
else
  node --max-old-space-size=2048 "$HERE/verify.mjs" "${COMMON[@]}" "$@"
fi
