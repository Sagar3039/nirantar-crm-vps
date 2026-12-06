/**
 * Point-in-time recovery wiring (docs/vps/PITR.md, deploy/vps/postgres/wal/*, deploy/vps/pitr/walg.sh):
 *   - archive_command is a no-op until wal-g is configured, then pushes the segment and reports failure (non-zero),
 *     so PostgreSQL keeps the segment and retries instead of losing it;
 *   - archive_timeout keeps the data-loss window under the 15-minute target;
 *   - a restored copy never archives into the production bucket (archive_mode=off);
 *   - health.sh alarms on a failing / stale archiver and a stale base backup.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, chmodSync, rmSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const VPS = path.resolve(here, "../../deploy/vps");
const read = (p) => readFileSync(path.join(VPS, p), "utf8");
const bashOk = spawnSync("bash", ["-c", "echo ok"], { encoding: "utf8" }).stdout?.trim() === "ok";
const fwd = (p) => p.replace(/\\/g, "/");

function sandbox({ configured, binExit = 0 }) {
  const dir = mkdtempSync(path.join(tmpdir(), "walg-"));
  for (const f of ["archive-wal.sh", "walg-run.sh", "restore-wal.sh"]) {
    copyFileSync(path.join(VPS, "postgres/wal", f), path.join(dir, f));
    chmodSync(path.join(dir, f), 0o755);
  }
  const calls = fwd(path.join(dir, "calls.txt"));
  const bin = path.join(dir, "wal-g");
  writeFileSync(bin, `#!/bin/sh\necho "$WALG_S3_PREFIX $*" >> '${calls}'\nexit ${binExit}\n`);
  chmodSync(bin, 0o755);
  const env = path.join(dir, "walg.env");
  if (configured) writeFileSync(env, "WALG_S3_PREFIX=s3://bucket/nirantar-pg17\n");
  const run = (script, ...args) => spawnSync("sh", [fwd(path.join(dir, script)), ...args], {
    encoding: "utf8", env: { ...process.env, WALG_ENV_FILE: fwd(env), WALG_BIN: fwd(bin) } });
  const done = () => rmSync(dir, { recursive: true, force: true });
  return { run, calls: () => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : []), done };
}

test("archive_command: not configured = success without calling wal-g", { skip: !bashOk && "no sh" }, () => {
  const s = sandbox({ configured: false });
  try {
    const r = s.run("archive-wal.sh", "pg_wal/000000010000000600000027");
    assert.equal(r.status, 0);
    assert.deepEqual(s.calls(), []);
  } finally { s.done(); }
});

test("archive_command: configured = wal-push of that segment with the settings loaded", { skip: !bashOk && "no sh" }, () => {
  const s = sandbox({ configured: true });
  try {
    const r = s.run("archive-wal.sh", "pg_wal/000000010000000600000027");
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(s.calls(), ["s3://bucket/nirantar-pg17 wal-push pg_wal/000000010000000600000027"]);
  } finally { s.done(); }
});

test("archive_command: a failed push is reported (PostgreSQL keeps the segment and retries)", { skip: !bashOk && "no sh" }, () => {
  const s = sandbox({ configured: true, binExit: 1 });
  try {
    assert.notEqual(s.run("archive-wal.sh", "pg_wal/x").status, 0);
  } finally { s.done(); }
});

test("restore_command fetches through wal-g; walg-run refuses (exit 3) without settings", { skip: !bashOk && "no sh" }, () => {
  const s = sandbox({ configured: true });
  try {
    assert.equal(s.run("restore-wal.sh", "000000010000000600000027", "pg_wal/RECOVERYXLOG").status, 0);
    assert.deepEqual(s.calls(), ["s3://bucket/nirantar-pg17 wal-fetch 000000010000000600000027 pg_wal/RECOVERYXLOG"]);
  } finally { s.done(); }
  const n = sandbox({ configured: false });
  try { assert.equal(n.run("walg-run.sh", "backup-list").status, 3); } finally { n.done(); }
});

test("postgresql.conf: archiving on, the wrapper as archive_command, archive_timeout within the 15-minute target", () => {
  const conf = read("postgres/postgresql.conf");
  assert.match(conf, /^archive_mode = on$/m);
  assert.match(conf, /^archive_command = '\/etc\/postgresql\/wal\/archive-wal\.sh %p'$/m);
  const t = Number(/^archive_timeout = (\d+)$/m.exec(conf)?.[1]);
  assert.ok(t > 0 && t <= 900, `archive_timeout ${t}`);
  assert.match(conf, /^wal_level = replica/m);
});

test("compose mounts the scripts, binary and settings read-only into postgres; install.sh prepares them", () => {
  const compose = read("docker-compose.yml");
  for (const m of ["./postgres/wal:/etc/postgresql/wal:ro", "/opt/nirantar/walg:/opt/walg:ro", "/etc/nirantar/walg:/etc/walg:ro"]) assert.ok(compose.includes(m), m);
  const install = read("install.sh");
  assert.match(install, /chmod 755 [^\n]*postgres\/wal\/\*\.sh/);
  assert.match(install, /install -d -m 700 -o 999 -g 999 \/etc\/nirantar\/walg/);
  assert.match(install, /nirantar-pitr-backup\.timer/);
  assert.ok(existsSync(path.join(VPS, "systemd/nirantar-pitr-backup.timer")));
});

test("walg.sh: pinned, checksum-checked wal-g; restored copies never archive into the production bucket", () => {
  const s = read("pitr/walg.sh");
  assert.match(s, /^WALG_SHA256=[0-9a-f]{64}$/m);
  assert.match(s, /sha256sum -c/);
  assert.match(s, /-c archive_mode=off/);
  assert.match(s, /WALG_LIBSODIUM_KEY=/, "client-side encryption");
  assert.match(s, /configured \|\| \{ log "PITR not configured/, "the daily timer is quiet until configured");
});

test("health.sh: CRIT on a failing or stale archiver and a stale base backup, only once configured", () => {
  const h = read("health.sh");
  assert.match(h, /if \[ -s \/etc\/nirantar\/walg\/walg\.env \]/);
  assert.match(h, /pg_stat_archiver/);
  assert.match(h, /res CRIT pitr "WAL archiving failing/);
  assert.match(h, /-gt 1200 \]; then res CRIT pitr "no WAL archived/);
  assert.match(h, /-gt 50 \]; then res CRIT pitr "last base backup/);
});
