#!/usr/bin/env bash
# (Re)install the stack from /opt/nirantar/deploy. Idempotent. Run as root.
#   install.sh        secrets (if missing) + dirs + systemd timers + logrotate + docker compose up -d
set -euo pipefail
cd /opt/nirantar/deploy
find . -type f \( -name '*.sh' -o -name '*.yml' -o -name '*.conf' -o -name 'Caddyfile' -o -name '*.service' -o -name '*.timer' \) -exec sed -i 's/\r$//' {} +
chown -R root:root .
chmod 700 ./*.sh; chmod 755 postgres/initdb/*.sh

./init-secrets.sh >/dev/null
install -d -m 700 /srv/nirantar /srv/nirantar/backups
install -d /srv/nirantar/pg/data /var/lib/nirantar /var/log/nirantar

install -m 644 systemd/nirantar-*.service systemd/nirantar-*.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now nirantar-backup.timer nirantar-health.timer >/dev/null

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
docker compose up -d --remove-orphans
docker compose ps
