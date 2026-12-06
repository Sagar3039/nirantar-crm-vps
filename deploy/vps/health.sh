#!/usr/bin/env bash
# Lightweight health check (run by nirantar-health.timer every 5 min). Run as root.
# Prints one line per check, appends a summary to /var/log/nirantar/health.log,
# exits 1 on any CRIT (so `systemctl --failed` / journal show it).
# Optional push monitor: set PUSH_URL in /etc/nirantar/health.env (a healthchecks.io check or an Uptime Kuma "Push"
# monitor, docs/vps/MONITORING.md). Pinged every run: OK / WARN = up, CRIT = down (lib/push.sh).
# Alerts: on CRIT an e-mail goes to ALERT_EMAIL through SES (server/src/ops/alert.js in a throw-away container of the
# API image, so it works while api / worker are down). Rate limited: the same set of problems is mailed at most once
# per ALERT_REPEAT_MIN (1440 = once a day); a new problem mails at once; one "recovered" mail when everything is OK again.
# ALERT=off in health.env switches the mails off. State: /var/lib/nirantar/alert.state.
set -uo pipefail
COMPOSE_DIR=/opt/nirantar/deploy
SITE=srv2214325.hstgr.cloud
PUSH_URL=
ALERT=on
ALERT_EMAIL=sagar.nirjaninternational@gmail.com
ALERT_REPEAT_MIN=1440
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

# queues + worker heartbeat (server/src/ops/status.js LIMITS): production CRIT, staging WARN
queue_check() { # db level label
  local db=$1 bad=$2 label=$3 q
  q=$(PG psql -U postgres -d "$db" -AtF' ' -c "
    SELECT coalesce((SELECT extract(epoch FROM now() - min(created_at))::int FROM outbox WHERE processed_at IS NULL), 0),
           coalesce((SELECT extract(epoch FROM now() - min(run_after))::int FROM jobs WHERE status IN ('queued','scheduled') AND run_after <= now()), 0),
           coalesce((SELECT extract(epoch FROM now() - min(resume_at))::int FROM automation_runs WHERE status = 'waiting' AND resume_at <= now()), 0),
           coalesce((SELECT extract(epoch FROM now() - beat_at)::int FROM worker_heartbeats WHERE name = 'worker'), -1)" 2>/dev/null)
  if [ -z "$q" ]; then res WARN "$label" "queue check failed (migration 990 not applied yet?)"; return; fi
  read -r ob jb wr hb <<<"$q"
  local d="outbox lag ${ob}s, jobs ${jb}s, workflow runs ${wr}s, worker heartbeat ${hb}s"
  if [ "$hb" -lt 0 ] || [ "$hb" -gt 120 ] || [ "$ob" -gt 300 ] || [ "$jb" -gt 900 ] || [ "$wr" -gt 300 ]; then res "$bad" "$label" "$d"; else res OK "$label" "$d"; fi
}
if PG pg_isready -q -U postgres 2>/dev/null; then
  queue_check nirantar CRIT queues
  queue_check nirantar_staging WARN queues-stg
fi

# WAL archiving / point-in-time recovery (docs/vps/PITR.md), only once configured (/etc/nirantar/walg/walg.env):
# archive_timeout is 5 min and the worker writes a heartbeat every 30 s, so a segment older than 20 min, or a failure
# newer than the last success, means writes are piling up on this server only. Base backup: daily, CRIT after 50 h.
if [ -s /etc/nirantar/walg/walg.env ] && PG pg_isready -q -U postgres 2>/dev/null; then
  a=$(PG psql -U postgres -AtF' ' -c "SELECT coalesce(extract(epoch FROM now() - last_archived_time)::int, -1), failed_count,
        (last_failed_time IS NOT NULL AND last_failed_time > coalesce(last_archived_time, 'epoch'))::int FROM pg_stat_archiver" 2>/dev/null)
  read -r arch_age arch_failed arch_failing <<<"${a:--1 0 0}"
  if [ "${arch_failing:-0}" = 1 ]; then res CRIT pitr "WAL archiving failing (failed_count=$arch_failed, last OK ${arch_age}s ago)"
  elif [ "${arch_age:--1}" -lt 0 ] || [ "$arch_age" -gt 1200 ]; then res CRIT pitr "no WAL archived for ${arch_age}s"
  else res OK pitr "WAL archived ${arch_age}s ago"; fi
  # backlog waiting in pg_wal (B2 slow / down); archive-wal.sh gives segments up past 10 GB to protect the disk
  ready=$(find /srv/nirantar/pg/data/pg_wal/archive_status -maxdepth 1 -name '*.ready' 2>/dev/null | wc -l)
  [ "$ready" -gt 64 ] && res WARN pitr "$ready WAL segments ($((ready * 16)) MB) waiting to be archived"
  [ -s /srv/nirantar/pg/data/pitr_gap ] && res CRIT pitr "WAL archive has a gap since $(head -c 20 /srv/nirantar/pg/data/pitr_gap): PITR only from the next full backup (pitr/walg.sh backup --full)"
  if [ -f /var/lib/nirantar/pitr.last ]; then
    read -r pst pts _ < /var/lib/nirantar/pitr.last
    page=$(( ( $(date +%s) - $(date -d "$pts" +%s) ) / 3600 ))
    if [ "$pst" != OK ]; then res CRIT pitr "base backup $pst at $pts"
    elif [ $page -gt 50 ]; then res CRIT pitr "last base backup ${page}h ago"
    else res OK pitr "base backup ${page}h ago"; fi
  else
    res WARN pitr "no base backup yet"
  fi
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

# monthly restore drill (restore-drill.sh, first Sunday): WARN when it failed or has not run for 40 days
if [ -f /var/lib/nirantar/restore-drill.last ]; then
  read -r dst dts _ < /var/lib/nirantar/restore-drill.last
  dage=$(( ( $(date +%s) - $(date -d "$dts" +%s) ) / 86400 ))
  if [ "$dst" != PASS ]; then res WARN drill "last restore drill $dst at $dts"
  elif [ $dage -gt 40 ]; then res WARN drill "last restore drill ${dage}d ago"
  else res OK drill "restore drill PASS ${dage}d ago"; fi
fi

# security services
for u in fail2ban ssh; do systemctl is-active -q "$u" && res OK service "$u active" || res WARN service "$u not active"; done
ufw status | grep -q '^Status: active' && res OK service "ufw active" || res CRIT service "ufw inactive"

lvl=OK; [ $worst -eq 1 ] && lvl=WARN; [ $worst -eq 2 ] && lvl=CRIT
echo "$(date -Is) $lvl ${summary[*]:-}" >> "$LOG"

# ---- e-mail alert on CRIT (rate limited) ------------------------------------------------------------------------
STATE=/var/lib/nirantar/alert.state      # "<epoch> <crit-set>" of the last mail
ALERT_PREFIX="[Inasuitcase VPS]"         # the user-facing brand (src/lib/brand.js), never the old project name
send_alert() { # subject body
  local tag
  tag=$(sed -n 's/^API_TAG=//p' "$COMPOSE_DIR/.env" 2>/dev/null | tail -1)
  [ -n "$tag" ] || { echo "alert: no API_TAG"; return 1; }
  printf '%s\n' "$2" | timeout 60 docker run --rm -i --env-file /etc/nirantar/api.env -e ALERT_EMAIL="$ALERT_EMAIL" \
    --entrypoint node "nirantar-api:$tag" src/ops/alert.js "$1" 2>&1 | tail -1
  return "${PIPESTATUS[1]}"
}
if [ "$ALERT" != off ]; then
  crit=$(printf '%s\n' "${summary[@]:-}" | grep '^CRIT:' | sort | tr '\n' ' ' | sed 's/ $//')
  read -r last_at last_set <<<"$(cat "$STATE" 2>/dev/null || echo "0 -")"
  now=$(date +%s)
  if [ -n "$crit" ]; then
    if [ "$crit" != "${last_set:-}" ] || [ $(( now - ${last_at:-0} )) -ge $(( ALERT_REPEAT_MIN * 60 )) ]; then
      body="$(hostname) $(date -Is): CRIT ${crit}

$(tail -n 40 "$LOG")

Checks this run:
$(printf '%s\n' "${summary[@]:-}")

Status page: GET https://$SITE/api/v1/admin/status (platform admin token)."
      send_alert "${ALERT_PREFIX} CRIT: ${crit//CRIT:/}" "$body" && echo "$now $crit" > "$STATE"
    fi
  elif [ -n "${last_set:-}" ] && [ "${last_set}" != "-" ] && [ "${last_set}" != "OK" ]; then
    send_alert "${ALERT_PREFIX} recovered" "$(hostname) $(date -Is): all checks OK again (was: ${last_set})." && echo "$now OK" > "$STATE"
  fi
fi
# shellcheck source=lib/push.sh
. "$(dirname "$(readlink -f "$0")")/lib/push.sh"
push_monitor "$PUSH_URL" "$worst" "${summary[*]:-}"
[ $worst -lt 2 ]
