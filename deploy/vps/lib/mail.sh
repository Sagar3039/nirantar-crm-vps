# shellcheck shell=bash
# One operations e-mail through SES, the same way health.sh alerts go out: server/src/ops/alert.js in a throw-away
# container of the current API image with the API's env file (works while api / worker are down). Sourced.
#   send_ops_mail SUBJECT BODY      -> 0 sent, non-zero not sent (prints alert.js's last line)
# Needs COMPOSE_DIR; ALERT_EMAIL optional (alert.js falls back to the owner's address).
send_ops_mail() {
  local tag
  tag=$(sed -n 's/^API_TAG=//p' "${COMPOSE_DIR:-/opt/nirantar/deploy}/.env" 2>/dev/null | tail -1)
  [ -n "$tag" ] || { echo "mail: no API_TAG"; return 1; }
  printf '%s\n' "$2" | timeout 60 docker run --rm -i --env-file /etc/nirantar/api.env ${ALERT_EMAIL:+-e ALERT_EMAIL="$ALERT_EMAIL"} \
    --entrypoint node "nirantar-api:$tag" src/ops/alert.js "$1" 2>&1 | tail -1
  return "${PIPESTATUS[1]}"
}
