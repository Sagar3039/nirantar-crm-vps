#!/usr/bin/env node
/**
 * Runs the Firestore + Storage security-rules tests against fresh emulators (npm run test:rules).
 *
 * Why a wrapper instead of a bare `firebase emulators:exec`:
 *  - On Windows the Storage emulator can crash while shutting down, and firebase-tools then exits without stopping the
 *    Firestore emulator's java process. It keeps holding port 8080, and every later run fails to start.
 *  - Several checkouts (git worktrees) may run these tests at once.
 * So this picks free ports for this run, writes a throwaway firebase config that points at this checkout's rules, runs
 * the tests through `emulators:exec`, and afterwards stops any emulator process this run started (matched by its
 * unique port) - never anything else. The tests read the hosts from FIRESTORE_EMULATOR_HOST /
 * FIREBASE_STORAGE_EMULATOR_HOST, which emulators:exec sets.
 */
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIREBASE_TOOLS = "firebase-tools@14.27.0";
const TESTS = ["tests/rules/firestore.rules.test.mjs", "tests/rules/storage.rules.test.mjs"];

/** The preferred port when it is free, otherwise any free port the OS hands out. */
function freePort(preferred) {
  const listen = (port) => new Promise((resolve) => {
    const srv = net.createServer();
    srv.once("error", () => resolve(null));
    srv.listen(port, "127.0.0.1", () => { const got = srv.address().port; srv.close(() => resolve(got)); });
  });
  return listen(preferred).then((port) => port ?? listen(0));
}

/** Stops processes whose command line mentions `marker` (only ever this run's unique port flags). */
function stopProcessesMatching(marker) {
  try {
    if (process.platform === "win32") {
      const ps = `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${marker}') -and $_.ProcessId -ne ${process.pid} } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; $_.ProcessId }`;
      const out = execFileSync("powershell", ["-NoProfile", "-Command", ps], { encoding: "utf8" }).trim();
      if (out) console.log(`[rules] stopped leftover emulator process(es): ${out.split(/\s+/).join(", ")}`);
    } else {
      execFileSync("pkill", ["-f", marker], { stdio: "ignore" });
    }
  } catch {
    /* nothing left to stop */
  }
}

const ports = {
  firestore: await freePort(8080),
  firestoreWs: await freePort(9150),
  storage: await freePort(9199),
  hub: await freePort(4400),
  logging: await freePort(4500),
};
const marker = `--port ${ports.firestore} `; // the Firestore emulator's own command line; unique to this run

const configPath = path.join(os.tmpdir(), `nirantar-rules-${process.pid}-${Date.now()}.json`);
fs.writeFileSync(configPath, JSON.stringify({
  firestore: { rules: path.join(root, "firestore.rules"), indexes: path.join(root, "firestore.indexes.json") },
  storage: { rules: path.join(root, "storage.rules") },
  emulators: {
    singleProjectMode: true,
    ui: { enabled: false },
    hub: { port: ports.hub },
    logging: { port: ports.logging },
    firestore: { port: ports.firestore, websocketPort: ports.firestoreWs },
    storage: { port: ports.storage },
  },
}, null, 2));

console.log(`[rules] emulators on firestore ${ports.firestore}, storage ${ports.storage} (config ${configPath})`);
const testCmd = `node --test --test-concurrency=1 ${TESTS.join(" ")}`;
// One command string through the shell (npx is npx.cmd on Windows, which Node won't start without a shell), with the
// config path and the test command quoted so they stay single arguments.
const command = [
  "npx", "--yes", FIREBASE_TOOLS, "emulators:exec", "--config", JSON.stringify(configPath),
  "--only", "firestore,storage", "--project", "demo-nirantar-rules", JSON.stringify(testCmd),
].join(" ");
const child = spawn(command, { cwd: root, stdio: "inherit", shell: true });

let finished = false;
const cleanUp = () => {
  if (finished) return;
  finished = true;
  stopProcessesMatching(marker);
  stopProcessesMatching(`--port ${ports.storage} `);
  fs.rmSync(configPath, { force: true });
};
process.on("SIGINT", () => { child.kill("SIGINT"); cleanUp(); process.exit(130); });
child.on("exit", (code) => { cleanUp(); process.exit(code ?? 1); });
