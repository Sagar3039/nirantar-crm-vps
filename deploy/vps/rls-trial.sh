#!/usr/bin/env bash
# Row-level security trial on STAGING only (docs/vps/DB_SAFETY.md "Row-level security", rollout step 2).
# Run ON THE VPS as root, from /opt/nirantar/deploy (push.sh copies it there):
#
#   bash rls-trial.sh --dry-run          print every command, change nothing (start here)
#   bash rls-trial.sh                    the trial; RLS is switched off again at the end, also on failure / Ctrl+C
#   bash rls-trial.sh --keep-on          leave RLS on in nirantar_staging when every check passed (page suites next)
#   bash rls-trial.sh --sub A --sub B    pick the two sub-accounts yourself (default: the two with most contacts)
#
# Steps: preconditions -> baseline search timing with RLS off -> `rls.js enable` (owner role, staging-migrate)
#        -> as the runtime role (staging-api container): isolation A vs B, B vs A, search timing -> staging health
#        -> `rls.js disable` -> status. Exit 0 only when every check passed.
# Never touches the production project or database: every docker command is `docker compose` in $STAGING_DIR, and the
# script stops unless the migrate role's database is nirantar_staging. No secret is read or printed.
set -euo pipefail

DEPLOY=${DEPLOY:-/opt/nirantar/deploy}
STAGING_DIR=$DEPLOY/staging
STAGING_ENV=${STAGING_ENV:-/etc/nirantar/staging-api.env}
EXPECT_DB=nirantar_staging
SLOW_MS=${SLOW_MS:-100}          # RLS-on search slower than this AND 5x the baseline fails the trial

DRY=0; KEEP=0; SUBS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --keep-on) KEEP=1 ;;
    --sub) SUBS+=("${2:?--sub needs a sub-account id}"); shift ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

log() { echo "[rls-trial $(date +%H:%M:%S)] $*"; }
die() { log "FAILED: $*"; exit 1; }
FAILS=()
fail() { log "CHECK FAILED: $*"; FAILS+=("$*"); }

# Every command that touches staging goes through run(): printed, and only printed in --dry-run.
run() {
  if [ "$DRY" = 1 ]; then echo "  would run: (cd $STAGING_DIR && $*)" >&2; return 0; fi
  (cd "$STAGING_DIR" && "$@")
}
# Owner role (DDL): staging-migrate. Runtime role (the checks): the running staging-api container.
migrate() { run docker compose --profile migrate run --rm -T staging-migrate node "$@"; }
api() { run docker compose exec -T staging-api node "$@"; }
# Field of the last JSON line on stdin (python3 is on the host; node runs only inside the containers).
json() { "${PYTHON:-python3}" -c 'import json,sys
v=json.loads(sys.stdin.read().strip().splitlines()[-1])
for k in sys.argv[1].split("."): v=v.get(k) if isinstance(v,dict) else None
print("" if v is None else json.dumps(v) if isinstance(v,(dict,list,bool)) else v)' "$1"; }

# --- preconditions -----------------------------------------------------------------------------------------------
[ "$DRY" = 1 ] && log "DRY RUN: nothing below is executed"
[ -f "$STAGING_DIR/docker-compose.yml" ] || die "$STAGING_DIR/docker-compose.yml not found (run on the VPS)"
grep -q '^name: nirantar-staging$' "$STAGING_DIR/docker-compose.yml" || die "$STAGING_DIR is not the nirantar-staging project"
if [ "$DRY" = 0 ]; then
  [ "$(id -u)" = 0 ] || die "run as root (the staging env files are root-only)"
  # Only checks that the line is there; the file is not printed.
  grep -qx 'RLS_SESSION=on' "$STAGING_ENV" \
    || die "RLS_SESSION=on is not in $STAGING_ENV: add it, then (cd $STAGING_DIR && docker compose up -d staging-api staging-worker), then re-run"
  run docker compose ps --status running --services | grep -qx staging-api || die "staging-api is not running"
fi

log "owner role (staging-migrate): database check"
OWNER_DB=$(migrate --input-type=module -e "import pg from 'pg'; const c=new pg.Client({connectionString:process.env.DATABASE_URL}); await c.connect(); console.log((await c.query('SELECT current_database() AS d')).rows[0].d); await c.end();" | tail -1)
[ "$DRY" = 1 ] && OWNER_DB=$EXPECT_DB
[ "$OWNER_DB" = "$EXPECT_DB" ] || die "staging-migrate connects to '$OWNER_DB', not $EXPECT_DB: stopping"

log "runtime role (staging-api): whoami"
WHO=$(api src/db/rlsTrial.js whoami | tail -1)
[ "$DRY" = 1 ] && WHO='{"database":"nirantar_staging","role":"nirantar_staging_api","superuser":false,"bypassrls":false,"textlike_leakproof":true,"rls":"off","strict":false}'
echo "  $WHO"
[ "$(json database <<<"$WHO")" = "$EXPECT_DB" ] || die "staging-api is not on $EXPECT_DB"
[ "$(json superuser <<<"$WHO")" = false ] || die "the runtime role is a superuser: RLS would not apply"
[ "$(json bypassrls <<<"$WHO")" = false ] || die "the runtime role has BYPASSRLS: RLS would not apply"
[ "$(json textlike_leakproof <<<"$WHO")" = true ] \
  || die "pg_catalog.textlike is not LEAKPROOF in $EXPECT_DB: run roles.sh (or the command in docs/vps/DB_SAFETY.md) first"
[ "$(json rls <<<"$WHO")" = off ] || die "RLS is already '$(json rls <<<"$WHO")' in $EXPECT_DB: check with 'migrate rls.js status' before a trial"

if [ ${#SUBS[@]} -eq 0 ]; then
  P=$(api src/db/rlsTrial.js pick | tail -1)
  [ "$DRY" = 1 ] && P='{"a":"SUB_A","b":"SUB_B"}'
  SUBS=("$(json a <<<"$P")" "$(json b <<<"$P")")
fi
A=${SUBS[0]:-}; B=${SUBS[1]:-}
[ -n "$A" ] && [ -n "$B" ] && [ "$A" != "$B" ] || die "need two different sub-accounts with contacts (got '$A' '$B')"
log "sub-accounts: A=$A B=$B"

# --- baseline ----------------------------------------------------------------------------------------------------
T0=$(api src/db/rlsTrial.js timing "$A" | tail -1)
[ "$DRY" = 1 ] && T0='{"ms":20,"usesIndex":true}'
log "baseline search (RLS off): $T0"

# --- RLS on, always off again ------------------------------------------------------------------------------------
cleanup() {
  local code=$?
  if [ "$KEEP" = 1 ] && [ ${#FAILS[@]} -eq 0 ] && [ "$code" = 0 ]; then
    log "--keep-on: RLS stays ON in $EXPECT_DB. Off: (cd $STAGING_DIR && docker compose --profile migrate run --rm -T staging-migrate node src/db/rls.js disable)"
  else
    log "switching RLS off in $EXPECT_DB"
    migrate src/db/rls.js disable >/dev/null || log "WARNING: disable failed, run it by hand: (cd $STAGING_DIR && docker compose --profile migrate run --rm -T staging-migrate node src/db/rls.js disable)"
    local st; st=$(api src/db/rlsTrial.js whoami | tail -1 || true)
    [ "$DRY" = 1 ] || log "after: $st"
  fi
  exit "$code"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

log "enabling RLS in $EXPECT_DB (owner role)"
migrate src/db/rls.js enable >/dev/null
W=$(api src/db/rlsTrial.js whoami | tail -1)
[ "$DRY" = 1 ] && W='{"rls":"on"}'
[ "$(json rls <<<"$W")" = on ] || die "RLS did not switch on: $W"

# --- checks as the runtime role ----------------------------------------------------------------------------------
for pair in "$A $B" "$B $A"; do
  set -- $pair
  R=$(api src/db/rlsTrial.js isolation "$1" "$2" | tail -1 || true)
  [ "$DRY" = 1 ] && R='{"ok":true}'
  log "isolation as $1 (against $2): $R"
  [ "$(json ok <<<"$R")" = true ] || fail "isolation as $1: $(json problems <<<"$R")"
done

T1=$(api src/db/rlsTrial.js timing "$A" | tail -1 || true)
[ "$DRY" = 1 ] && T1='{"ms":3,"usesIndex":true}'
log "search with RLS on: $T1"
MS0=$(json ms <<<"$T0"); MS1=$(json ms <<<"$T1")
if [ -z "$MS1" ]; then fail "search timing with RLS on did not run"
elif awk -v a="$MS0" -v b="$MS1" -v s="$SLOW_MS" 'BEGIN{exit !(b > s && b > 5*a)}'; then
  fail "search with RLS on took ${MS1} ms (baseline ${MS0} ms): the trigram index is probably not used"
fi
[ "$(json usesIndex <<<"$T0")" = true ] && [ "$(json usesIndex <<<"$T1")" != true ] && fail "search stopped using contacts_search with RLS on"

if [ "$DRY" = 0 ]; then
  SITE=$(sed -n 's/^SITE_ADDRESS=//p' "$DEPLOY/.env" 2>/dev/null | tail -1); SITE=${SITE:-srv2214325.hstgr.cloud}
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 --resolve "$SITE:443:127.0.0.1" "https://$SITE/staging/api/healthz" || true)
  [ "$code" = 200 ] || fail "staging health https://$SITE/staging/api/healthz -> $code"
  log "staging health: $code"
fi

if [ ${#FAILS[@]} -gt 0 ]; then
  log "RESULT: ${#FAILS[@]} check(s) failed:"; printf '  - %s\n' "${FAILS[@]}"; exit 1
fi
log "RESULT: all checks passed (A=$A B=$B, search ${MS0} ms -> ${MS1} ms)"
