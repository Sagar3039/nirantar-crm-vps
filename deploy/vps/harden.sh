#!/usr/bin/env bash
# Inasuitcase CRM VPS hardening. Idempotent: safe to re-run.
#
# Usage (as root on the VPS):
#   harden.sh user     # create 'deploy' sudo user with root's authorized_keys
#   harden.sh system   # ufw, fail2ban, unattended-upgrades, timezone, swap, sysctl
#   harden.sh sshd     # sshd lockdown -- ONLY after verifying from your PC:
#                      #   ssh -i ~/.ssh/nirantar_vps_ed25519 -o IdentitiesOnly=yes deploy@<ip> sudo -n true
#   harden.sh all      # user + system (sshd step is always explicit)
#
# sshd step: no root login over SSH (PermitRootLogin no), keys only, MaxAuthTries 3. Sign in as 'deploy' and use sudo.
# It refuses to run unless 'deploy' exists, has a key, has passwordless sudo, and has signed in with a key in the
# last 30 days (journal), so the change cannot lock everyone out. FORCE=1 skips only the recent-login check.
# MaxAuthTries 3: every key the SSH client offers counts; use -o IdentitiesOnly=yes (push.sh / release.sh do).
#
# Rollback (root login over SSH back as before, keys only), from a deploy session or the Hostinger browser console:
#   sudo sed -i 's/^PermitRootLogin no$/PermitRootLogin prohibit-password/; /^MaxAuthTries /d' \
#     /etc/ssh/sshd_config.d/00-nirantar-hardening.conf && sudo sshd -t && sudo systemctl reload ssh
# Locked out of SSH entirely: Hostinger hPanel > VPS > Browser terminal (console login is not SSH), same command.
set -euo pipefail

DEPLOY_USER=deploy
SSHD_D=${SSHD_D:-/etc/ssh/sshd_config.d}
CLOUD_D=${CLOUD_D:-/etc/cloud/cloud.cfg.d}
HOME_BASE=${HOME_BASE:-/home}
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
  local keys=$HOME_BASE/$DEPLOY_USER/.ssh/authorized_keys conf=$SSHD_D/00-nirantar-hardening.conf
  id "$DEPLOY_USER" >/dev/null 2>&1 || { echo "run 'user' step first" >&2; exit 1; }
  [ -s "$keys" ] || { echo "$DEPLOY_USER has no keys in $keys: refusing (it must be able to sign in)" >&2; exit 1; }
  sudo -n -l -U "$DEPLOY_USER" 2>/dev/null | grep -q 'NOPASSWD: ALL' \
    || { echo "$DEPLOY_USER has no passwordless sudo: refusing (run the 'user' step first)" >&2; exit 1; }
  if [ "${FORCE:-0}" != 1 ]; then
    # sshd logs as identifier "sshd-session"; asking journalctl for a missing unit ("sshd") made it print nothing, so the
    # check refused right after a deploy login (2026-12-09). Search everything and filter by the text.
    journalctl --since "-30 days" --no-pager -q 2>/dev/null | grep -q "Accepted publickey for $DEPLOY_USER " \
      || { echo "no key login of $DEPLOY_USER in the last 30 days: sign in once as $DEPLOY_USER first (or FORCE=1)" >&2; exit 1; }
  fi
  # 00- sorts first; sshd uses the FIRST value it sees, so this overrides
  # 50-cloud-init.conf (which ships 'PasswordAuthentication yes').
  if [ -f "$conf" ]; then cp -p "$conf" "$conf.bak"; fi
  cat > "$conf" <<'EOF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
PubkeyAuthentication yes
PermitEmptyPasswords no
MaxAuthTries 3
X11Forwarding no
LoginGraceTime 30
EOF
  chmod 644 "$conf"
  if [ -f "$SSHD_D/50-cloud-init.conf" ]; then
    sed -i 's/^PasswordAuthentication yes/PasswordAuthentication no/' "$SSHD_D/50-cloud-init.conf"
  fi
  mkdir -p "$CLOUD_D"
  echo 'ssh_pwauth: false' > "$CLOUD_D/99-nirantar-ssh.cfg"
  if ! sshd -t; then
    if [ -f "$conf.bak" ]; then mv "$conf.bak" "$conf"; else rm -f "$conf"; fi
    echo "sshd -t failed: previous settings restored, sshd not reloaded" >&2; exit 1
  fi
  systemctl reload ssh || systemctl restart ssh
  local eff; eff=$(sshd -T)
  printf '%s\n' "$eff" | grep -Ei '^(passwordauthentication|permitrootlogin|kbdinteractiveauthentication|pubkeyauthentication|maxauthtries) ' || true
  { printf '%s\n' "$eff" | grep -qx 'permitrootlogin no' && printf '%s\n' "$eff" | grep -qx 'maxauthtries 3'; } \
    || { echo "sshd did not take the settings (does another file set them first?)" >&2; exit 1; }
  log "sshd hardened -- keep this session open and check a NEW login: ssh -o IdentitiesOnly=yes -i <key> $DEPLOY_USER@<ip> sudo -n true"
}

case "${1:-}" in
  user)   step_user ;;
  system) step_system ;;
  sshd)   step_sshd ;;
  all)    step_user; step_system; log "now verify deploy login, then run: $0 sshd" ;;
  *) echo "usage: $0 {user|system|sshd|all}" >&2; exit 2 ;;
esac
