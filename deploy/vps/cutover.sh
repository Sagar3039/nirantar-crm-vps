#!/usr/bin/env bash
# Per-sub-account cutover Firebase -> VPS, run from Git Bash on the owner's PC (docs/vps/CUTOVER.md).
# Nothing here writes to Firebase: the Firestore side is only READ (migration/firestore/export.mjs). The freeze is the
# VPS backend switch (backend_config.frozen_accounts: the web app shows "moving" and refuses changes for that
# sub-account) + an announcement; the flip is backend_config.pg_accounts (served at /api/v1/public/backend-config,
# no rebuild). Every step is timed into cutover_log of the target database.
#
#   deploy/vps/cutover.sh <env> <step> <sub-account-id> [options]
#     env   staging | production   (production needs --allow-production: owner only)
#   steps:
#     status                       backend switch + last cutover_log rows for the sub-account
#     freeze | unfreeze            add / remove the sub-account in frozen_accounts
#     export [--since ISO]         READ-ONLY export of that sub-account (+ tenancy) to C:/nirantar-migration-data/firestore/
#                                  cutover-<id>-<stamp> (prints the folder); --since = delta (only changed documents)
#     load <export-dir> [importer options]    migration/importer/to-vps.sh <dir> --sub-account <id> (loads, then verifies)
#     verify <export-dir>          migration/importer/verify.mjs for the sub-account (exit 1 on a difference)
#     flip | unflip                add / remove the sub-account in pg_accounts (all modules at once)
#     rollback                     unflip + unfreeze (then rollback-twilio for the numbers)
#     repoint [--dry-run]          (production) point the sub-account's OWN Twilio numbers + its TwiML App at the VPS
#                                  (server/src/phone/repoint.js inside the api container; numbers another sub-account
#                                  also owns, other systems' URLs and shared Messaging Services are left alone)
#     rollback-twilio [--dry-run]  (production) the same numbers / App back to the Firebase addresses (numberWebhooks())
#     dryrun [--skip-export <dir>] freeze -> export -> load+verify -> flip -> unfreeze -> (staging) unflip, timed
# Env: KEY (ssh key), HOST (deploy@189.72.185.30), EXPORT_BASE (C:/nirantar-migration-data/firestore).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
KEY="${KEY:-$HOME/.ssh/nirantar_vps_ed25519}"
HOST="${HOST:-deploy@189.72.185.30}"
EXPORT_BASE="${EXPORT_BASE:-C:/nirantar-migration-data/firestore}"
# own SSH tunnel port for to-vps.sh (15432 is the importer default other tools use)
export LPORT="${LPORT:-15461}"

ENV="${1:?usage: cutover.sh <staging|production> <step> <sub-account> [options]}"; STEP="${2:?step}"; ACC="${3:?sub-account id}"; shift 3
[[ "$ACC" =~ ^[A-Za-z0-9_-]{1,128}$ ]] || { echo "invalid sub-account id" >&2; exit 2; }
ALLOW_PROD=0; SINCE=""; SKIP_EXPORT=""; DRY=0; REST=()
while [ $# -gt 0 ]; do
  case "$1" in
    --allow-production) ALLOW_PROD=1 ;;
    --since) SINCE=$2; shift ;;
    --skip-export) SKIP_EXPORT=$2; shift ;;
    --dry-run) DRY=1 ;;
    *) REST+=("$1") ;;
  esac
  shift
done
case "$ENV" in
  staging) DB=nirantar_staging ;;
  production) DB=nirantar; [ $ALLOW_PROD = 1 ] || { echo "production cutover is the owner's step: add --allow-production" >&2; exit 2; } ;;
  *) echo "env must be staging or production" >&2; exit 2 ;;
esac

SSH=(ssh -i "$KEY" -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=20 -o ServerAliveInterval=30)
say() { echo "[cutover $(date +%H:%M:%S)] $*"; }
# SQL on the target database (stdin), as the postgres superuser inside the container; values are checked ids only.
sql() { "${SSH[@]}" "$HOST" "cd /opt/nirantar/deploy && sudo docker compose exec -T postgres psql -U postgres -d $DB -v ON_ERROR_STOP=1 -Atq"; }

LOG_ID=""
step_start() { LOG_ID=$(printf "INSERT INTO cutover_log (sub_account_id, step, info) VALUES ('%s', '%s', '{\"env\":\"%s\"}') RETURNING id;\n" "$ACC" "$1" "$ENV" | sql); T0=$(date +%s); }
step_end() { # ok info-json
  local s=$(( $(date +%s) - T0 )) info=${2:-}
  [ -n "$info" ] || info='{}'
  printf "UPDATE cutover_log SET finished_at = now(), ok = %s, info = info || '%s'::jsonb || jsonb_build_object('seconds', %s) WHERE id = %s;\n" "$1" "$info" "$s" "$LOG_ID" | sql >/dev/null
  say "$STEP_NAME done in ${s}s (ok=$1)"
}
run_step() { # name command...
  STEP_NAME=$1; shift
  step_start "$STEP_NAME"
  if "$@"; then step_end true; else step_end false; return 1; fi
}

list_op() { # column add|remove
  local col=$1 op=$2 expr
  if [ "$op" = add ]; then expr="CASE WHEN '$ACC' = ANY ($col) THEN $col ELSE array_append($col, '$ACC') END"; else expr="array_remove($col, '$ACC')"; fi
  printf "UPDATE backend_config SET %s = %s, updated_at = now(), updated_by = 'cutover.sh', note = '%s %s %s' WHERE id = 'default' RETURNING array_to_string(pg_accounts, ',') || ' | frozen: ' || array_to_string(frozen_accounts, ',');\n" "$col" "$expr" "$STEP" "$col" "$ACC" | sql
}
# The API caches the switch for 5 s and browsers re-read it every minute (then reload when the lists changed).
settle() { say "waiting 70 s for API caches and open browsers to pick the change up"; sleep 70; }

do_export() {
  local out="$EXPORT_BASE/cutover-$ACC-$(date -u +%Y%m%dT%H%M%S)"
  local args=(--sub-account "$ACC" --out "$out" --maxDocsPerSec "${MAX_DOCS_PER_SEC:-1500}" --parallel 4)
  if [ -n "$SINCE" ]; then args+=(--since "$SINCE"); fi
  node "$ROOT/migration/firestore/export.mjs" "${args[@]}" >&2
  echo "$out"
}
# Load (+ verify inside to-vps.sh), then refresh the visibility map / statistics: after a bulk load the first counts
# are 2-3x slower until autovacuum runs (docs/vps/LOAD_TEST.md).
do_load() {
  "$ROOT/migration/importer/to-vps.sh" "$1" --sub-account "$ACC" "${REST[@]+"${REST[@]}"}" || return 1
  echo "VACUUM (ANALYZE) contacts, companies, activities, deals;" | sql
}
do_verify() { "$ROOT/migration/importer/to-vps.sh" --verify-only "$1" --sub-account "$ACC"; }
# Twilio numbers of THIS sub-account -> VPS (or back): run by the API code itself, with its sealed credentials.
do_twilio() { # [--rollback]
  local flags="$*"
  [ $DRY = 1 ] && flags="$flags --dry-run"
  "${SSH[@]}" "$HOST" "cd /opt/nirantar/deploy && sudo docker compose exec -T api node src/phone/repoint.js $ACC $flags"
}

[ "$ENV" = production ] && case "$STEP" in load|verify|dryrun) echo "to-vps.sh loads staging only; a production load is a separate owner decision (DECISIONS.md, no customer data in nirantar yet)" >&2; exit 2 ;; esac

case "$STEP" in
  status)
    printf "SELECT 'pg_accounts: ' || array_to_string(pg_accounts, ',') || '  frozen: ' || array_to_string(frozen_accounts, ',') || '  platform_billing: ' || platform_billing FROM backend_config WHERE id = 'default';
SELECT step || '  ' || to_char(started_at, 'YYYY-MM-DD HH24:MI:SS') || '  ' || coalesce((info->>'seconds') || ' s', 'running') || '  ok=' || coalesce(ok::text, '-') FROM cutover_log WHERE sub_account_id = '%s' ORDER BY id DESC LIMIT 20;
" "$ACC" | sql ;;
  freeze) run_step freeze list_op frozen_accounts add; settle ;;
  unfreeze) run_step unfreeze list_op frozen_accounts remove ;;
  flip) run_step flip list_op pg_accounts add ;;
  unflip) run_step unflip list_op pg_accounts remove ;;
  rollback) run_step rollback-unflip list_op pg_accounts remove; run_step rollback-unfreeze list_op frozen_accounts remove
    say "numbers: run  cutover.sh $ENV rollback-twilio $ACC --allow-production [--dry-run]  to point them back at Firebase" ;;
  repoint|rollback-twilio)
    [ "$ENV" = production ] || { echo "$STEP changes live Twilio numbers: production only (staging never points numbers at itself)" >&2; exit 2; }
    name=$STEP; [ $DRY = 1 ] && name="$STEP-dry-run"
    if [ "$STEP" = repoint ]; then run_step "$name" do_twilio; else run_step "$name" do_twilio --rollback; fi ;;
  export) STEP_NAME=export; step_start export; out=$(do_export); step_end true "{\"dir\":\"$(basename "$out")\",\"since\":\"$SINCE\"}"; echo "$out" ;;
  load) run_step load do_load "${REST[0]:?export dir}" ;;
  verify) run_step verify do_verify "${REST[0]:?export dir}" ;;
  dryrun)
    [ "$ENV" = staging ] || { echo "dryrun is for staging" >&2; exit 2; }
    t_all=$(date +%s)
    run_step freeze list_op frozen_accounts add
    if [ -n "$SKIP_EXPORT" ]; then dir=$SKIP_EXPORT; else STEP_NAME=export; step_start export; dir=$(do_export); step_end true "{\"dir\":\"$(basename "$dir")\"}"; fi
    run_step load do_load "$dir"
    run_step flip list_op pg_accounts add
    run_step unfreeze list_op frozen_accounts remove
    say "frozen window (freeze -> unfreeze): $(( $(date +%s) - t_all )) s"
    say "smoke check: backend-config"; curl -s "https://srv2214325.hstgr.cloud/staging/api/v1/public/backend-config"; echo
    run_step unflip list_op pg_accounts remove
    say "dry run finished; staging is back to its previous switch" ;;
  *) echo "unknown step $STEP" >&2; exit 2 ;;
esac
