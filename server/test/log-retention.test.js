/**
 * Log retention (docs/vps/MONITORING.md "Logs"): api / worker logs go to the systemd journal (they outlive the
 * container that every release replaces; json-file logs were lost at each release) kept 31 days; Caddy access logs go
 * to rolled files kept 30 days; deploy/vps/error-rate.sh turns them into a per-day error rate.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const VPS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../deploy/vps");
const read = (p) => readFileSync(path.join(VPS, p), "utf8").replace(/\r\n/g, "\n");
const py = spawnSync("python3", ["-c", "print('ok')"], { encoding: "utf8" }).stdout?.trim() === "ok";

test("every app service (production and staging) logs to journald with its own tag", () => {
  for (const [file, services] of [["docker-compose.yml", ["migrate", "api", "worker"]], ["staging/docker-compose.yml", ["staging-migrate", "staging-api", "staging-worker"]]]) {
    const c = read(file);
    assert.match(c, /logging: &applog\n {4}driver: journald/, file);
    for (const s of services) assert.ok(c.includes(`\n  ${s}:\n    <<: *app\n    logging:\n      <<: *applog\n      options: { tag: ${s} }`), `${file} ${s}`);
  }
});

test("install.sh keeps the journal 31 days (6 GB cap, 20 GB always free) and makes the Caddy log directory", () => {
  const s = read("install.sh");
  for (const line of ["Storage=persistent", "SystemMaxUse=6G", "SystemKeepFree=20G", "MaxRetentionSec=31day"]) assert.ok(s.includes(line), line);
  assert.match(s, /\/etc\/systemd\/journald\.conf\.d\/50-inasuitcase\.conf/);
  assert.match(s, /install -d -m 750 \/var\/log\/nirantar\/caddy/);
});

test("Caddy writes access logs to rolled files kept 30 days, without headers, for every site block", () => {
  const c = read("caddy/Caddyfile");
  assert.match(c, /\(access_log\) \{\n\tlog \{\n\t\toutput file \/var\/log\/caddy\/\{args\[0\]\}\.log \{/);
  assert.match(c, /roll_keep_for 720h/);
  assert.match(c, /request>headers delete/);
  assert.doesNotMatch(c, /output stdout/, "no site logs to docker's 30 MB json-file any more");
  assert.equal((c.match(/import access_log /g) || []).length, 2);
  assert.match(read("docker-compose.yml"), /- \/var\/log\/nirantar\/caddy:\/var\/log\/caddy/);
});

test("error-rate.sh: per-day requests, 5xx share and top 5xx paths; health probes excluded", { skip: !py && "no python3" }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), "caddylog-"));
  const now = Date.now() / 1000;
  const line = (status, uri, dur = 0.01) => JSON.stringify({ ts: now - 60, msg: "handled request", status, duration: dur, request: { uri } });
  writeFileSync(path.join(dir, "access.log"), [
    ...Array.from({ length: 96 }, () => line(200, "/api/v1/contacts?x=1")), line(502, "/api/v1/contacts"), line(500, "/api/v1/deals"),
    line(404, "/nope"), line(200, "/healthz"), line(200, "/api/healthz"), "not json",
  ].join("\n") + "\n");
  const fwd = (p) => p.split(path.sep).join("/");
  const r = spawnSync("bash", [fwd(path.join(VPS, "error-rate.sh")), "7", fwd(dir)], { encoding: "utf8" });
  rmSync(dir, { recursive: true, force: true });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /total\s+99\s+2\s+2\.02%/);
  assert.match(r.stdout, /top 5xx:\n\s+1\s+50[02]\s+\/api\/v1\//);
});
