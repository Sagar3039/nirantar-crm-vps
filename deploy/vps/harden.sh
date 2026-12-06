#!/usr/bin/env bash
# Inasuitcase CRM VPS hardening. Idempotent: safe to re-run.
#
# Usage (as root on the VPS):
#   harden.sh user     # create 'deploy' sudo user with root's authorized_keys
#   harden.sh system   # ufw, fail2ban, unattended-upgrades, timezone, swap, sysctl
#   harden.sh sshd     # sshd lockdown -- ONLY after verifying from your PC:
#                      #   ssh -i ~/.ssh/nirantar_vps_ed25519 deploy@<ip> sudo -n true
#   harden.sh all      # user + system (sshd step is always explicit)
#
# Never locks out root key login: PermitRootLogin stays prohibit-password.
set -euo pipefail

DEPLOY_USER=deploy
SWAP_FILE=/swapfile
SWAP_SIZE_GB=4
TZ_NAME=Asia/Kolkata

log() { printf '[harden] %s\n' "$*"; }
[ "$(id -u)" -eq 0 ] || { echo "run as root" >&2; exit 1; }
export DEBIAN_FRONTEND=noninteractive

step_user() {
  if ! id "$DEPLOY_USER" >/dev/null 2>&1; then
    log "creating user $DEPLOY_USER"
    adduser --disabled-password --gecos "" "$DEPLOY_USER"
  fi
  usermod -aG sudo "$DEPLOY_USER"
  getent group docker >/dev/null && usermod -aG docker "$DEPLOY_USER"
  # passwordless sudo (account has no password; login is key-only)
  printf '%s ALL=(ALL) NOPASSWD:ALL\n' "$DEPLOY_USER" > /etc/sudoers.d/90-$DEPLOY_USER
  chmod 440 /etc/sudoers.d/90-$DEPLOY_USER
  visudo -cf /etc/sudoers.d/90-$DEPLOY_USER >/dev/null
  install -d -m 700 -o "$DEPLOY_USER" -g "$DEPLOY_USER" /home/$DEPLOY_USER/.ssh
  # merge root's keys into deploy's (keeps any extra keys already there)
  touch /home/$DEPLOY_USER/.ssh/authorized_keys
  cat /root/.ssh/authorized_keys /home/$DEPLOY_USER/.ssh/authorized_keys | awk 'NF && !seen[$0]++' > /tmp/ak.$$
  install -m 600 -o "$DEPLOY_USER" -g "$DEPLOY_USER" /tmp/ak.$$ /home/$DEPLOY_USER/.ssh/authorized_keys
  rm -f /tmp/ak.$$
  log "user $DEPLOY_USER ready ($(wc -l < /home/$DEPLOY_USER/.ssh/authorized_keys) key(s))"
}

step_system() {
  log "apt packages"
  apt-get update -qq
  apt-get install -y -qq ufw fail2ban unattended-upgrades apt-listchanges rclone postgresql-client jq curl >/dev/null

  log "timezone $TZ_NAME"
  timedatectl set-timezone "$TZ_NAME"

  log "ufw"
  ufw default deny incoming >/dev/null
  ufw default allow outgoing >/dev/null
  ufw allow 22/tcp  comment 'ssh'   >/dev/null
  ufw allow 80/tcp  comment 'http'  >/dev/null
  ufw allow 443/tcp comment 'https' >/dev/null
  ufw allow 443/udp comment 'http3' >/dev/null
  ufw show added | grep -q 'ufw allow 22/tcp' || { echo "ssh rule missing, refusing to enable ufw" >&2; exit 1; }
  ufw --force enable >/dev/null
  # NOTE: Docker-published ports bypass ufw (iptables DOCKER chain).
  # Never publish Postgres on a public interface; compose binds it to 127.0.0.1 only.

  log "fail2ban (sshd)"
  cat > /etc/fail2ban/jail.d/nirantar.local <<'EOF'
[DEFAULT]
bantime  = 1h
findtime = 10m
maxretry = 5
backend  = systemd
banaction = ufw

[sshd]
enabled = true
port    = ssh
EOF
  systemctl enable --now fail2ban >/dev/null 2>&1
  systemctl restart fail2ban

  log "unattended-upgrades (security only, no auto reboot)"
  cat > /etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
EOF
  cat > /etc/apt/apt.conf.d/52nirantar-unattended <<'EOF'
Unattended-Upgrade::Remove-Unused-Kernel-Packages "true";
Unattended-Upgrade::Remove-Unused-Dependencies "true";
Unattended-Upgrade::Automatic-Reboot "false";
EOF
  systemctl enable --now unattended-upgrades >/dev/null 2>&1

  log "swap ${SWAP_SIZE_GB}G"
  if ! swapon --show=NAME --noheadings | grep -qx "$SWAP_FILE"; then
    if [ ! -f "$SWAP_FILE" ]; then
      fallocate -l ${SWAP_SIZE_GB}G "$SWAP_FILE"
      chmod 600 "$SWAP_FILE"
      mkswap "$SWAP_FILE" >/dev/null
    fi
    swapon "$SWAP_FILE"
  fi
  grep -q "^$SWAP_FILE " /etc/fstab || echo "$SWAP_FILE none swap sw 0 0" >> /etc/fstab

  log "sysctl"
  cat > /etc/sysctl.d/90-nirantar.conf <<'EOF'
# memory: prefer RAM, swap is an emergency buffer (Postgres shared_buffers 4GB)
vm.swappiness = 10
vm.dirty_background_ratio = 5
vm.dirty_ratio = 15
# network basics
net.ipv4.tcp_syncookies = 1
net.ipv4.conf.all.rp_filter = 2
net.ipv4.conf.default.rp_filter = 2
net.ipv4.conf.all.accept_redirects = 0
net.ipv4.conf.default.accept_redirects = 0
net.ipv6.conf.all.accept_redirects = 0
net.ipv6.conf.default.accept_redirects = 0
net.ipv4.conf.all.send_redirects = 0
net.ipv4.conf.all.accept_source_route = 0
net.ipv4.icmp_echo_ignore_broadcasts = 1
net.core.somaxconn = 4096
net.ipv4.tcp_max_syn_backlog = 4096
fs.file-max = 1000000
kernel.dmesg_restrict = 1
EOF
  sysctl --system >/dev/null
  log "system step done"
}

step_sshd() {
  id "$DEPLOY_USER" >/dev/null 2>&1 || { echo "run 'user' step first" >&2; exit 1; }
  [ -s /home/$DEPLOY_USER/.ssh/authorized_keys ] || { echo "deploy has no keys" >&2; exit 1; }
  # 00- sorts first; sshd uses the FIRST value it sees, so this overrides
  # 50-cloud-init.conf (which ships 'PasswordAuthentication yes').
  cat > /etc/ssh/sshd_config.d/00-nirantar-hardening.conf <<'EOF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
PubkeyAuthentication yes
PermitEmptyPasswords no
X11Forwarding no
LoginGraceTime 30
EOF
  chmod 644 /etc/ssh/sshd_config.d/00-nirantar-hardening.conf
  [ -f /etc/ssh/sshd_config.d/50-cloud-init.conf ] && \
    sed -i 's/^PasswordAuthentication yes/PasswordAuthentication no/' /etc/ssh/sshd_config.d/50-cloud-init.conf
  mkdir -p /etc/cloud/cloud.cfg.d
  echo 'ssh_pwauth: false' > /etc/cloud/cloud.cfg.d/99-nirantar-ssh.cfg
  sshd -t
  systemctl reload ssh || systemctl restart ssh
  sshd -T | grep -Ei '^(passwordauthentication|permitrootlogin|kbdinteractiveauthentication|pubkeyauthentication) '
  log "sshd hardened -- verify NEW logins before closing your current session"
}

case "${1:-}" in
  user)   step_user ;;
  system) step_system ;;
  sshd)   step_sshd ;;
  all)    step_user; step_system; log "now verify deploy login, then run: $0 sshd" ;;
  *) echo "usage: $0 {user|system|sshd|all}" >&2; exit 2 ;;
esac
