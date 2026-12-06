#!/usr/bin/env bash
# (Re)install the stack from /opt/nirantar/deploy. Idempotent. Run as root.
#   install.sh   secrets (missing ones only) + dirs + systemd timers + logrotate
#                + postgres/caddy up + database roles/grants + caddy reload.
# The api / worker containers (production and staging) are NOT touched here: rollout.sh owns
# them (deploy/vps/release.sh on the PC), so pushing infra changes never restarts the API.
set -euo pipefail
cd /opt/nirantar/deploy
find . -type f \( -name '*.sh' -o -name '*.yml' -o -name '*.conf' -o -name 'Caddyfile' -o -name '*.service' -o -name '*.timer' \) -exec sed -i 's/\r$//' {} +
chown -R root:root .
chmod 700 ./*.sh postgres/roles.sh pitr/*.sh; chmod 755 postgres/initdb/*.sh postgres/wal/*.sh
# PITR (docs/vps/PITR.md): mount points for the wal-g binary and its settings (empty until pitr/walg.sh install)
install -d -m 755 /opt/nirantar/walg
install -d -m 700 -o 999 -g 999 /etc/nirantar/walg

./init-secrets.sh >/dev/null
install -d -m 700 /srv/nirantar /srv/nirantar/backups
install -d /srv/nirantar/pg/data /var/lib/nirantar /var/log/nirantar
# Files served by the API (DECISIONS.md #7), mounted at /srv/files in api + worker; the containers run as uid 1000.
install -d -m 750 -o 1000 -g 1000 /srv/nirantar/files /srv/nirantar/files/production /srv/nirantar/files/staging
install -d -m 755 /opt/nirantar/web /opt/nirantar/web/releases
# Before the first web release Caddy serves the placeholder page.
if [ ! -e /opt/nirantar/web/current ]; then
  install -d -m 755 /opt/nirantar/web/releases/placeholder
  cp www/index.html /opt/nirantar/web/releases/placeholder/index.html
  cp www/index.html /opt/nirantar/web/releases/placeholder/app.html
  ln -sfn releases/placeholder /opt/nirantar/web/current
fi
# Help site (docs.<brand>): until the first docs release, a placeholder page (rollout.sh docs / activate-docs).
install -d -m 755 /opt/nirantar/docs /opt/nirantar/docs/releases
if [ ! -e /opt/nirantar/docs/current ]; then
  install -d -m 755 /opt/nirantar/docs/releases/placeholder
  cp www/index.html /opt/nirantar/docs/releases/placeholder/index.html
  cp www/index.html /opt/nirantar/docs/releases/placeholder/404.html
  ln -sfn releases/placeholder /opt/nirantar/docs/current
fi
touch .env staging/.env; chmod 644 .env staging/.env

install -m 644 systemd/nirantar-*.service systemd/nirantar-*.timer /etc/systemd/system/
systemctl daemon-reload
# monthly restore drill with a result e-mail (restore-drill.sh)
systemctl enable --now nirantar-restore-drill.timer >/dev/null
systemctl enable --now nirantar-backup.timer nirantar-health.timer >/dev/null
# base backups for PITR: the timer runs daily, walg.sh backup exits quietly while PITR is not configured
systemctl enable --now nirantar-pitr-backup.timer >/dev/null

cat > /etc/logrotate.d/nirantar <<'EOF'
/var/log/nirantar/*.log {
  weekly
  rotate 8
  compress
  missingok
  notifempty
}
EOF

docker compose config -q
docker compose -f staging/docker-compose.yml config -q
docker compose up -d --no-deps postgres caddy
for _ in $(seq 1 60); do
  [ "$(docker inspect -f '{{.State.Health.Status}}' "$(docker compose ps -q postgres)")" = healthy ] && break
  sleep 2
done
./postgres/roles.sh
docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
docker compose ps
