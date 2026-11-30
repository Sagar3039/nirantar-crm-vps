#!/usr/bin/env bash
# One-command release from the PC (Git Bash / Linux / macOS) to the VPS.
#
#   deploy/vps/release.sh                  production: infra push, API image, web app, help site, migrate, rollout
#   deploy/vps/release.sh --staging        staging API only (https://<site>/staging/api/*)
#   deploy/vps/release.sh --tag TAG        reuse an image / web build already on the VPS (e.g. promote
#                                          what staging runs: `rollout.sh status` shows the tag)
#   options: --no-web  --no-api  --no-docs  --no-push (skip copying deploy/vps)  --host user@host
#            (help site only: --no-api --no-web)
#   deploy/vps/release.sh --rollback [--staging]    previous tag back
#   deploy/vps/release.sh --status
#
# Ships the COMMITTED tree (git archive HEAD), never uncommitted files, and never anything from
# Firebase: the server image and the web app are built ON the VPS (no GitHub keys there).
# Rollout (deploy/vps/rollout.sh on the VPS): migrations as the owner role, a new api container next
# to the old one, the old one is stopped only when the new one is healthy, then /api/healthz is checked
# through Caddy; any failure puts the previous tag back. The 3 newest images / web builds are kept.
set -euo pipefail
HOST=deploy@189.72.185.30
KEY=${SSH_KEY:-$HOME/.ssh/nirantar_vps_ed25519}
ENV=prod; TAG=""; DO_WEB=1; DO_API=1; DO_DOCS=1; DO_PUSH=1; MODE=release
while [ $# -gt 0 ]; do
  case "$1" in
    --staging) ENV=staging ;;
    --tag) TAG=$2; shift ;;
    --no-web) DO_WEB=0 ;;
    --no-api) DO_API=0 ;;
    --no-docs) DO_DOCS=0 ;;
    --no-push) DO_PUSH=0 ;;
    --host) HOST=$2; shift ;;
    --rollback) MODE=rollback ;;
    --status) MODE=status ;;
    -h|--help) sed -n '2,19p' "$0"; exit 0 ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
  shift
done
[ "$ENV" = staging ] && DO_WEB=0 && DO_DOCS=0

ROOT=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
cd "$ROOT"
SUDO=sudo; case "$HOST" in root@*) SUDO="" ;; esac
R="$SUDO /opt/nirantar/deploy/rollout.sh"
remote() { ssh -i "$KEY" -o BatchMode=yes -o ServerAliveInterval=30 "$HOST" "$@"; }
say() { echo "[release $(date +%H:%M:%S)] $*"; }

case "$MODE" in
  status) remote "$R status"; exit ;;
  rollback) remote "$R rollback $ENV"; exit ;;
esac

if [ -n "$(git status --porcelain -- server src public functions index.html vite.config.js vite-plugin-*.js package.json package-lock.json deploy/vps docs-site)" ]; then
  say "WARNING: uncommitted changes are NOT released (only HEAD $(git rev-parse --short HEAD) is)"
fi
TAG=${TAG:-$(date -u +%Y%m%d-%H%M)-$(git rev-parse --short=8 HEAD)}
say "tag $TAG -> $ENV ($HOST)"

if [ $DO_PUSH = 1 ]; then
  say "infra: copying deploy/vps and running install.sh"
  "$ROOT/deploy/vps/push.sh" "$HOST" >/dev/null
fi

if [ $DO_API = 1 ] && ! remote "$R has-image $TAG"; then
  say "api: shipping server/ and building the image on the VPS"
  git archive --format=tar HEAD:server | remote "$R build $TAG"
fi

if [ $DO_WEB = 1 ] && ! remote "$R has-web $TAG"; then
  say "web: shipping the app source and building it on the VPS (a few minutes)"
  git archive --format=tar HEAD -- . ':(exclude)server' ':(exclude)tests' ':(exclude)docs' \
      ':(exclude)migration' ':(exclude)integration-proposals' ':(exclude)deploy' ':(exclude)docs-site' \
    | remote "$R web $TAG"
fi

if [ $DO_DOCS = 1 ] && ! remote "$R has-docs $TAG"; then
  say "docs: shipping docs-site/ and building the help site on the VPS"
  git archive --format=tar HEAD:docs-site | remote "$R docs $TAG"
fi

if [ $DO_API = 1 ]; then remote "$R deploy $ENV $TAG"; fi
if [ $DO_WEB = 1 ]; then remote "$R activate-web $TAG"; fi
if [ $DO_DOCS = 1 ]; then remote "$R activate-docs $TAG"; fi
remote "$R prune"
say "done: $ENV runs $TAG"
remote "$R status" | sed 's/^/    /'
