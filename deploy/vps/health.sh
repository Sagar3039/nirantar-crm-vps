#!/usr/bin/env bash
# Lightweight health check (run by nirantar-health.timer every 5 min). Run as root.
# Prints one line per check, appends a summary to /var/log/nirantar/health.log,
# exits 1 on any CRIT (so `systemctl --failed` / journal show it).
# Optional push monitor: set PUSH_URL in /etc/nirantar/health.env (e.g. an Uptime Kuma
# "Push" monitor or healthchecks.io URL); it is called only when everything is OK.
set -uo pipefail
COMPOSE_DIR=/opt/nirantar/deploy
SITE=srv2214325.hstgr.cloud
PUSH_URL=
# shellcheck disable=SC1091
[ -f /etc/nirantar/health.env ] && . /etc/nirantar/health.env
LOG=/var/log/nirantar/health.log
mkdir -p "$(dirname "$LOG")"

worst=0; summary=()
res() { # level name detail
  local lvl=$1; shift
  case $lvl in WARN) [ $worst -lt 1 ] && worst=1 ;; CRIT) worst=2 ;; esac
  printf '%-4s %-10s %s\n' "$lvl" "$1" "$2"
  [ "$lvl" != OK ] && summary+=("$lvl:$1")
  return 0
}
PG() { docker compose -f "$COMPOSE_DIR/docker-compose.yml" exec -T postgres "$@"; }

# disk
p=$(df --output=pcent /srv | tail -1 | tr -dc 0-9)
free_h=$(df -h --output=avail /srv | tail -1 | tr -d ' ')
if   [ "$p" -ge 90 ]; then res CRIT disk "${p}% used, ${free_h} free"
elif [ "$p" -ge 80 ]; then res WARN disk "${p}% used, ${free_h} free"
else res OK disk "${p}% used, ${free_h} free"; fi

# memory
read -r total avail <<<"$(awk '/MemTotal/{t=$2}/MemAvailable/{a=$2}END{print t, a}' /proc/meminfo)"
pa=$(( avail * 100 / total ))
swap_used=$(free -m | awk '/Swap/{print $3}')
if   [ $pa -lt 5 ];  then res CRIT memory "available ${pa}% swap_used=${swap_used}MB"
elif [ $pa -lt 15 ]; then res WARN memory "available ${pa}% swap_used=${swap_used}MB"
else res OK memory "available ${pa}% swap_used=${swap_used}MB"; fi

# load
load=$(cut -d' ' -f1 /proc/loadavg)
if awk "BEGIN{exit !($load > 8)}"; then res WARN load "$load"; else res OK load "$load"; fi

# postgres
if PG pg_isready -q -U postgres 2>/dev/null; then
  c=$(PG psql -U postgres -Atc "SELECT count(*)||'/'||current_setting('max_connections') FROM pg_stat_activity" 2>/dev/null)
  used=${c%/*}; max=${c#*/}
  if [ -n "$used" ] && [ "$used" -gt $(( max * 80 / 100 )) ]; then res WARN postgres "connections $c"; else res OK postgres "up, connections $c"; fi
else
  res CRIT postgres "not accepting connections"
fi

# containers (running + not unhealthy)
for s in postgres api worker caddy staging/staging-api staging/staging-worker; do
  f=$COMPOSE_DIR/docker-compose.yml; svc=$s; bad=CRIT
  case "$s" in staging/*) f=$COMPOSE_DIR/staging/docker-compose.yml; svc=${s#staging/}; bad=WARN ;; esac
  st=$(docker compose -f "$f" ps --format '{{.State}} {{.Health}}' "$svc" 2>/dev/null | head -1)
  case "$st" in
    running*unhealthy*) res $bad container "$s $st" ;;
    running*) res OK container "$s $st" ;;
    *) res $bad container "$s ${st:-missing}" ;;
  esac
done

# caddy / https (via loopback, real TLS name)
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 --resolve "$SITE:443:127.0.0.1" "https://$SITE/healthz")
[ "$code" = 200 ] && res OK caddy "https /healthz 200" || res CRIT caddy "https /healthz -> $code"
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 --resolve "$SITE:443:127.0.0.1" "https://$SITE/api/healthz")
[ "$code" = 200 ] && res OK api "/api/healthz 200" || res CRIT api "/api/healthz -> $code"
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 --resolve "$SITE:443:127.0.0.1" "https://$SITE/staging/api/healthz")
[ "$code" = 200 ] && res OK staging "/staging/api/healthz 200" || res WARN staging "/staging/api/healthz -> $code"
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 --resolve "$SITE:443:127.0.0.1" "https://$SITE/")
[ "$code" = 200 ] && res OK web "/ 200" || res CRIT web "/ -> $code"

# certificate expiry
end=$(echo | openssl s_client -connect 127.0.0.1:443 -servername "$SITE" 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)
if [ -n "$end" ]; then
  days=$(( ( $(date -d "$end" +%s) - $(date +%s) ) / 86400 ))
  if [ $days -lt 7 ]; then res CRIT cert "${days}d left"; elif [ $days -lt 20 ]; then res WARN cert "${days}d left"; else res OK cert "${days}d left"; fi
else
  res WARN cert "could not read"
fi

# last backup (< 26h and OK)
if [ -f /var/lib/nirantar/backup.last ]; then
  read -r bst bts _ < /var/lib/nirantar/backup.last
  age=$(( ( $(date +%s) - $(date -d "$bts" +%s) ) / 3600 ))
  if [ "$bst" != OK ]; then res CRIT backup "last run $bst at $bts"
  elif [ $age -gt 26 ]; then res CRIT backup "last OK ${age}h ago"
  else res OK backup "last OK ${age}h ago"; fi
else
  res WARN backup "no backup yet"
fi

# security services
for u in fail2ban ssh; do systemctl is-active -q "$u" && res OK service "$u active" || res WARN service "$u not active"; done
ufw status | grep -q '^Status: active' && res OK service "ufw active" || res CRIT service "ufw inactive"

lvl=OK; [ $worst -eq 1 ] && lvl=WARN; [ $worst -eq 2 ] && lvl=CRIT
echo "$(date -Is) $lvl ${summary[*]:-}" >> "$LOG"
if [ $worst -eq 0 ] && [ -n "$PUSH_URL" ]; then curl -fsS -m 10 "$PUSH_URL" >/dev/null 2>&1 || true; fi
[ $worst -lt 2 ]
