/**
 * Monthly restore drill (deploy/vps/restore-drill.sh): runs restore.sh test (and the PITR restore-test once
 * configured), writes PASS/FAIL to its state file, mails the result either way; row counts that moved since the backup
 * do not fail it, a restore error does. health.sh warns on a failed or stale drill; install.sh enables the timer.
 * The off-site copy (gdrive-crypt:) is checked too: its newest set must be the newest local one, is downloaded and goes
 * through restore.sh test; a stale, missing or undownloadable copy fails the drill.
 * Runs the real script with stand-ins for restore.sh, walg.sh, rclone and the mail sender.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, chmodSync, rmSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const VPS = path.resolve(here, "../../deploy/vps");
const bashOk = spawnSync("bash", ["-c", "echo ok"], { encoding: "utf8" }).stdout?.trim() === "ok";
// Git Bash on Windows has no flock: a stand-in that always gets the lock (Linux CI uses the real one)
const hasFlock = spawnSync("bash", ["-c", "command -v flock >/dev/null && echo ok"], { encoding: "utf8" }).stdout?.trim() === "ok";
const fwd = (p) => p.replace(/\\/g, "/");

const RESTORE_PASS = `echo "[restore] restored in 157s"; echo "[restore] PASS (412 tables, row counts identical); scratch DB dropped"; echo "[restore] files: PASS (19 files)"`;
const RESTORE_DIFF = `echo "[restore] restored in 160s"; echo "[restore] DIFF (live changed since backup, or restore incomplete):; scratch DB dropped"; echo "[restore] files: PASS"`;
const RESTORE_FAIL = `echo "pg_restore: error: could not execute query" >&2; exit 1`;

function drill(restoreBody, { pitr = null, offsite = null } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "drill-"));
  mkdirSync(path.join(dir, "lib"));
  mkdirSync(path.join(dir, "pitr"));
  mkdirSync(path.join(dir, "bin"));
  copyFileSync(path.join(VPS, "restore-drill.sh"), path.join(dir, "restore-drill.sh"));
  const mails = fwd(path.join(dir, "mails.txt"));
  writeFileSync(path.join(dir, "lib/mail.sh"), `send_ops_mail() { printf '%s\\n----\\n%s\\n====\\n' "$1" "$2" >> '${mails}'; }\n`);
  const calls = fwd(path.join(dir, "restore-calls.txt"));
  writeFileSync(path.join(dir, "restore.sh"), `#!/usr/bin/env bash\necho "$*" >> '${calls}'\n${restoreBody}\n`);
  const backupEnv = path.join(dir, "backup.env");
  if (offsite) {
    // offsite: { local: [set names], remote: [set names], copyFails }
    writeFileSync(backupEnv, `RCLONE_REMOTE="gdrive-crypt:"\n`);
    for (const d of offsite.local) mkdirSync(path.join(dir, "backups/daily", d), { recursive: true });
    const lsf = offsite.remote.map((d) => `echo '${d}/'`).join("; ") || "true";
    const copy = offsite.copyFails ? `echo "Failed to copy: couldn't fetch token" >&2; exit 1` : `mkdir -p "$3" && echo dump > "$3/nirantar.dump"`;
    writeFileSync(path.join(dir, "bin/rclone"), `#!/usr/bin/env bash\ncase "$1" in\n  lsf) ${lsf} ;;\n  copy) ${copy} ;;\nesac\n`);
    chmodSync(path.join(dir, "bin/rclone"), 0o755);
  }
  chmodSync(path.join(dir, "restore.sh"), 0o755);
  const walgEnv = path.join(dir, "walg.env");
  if (pitr) {
    writeFileSync(walgEnv, "WALG_S3_PREFIX=s3://x\n");
    writeFileSync(path.join(dir, "pitr/walg.sh"), `#!/usr/bin/env bash\n${pitr}\n`);
    chmodSync(path.join(dir, "pitr/walg.sh"), 0o755);
  }
  if (!hasFlock) {
    writeFileSync(path.join(dir, "bin/flock"), "#!/usr/bin/env bash\nexit 0\n");
    chmodSync(path.join(dir, "bin/flock"), 0o755);
  }
  const env = { ...process.env, PATH: `${path.join(dir, "bin")}${path.delimiter}${process.env.PATH}`, DRILL_STATE: fwd(path.join(dir, "state")), DRILL_LOG: fwd(path.join(dir, "drill.log")), DRILL_LOCK_DIR: fwd(dir),
    DRILL_WALG_ENV: fwd(walgEnv), DRILL_HEALTH_ENV: fwd(path.join(dir, "none.env")), DRILL_BACKUP_ENV: fwd(backupEnv),
    DRILL_BACKUP_ROOT: fwd(path.join(dir, "backups")), DRILL_SCRATCH: fwd(path.join(dir, "scratch")) };
  const r = spawnSync("bash", [fwd(path.join(dir, "restore-drill.sh"))], { encoding: "utf8", env });
  const out = { status: r.status, stdout: r.stdout, state: existsSync(path.join(dir, "state")) ? readFileSync(path.join(dir, "state"), "utf8") : "",
    mails: existsSync(mails) ? readFileSync(mails, "utf8") : "",
    calls: existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [],
    scratchLeft: existsSync(path.join(dir, "scratch")) ? readdirSync(path.join(dir, "scratch")) : [], log: existsSync(path.join(dir, "drill.log")) ? readFileSync(path.join(dir, "drill.log"), "utf8") : "" };
  rmSync(dir, { recursive: true, force: true });
  return out;
}

test("a good restore: PASS state, one PASS mail with the restore time, PITR noted as skipped", { skip: !bashOk && "no bash" }, () => {
  const r = drill(RESTORE_PASS);
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.state, /^PASS \S+ db restore 157s/);
  assert.match(r.state, /PITR not configured, skipped/);
  assert.match(r.mails, /^\[Inasuitcase VPS\] restore drill PASS/);
  assert.equal(r.mails.split("====").filter((m) => m.trim()).length, 1);
  assert.match(r.log, /restored in 157s/);
});

test("row counts that moved since the backup do not fail the drill", { skip: !bashOk && "no bash" }, () => {
  const r = drill(RESTORE_DIFF);
  assert.equal(r.status, 0);
  assert.match(r.state, /^PASS .*row counts moved since the backup \(expected\)/);
});

test("a failed restore: FAIL state, non-zero exit, FAIL mail with the error", { skip: !bashOk && "no bash" }, () => {
  const r = drill(RESTORE_FAIL);
  assert.notEqual(r.status, 0);
  assert.match(r.state, /^FAIL .*restore\.sh test exit 1/);
  assert.match(r.mails, /restore drill FAIL/);
  assert.match(r.mails, /could not execute query/);
});

test("PITR configured: its restore-test runs too and its result is in the summary; its failure fails the drill", { skip: !bashOk && "no bash" }, () => {
  const ok = drill(RESTORE_PASS, { pitr: `echo "[pitr] recovered"; echo "PASS: restored in 300s, last transaction 120s before the test"` });
  assert.equal(ok.status, 0);
  assert.match(ok.state, /PASS: restored in 300s, last transaction 120s before the test/);
  const bad = drill(RESTORE_PASS, { pitr: `echo "[pitr] FAILED: backup-fetch failed"; exit 1` });
  assert.notEqual(bad.status, 0);
  assert.match(bad.state, /^FAIL .*PITR restore-test exit 1/);
});

test("off-site: the newest gdrive-crypt set is tonight's, downloaded, restore-tested from its own directory, then removed", { skip: !bashOk && "no bash" }, () => {
  const r = drill(RESTORE_PASS, { offsite: { local: ["20261205-0230", "20261206-0230"], remote: ["20261205-0230", "20261206-0230"] } });
  assert.equal(r.status, 0, r.stdout);
  assert.ok(r.state.startsWith("PASS "), r.state);
  assert.ok(r.state.includes("off-site set 20261206-0230 ("), r.state);
  assert.ok(r.state.includes("and restored"), r.state);
  assert.equal(r.calls.length, 2);
  assert.equal(r.calls[0], "test");
  assert.ok(r.calls[1].startsWith("test ") && r.calls[1].endsWith("/20261206-0230") && r.calls[1].includes("/.drill-offsite-"), r.calls[1]);
  assert.deepEqual(r.scratchLeft, []);
  assert.ok(r.log.includes("== off-site copy gdrive-crypt:/daily/20261206-0230 (local newest 20261206-0230)"), r.log);
});

test("off-site: a copy behind the local one, a failed download or an empty remote fails the drill", { skip: !bashOk && "no bash" }, () => {
  const behind = drill(RESTORE_PASS, { offsite: { local: ["20261205-0230", "20261206-0230"], remote: ["20261205-0230"] } });
  assert.notEqual(behind.status, 0);
  assert.ok(behind.state.startsWith("FAIL "), behind.state);
  assert.ok(behind.state.includes("off-site copy behind: 20261205-0230, local 20261206-0230"), behind.state);
  assert.ok(behind.mails.includes("restore drill FAIL"));
  const dl = drill(RESTORE_PASS, { offsite: { local: ["20261206-0230"], remote: ["20261206-0230"], copyFails: true } });
  assert.notEqual(dl.status, 0);
  assert.ok(dl.state.includes("off-site: download of 20261206-0230 failed"), dl.state);
  assert.ok(dl.mails.includes("couldn't fetch token"));
  assert.equal(dl.calls.length, 1);
  assert.deepEqual(dl.scratchLeft, []);
  const none = drill(RESTORE_PASS, { offsite: { local: ["20261206-0230"], remote: [] } });
  assert.notEqual(none.status, 0);
  assert.ok(none.state.includes("off-site: no set found on gdrive-crypt:"), none.state);
});

test("off-site: a bad off-site set fails the drill even when the local one restores", { skip: !bashOk && "no bash" }, () => {
  const body = `if [ -n "$2" ]; then echo "checksum mismatch in $2" >&2; exit 1; fi; ${RESTORE_PASS}`;
  const r = drill(body, { offsite: { local: ["20261206-0230"], remote: ["20261206-0230"] } });
  assert.notEqual(r.status, 0);
  assert.ok(r.state.startsWith("FAIL "), r.state);
  assert.ok(r.state.includes("off-site set 20261206-0230: restore.sh test exit 1"), r.state);
  assert.ok(r.mails.includes("checksum mismatch"));
});

test("no off-site remote configured: noted as skipped, not a failure", { skip: !bashOk && "no bash" }, () => {
  const r = drill(RESTORE_PASS);
  assert.equal(r.status, 0);
  assert.ok(r.state.includes("no off-site remote configured, skipped"), r.state);
  assert.deepEqual(r.calls, ["test"]);
});

test("health.sh warns on a failed or stale drill; install.sh enables the monthly timer (first Sunday)", () => {
  const h = readFileSync(path.join(VPS, "health.sh"), "utf8");
  assert.match(h, /restore-drill\.last/);
  assert.match(h, /res WARN drill "last restore drill \$dst/);
  assert.match(h, /-gt 40 \]; then res WARN drill/);
  assert.match(readFileSync(path.join(VPS, "install.sh"), "utf8"), /systemctl enable --now nirantar-restore-drill\.timer/);
  assert.match(readFileSync(path.join(VPS, "systemd/nirantar-restore-drill.timer"), "utf8"), /^OnCalendar=Sun \*-\*-01\.\.07 04:15:00 Asia\/Kolkata$/m);
});
