#!/usr/bin/env bash
# Run on the workstation (Git Bash / Linux / macOS): copy deploy/vps to the VPS and run install.sh.
#   deploy/vps/push.sh [user@host]
# Never copies docker-compose.override.yml from here (the VPS's own override is kept).
set -euo pipefail
HOST=${1:-root@189.72.185.30}
KEY=${SSH_KEY:-$HOME/.ssh/nirantar_vps_ed25519}
cd "$(dirname "$0")"
SUDO=""; case "$HOST" in root@*) ;; *) SUDO="sudo" ;; esac
tar -cf - --exclude=.gitattributes --exclude=docker-compose.override.yml --exclude=push.sh . \
  | ssh -i "$KEY" "$HOST" "$SUDO mkdir -p /opt/nirantar/deploy && $SUDO tar -xf - --no-same-owner -C /opt/nirantar/deploy && $SUDO bash /opt/nirantar/deploy/install.sh"
