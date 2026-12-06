# shellcheck shell=bash
# External uptime monitor ping for health.sh (sourced). docs/vps/MONITORING.md has the set-up.
#
#   push_monitor URL WORST SUMMARY
#     WORST 0 = all OK, 1 = WARN, 2 = CRIT. SUMMARY = the problems ("WARN:staging CRIT:api"), may be empty.
#
# The monitor alarms when pings STOP (the VPS, Docker or this timer is dead) or when a ping says "down".
#   healthchecks.io (hc-ping.com / any URL without /api/push/): OK and WARN -> POST URL (body = summary),
#                   CRIT -> POST URL/fail. A WARN (for example staging down) still counts as "up": before this,
#                   no ping was sent on WARN, so a long WARN looked like a dead server.
#   Uptime Kuma push (/api/push/<token>):   ?status=up|down&msg=<summary>
# Never fails the caller; 10 s timeout; a curl stand-in can be given as PUSH_CURL (tests).
push_monitor() {
  local url=$1 worst=$2 summary=${3:-} curl_cmd=${PUSH_CURL:-curl} msg
  [ -n "$url" ] || return 0
  msg=$( [ -n "$summary" ] && printf '%s' "$summary" || printf 'OK' )
  case "$url" in
    */api/push/*)
      local status=up; [ "$worst" -ge 2 ] && status=down
      url=${url%%\?*}
      "$curl_cmd" -fsS -m 10 -G "$url" --data-urlencode "status=$status" --data-urlencode "msg=$msg" >/dev/null 2>&1 || true ;;
    *)
      [ "$worst" -ge 2 ] && url="${url%/}/fail"
      "$curl_cmd" -fsS -m 10 --retry 2 --data-raw "$msg" "$url" >/dev/null 2>&1 || true ;;
  esac
  return 0
}
