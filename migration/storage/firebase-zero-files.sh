#!/usr/bin/env bash
# Firebase-zero, step "files": copies what is still ONLY in Firebase Storage to the VPS file store, so nothing the app
# shows depends on the old bucket. Owner-run (docs/vps/FIREBASE_ZERO.md, "Moving the remaining Storage files").
#
#   1. refresh the local mirror (migration/storage/sync.mjs: READ-ONLY against Google, resumable; only objects that are
#      new or changed since the last mirror are downloaded) for the prefixes that matter:
#        accounts/<id>/   every live sub-account (the list comes from --accounts <file>, one id per line, or the VPS
#                         backend-config when --accounts is not given)
#        users/           profile photos (Settings > My Profile, users/<uid>/...)
#        support/  suggestions/   support / suggestion screenshots
#   2. copy the mirrored objects to /srv/nirantar/files/<target>/<same object path> on the VPS WITHOUT overwriting any
#      file that is already there (tar --skip-old-files): a file the VPS wrote since the cutover always wins.
#   3. fix owner / modes (uid 1000, 750 / 640) and report how many objects were new.
#
#   migration/storage/firebase-zero-files.sh --mirror /c/nirantar-migration-data/storage/firebase-zero [--target production|staging]
#        [--accounts accounts.txt] [--dry-run]
# Env: KEY (ssh key, default ~/.ssh/nirantar_vps_ed25519), HOST (default deploy@189.72.185.30),
#      GOOGLE_OAUTH_ACCESS_TOKEN (optional, else the firebase-tools login as for sync.mjs),
#      API (default https://crm.inasuitcase.com/api, for the backend-config account list).
# Safe to run again: the mirror resumes, the copy skips what is there. Nothing in Firebase is changed or deleted.
set -euo pipefail

MIRROR=""
TARGET="production"
ACCOUNTS=""
DRY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --mirror) MIRROR="$2"; shift 2 ;;
    --target) TARGET="$2"; shift 2 ;;
    --accounts) ACCOUNTS="$2"; shift 2 ;;
    --dry-run) DRY=1; shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done
[ -n "$MIRROR" ] || { echo "--mirror <dir> is required" >&2; exit 2; }
case "$TARGET" in production|staging) ;; *) echo "--target must be production or staging" >&2; exit 2 ;; esac
KEY="${KEY:-$HOME/.ssh/nirantar_vps_ed25519}"
HOST="${HOST:-deploy@189.72.185.30}"
API="${API:-https://crm.inasuitcase.com/api}"
HERE="$(cd "$(dirname "$0")" && pwd)"
DEST="/srv/nirantar/files/$TARGET"
SSH=(ssh -i "$KEY" -o BatchMode=yes -o ConnectTimeout=20)

# ---- which sub-accounts are live -----------------------------------------------------------------------------------
ids_file="$(mktemp)"
trap 'rm -f "$ids_file"' EXIT
if [ -n "$ACCOUNTS" ]; then
  grep -E '^[A-Za-z0-9_-]{1,128}$' "$ACCOUNTS" | sort -u > "$ids_file"
else
  # the backend switch lists the sub-accounts served by the VPS ("*" = all: then the whole accounts/ prefix)
  curl -fsS "$API/v1/public/backend-config" | node -e '
    let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
      const c = JSON.parse(s); const ids = [...(c.pgAccounts || []), ...(c.bornAccounts || [])];
      console.log((ids.includes("*") ? ["*"] : [...new Set(ids)]).join("\n"));
    });' > "$ids_file"
fi
[ -s "$ids_file" ] || { echo "no sub-accounts to copy (empty list)" >&2; exit 1; }

prefixes=(users/ support/ suggestions/)
if grep -qx '\*' "$ids_file"; then prefixes+=(accounts/); else while read -r id; do prefixes+=("accounts/$id/"); done < "$ids_file"; fi
echo "prefixes: ${#prefixes[@]} ($(grep -cv '^\*$' "$ids_file" || true) sub-accounts + users/, support/, suggestions/)"

# ---- 1. mirror (read-only against Google) ----------------------------------------------------------------------------
for p in "${prefixes[@]}"; do
  if [ "$DRY" = 1 ]; then node "$HERE/sync.mjs" --dest "$MIRROR" --prefix "$p" --list-only >/dev/null
  else node "$HERE/sync.mjs" --dest "$MIRROR" --prefix "$p"; fi
done
OBJ="$MIRROR/objects"
[ -d "$OBJ" ] || { echo "the mirror has no objects/ folder: $OBJ" >&2; exit 1; }

# ---- 2. copy, never overwriting what the VPS has -------------------------------------------------------------------
list="$(mktemp)"
trap 'rm -f "$ids_file" "$list"' EXIT
( cd "$OBJ" && for p in "${prefixes[@]}"; do [ -e "${p%/}" ] && find "${p%/}" -type f ! -name '*.part'; done ) | LC_ALL=C sort -u > "$list"
echo "mirrored objects under these prefixes: $(wc -l < "$list")"
if [ "$DRY" = 1 ]; then
  have="$("${SSH[@]}" "$HOST" "sudo sh -c 'cd \"$DEST\" 2>/dev/null && find users support suggestions accounts -type f 2>/dev/null'" | LC_ALL=C sort -u || true)"
  echo "would copy: $(LC_ALL=C comm -23 "$list" <(printf '%s\n' "$have") | wc -l) objects not yet on the VPS ($DEST)"
  exit 0
fi
before="$("${SSH[@]}" "$HOST" "sudo sh -c 'find \"$DEST\" -type f 2>/dev/null | wc -l'")"
tar -C "$OBJ" -cf - -T "$list" | "${SSH[@]}" "$HOST" "set -e
  sudo mkdir -p '$DEST'
  sudo tar -xf - -C '$DEST' --skip-old-files --no-same-owner --no-same-permissions
  sudo chown -R 1000:1000 '$DEST'
  sudo find '$DEST' -type d -exec chmod 750 {} +
  sudo find '$DEST' -type f -exec chmod 640 {} +"
after="$("${SSH[@]}" "$HOST" "sudo sh -c 'find \"$DEST\" -type f | wc -l'")"
echo "files: $((after - before)) new objects copied to $DEST (existing files were left as they are)"
