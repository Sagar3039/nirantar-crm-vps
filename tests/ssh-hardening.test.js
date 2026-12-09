/**
 * SSH hardening (security agent, 2026-12-06): `deploy/vps/harden.sh sshd` turns off root login over SSH
 * (PermitRootLogin no), keeps keys only and sets MaxAuthTries 3, and must never be able to lock everyone out. The
 * step runs here against a temporary directory with stand-ins for id / sudo / journalctl / sshd / systemctl:
 * it writes the settings only when 'deploy' has a key, passwordless sudo and a recent key login, and puts the old
 * file back when `sshd -t` rejects the new one. The deploy scripts pass IdentitiesOnly (MaxAuthTries counts every
 * key a client offers).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(root, 'deploy/vps/harden.sh');
const hasBash = spawnSync('bash', ['-c', 'echo ok']).status === 0;

const STUBS = {
  id: `#!/usr/bin/env bash
[ "$1" = "-u" ] && { echo 0; exit 0; }
[ -n "$STUB_NO_USER" ] && exit 1
echo "uid=1000($1)"`,
  sudo: `#!/usr/bin/env bash
[ -n "$STUB_NO_SUDO" ] && exit 1
echo "User deploy may run the following commands:"; echo "    (ALL) NOPASSWD: ALL"`,
  journalctl: `#!/usr/bin/env bash
[ -n "$STUB_NO_LOGIN" ] || echo "Dec 01 10:00:00 vps sshd[1]: Accepted publickey for deploy from 1.2.3.4 port 5 ssh2: ED25519 SHA256:x"`,
  sshd: `#!/usr/bin/env bash
if [ "$1" = "-t" ]; then exit "\${STUB_SSHD_T:-0}"; fi
sed -E 's/^([A-Za-z]+) (.*)$/\\L\\1\\E \\2/' "$SSHD_D/00-nirantar-hardening.conf"`,
  systemctl: `#!/usr/bin/env bash
echo "$*" >> "$STUB_LOG"`,
};

function runSshd(env = {}, { keys = 'ssh-ed25519 AAAA test', oldConf = null } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'harden-'));
  try {
    const bin = path.join(dir, 'bin');
    mkdirSync(bin);
    for (const [name, body] of Object.entries(STUBS)) { writeFileSync(path.join(bin, name), `${body}\n`); chmodSync(path.join(bin, name), 0o755); }
    const sshd = path.join(dir, 'sshd_config.d');
    mkdirSync(sshd);
    mkdirSync(path.join(dir, 'home/deploy/.ssh'), { recursive: true });
    if (keys !== null) writeFileSync(path.join(dir, 'home/deploy/.ssh/authorized_keys'), keys);
    if (oldConf) writeFileSync(path.join(sshd, '00-nirantar-hardening.conf'), oldConf);
    writeFileSync(path.join(sshd, '50-cloud-init.conf'), 'PasswordAuthentication yes\n');
    const log = path.join(dir, 'systemctl.log');
    const r = spawnSync('bash', [script, 'sshd'], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, SSHD_D: sshd, CLOUD_D: path.join(dir, 'cloud'),
        HOME_BASE: path.join(dir, 'home'), STUB_LOG: log, ...env },
    });
    const read = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : null);
    return {
      code: r.status, out: `${r.stdout}${r.stderr}`,
      conf: read(path.join(sshd, '00-nirantar-hardening.conf')),
      cloudInit: read(path.join(sshd, '50-cloud-init.conf')),
      cloud: read(path.join(dir, 'cloud/99-nirantar-ssh.cfg')),
      systemctl: read(log),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('sshd step: no root login, keys only, MaxAuthTries 3, sshd reloaded', { skip: !hasBash }, () => {
  const r = runSshd();
  assert.equal(r.code, 0, r.out);
  for (const line of ['PermitRootLogin no', 'MaxAuthTries 3', 'PasswordAuthentication no', 'KbdInteractiveAuthentication no', 'PubkeyAuthentication yes']) {
    assert.match(r.conf, new RegExp(`^${line}$`, 'm'), line);
  }
  assert.doesNotMatch(r.conf, /prohibit-password/);
  assert.match(r.cloudInit, /^PasswordAuthentication no$/m);
  assert.match(r.cloud, /ssh_pwauth: false/);
  assert.match(r.systemctl, /reload ssh/);
  assert.match(r.out, /permitrootlogin no/);
});

test('sshd step refuses when deploy could not sign in or use sudo', { skip: !hasBash }, () => {
  for (const [why, env, opts, msg] of [
    ['no user', { STUB_NO_USER: '1' }, {}, /run 'user' step first/],
    ['no key', {}, { keys: null }, /has no keys/],
    ['no sudo', { STUB_NO_SUDO: '1' }, {}, /no passwordless sudo/],
    ['no recent login', { STUB_NO_LOGIN: '1' }, {}, /no key login of deploy/],
  ]) {
    const r = runSshd(env, opts);
    assert.equal(r.code, 1, `${why}: ${r.out}`);
    assert.match(r.out, msg, why);
    assert.equal(r.conf, null, `${why}: settings written`);
    assert.equal(r.systemctl, null, `${why}: sshd reloaded`);
  }
  const forced = runSshd({ STUB_NO_LOGIN: '1', FORCE: '1' });
  assert.equal(forced.code, 0, forced.out);
});

test('a config sshd rejects is rolled back and sshd is not reloaded', { skip: !hasBash }, () => {
  const old = 'PasswordAuthentication no\nPermitRootLogin prohibit-password\n';
  const r = runSshd({ STUB_SSHD_T: '1' }, { oldConf: old });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /previous settings restored/);
  assert.equal(r.conf, old);
  assert.equal(r.systemctl, null);
});

test('deploy scripts offer one key only (MaxAuthTries 3) and the rollback is written down', () => {
  for (const f of ['push.sh', 'release.sh', 'cutover.sh']) {
    const src = readFileSync(path.join(root, 'deploy/vps', f), 'utf8');
    for (const line of src.split('\n').filter((l) => /\bssh -i "\$KEY"/.test(l))) assert.match(line, /IdentitiesOnly=yes/, `${f}: ${line}`);
  }
  const h = readFileSync(script, 'utf8');
  assert.match(h, /# Rollback/);
  assert.match(h, /PermitRootLogin prohibit-password\/; \/\^MaxAuthTries \/d/);
});
