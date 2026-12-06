/**
 * Monthly restore drill (deploy/vps/restore-drill.sh): runs restore.sh test (and the PITR restore-test once
 * configured), writes PASS/FAIL to its state file, mails the result either way; row counts that moved since the backup
 * do not fail it, a restore error does. health.sh warns on a failed or stale drill; install.sh enables the timer.
 * Runs the real script with stand-ins for restore.sh, walg.sh and the mail sender.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, rmSync, copyFileSync } from "node:fs";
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

function drill(restoreBody, { pitr = null } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "drill-"));
  mkdirSync(path.join(dir, "lib"));
  mkdirSync(path.join(dir, "pitr"));
  copyFileSync(path.join(VPS, "restore-drill.sh"), path.join(dir, "restore-drill.sh"));
  const mails = fwd(path.join(dir, "mails.txt"));
  writeFileSync(path.join(dir, "lib/mail.sh"), `send_ops_mail() { printf '%s\\n----\\n%s\\n====\\n' "$1" "$2" >> '${mails}'; }\n`);
  writeFileSync(path.join(dir, "restore.sh"), `#!/usr/bin/env bash\n${restoreBody}\n`);
  chmodSync(path.join(dir, "restore.sh"), 0o755);
  const walgEnv = path.join(dir, "walg.env");
  if (pitr) {
    writeFileSync(walgEnv, "WALG_S3_PREFIX=s3://x\n");
    writeFileSync(path.join(dir, "pitr/walg.sh"), `#!/usr/bin/env bash\n${pitr}\n`);
    chmodSync(path.join(dir, "pitr/walg.sh"), 0o755);
  }
  if (!hasFlock) {
    mkdirSync(path.join(dir, "bin"));
    writeFileSync(path.join(dir, "bin/flock"), "#!/usr/bin/env bash\nexit 0\n");
    chmodSync(path.join(dir, "bin/flock"), 0o755);
  }
  const env = { ...process.env, ...(hasFlock ? {} : { PATH: `${path.join(dir, "bin")}${path.delimiter}${process.env.PATH}` }), DRILL_STATE: fwd(path.join(dir, "state")), DRILL_LOG: fwd(path.join(dir, "drill.log")), DRILL_LOCK_DIR: fwd(dir),
    DRILL_WALG_ENV: fwd(walgEnv), DRILL_HEALTH_ENV: fwd(path.join(dir, "none.env")) };
  const r = spawnSync("bash", [fwd(path.join(dir, "restore-drill.sh"))], { encoding: "utf8", env });
  const out = { status: r.status, stdout: r.stdout, state: existsSync(path.join(dir, "state")) ? readFileSync(path.join(dir, "state"), "utf8") : "",
    mails: existsSync(mails) ? readFileSync(mails, "utf8") : "", log: existsSync(path.join(dir, "drill.log")) ? readFileSync(path.join(dir, "drill.log"), "utf8") : "" };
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

test("health.sh warns on a failed or stale drill; install.sh enables the monthly timer (first Sunday)", () => {
  const h = readFileSync(path.join(VPS, "health.sh"), "utf8");
  assert.match(h, /restore-drill\.last/);
  assert.match(h, /res WARN drill "last restore drill \$dst/);
  assert.match(h, /-gt 40 \]; then res WARN drill/);
  assert.match(readFileSync(path.join(VPS, "install.sh"), "utf8"), /systemctl enable --now nirantar-restore-drill\.timer/);
  assert.match(readFileSync(path.join(VPS, "systemd/nirantar-restore-drill.timer"), "utf8"), /^OnCalendar=Sun \*-\*-01\.\.07 04:15:00 Asia\/Kolkata$/m);
});
