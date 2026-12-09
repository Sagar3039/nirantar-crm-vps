#!/usr/bin/env bash
# Release steps ON THE VPS (root). Normally started from the PC by deploy/vps/release.sh.
#
#   rollout.sh build TAG              docker build nirantar-api:TAG from a server/ tar on stdin
#   rollout.sh has-image TAG          exit 0 when nirantar-api:TAG exists
#   rollout.sh web TAG                build the Vite app from a source tar on stdin (in a node container)
#                                     into /opt/nirantar/web/releases/TAG (not live yet)
#   rollout.sh has-web TAG            exit 0 when that web release exists
#   rollout.sh deploy prod|staging TAG
#                                     migrate (owner role) -> grants -> start a new api container next to
#                                     the old one -> wait healthy -> stop the old one -> check
#                                     https://<site>/<api>/healthz through Caddy -> worker.
#                                     Any failure: back to the previous tag (automatic rollback).
#   rollout.sh activate-web TAG       point /opt/nirantar/web/current at TAG (atomic), check, else revert
#   rollout.sh docs TAG               build the help site (docs-site/ tar on stdin, plain node, no npm install)
#                                     into /opt/nirantar/docs/releases/TAG (not live yet)
#   rollout.sh has-docs TAG           exit 0 when that docs release exists
#   rollout.sh activate-docs TAG      point /opt/nirantar/docs/current at TAG (atomic), check docs.<brand>, else revert
#   rollout.sh rollback prod|staging  deploy the tag that was live before the current one
#   rollout.sh prune                  keep the 3 newest api images / web / docs releases (+ whatever is live)
#   rollout.sh status                 tags, containers, health
#   rollout.sh note TEXT...           append one line to /var/lib/nirantar/releases.log (release.sh --force-untested)
#
# Migrations must be backward compatible with the previous API version: a rollback does not undo them.
set -euo pipefail
DEPLOY=/opt/nirantar/deploy
WEB=/opt/nirantar/web
DOCS=/opt/nirantar/docs
STATE=/var/lib/nirantar
KEEP=3
mkdir -p "$STATE"
log() { echo "[rollout $(date +%H:%M:%S)] $*"; }
die() { log "ERROR: $*"; exit 1; }

SITE=$(sed -n 's/^SITE_ADDRESS=//p' "$DEPLOY/.env" 2>/dev/null | tail -1)
SITE=${SITE:-srv2214325.hstgr.cloud}
# Brand hosts served by the same app (Caddyfile brand block): the app treats them as its own hosts, not customer sites.
BRAND_HOSTS=$(sed -n 's/^BRAND_SITE_ADDRESSES=//p' "$DEPLOY/.env" 2>/dev/null | tail -1 | tr -d '" ')
APP_ORIGIN=$(sed -n 's/^APP_ORIGIN=//p' "$DEPLOY/.env" 2>/dev/null | tail -1)
APP_ORIGIN=${APP_ORIGIN:-https://$SITE}
BRAND_APEX=$(sed -n 's/^BRAND_APEX=//p' "$DEPLOY/.env" 2>/dev/null | tail -1 | tr -d '" ')

env_get() { sed -n "s/^$2=//p" "$1" 2>/dev/null | tail -1; }
env_set() { # file key value
  touch "$1"
  if grep -q "^$2=" "$1"; then sed -i "s|^$2=.*|$2=$3|" "$1"; else printf '%s=%s\n' "$2" "$3" >> "$1"; fi
}
valid_tag() { [[ "$1" =~ ^[a-z0-9][a-z0-9._-]{0,100}$ ]] || die "bad tag '$1'"; }

target() {
  case "$1" in
    prod)    DIR=$DEPLOY;         TAGVAR=API_TAG;         API=api;         WORKER=worker;         MIGRATE=migrate;         HPATH=/api/healthz ;;
    staging) DIR=$DEPLOY/staging; TAGVAR=STAGING_API_TAG; API=staging-api; WORKER=staging-worker; MIGRATE=staging-migrate; HPATH=/staging/api/healthz ;;
    *) die "target must be prod or staging" ;;
  esac
}
dc() { (cd "$DIR" && docker compose "$@"); }
public_health() { # 200 from https://SITE$HPATH via loopback (real certificate name), a few tries
  local i code
  for i in $(seq 1 10); do
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 --resolve "$SITE:443:127.0.0.1" "https://$SITE$HPATH" || true)
    [ "$code" = 200 ] && return 0
    sleep 2
  done
  log "https://$SITE$HPATH -> $code"
  return 1
}
wait_healthy() { # container id, seconds
  local id=$1 t=${2:-120} s
  for _ in $(seq 1 "$t"); do
    s=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null || echo gone)
    case "$s" in healthy) return 0 ;; unhealthy|exited|dead|gone) break ;; esac
    sleep 1
  done
  log "container ${id:0:12} is '$s'; last log lines:"
  docker logs --tail 40 "$id" 2>&1 | sed 's/^/    /'
  return 1
}

cmd_build() {
  local tag=$1; valid_tag "$tag"
  if docker image inspect "nirantar-api:$tag" >/dev/null 2>&1; then log "image nirantar-api:$tag exists"; cat >/dev/null; return 0; fi
  log "building nirantar-api:$tag"
  docker build --pull -q --label "nirantar.release=$tag" -t "nirantar-api:$tag" - >/dev/null
  log "built nirantar-api:$tag ($(docker image inspect -f '{{.Size}}' "nirantar-api:$tag" | awk '{printf "%.0f MB", $1/1048576}'))"
}

cmd_web() {
  local tag=$1; valid_tag "$tag"
  local out=$WEB/releases/$tag
  if [ -f "$out/app.html" ]; then log "web release $tag exists"; cat >/dev/null; return 0; fi
  local src=/opt/nirantar/build/web-$tag
  rm -rf "$src"; mkdir -p "$src"
  tar -xf - -C "$src"
  log "building the web app ($tag) in node:22-bookworm-slim"
  docker run --rm --memory 6g -v "$src:/src" -v nirantar_npm_cache:/root/.npm -w /src \
    -e VITE_APP_HOSTS="$SITE${BRAND_HOSTS:+,$BRAND_HOSTS}" -e VITE_BUILD_ID="$tag" -e CI=true \
    -e VITE_CRM_API_URL="/api" -e VITE_AI_ASSIST="${WEB_AI_ASSIST:-on}" -e VITE_APP_ORIGIN="$APP_ORIGIN" \
    node:22-bookworm-slim sh -c 'npm ci --no-audit --no-fund --loglevel=error && npm run build' > "$STATE/web-build-$tag.log" 2>&1 \
    || { tail -30 "$STATE/web-build-$tag.log"; rm -rf "$src"; die "web build failed (full log $STATE/web-build-$tag.log)"; }
  [ -f "$src/dist/index.html" ] && [ -f "$src/dist/app.html" ] || { rm -rf "$src"; die "dist/ has no index.html / app.html"; }
  rm -rf "$out.tmp"; mv "$src/dist" "$out.tmp"
  chown -R root:root "$out.tmp"; chmod -R a+rX "$out.tmp"
  mv "$out.tmp" "$out"
  rm -rf "$src"
  log "web release $tag ready ($(du -sh "$out" | cut -f1))"
}

cmd_docs() {
  local tag=$1; valid_tag "$tag"
  local out=$DOCS/releases/$tag
  if [ -f "$out/index.html" ]; then log "docs release $tag exists"; cat >/dev/null; return 0; fi
  local src=/opt/nirantar/build/docs-$tag
  rm -rf "$src"; mkdir -p "$src" "$DOCS/releases"
  tar -xf - -C "$src"
  log "building the help site ($tag) in node:22-bookworm-slim"
  docker run --rm --memory 512m --network none -v "$src:/src" -w /src node:22-bookworm-slim     node build.mjs --out /src/dist > "$STATE/docs-build-$tag.log" 2>&1     || { tail -30 "$STATE/docs-build-$tag.log"; rm -rf "$src"; die "docs build failed (full log $STATE/docs-build-$tag.log)"; }
  [ -f "$src/dist/index.html" ] && [ -f "$src/dist/404.html" ] && [ -f "$src/dist/sitemap.xml" ] || { rm -rf "$src"; die "docs dist/ is incomplete"; }
  rm -rf "$out.tmp"; mv "$src/dist" "$out.tmp"
  chown -R root:root "$out.tmp"; chmod -R a+rX "$out.tmp"
  mv "$out.tmp" "$out"
  rm -rf "$src"
  log "docs release $tag ready ($(du -sh "$out" | cut -f1), $(tail -1 "$STATE/docs-build-$tag.log"))"
}

cmd_activate_docs() {
  local tag=$1; valid_tag "$tag"
  [ -f "$DOCS/releases/$tag/index.html" ] || die "no docs release $tag"
  local prev; prev=$(readlink "$DOCS/current" || true)
  ln -sfn "releases/$tag" "$DOCS/current.tmp" && mv -Tf "$DOCS/current.tmp" "$DOCS/current"
  if [ -z "$BRAND_APEX" ]; then
    log "docs: BRAND_APEX is not set in $DEPLOY/.env; $tag is current but was not checked"
    echo "$(date -Is) docs $tag prev=${prev#releases/}" >> "$STATE/releases.log"
    return 0
  fi
  local host="docs.$BRAND_APEX" ok=1 p code want
  for p in / /contacts/tags/ /sitemap.xml /robots.txt /no-such-page/; do
    want=200; [ "$p" = /no-such-page/ ] && want=404
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 --resolve "$host:443:127.0.0.1" "https://$host$p" || true)
    [ "$code" = "$want" ] || { log "docs: $p -> $code (want $want)"; ok=0; }
  done
  if [ $ok = 1 ]; then
    echo "$(date -Is) docs $tag prev=${prev#releases/}" >> "$STATE/releases.log"
    log "docs: $tag is live on https://$host"
  else
    [ -n "$prev" ] && ln -sfn "$prev" "$DOCS/current.tmp" && mv -Tf "$DOCS/current.tmp" "$DOCS/current"
    die "docs: checks failed; back to ${prev:-nothing}"
  fi
}

# rollout of TAG for one target; returns 1 (after restoring what ran before) on failure
roll() {
  local env=$1 tag=$2
  target "$env"
  # staging is isolated from production's networks (docs/vps/STAGING.md): its database must be in staging-postgres
  if [ "$env" = staging ] && ! grep -q 'name: nirantar_backend' "$DIR/docker-compose.yml" && [ ! -e /etc/nirantar/staging-own-pg ]; then
    log "staging: its database is still in production's postgres, which isolated staging cannot reach; run staging/staging-db.sh move first"
    return 1
  fi
  docker image inspect "nirantar-api:$tag" >/dev/null 2>&1 || die "no image nirantar-api:$tag (build it first)"
  local prev; prev=$(env_get "$DIR/.env" "$TAGVAR")
  log "$env: ${prev:-none} -> $tag"
  env_set "$DIR/.env" "$TAGVAR" "$tag"

  log "$env: migrations (owner role)"
  if ! dc run --rm --no-deps "$MIGRATE"; then
    env_set "$DIR/.env" "$TAGVAR" "${prev:-unset}"
    log "$env: migration failed; nothing else changed"; return 1
  fi
  "$DEPLOY/postgres/roles.sh" >/dev/null

  local old new n
  old=$(dc ps -q "$API" || true)
  n=$(printf '%s\n' "$old" | grep -c . || true)
  log "$env: starting a new $API container next to $n running"
  dc up -d --no-deps --no-recreate --scale "$API=$((n + 1))" "$API" >/dev/null 2>&1
  new=$(comm -13 <(printf '%s\n' "$old" | sort) <(dc ps -q "$API" | sort) | head -1)
  [ -n "$new" ] || { env_set "$DIR/.env" "$TAGVAR" "${prev:-unset}"; log "$env: no new container was created"; return 1; }
  if ! wait_healthy "$new" 120; then
    docker rm -f "$new" >/dev/null
    env_set "$DIR/.env" "$TAGVAR" "${prev:-unset}"
    log "$env: new api not healthy; removed it, the old one keeps serving (${prev:-none})"; return 1
  fi
  for id in $old; do
    log "$env: stopping old ${id:0:12}"
    docker stop -t 15 "$id" >/dev/null || true
    docker rm "$id" >/dev/null || true
  done
  if ! public_health; then log "$env: $HPATH failed through Caddy"; return 2; fi

  log "$env: worker"
  dc up -d --no-deps "$WORKER" >/dev/null 2>&1
  sleep 8
  local w; w=$(dc ps -q "$WORKER")
  if [ -z "$w" ] || [ "$(docker inspect -f '{{.State.Running}} {{.RestartCount}}' "$w")" != "true 0" ]; then
    docker logs --tail 30 "$w" 2>&1 | sed 's/^/    /' || true
    log "$env: worker is not running"; return 2
  fi
  echo "$(date -Is) $env $tag prev=${prev:-none}" >> "$STATE/releases.log"
  log "$env: $tag is live"
}

cmd_deploy() {
  local env=$1 tag=$2 rc=0; valid_tag "$tag"; target "$env"
  local prev; prev=$(env_get "$DIR/.env" "$TAGVAR")
  roll "$env" "$tag" || rc=$?
  [ $rc -eq 0 ] && return 0
  if [ $rc -eq 2 ]; then
    if [ -n "$prev" ] && [ "$prev" != unset ] && [ "$prev" != "$tag" ]; then
      log "$env: ROLLING BACK to $prev"
      roll "$env" "$prev" && log "$env: rolled back to $prev" || log "$env: rollback to $prev ALSO failed; check 'rollout.sh status'"
    else
      log "$env: no previous tag to roll back to"
    fi
  fi
  exit 1
}

cmd_rollback() {
  local env=$1; target "$env"
  local cur prev
  cur=$(env_get "$DIR/.env" "$TAGVAR")
  prev=$(grep " $env $cur " "$STATE/releases.log" 2>/dev/null | tail -1 | sed -n 's/.*prev=//p')
  [ -n "$prev" ] && [ "$prev" != none ] || die "$env: no earlier tag recorded for $cur"
  cmd_deploy "$env" "$prev"
}

cmd_activate_web() {
  local tag=$1; valid_tag "$tag"
  [ -f "$WEB/releases/$tag/app.html" ] || die "no web release $tag"
  local prev; prev=$(readlink "$WEB/current" || true)
  ln -sfn "releases/$tag" "$WEB/current.tmp" && mv -Tf "$WEB/current.tmp" "$WEB/current"
  local ok=1 p code
  for p in / /app.html /contacts /login; do
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 --resolve "$SITE:443:127.0.0.1" "https://$SITE$p" || true)
    [ "$code" = 200 ] || { log "web: $p -> $code"; ok=0; }
  done
  if [ $ok = 1 ]; then
    echo "$(date -Is) web $tag prev=${prev#releases/}" >> "$STATE/releases.log"
    log "web: $tag is live"
  else
    [ -n "$prev" ] && ln -sfn "$prev" "$WEB/current.tmp" && mv -Tf "$WEB/current.tmp" "$WEB/current"
    die "web: checks failed; back to ${prev:-nothing}"
  fi
}

cmd_prune() {
  local live; live=" $(env_get "$DEPLOY/.env" API_TAG) $(env_get "$DEPLOY/staging/.env" STAGING_API_TAG) "
  docker images nirantar-api --format '{{.CreatedAt}}|{{.Tag}}' | sort -r | cut -d'|' -f2 | tail -n +$((KEEP + 1)) | while read -r t; do
    [[ "$live" == *" $t "* ]] && continue
    docker rmi "nirantar-api:$t" >/dev/null 2>&1 && log "removed image nirantar-api:$t" || true
  done
  docker image prune -f >/dev/null
  local cur; cur=$(readlink "$WEB/current" | sed 's|releases/||')
  ls -1t "$WEB/releases" | grep -v '^placeholder$' | tail -n +$((KEEP + 1)) | while read -r r; do
    [ "$r" = "$cur" ] && continue
    rm -rf "${WEB:?}/releases/$r" && log "removed web release $r"
  done
  [ -d "$DOCS/releases" ] || return 0
  local dcur; dcur=$(readlink "$DOCS/current" 2>/dev/null | sed 's|releases/||')
  ls -1t "$DOCS/releases" | grep -v '^placeholder$' | tail -n +$((KEEP + 1)) | while read -r r; do
    [ "$r" = "$dcur" ] && continue
    rm -rf "${DOCS:?}/releases/$r" && log "removed docs release $r"
  done || true
}

cmd_status() {
  echo "site: https://$SITE"
  echo "prod    API_TAG=$(env_get "$DEPLOY/.env" API_TAG)"
  echo "staging STAGING_API_TAG=$(env_get "$DEPLOY/staging/.env" STAGING_API_TAG)"
  echo "web     current -> $(readlink "$WEB/current")"
  echo "docs    current -> $(readlink "$DOCS/current" 2>/dev/null || echo none)"
  (cd "$DEPLOY" && docker compose ps --format 'table {{.Name}}\t{{.Image}}\t{{.Status}}')
  (cd "$DEPLOY/staging" && docker compose ps --format 'table {{.Name}}\t{{.Image}}\t{{.Status}}')
  echo "images: $(docker images nirantar-api --format '{{.Tag}}' | tr '\n' ' ')"
  for p in /healthz /api/healthz /staging/api/healthz; do
    printf '%-22s %s\n' "$p" "$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 --resolve "$SITE:443:127.0.0.1" "https://$SITE$p")"
  done
  tail -5 "$STATE/releases.log" 2>/dev/null || true
}

case "${1:-}" in
  build) cmd_build "${2:?tag}" ;;
  has-image) docker image inspect "nirantar-api:${2:?tag}" >/dev/null 2>&1 ;;
  web) cmd_web "${2:?tag}" ;;
  has-web) [ -f "$WEB/releases/${2:?tag}/app.html" ] ;;
  deploy) cmd_deploy "${2:?prod|staging}" "${3:?tag}" ;;
  rollback) cmd_rollback "${2:?prod|staging}" ;;
  activate-web) cmd_activate_web "${2:?tag}" ;;
  docs) cmd_docs "${2:?tag}" ;;
  has-docs) [ -f "$DOCS/releases/${2:?tag}/index.html" ] ;;
  activate-docs) cmd_activate_docs "${2:?tag}" ;;
  prune) cmd_prune ;;
  status) cmd_status ;;
  # one line in the release log (release.sh --force-untested writes "UNTESTED-release ..." here before shipping)
  note) shift; echo "$(date -Is) note $(printf '%s' "$*" | tr -c 'A-Za-z0-9=._:@ -' '_' | cut -c1-300)" >> "$STATE/releases.log" ;;
  *) sed -n '2,24p' "$0"; exit 2 ;;
esac
