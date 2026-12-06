/**
 * deploy/vps/health.sh alert mails carry the user-facing brand: "[Inasuitcase VPS] CRIT: backup", not
 * "[Nirantar VPS] CRIT: CRIT:backup". Runs the script's real alert block (from `if [ "$ALERT" != off ]` to its `fi`)
 * in bash with a stand-in send_alert that records the subject.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const HEALTH = path.resolve(here, "../../deploy/vps/health.sh");
const bashOk = spawnSync("bash", ["-c", "echo ok"], { encoding: "utf8" }).stdout?.trim() === "ok";
const script = readFileSync(HEALTH, "utf8").replace(/\r\n/g, "\n");

function alertBlock() {
  const start = script.indexOf('if [ "$ALERT" != off ]; then');
  assert.ok(start > 0, "alert block found");
  const lines = script.slice(start).split("\n");
  const end = lines.findIndex((l) => l === "fi");
  return lines.slice(0, end + 1).join("\n");
}

function runAlert(summary, state = null) {
  const dir = mkdtempSync(path.join(tmpdir(), "alert-")).replace(/\\/g, "/");
  const out = `${dir}/subjects.txt`;
  if (state !== null) writeFileSync(`${dir}/alert.state`, state);
  const prefix = /^ALERT_PREFIX=.*$/m.exec(script)?.[0] || "";
  const prog = [
    prefix,
    `ALERT=on; ALERT_REPEAT_MIN=1440; STATE='${dir}/alert.state'; LOG='${dir}/health.log'; SITE=example.test; : > "$LOG"`,
    `send_alert() { printf '%s\\n' "$1" >> '${out}'; }`,
    `summary=(${summary.map((s) => `'${s}'`).join(" ")})`,
    alertBlock(),
  ].join("\n");
  spawnSync("bash", ["-c", prog], { encoding: "utf8" });
  const subjects = existsSync(out) ? readFileSync(out, "utf8").trim().split("\n").filter(Boolean) : [];
  const nextState = existsSync(`${dir}/alert.state`) ? readFileSync(`${dir}/alert.state`, "utf8").trim() : null;
  rmSync(dir, { recursive: true, force: true });
  return { subjects, nextState };
}

test("the script never names the old brand in a mail subject", () => {
  assert.doesNotMatch(script, /\[Nirantar/);
  assert.match(script, /^ALERT_PREFIX="\[Inasuitcase VPS\]"/m);
});

test("a CRIT mails '[Inasuitcase VPS] CRIT: <checks>', the recovery mails '[Inasuitcase VPS] recovered'", { skip: !bashOk && "no bash" }, () => {
  const crit = runAlert(["OK:disk", "CRIT:backup", "CRIT:api"]);
  assert.deepEqual(crit.subjects, ["[Inasuitcase VPS] CRIT: api backup"]);
  assert.match(crit.nextState, /^\d+ CRIT:api CRIT:backup$/, "the state keeps the check names it compares");

  const again = runAlert(["CRIT:backup", "CRIT:api"], `${Math.floor(Date.now() / 1000)} CRIT:api CRIT:backup`);
  assert.deepEqual(again.subjects, [], "the same problem within a day mails nothing");

  const ok = runAlert(["OK:disk"], `${Math.floor(Date.now() / 1000)} CRIT:backup`);
  assert.deepEqual(ok.subjects, ["[Inasuitcase VPS] recovered"]);
});
