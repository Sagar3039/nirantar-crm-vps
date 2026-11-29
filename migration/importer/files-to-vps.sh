#!/usr/bin/env bash
# Copies the local Firebase Storage mirror (migration/storage/sync.mjs, objects/) to the VPS files area, keeping the
# object paths, so /api/v1/files/<path> links written by load.mjs resolve once the files route is served.
#   /srv/nirantar/files/<target>/<object path>     target: staging (default) or production (only when the owner says)
# Owned by uid/gid 1000 (the api container runs as `node`, uid 1000), directories 750, files 640. /srv/nirantar is
# root-only (700) and Caddy does not mount it, so nothing here is web-public; the API serves files with signed URLs.
#
#   migration/importer/files-to-vps.sh [objects-dir] [staging]
# Env: KEY, HOST as in to-vps.sh.
set -euo pipefail

SRC="${1:-/c/nirantar-migration-data/storage/20261129-083000/objects}"
TARGET="${2:-staging}"
KEY="${KEY:-$HOME/.ssh/nirantar_vps_ed25519}"
HOST="${HOST:-deploy@189.72.185.30}"
case "$TARGET" in staging) ;; *) echo "only the staging target is enabled for now" >&2; exit 2 ;; esac
DEST="/srv/nirantar/files/$TARGET"
SSH=(ssh -i "$KEY" -o BatchMode=yes -o ConnectTimeout=20)

[ -d "$SRC" ] || { echo "no such folder: $SRC" >&2; exit 1; }

tar -C "$SRC" -cf - . | "${SSH[@]}" "$HOST" "set -e
  sudo mkdir -p '$DEST'
  sudo tar -xf - -C '$DEST' --no-same-owner --no-same-permissions
  sudo chown 1000:1000 /srv/nirantar/files
  sudo chmod 750 /srv/nirantar/files
  sudo chown -R 1000:1000 '$DEST'
  sudo find '$DEST' -type d -exec chmod 750 {} +
  sudo find '$DEST' -type f -exec chmod 640 {} +"

# checksums: local vs VPS (paths and hashes only)
# (Git Bash's sha256sum marks binary mode with "*"; normalise and sort the same way on both sides)
norm() { sed 's/ [ *]/  /' | LC_ALL=C sort; }
local_sums="$(cd "$SRC" && find . -type f -print0 | xargs -0 sha256sum | norm)"
remote_sums="$("${SSH[@]}" "$HOST" "sudo sh -c 'cd \"$DEST\" && find . -type f -print0 | xargs -0 sha256sum'" | norm)"
if [ "$local_sums" = "$remote_sums" ]; then
  echo "files: $(printf '%s\n' "$local_sums" | wc -l) objects copied to $DEST, checksums match"
else
  echo "files: checksum or file list differs between $SRC and $DEST" >&2
  diff <(printf '%s\n' "$local_sums" | awk '{print $1}') <(printf '%s\n' "$remote_sums" | awk '{print $1}') | head -5 >&2 || true
  exit 1
fi
