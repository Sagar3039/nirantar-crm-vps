/**
 * npm run test:e2e - the real app in a real browser, against local Firebase emulators (never a live project).
 *
 *   1. builds the app wired to the e2e emulator ports (tests/e2e/vite.config.js -> tests/e2e/.cache/dist);
 *   2. copies functions/ to tests/e2e/.cache/functions (see snapshotFunctions);
 *   3. starts the Auth, Firestore and Functions emulators from firebase.e2e.json (real firestore.rules, the real
 *      Cloud Functions code, a demo project id);
 *   4. inside them: seeds (seed.mjs), then runs Playwright, which serves the build on port 5175;
 *   5. the emulators stop when Playwright exits, and its exit code becomes this script's.
 *
 * Anything after `--` goes to Playwright:  npm run test:e2e -- --headed -g contacts
 * E2E_SKIP_BUILD=1 reuses the last build.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { REPO_ROOT, FIREBASE_CONFIG, PROJECT_ID, HOST, PORTS, ALL_PORTS, DIST_DIR, FUNCTIONS_SNAPSHOT } from './env.mjs';

const FIREBASE_TOOLS = 'firebase-tools@14.27.0'; // same version as `npm run test:rules`
const INSIDE_FLAG = '--inside-emulators';
const ARGS_ENV = 'E2E_PLAYWRIGHT_ARGS';
// Debug-level lines every callable writes (firebase-functions' request check); they bury the test output.
const NOISE = /callable-request-verification/;

const log = (msg) => console.log(`[e2e] ${msg}`);

function run(command, args, { shell = false, env = process.env, quiet = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: REPO_ROOT, stdio: ['inherit', quiet ? 'pipe' : 'inherit', quiet ? 'pipe' : 'inherit'], shell, env });
    if (quiet) {
      for (const [from, to] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
        readline.createInterface({ input: from, crlfDelay: Infinity }).on('line', (line) => { if (!NOISE.test(line)) to.write(`${line}\n`); });
      }
    }
    child.on('error', reject);
    child.on('close', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}
const node = (script, args = [], opts) => run(process.execPath, [script, ...args], opts);
// npm / npx are .cmd shims on Windows and need a shell; every argument here is free of spaces by construction.
const shell = (commandLine, opts) => run(commandLine, [], { ...opts, shell: true });

function portInUse(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: HOST, port });
    socket.setTimeout(1000);
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('timeout', () => { socket.destroy(); resolve(false); });
    socket.once('error', () => resolve(false));
  });
}

/**
 * The Functions emulator runs a copy of functions/ taken now, not functions/ itself:
 *  - it reloads whenever a file under its source changes, so edits made while the suite runs would restart the
 *    functions mid-test; the copy keeps one consistent version for the whole run;
 *  - the copy gets a .secret.local with placeholder values for every defineSecret(), otherwise the emulator asks
 *    Google Secret Manager for them (an outbound call, and a slow one where there are no credentials).
 * functions/.env* and .secret* files are not copied: the e2e run must not pick up anyone's real settings.
 * node_modules is linked, not copied.
 */
function snapshotFunctions() {
  const source = path.join(REPO_ROOT, 'functions');
  const modules = path.join(FUNCTIONS_SNAPSHOT, 'node_modules');
  if (fs.existsSync(modules)) {
    if (!fs.lstatSync(modules).isSymbolicLink()) throw new Error(`${modules} should be a link; remove tests/e2e/.cache/functions by hand`);
    fs.unlinkSync(modules); // the link only: never recurse into the real functions/node_modules
  }
  fs.rmSync(FUNCTIONS_SNAPSHOT, { recursive: true, force: true });
  const skip = new Set(['node_modules', 'test', '.git']);
  fs.cpSync(source, FUNCTIONS_SNAPSHOT, {
    recursive: true,
    filter: (from) => {
      const name = path.basename(from);
      return from === source || !(skip.has(name) || name.startsWith('.env') || name.startsWith('.secret') || name.endsWith('.log'));
    },
  });
  fs.symlinkSync(path.join(source, 'node_modules'), modules, process.platform === 'win32' ? 'junction' : 'dir');

  const secrets = new Set();
  const scan = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory() && entry.name !== 'node_modules') scan(file);
      else if (entry.isFile() && entry.name.endsWith('.js')) {
        for (const m of fs.readFileSync(file, 'utf8').matchAll(/defineSecret\(\s*["'`]([A-Za-z0-9_]+)["'`]/g)) secrets.add(m[1]);
      }
    }
  };
  scan(FUNCTIONS_SNAPSHOT);
  fs.writeFileSync(path.join(FUNCTIONS_SNAPSHOT, '.secret.local'), [...secrets].sort().map((name) => `${name}=e2e-placeholder\n`).join(''));
}

/**
 * Windows: the Firestore emulator (Java) can die at start-up with "failed to open a new selector" when it creates
 * its unix-domain socket under the user's temp folder (seen with a space in the profile path). A short folder
 * without spaces avoids it.
 */
function emulatorEnv() {
  const current = process.env.JAVA_TOOL_OPTIONS || '';
  if (process.platform !== 'win32' || current.includes('jdk.net.unixdomain.tmpdir')) return process.env;
  const dir = `${path.parse(os.tmpdir()).root.replace(/[\\/]+$/, '')}/tmp`;
  fs.mkdirSync(dir, { recursive: true });
  return { ...process.env, JAVA_TOOL_OPTIONS: `${current} -Djdk.net.unixdomain.tmpdir=${dir}`.trim() };
}

/**
 * Windows: `java` on PATH is often Oracle's launcher (...\javapath\java.exe), which starts the real JVM as a child
 * process. firebase-tools stops the launcher, the JVM lives on holding the Firestore port, and the next run cannot
 * start. So stop a Firestore emulator JVM left by this suite, matched by its jar, our port and our project id on
 * its command line: nobody else's emulator can match.
 */
function stopLeftoverFirestoreEmulator() {
  if (process.platform !== 'win32') return;
  const ours = [`'cloud-firestore-emulator'`, `'--port ${PORTS.firestore} '`, `'--project_id ${PROJECT_ID} '`]
    .map((needle) => `$_.CommandLine -match ${needle}`).join(' -and ');
  const script = `Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'java.exe' -and ${ours} } | `
    + 'ForEach-Object { Stop-Process -Id $_.ProcessId -Force; Write-Output $_.ProcessId }';
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' });
  const pids = (result.stdout || '').split(/\s+/).filter(Boolean);
  if (pids.length) log(`stopped a leftover Firestore emulator process (pid ${pids.join(', ')})`);
}

async function outside(playwrightArgs) {
  const tools = ['node_modules/@playwright/test/cli.js', 'node_modules/vite/bin/vite.js'];
  const missing = tools.filter((file) => !fs.existsSync(path.join(REPO_ROOT, file)));
  if (missing.length) {
    console.error(`[e2e] ${missing.join(', ')} not found: install the dev dependencies first (npm ci).`);
    return 1;
  }
  stopLeftoverFirestoreEmulator();
  const busy = [];
  for (const port of ALL_PORTS) if (await portInUse(port)) busy.push(port);
  if (busy.length) {
    console.error(`[e2e] port(s) ${busy.join(', ')} on ${HOST} are in use, so the suite cannot start. Is another e2e run still going?`);
    return 1;
  }

  if (!fs.existsSync(path.join(REPO_ROOT, 'functions', 'node_modules'))) {
    log('installing Cloud Functions dependencies (the Functions emulator runs the real functions/ code)');
    const code = await shell('npm --prefix functions ci');
    if (code) return code;
  }

  if (process.env.E2E_SKIP_BUILD && fs.existsSync(path.join(DIST_DIR, 'app.html'))) {
    log('E2E_SKIP_BUILD: reusing tests/e2e/.cache/dist');
  } else {
    log('building the app for the e2e emulators');
    const code = await node('node_modules/vite/bin/vite.js', ['build', '--config', 'tests/e2e/vite.config.js', '--logLevel', 'warn']);
    if (code) return code;
  }

  snapshotFunctions();
  log(`starting emulators (${FIREBASE_CONFIG}, project ${PROJECT_ID})`);
  // Ctrl+C reaches the children too; stay alive until they are down so the clean-up below still runs.
  const ignore = () => {};
  process.on('SIGINT', ignore);
  process.on('SIGTERM', ignore);
  try {
    // --inspect-functions puts every function in one shared worker that loads the code once, at start-up. Without
    // it the emulator starts a fresh worker (several seconds of loading) for each function, and for each call that
    // overlaps another to the same function, which made page loads take 30 s and more.
    return await shell(
      `npx --yes ${FIREBASE_TOOLS} emulators:exec --config ${FIREBASE_CONFIG} --project ${PROJECT_ID}`
        + ` --only auth,firestore,functions --inspect-functions ${PORTS.functionsInspector} --log-verbosity QUIET`
        + ` "node tests/e2e/run.mjs ${INSIDE_FLAG}"`,
      { env: { ...emulatorEnv(), [ARGS_ENV]: JSON.stringify(playwrightArgs) }, quiet: true },
    );
  } finally {
    stopLeftoverFirestoreEmulator();
  }
}

/** Fails fast, with the reason, when the Functions emulator could not load the code (a syntax error, say). */
async function checkFunctionsLoaded() {
  const regions = JSON.parse(fs.readFileSync(path.join(FUNCTIONS_SNAPSHOT, 'src/functionRegions.json'), 'utf8'));
  const region = Object.entries(regions).find(([key, names]) => !key.startsWith('_') && Array.isArray(names) && names.includes('authConfig'))?.[0] || 'us-central1';
  const url = `http://${HOST}:${PORTS.functions}/${PROJECT_ID}/${region}/authConfig`;
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"data":{}}', signal: AbortSignal.timeout(90_000) })
    .catch((err) => ({ ok: false, status: err.message }));
  if (!res.ok) throw new Error(`the Functions emulator did not answer ${url} (${res.status}); see the emulator output above`);
}

async function inside() {
  const { seed } = await import('./seed.mjs');
  await seed();
  await checkFunctionsLoaded();
  log('emulators seeded, running Playwright');
  const playwrightArgs = JSON.parse(process.env[ARGS_ENV] || '[]');
  return node('node_modules/@playwright/test/cli.js', ['test', '--config', 'tests/e2e/playwright.config.js', ...playwrightArgs]);
}

const argv = process.argv.slice(2);
const main = argv.includes(INSIDE_FLAG) ? inside() : outside(argv);
main.then((code) => { process.exit(code); }).catch((err) => { console.error(err); process.exit(1); });
