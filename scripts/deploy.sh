#!/usr/bin/env bash

# VPS repo (nirantar-crm-vps): this copy must never deploy to the live Firebase project.
# The Firebase version lives in Sagar3039/nirantar-crm-full-project and is deployed from there only.
echo "Refusing: this is the VPS repo (nirantar-crm-vps). Deploy the Firebase version from nirantar-crm-full-project." >&2
exit 1

#
# Deploy this app to a Firebase project. Works in Git Bash on Windows and on Linux.
#
#   scripts/deploy.sh <project> [step ...] [options]        (scripts/deploy.sh --help)
#
# Steps always run in this order: indexes -> functions -> hosting -> rules. Each one only adds what the next relies
# on, so the app keeps working in between (DEPLOY.md, "Deploying with scripts/deploy.sh").
#
# Functions go out in small batches with a pause in between: deploying many at once fails with "Quota exceeded for
# total allowable CPU per project per region". A failed batch is retried once after a longer pause; if it fails
# again the script stops and says what is and is not deployed.
#
# Stopping it: press Ctrl-C while it says "pausing". Do not kill it in the middle of a batch.

set -u
set -o pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1

FIREBASE_TOOLS_VERSION="${FIREBASE_TOOLS_VERSION:-14.27.0}"
FIREBASE=(npx --yes "firebase-tools@${FIREBASE_TOOLS_VERSION}")
# firebase-tools gives itself 10 s to load functions/index.js before each batch; on a busy machine that times out
# ("User code failed to load ... Timeout after 10000"). Seconds; override by exporting it before running.
export FUNCTIONS_DISCOVERY_TIMEOUT="${FUNCTIONS_DISCOVERY_TIMEOUT:-60}"
ALL_STEPS=(indexes functions hosting rules)

usage() {
  cat <<'EOF'
Usage: scripts/deploy.sh <project> [step ...] [options]

  <project>   Firebase project id, or an alias from .firebaserc. Required: there is no default.
  step        indexes | functions | hosting | rules | all      (default: all)
              Whatever you name runs in the order indexes -> functions -> hosting -> rules.
                indexes    Firestore indexes
                functions  Cloud Functions, in batches
                hosting    npm run build, then Firebase Hosting
                rules      Firestore rules, then Storage rules

Options:
  --dry-run             Print the plan and every command. Builds and deploys nothing.
  --allow-dirty         Deploy with uncommitted changes in the git tree.
  --force               Pass --force to firebase-tools for functions. Needed to accept a higher minimum-instance
                        bill (first deploy of the warm voice functions), to delete the copy of a function in a
                        region it has left, and for the artifact cleanup policy on a new project.

 Functions step:
  --functions a,b,c     Only these functions (names as exported by functions/index.js), or @file with the names.
  --with-secret NAME    Only the functions that bind this Secret Manager secret (after rotating it).
  --only-changed        Only functions whose code differs from the last full deploy this script recorded for the
                        project, or from --since. Does not see env or secret changes: name those functions.
  --since <git ref>     The commit the deployed functions were built from (with --only-changed).
  --together a,b,c      Deploy these in one batch, first (functions that must change at the same time).
  --from-batch N        Start at batch N of the plan (to resume a run that was stopped).
  --batch-size N        Functions per batch (default 10).
  --pause SECONDS       Pause between batches (default 90).
  --retry-pause SECONDS Pause before the one retry of a failed batch (default 900).

 Hosting step:
  --skip-build          Deploy dist/ as it is.
  --allow-foreign-web-config
                        Deploy even when the web build is configured for another Firebase project.

  -h, --help            This text.

Logs go to .deploy-logs/<project id>/<time>/ (git-ignored). FIREBASE_TOOLS_VERSION overrides the CLI version.

Examples:
  scripts/deploy.sh my-staging-project --dry-run
  scripts/deploy.sh nirantarcrm
  scripts/deploy.sh nirantarcrm functions --functions voiceInbound
  scripts/deploy.sh nirantarcrm functions hosting --only-changed
EOF
}

die() { echo "deploy: $*" >&2; exit 2; }
say() { echo "$*"; }
# A command line as it could be pasted into a shell (no subshell per word: forks are slow in Git Bash).
quoted() {
  local out="" a q="'" esc="'\\''"
  for a in "$@"; do
    case "$a" in
      *[!A-Za-z0-9_@%+=:,./-]*|'') out+="$q${a//$q/$esc}$q " ;;
      *) out+="$a " ;;
    esac
  done
  echo "${out% }"
}
strip_ansi() { sed "s/$(printf '\033')\[[0-9;]*m//g"; }
is_number() { case "$1" in ''|*[!0-9]*) return 1 ;; *) return 0 ;; esac; }

# ---------------------------------------------------------------------------------------------------------------
# Arguments
# ---------------------------------------------------------------------------------------------------------------

PROJECT=""
STEPS_GIVEN=()
DRY_RUN=0
ALLOW_DIRTY=0
FORCE=0
ONLY_FUNCTIONS=""
WITH_SECRET=""
ONLY_CHANGED=0
SINCE=""
TOGETHER=""
FROM_BATCH=1
BATCH_SIZE=10
PAUSE=90
RETRY_PAUSE=900
SKIP_BUILD=0
ALLOW_FOREIGN_WEB=0

need_value() { [ "$#" -ge 2 ] || die "$1 needs a value"; }

while [ "$#" -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --dry-run) DRY_RUN=1 ;;
    --allow-dirty) ALLOW_DIRTY=1 ;;
    --force) FORCE=1 ;;
    --only-changed) ONLY_CHANGED=1 ;;
    --skip-build) SKIP_BUILD=1 ;;
    --allow-foreign-web-config) ALLOW_FOREIGN_WEB=1 ;;
    --functions) need_value "$@"; ONLY_FUNCTIONS="$2"; shift ;;
    --with-secret) need_value "$@"; WITH_SECRET="$2"; shift ;;
    --since) need_value "$@"; SINCE="$2"; shift ;;
    --together) need_value "$@"; TOGETHER="$2"; shift ;;
    --from-batch) need_value "$@"; FROM_BATCH="$2"; shift ;;
    --batch-size) need_value "$@"; BATCH_SIZE="$2"; shift ;;
    --pause) need_value "$@"; PAUSE="$2"; shift ;;
    --retry-pause) need_value "$@"; RETRY_PAUSE="$2"; shift ;;
    -*) die "unknown option $1 (see --help)" ;;
    *)
      if [ -z "$PROJECT" ]; then PROJECT="$1"; else STEPS_GIVEN+=("$1"); fi ;;
  esac
  shift
done

if [ -z "$PROJECT" ]; then
  usage >&2
  die "name the project to deploy to (there is no default)"
fi
case "$PROJECT" in indexes|functions|hosting|rules|all) die "the first argument is the project, not a step: scripts/deploy.sh <project> $PROJECT" ;; esac
for n in "$FROM_BATCH" "$BATCH_SIZE" "$PAUSE" "$RETRY_PAUSE"; do is_number "$n" || die "not a whole number: $n"; done
[ "$BATCH_SIZE" -ge 1 ] || die "--batch-size must be at least 1"
[ "$FROM_BATCH" -ge 1 ] || die "--from-batch starts at 1"
[ -z "$SINCE" ] || [ "$ONLY_CHANGED" = 1 ] || die "--since only makes sense with --only-changed"

want() { local s; for s in "${STEPS[@]}"; do [ "$s" = "$1" ] && return 0; done; return 1; }

STEPS=()
if [ "${#STEPS_GIVEN[@]}" -eq 0 ]; then
  # A functions-only option without a step means the functions step, not a full release.
  if [ -n "$ONLY_FUNCTIONS$WITH_SECRET" ] || [ "$FROM_BATCH" -gt 1 ]; then STEPS=(functions); else STEPS=("${ALL_STEPS[@]}"); fi
else
  for s in "${STEPS_GIVEN[@]}"; do
    case "$s" in
      all) STEPS=("${ALL_STEPS[@]}") ;;
      indexes|functions|hosting|rules) STEPS+=("$s") ;;
      *) die "unknown step \"$s\" (indexes | functions | hosting | rules | all)" ;;
    esac
  done
fi
if { [ -n "$ONLY_FUNCTIONS$WITH_SECRET$TOGETHER" ] || [ "$ONLY_CHANGED" = 1 ] || [ "$FROM_BATCH" -gt 1 ]; } && ! want functions; then
  die "--functions / --with-secret / --only-changed / --together / --from-batch need the functions step"
fi

command -v node >/dev/null 2>&1 || die "node is not on PATH"
command -v npx >/dev/null 2>&1 || die "npx is not on PATH"

# An alias from .firebaserc becomes its project id (file names, the functions environment and checks use the id).
PROJECT_ID="$(node -e '
  const fs = require("fs");
  let map = {};
  try { map = JSON.parse(fs.readFileSync(".firebaserc", "utf8")).projects || {}; } catch {}
  process.stdout.write(String(map[process.argv[1]] || process.argv[1]));
' "$PROJECT")"
case "$PROJECT_ID" in *[!a-z0-9-]*|'') die "\"$PROJECT_ID\" is not a Firebase project id" ;; esac

# ---------------------------------------------------------------------------------------------------------------
# Git state
# ---------------------------------------------------------------------------------------------------------------

COMMIT="unknown"
DIRTY=""
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  COMMIT="$(git rev-parse --short HEAD 2>/dev/null || echo unknown)"
  DIRTY="$(git status --porcelain 2>/dev/null)"
elif [ "$ALLOW_DIRTY" = 0 ] && [ "$DRY_RUN" = 0 ]; then
  die "not a git checkout, so there is no way to tell what is being deployed (--allow-dirty to go ahead)"
fi
if [ -n "$DIRTY" ]; then
  if [ "$ALLOW_DIRTY" = 0 ] && [ "$DRY_RUN" = 0 ]; then
    echo "$DIRTY" | head -15 >&2
    die "the git tree has uncommitted changes. Commit them, or pass --allow-dirty to deploy what is on disk."
  fi
  if [ "$ALLOW_DIRTY" = 0 ]; then say "WARNING: uncommitted changes. A real run refuses to start without --allow-dirty."; fi
fi

STATE_DIR="$ROOT/.deploy-logs/$PROJECT_ID"
BASELINE_FILE="$STATE_DIR/functions-baseline"
LOG_DIR="$STATE_DIR/$(date +%Y%m%d-%H%M%S)"
LOCK_DIR="$STATE_DIR/lock"

if [ "$ONLY_CHANGED" = 1 ] && [ -z "$SINCE" ]; then
  [ -f "$BASELINE_FILE" ] || die "--only-changed: no full functions deploy to $PROJECT_ID has been recorded on this machine. Pass --since <the commit that is deployed>."
  SINCE="$(head -n 1 "$BASELINE_FILE" | tr -d '[:space:]')"
fi

say "Project : $PROJECT_ID$([ "$PROJECT" != "$PROJECT_ID" ] && echo " (alias $PROJECT)")"
say "Commit  : $COMMIT$([ -n "$DIRTY" ] && echo " + uncommitted changes")"
say "Steps   : ${STEPS[*]}$([ "$DRY_RUN" = 1 ] && echo "   (dry run: nothing is built or deployed)")"

# ---------------------------------------------------------------------------------------------------------------
# Summary (printed however the script ends)
# ---------------------------------------------------------------------------------------------------------------

STEP_STATUS=()      # "step|status|detail"
FN_OK=()
FN_FAILED=()
FN_PENDING=()
IN_FLIGHT=()        # being deployed (or waiting for the retry) right now
FN_TOTAL=0
LOCKED=0
SUMMARY_DONE=0

record() {
  local status="$2"
  if [ "$DRY_RUN" = 1 ] && [ "$status" = ok ]; then status="would run"; fi
  STEP_STATUS+=("$1|$status|${3:-}")
}

summary() {
  [ "$SUMMARY_DONE" = 1 ] && return
  SUMMARY_DONE=1
  local entry step status detail s found
  echo
  echo "==== Deploy summary: $PROJECT_ID @ $COMMIT$([ -n "$DIRTY" ] && echo " + uncommitted changes")$([ "$DRY_RUN" = 1 ] && echo " (DRY RUN)") ===="
  for s in "${ALL_STEPS[@]}"; do
    found=0
    for entry in ${STEP_STATUS[@]+"${STEP_STATUS[@]}"}; do
      IFS='|' read -r step status detail <<<"$entry"
      if [ "$step" = "$s" ]; then printf '  %-10s %-12s %s\n' "$step" "$status" "$detail"; found=1; fi
    done
    if [ "$found" = 0 ]; then
      if want "$s"; then printf '  %-10s %-12s\n' "$s" "NOT RUN"; else printf '  %-10s %-12s\n' "$s" "not selected"; fi
    fi
  done
  if want functions && [ "$FN_TOTAL" -gt 0 ] && [ "$DRY_RUN" = 0 ]; then
    echo "  Functions: ${#FN_OK[@]} deployed, ${#FN_FAILED[@]} failed, ${#FN_PENDING[@]} not attempted (of $FN_TOTAL)"
    if [ "${#FN_FAILED[@]}" -gt 0 ]; then echo "  Failed       : ${FN_FAILED[*]}"; fi
    if [ "${#FN_PENDING[@]}" -gt 0 ]; then echo "  Not attempted: ${FN_PENDING[*]}"; fi
    if [ "${#FN_FAILED[@]}" -gt 0 ] || [ "${#FN_PENDING[@]}" -gt 0 ]; then
      printf '%s\n' ${FN_FAILED[@]+"${FN_FAILED[@]}"} ${FN_PENDING[@]+"${FN_PENDING[@]}"} >"$LOG_DIR/functions-remaining.txt"
      echo "  To finish    : scripts/deploy.sh $PROJECT functions --functions @${LOG_DIR#"$ROOT"/}/functions-remaining.txt$([ "$FORCE" = 1 ] && echo " --force")$([ "$ALLOW_DIRTY" = 1 ] && echo " --allow-dirty")"
    fi
  fi
  if [ "$DRY_RUN" = 0 ]; then echo "  Logs: ${LOG_DIR#"$ROOT"/}"; fi
  echo "  Time: $((SECONDS / 60)) min $((SECONDS % 60)) s"
}

finish() {
  # Stopped in the middle of a batch: nobody knows how far those functions got.
  if [ "${#IN_FLIGHT[@]}" -gt 0 ]; then FN_FAILED+=("${IN_FLIGHT[@]}"); IN_FLIGHT=(); fi
  summary
  exit "$1"
}
unlock() { if [ "$LOCKED" = 1 ]; then rm -rf "$LOCK_DIR"; LOCKED=0; fi; }
trap unlock EXIT
trap 'echo; echo "Interrupted."; finish 130' INT TERM

# One deploy per project at a time: a forgotten background run fighting a new one is how functions end up broken.
if [ "$DRY_RUN" = 0 ]; then
  mkdir -p "$STATE_DIR"
  if ! mkdir "$LOCK_DIR" 2>/dev/null; then
    die "another deploy to $PROJECT_ID seems to be running ($(cat "$LOCK_DIR/info" 2>/dev/null || echo "no details")). If it is not, delete ${LOCK_DIR#"$ROOT"/} and start again."
  fi
  LOCKED=1
  echo "pid $$, started $(date '+%Y-%m-%d %H:%M:%S')" >"$LOCK_DIR/info"
  mkdir -p "$LOG_DIR"
fi

# Runs a command with its output on screen and in a log file. In a dry run it is only printed.
run_logged() {
  local log="$1"; shift
  if [ "$DRY_RUN" = 1 ]; then say "  would run: $(quoted "$@")"; return 0; fi
  say "  running: $(quoted "$@")"
  "$@" 2>&1 | tee "$LOG_DIR/$log"
  return "${PIPESTATUS[0]}"
}

# ---------------------------------------------------------------------------------------------------------------
# Before anything is deployed: everything that can fail locally
# ---------------------------------------------------------------------------------------------------------------

BATCH_REGION=()
BATCH_NAMES=()
if want functions; then
  [ -d functions/node_modules/firebase-functions ] || die "functions/node_modules is missing: run  npm --prefix functions ci"
  PLAN_ARGS=(--project-id "$PROJECT_ID" --batch-size "$BATCH_SIZE")
  [ -n "$ONLY_FUNCTIONS" ] && PLAN_ARGS+=(--functions "$ONLY_FUNCTIONS")
  [ -n "$WITH_SECRET" ] && PLAN_ARGS+=(--with-secret "$WITH_SECRET")
  [ -n "$TOGETHER" ] && PLAN_ARGS+=(--together "$TOGETHER")
  [ "$ONLY_CHANGED" = 1 ] && PLAN_ARGS+=(--only-changed --since "$SINCE")
  PLAN="$(node scripts/lib/deploy-plan.cjs "${PLAN_ARGS[@]}")"
  PLAN_CODE=$?
  say
  say "Functions plan:"
  while IFS=$'\t' read -r kind a b c; do
    case "$kind" in
      INFO) say "  $a" ;;
      ERROR) say "  ERROR: $a" ;;
      BATCH) BATCH_REGION+=("$b"); BATCH_NAMES+=("$c") ;;
    esac
  done <<<"$PLAN"
  [ "$PLAN_CODE" -eq 0 ] || finish 2
  if [ "${#BATCH_NAMES[@]}" -gt 0 ] && [ "$FROM_BATCH" -gt "${#BATCH_NAMES[@]}" ]; then
    say "  ERROR: --from-batch $FROM_BATCH: the plan has only ${#BATCH_NAMES[@]} batches"
    finish 2
  fi
  for ((i = FROM_BATCH - 1; i < ${#BATCH_NAMES[@]}; i++)); do
    IFS=',' read -r -a arr <<<"${BATCH_NAMES[$i]}"
    FN_TOTAL=$((FN_TOTAL + ${#arr[@]}))
  done
fi

if want hosting; then
  say
  if [ "$SKIP_BUILD" = 1 ]; then
    say "Web build: skipped (--skip-build), deploying dist/ as it is"
  else
    say "Web build (before anything is deployed, so a broken build stops the release early):"
    if ! run_logged build.log npm run build; then record hosting FAILED "npm run build failed"; finish 1; fi
  fi
  if [ "$DRY_RUN" = 0 ]; then
    [ -f dist/index.html ] || { record hosting FAILED "dist/index.html is missing"; finish 1; }
    # src/lib/firebase.js decides which Firebase project the web app talks to. Serving a build made for another
    # project from this project's site would send its visitors to the other project's data.
    if ! grep -rqE "projectId:[^,}]*\"${PROJECT_ID}\"|\"${PROJECT_ID}\\.firebaseapp\\.com\"" dist/assets 2>/dev/null; then
      if [ "$ALLOW_FOREIGN_WEB" = 1 ]; then
        say "WARNING: the web build is not configured for $PROJECT_ID (--allow-foreign-web-config given)."
      else
        record hosting FAILED "the web build is configured for another Firebase project"
        say "ERROR: the web build in dist/ does not use the Firebase project $PROJECT_ID (see firebaseConfig in src/lib/firebase.js)."
        say "       Deployed here, it would work on another project's data. Nothing has been deployed."
        finish 1
      fi
    fi
    # An emulator build (vite build --mode emulator) has the right project id but points at 127.0.0.1.
    if grep -rqE "VITE_USE_FIREBASE_EMULATOR:\"true\"" dist/assets 2>/dev/null; then
      record hosting FAILED "the web build in dist/ is an emulator build"
      say "ERROR: dist/ was built for the local emulators (VITE_USE_FIREBASE_EMULATOR=true). Rebuild with npm run build."
      finish 1
    fi
  fi
fi

# ---------------------------------------------------------------------------------------------------------------
# Steps
# ---------------------------------------------------------------------------------------------------------------

step_indexes() {
  say
  say "== indexes: Firestore indexes =="
  if run_logged indexes.log "${FIREBASE[@]}" deploy --only firestore:indexes --project "$PROJECT" --non-interactive; then
    record indexes ok
  else
    record indexes FAILED "see indexes.log"
    return 1
  fi
}

# deploy_batch <log file> <name>...   Sets BATCH_FAILED (names) and BATCH_FATAL (a reason retrying cannot fix).
deploy_batch() {
  local log="$1"; shift
  local only="" name code clean
  for name in "$@"; do only+="functions:$name,"; done
  local cmd=("${FIREBASE[@]}" deploy --only "${only%,}" --project "$PROJECT" --non-interactive)
  [ "$FORCE" = 1 ] && cmd+=(--force)
  BATCH_FAILED=()
  BATCH_FATAL=""
  if [ "$DRY_RUN" = 1 ]; then say "  would run: $(quoted "${cmd[@]}")"; return 0; fi
  IN_FLIGHT=("$@")
  "${cmd[@]}" >"$LOG_DIR/$log" 2>&1
  code=$?
  clean="$(strip_ansi <"$LOG_DIR/$log")"
  for name in "$@"; do
    if [ "$code" -eq 0 ]; then FN_OK+=("$name"); continue; fi
    # The CLI can exit non-zero after every function went through (e.g. the artifact cleanup policy on a new project).
    if grep -qE "functions\[$name\([a-z0-9-]+\)\] (Successful (create|update) operation|Skipped)" <<<"$clean" \
      && ! grep -qiE "failed to (create|update) function (projects/[^ ]*/functions/)?$name( |\$)" <<<"$clean"; then
      FN_OK+=("$name")
    else
      BATCH_FAILED+=("$name")
    fi
  done
  if [ "${#BATCH_FAILED[@]}" -gt 0 ]; then
    grep -E "^Error:|Quota exceeded|Pass the --force|non-interactive mode|firebase functions:delete" <<<"$clean" | sort -u | head -6 | sed 's/^/      /'
    if grep -qE "Pass the --force option|cannot proceed in non-interactive mode" <<<"$clean"; then
      BATCH_FATAL="firebase-tools wants --force for this (read the lines above, then run again with --force if that is what you mean)"
    elif grep -qiE "Failed to authenticate|firebase login|Invalid project|does not have permission|PERMISSION_DENIED" <<<"$clean"; then
      BATCH_FATAL="sign-in or permission problem: run  ${FIREBASE[*]} login  and check access to $PROJECT_ID"
    fi
  elif [ "$code" -ne 0 ]; then
    say "    note: firebase-tools exited with $code although every function in the batch deployed (see $log)"
  fi
  IN_FLIGHT=(${BATCH_FAILED[@]+"${BATCH_FAILED[@]}"})
  return 0
}

step_functions() {
  local total="${#BATCH_NAMES[@]}" i n names region
  say
  if [ "$total" -eq 0 ]; then say "== functions: nothing to deploy =="; record functions ok "nothing to deploy"; return 0; fi
  say "== functions: $FN_TOTAL in batches $FROM_BATCH to $total, ${PAUSE}s apart =="
  # Until a batch succeeds its functions count as not attempted.
  for ((i = FROM_BATCH - 1; i < total; i++)); do
    IFS=',' read -r -a arr <<<"${BATCH_NAMES[$i]}"
    FN_PENDING+=("${arr[@]}")
  done
  [ "$FROM_BATCH" -gt 1 ] && say "  starting at batch $FROM_BATCH (--from-batch)"

  for ((i = FROM_BATCH - 1; i < total; i++)); do
    n=$((i + 1))
    names="${BATCH_NAMES[$i]}"
    region="${BATCH_REGION[$i]}"
    IFS=',' read -r -a arr <<<"$names"
    say "  batch $n/$total  $region  (${#arr[@]}): ${names//,/ }"
    FN_PENDING=("${FN_PENDING[@]:${#arr[@]}}")
    deploy_batch "functions-batch-$(printf '%02d' "$n").log" "${arr[@]}"

    if [ "${#BATCH_FAILED[@]}" -gt 0 ] && [ -z "$BATCH_FATAL" ]; then
      say "    failed: ${BATCH_FAILED[*]}"
      say "    one retry in ${RETRY_PAUSE}s (Ctrl-C now is safe) ..."
      sleep "$RETRY_PAUSE"
      say "  batch $n/$total  retry (${#BATCH_FAILED[@]}): ${BATCH_FAILED[*]}"
      deploy_batch "functions-batch-$(printf '%02d' "$n")-retry.log" "${BATCH_FAILED[@]}"
    fi
    if [ "${#BATCH_FAILED[@]}" -gt 0 ]; then
      FN_FAILED+=("${BATCH_FAILED[@]}")
      IN_FLIGHT=()
      say "    FAILED: ${BATCH_FAILED[*]}"
      [ -n "$BATCH_FATAL" ] && say "    $BATCH_FATAL"
      record functions FAILED "stopped at batch $n of $total"
      return 1
    fi
    [ "$DRY_RUN" = 1 ] || say "    ok"
    if [ "$n" -lt "$total" ]; then
      if [ "$DRY_RUN" = 1 ]; then say "  would pause ${PAUSE}s"; else say "  pausing ${PAUSE}s (Ctrl-C now is safe) ..."; sleep "$PAUSE"; fi
    fi
  done
  record functions ok "$FN_TOTAL functions"

  # What --only-changed compares against next time: only a run that left EVERY function on this exact commit.
  if [ "$DRY_RUN" = 0 ] && [ -z "$DIRTY" ] && [ -z "$ONLY_FUNCTIONS$WITH_SECRET" ] && [ "$FROM_BATCH" -eq 1 ] && [ "$COMMIT" != unknown ]; then
    git rev-parse HEAD >"$BASELINE_FILE"
    say "  recorded $COMMIT as the deployed functions of $PROJECT_ID (used by --only-changed)"
  fi
}

step_hosting() {
  say
  say "== hosting: dist/ =="
  if run_logged hosting.log "${FIREBASE[@]}" deploy --only hosting --project "$PROJECT" --non-interactive; then
    record hosting ok
  else
    record hosting FAILED "see hosting.log"
    return 1
  fi
}

step_rules() {
  say
  say "== rules: Firestore rules, then Storage rules =="
  if ! run_logged rules-firestore.log "${FIREBASE[@]}" deploy --only firestore:rules --project "$PROJECT" --non-interactive; then
    record rules FAILED "Firestore rules: see rules-firestore.log"
    return 1
  fi
  if node -e 'process.exit(JSON.parse(require("fs").readFileSync("firebase.json", "utf8")).storage ? 0 : 1)'; then
    if ! run_logged rules-storage.log "${FIREBASE[@]}" deploy --only storage --project "$PROJECT" --non-interactive; then
      record rules FAILED "Firestore rules deployed; Storage rules failed: see rules-storage.log"
      return 1
    fi
  fi
  record rules ok
}

for s in "${ALL_STEPS[@]}"; do
  want "$s" || continue
  "step_$s" || finish 1
done
finish 0
