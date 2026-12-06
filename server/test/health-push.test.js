/**
 * deploy/vps/lib/push.sh (health.sh's external uptime ping): every run pings, OK and WARN count as "up", only CRIT is
 * "down". Before, a WARN sent no ping at all, so a long WARN (staging down) looked to the monitor like a dead server.
 * Runs the real bash function with a stand-in for curl that records its arguments.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const LIB = path.resolve(here, "../../deploy/vps/lib/push.sh").replace(/\\/g, "/");
const HEALTH = path.resolve(here, "../../deploy/vps/health.sh");
const bashOk = spawnSync("bash", ["-c", "echo ok"], { encoding: "utf8" }).stdout?.trim() === "ok";

function run(url, worst, summary) {
  const dir = mkdtempSync(path.join(tmpdir(), "push-"));
  const log = path.join(dir, "calls.txt").replace(/\\/g, "/");
  const fake = path.join(dir, "fakecurl").replace(/\\/g, "/");
  writeFileSync(fake, `#!/usr/bin/env bash\nprintf '%s\\n' "$@" >> '${log}'\nprintf -- '---\\n' >> '${log}'\n`);
  chmodSync(fake, 0o755);
  const r = spawnSync("bash", ["-c", `. '${LIB}'; PUSH_CURL='${fake}' push_monitor "$1" "$2" "$3"; echo rc=$?`, "x", url, String(worst), summary], { encoding: "utf8" });
  const calls = existsSync(log) ? readFileSync(log, "utf8").split("---\n").filter(Boolean).map((c) => c.trim().split("\n")) : [];
  rmSync(dir, { recursive: true, force: true });
  return { rc: r.stdout.trim(), calls };
}

test("healthchecks.io: OK and WARN ping the check, CRIT pings /fail; the summary is the body", { skip: !bashOk && "no bash" }, () => {
  const ok = run("https://hc-ping.com/uuid", 0, "");
  assert.equal(ok.rc, "rc=0");
  assert.equal(ok.calls.length, 1);
  assert.equal(ok.calls[0].at(-1), "https://hc-ping.com/uuid");
  assert.ok(ok.calls[0].includes("OK"));

  const warn = run("https://hc-ping.com/uuid", 1, "WARN:staging");
  assert.equal(warn.calls.length, 1, "a WARN still pings (it used to send nothing)");
  assert.equal(warn.calls[0].at(-1), "https://hc-ping.com/uuid");
  assert.ok(warn.calls[0].includes("WARN:staging"));

  const crit = run("https://hc-ping.com/uuid/", 2, "CRIT:api");
  assert.equal(crit.calls[0].at(-1), "https://hc-ping.com/uuid/fail");
  assert.ok(crit.calls[0].includes("CRIT:api"));
});

test("Uptime Kuma push: status=up for OK / WARN, down for CRIT", { skip: !bashOk && "no bash" }, () => {
  const warn = run("https://kuma.example/api/push/tok?status=up&msg=OK", 1, "WARN:disk");
  assert.ok(warn.calls[0].includes("https://kuma.example/api/push/tok"));
  assert.ok(warn.calls[0].includes("status=up"));
  assert.ok(warn.calls[0].includes("msg=WARN:disk"));
  const crit = run("https://kuma.example/api/push/tok", 2, "CRIT:postgres");
  assert.ok(crit.calls[0].includes("status=down"));
});

test("no URL = no call, and the function never fails the caller", { skip: !bashOk && "no bash" }, () => {
  const r = run("", 2, "CRIT:x");
  assert.equal(r.rc, "rc=0");
  assert.equal(r.calls.length, 0);
});

test("health.sh pings on every run through push_monitor (not only when everything is OK)", () => {
  const src = readFileSync(HEALTH, "utf8");
  assert.match(src, /lib\/push\.sh/);
  assert.match(src, /push_monitor "\$PUSH_URL" "\$worst"/);
  assert.doesNotMatch(src, /\[ \$worst -eq 0 \] && \[ -n "\$PUSH_URL" \]/);
});
