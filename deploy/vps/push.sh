#!/usr/bin/env bash
# Run on the workstation (Git Bash / Linux / macOS): copy deploy/vps to the VPS and run install.sh
# (infra only: postgres, caddy, roles, timers; the api/worker are released with release.sh).
#   deploy/vps/push.sh [user@host]
# Never copies .env files (the VPS keeps its own image tags / SITE_ADDRESS there).
set -euo pipefail
HOST=${1:-deploy@189.72.185.30}
KEY=${SSH_KEY:-$HOME/.ssh/nirantar_vps_ed25519}
cd "$(dirname "$0")"
SUDO=""; case "$HOST" in root@*) ;; *) SUDO="sudo" ;; esac
tar -cf - --exclude=.gitattributes --exclude=.env --exclude=docker-compose.override.yml --exclude=push.sh --exclude=release.sh . \
  | ssh -i "$KEY" -o IdentitiesOnly=yes -o BatchMode=yes "$HOST" "$SUDO mkdir -p /opt/nirantar/deploy && $SUDO tar -xf - --no-same-owner -C /opt/nirantar/deploy && $SUDO rm -f /opt/nirantar/deploy/api.override.example.yml && $SUDO bash /opt/nirantar/deploy/install.sh"
