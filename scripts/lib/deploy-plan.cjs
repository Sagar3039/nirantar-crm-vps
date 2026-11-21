#!/usr/bin/env node
/**
 * Works out what `scripts/deploy.sh <project> functions` deploys.
 *
 * The function list is read from the code: functions/index.js is loaded the way the Firebase CLI loads it and every
 * export that carries an endpoint is a Cloud Function, in the region(s) index.js gave it. Nothing is listed here.
 *
 * Prints tab-separated lines for the shell script:
 *   INFO  <text>
 *   BATCH <n> <region> <name,name,...>
 *   ERROR <text>            (exit code 2)
 *
 * Options: --project-id <id> [--batch-size 10] [--functions a,b | @file] [--with-secret NAME] [--together a,b]
 *          [--only-changed --since <git ref>]
 */
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const ROOT = fs.realpathSync(path.resolve(__dirname, "..", ".."));
const FUNCTIONS_DIR = path.join(ROOT, "functions");
const INDEX = path.join(FUNCTIONS_DIR, "index.js");
const DEFAULT_REGION = "us-central1";

const lines = [];
const info = (text) => lines.push(`INFO\t${text}`);
function finish(code) {
  process.stdout.write(lines.join("\n") + "\n", () => process.exit(code));
}
function fail(text) {
  lines.push(`ERROR\t${text}`);
  finish(2);
}

function parseArgs(argv) {
  const opts = { batchSize: 10, functions: null, withSecret: null, together: [], onlyChanged: false, since: null, projectId: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === "--project-id") opts.projectId = value();
    else if (a === "--batch-size") opts.batchSize = Number(value());
    else if (a === "--functions") opts.functions = nameList(value());
    else if (a === "--with-secret") opts.withSecret = value();
    else if (a === "--together") opts.together = nameList(value());
    else if (a === "--only-changed") opts.onlyChanged = true;
    else if (a === "--since") opts.since = value();
    else throw new Error(`unknown option ${a}`);
  }
  if (!opts.projectId) throw new Error("--project-id is required");
  if (!Number.isInteger(opts.batchSize) || opts.batchSize < 1) throw new Error("--batch-size must be a whole number, 1 or more");
  if (opts.onlyChanged && !opts.since) throw new Error("--only-changed needs --since <git ref>");
  return opts;
}

/** "a,b,c" or "@file" (names separated by commas, spaces or new lines). */
function nameList(value) {
  const text = value.startsWith("@") ? fs.readFileSync(value.slice(1), "utf8") : value;
  return [...new Set(text.split(/[\s,]+/).filter(Boolean))];
}

/** Every exported Cloud Function: { name, regions, secrets, fn }. */
function loadFunctions(projectId) {
  process.env.GCLOUD_PROJECT = projectId; // what the CLI sets when it reads the code; picks functions/.env.<project id>
  const log = console.log;
  console.log = console.info = console.error; // stdout is parsed by deploy.sh
  let exported;
  try {
    exported = require(INDEX);
  } finally {
    console.log = console.info = log;
  }
  const out = [];
  for (const [name, fn] of Object.entries(exported)) {
    const ep = fn && fn.__endpoint;
    if (!ep) continue;
    const regions = Array.isArray(ep.region) && ep.region.length ? ep.region.map(String) : [DEFAULT_REGION];
    const secrets = (Array.isArray(ep.secretEnvironmentVariables) ? ep.secretEnvironmentVariables : []).map((s) => s.key);
    out.push({ name, regions, secrets, fn });
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)); // same order on every machine
}

// ---------------------------------------------------------------------------------------------------------------
// --only-changed: which functions run code that differs from <since>.
//
// Every function ships the whole functions/ folder, so "changed" is decided per function from the files it can
// reach: the module(s) that define it, plus everything they require (found by reading the source, so require()
// calls inside handlers count too). Anything this cannot see through makes it deploy everything instead of guessing.
// ---------------------------------------------------------------------------------------------------------------

const samePath = process.platform === "win32" ? (p) => path.resolve(p).toLowerCase() : (p) => path.resolve(p);
const isOwnSource = (file) => samePath(file).startsWith(samePath(FUNCTIONS_DIR) + path.sep) && !file.includes(`${path.sep}node_modules${path.sep}`);
const rel = (file) => path.relative(ROOT, file).split(path.sep).join("/");

// Non-literal require() calls that are understood: index.js loads src/wave/* in a loop (index.js changing deploys
// everything anyway), lib/admin.js may load a service-account file named by an env var (not part of the source), and
// lib/entryPoints.js loads, for index.js, the module src/entryPoints.json names for a function - a module index.js
// loads anyway (both files are part of what every function loads, so changing them deploys everything).
const DYNAMIC_REQUIRE_OK = new Set(["functions/index.js", "functions/src/lib/admin.js", "functions/src/lib/entryPoints.js"]);

const requireCache = new Map();
function staticRequires(file) {
  if (requireCache.has(file)) return requireCache.get(file);
  const result = { deps: [], dynamic: false };
  requireCache.set(file, result);
  if (!/\.c?js$/.test(file)) return result;
  const text = fs.readFileSync(file, "utf8");
  for (const m of text.matchAll(/\brequire\(\s*(["'`])(\.{1,2}\/[^"'`$]*)\1\s*\)/g)) {
    try {
      const resolved = require.resolve(path.resolve(path.dirname(file), m[2]));
      if (isOwnSource(resolved)) result.deps.push(resolved);
    } catch { /* a require of a file that no longer exists: the file naming it shows up as changed */ }
  }
  // require(<anything that is not a plain string>)
  result.dynamic = /\brequire\(\s*(?!["'])[^)\s]/.test(text) || /\brequire\(\s*`[^`]*\$\{/.test(text);
  return result;
}

function closureOf(file, seen = new Set()) {
  if (seen.has(file)) return seen;
  seen.add(file);
  for (const dep of staticRequires(file).deps) closureOf(dep, seen);
  return seen;
}

function git(args) {
  return execFileSync("git", ["-c", "core.quotepath=off", ...args], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function functionsBlockChanged(since) {
  const now = JSON.stringify(JSON.parse(fs.readFileSync(path.join(ROOT, "firebase.json"), "utf8")).functions ?? null);
  let before = null;
  try { before = JSON.stringify(JSON.parse(git(["show", `${since}:firebase.json`])).functions ?? null); } catch { /* not in <since> */ }
  return now !== before;
}

/** Repo-relative paths under functions/ (plus "firebase.json") that differ from <since>; uncommitted and new files count. */
function gitChangedFiles(since) {
  try {
    git(["rev-parse", "--verify", "--quiet", `${since}^{commit}`]);
  } catch {
    throw new Error(`--since ${since}: not a commit in this repository`);
  }
  const files = [
    ...git(["diff", "--name-only", since, "--", "functions"]).split("\n"),
    ...git(["ls-files", "--others", "--exclude-standard", "--", "functions"]).split("\n"),
  ].map((s) => s.trim()).filter(Boolean);
  if (functionsBlockChanged(since)) files.push("firebase.json");
  return files;
}

/**
 * Which of `fns` must be deployed, given the changed files. index.js must already be loaded (loadFunctions).
 * Returns { names: Set of function names, everything: reason | null }.
 */
function changedFunctions(fns, changed) {
  // Who defines each function: every loaded module of ours whose exports hold that exact function object.
  const ownModules = Object.entries(require.cache).filter(([file]) => isOwnSource(file) && samePath(file) !== samePath(INDEX));
  const definers = new Map(fns.map((f) => [f.name, []]));
  const definesSomething = new Set();
  for (const [file, mod] of ownModules) {
    const values = mod.exports && typeof mod.exports === "object" ? Object.values(mod.exports) : [mod.exports];
    for (const f of fns) {
      if (values.includes(f.fn)) {
        definers.get(f.name).push(file);
        definesSomething.add(file);
      }
    }
  }

  // Files that shape every function: index.js itself and what it loads for configuration (regions, deploy env).
  const globalFiles = new Set([samePath(INDEX)]);
  for (const dep of staticRequires(INDEX).deps) {
    if (!definesSomething.has(dep)) for (const file of closureOf(dep)) globalFiles.add(samePath(file));
  }

  const dynamic = [...requireCache.keys(), ...ownModules.map(([file]) => file)]
    .filter((file) => staticRequires(file).dynamic && !DYNAMIC_REQUIRE_OK.has(rel(file)));
  if (dynamic.length) return { names: new Set(fns.map((f) => f.name)), everything: `${rel(dynamic[0])} loads code by a computed name` };

  const hits = new Set();
  const unused = [];
  for (const file of changed) {
    if (file === "firebase.json") return { names: new Set(fns.map((f) => f.name)), everything: 'the "functions" block of firebase.json changed' };
    const inside = file.slice("functions/".length);
    if (/^(test|scripts)\//.test(inside) || /\.md$/i.test(inside)) continue;
    const abs = samePath(path.join(ROOT, file));
    if (globalFiles.has(abs) || !inside.startsWith("src/")) {
      return { names: new Set(fns.map((f) => f.name)), everything: `${file} changed (every function loads it)` };
    }
    hits.add(abs);
  }

  const names = new Set();
  const reached = new Set();
  for (const f of fns) {
    const files = definers.get(f.name);
    if (!files.length) { names.add(f.name); continue; } // cannot tell where it lives: deploy it
    for (const file of files) {
      for (const dep of closureOf(file)) {
        if (hits.has(samePath(dep))) { names.add(f.name); reached.add(samePath(dep)); }
      }
    }
  }
  for (const file of changed) {
    if (file.startsWith("functions/src/") && hits.has(samePath(path.join(ROOT, file))) && !reached.has(samePath(path.join(ROOT, file)))) unused.push(file);
  }
  if (unused.length) info(`changed but not loaded by any function (ignored): ${unused.slice(0, 6).join(", ")}${unused.length > 6 ? ", ..." : ""}`);
  return { names, everything: null };
}

// ---------------------------------------------------------------------------------------------------------------

/**
 * Batches hold functions of one region each (the CPU quota is per region), us-central1 first. Regions take turns,
 * so two batches in a row load different quotas. `together` goes out first, as one batch, whatever its regions.
 */
function planBatches(fns, { batchSize, together }) {
  const batches = [];
  const first = fns.filter((f) => together.includes(f.name));
  if (first.length) {
    batches.push({ region: [...new Set(first.flatMap((f) => f.regions))].sort().join("+"), names: first.map((f) => f.name) });
  }
  const byRegion = new Map();
  for (const f of fns) {
    if (together.includes(f.name)) continue;
    const key = f.regions.join("+"); // more than one region only while a function is being moved (_transition)
    if (!byRegion.has(key)) byRegion.set(key, []);
    byRegion.get(key).push(f.name);
  }
  const keys = [...byRegion.keys()].sort((a, b) => (a === DEFAULT_REGION ? -1 : b === DEFAULT_REGION ? 1 : a.localeCompare(b)));
  const queues = keys.map((key) => {
    const names = byRegion.get(key);
    const chunks = [];
    for (let i = 0; i < names.length; i += batchSize) chunks.push({ region: key, names: names.slice(i, i + batchSize) });
    return chunks;
  });
  for (let i = 0; queues.some((q) => i < q.length); i++) {
    for (const q of queues) if (i < q.length) batches.push(q[i]);
  }
  return batches;
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    return fail(err.message);
  }

  let fns;
  try {
    fns = loadFunctions(opts.projectId);
  } catch (err) {
    return fail(`functions/index.js does not load: ${err.message}`);
  }
  if (!fns.length) return fail("functions/index.js exports no Cloud Functions");
  const known = new Set(fns.map((f) => f.name));

  const perRegion = new Map();
  for (const f of fns) for (const r of f.regions) perRegion.set(r, (perRegion.get(r) || 0) + 1);
  info(`${fns.length} functions in the code: ${[...perRegion.entries()].sort().map(([r, n]) => `${r} ${n}`).join(", ")}`);

  for (const [flag, names] of [["--functions", opts.functions || []], ["--together", opts.together]]) {
    const unknown = names.filter((n) => !known.has(n));
    if (unknown.length) return fail(`${flag}: not exported by functions/index.js: ${unknown.join(", ")}`);
  }

  let selected = fns;
  if (opts.functions) {
    selected = selected.filter((f) => opts.functions.includes(f.name));
    info(`--functions: ${selected.length} named`);
  }
  if (opts.withSecret) {
    selected = selected.filter((f) => f.secrets.includes(opts.withSecret));
    if (!selected.length) return fail(`--with-secret: no function binds the secret ${opts.withSecret}`);
    info(`--with-secret ${opts.withSecret}: ${selected.length} functions bind it`);
  }
  if (opts.onlyChanged) {
    let result;
    try {
      result = changedFunctions(fns, gitChangedFiles(opts.since));
    } catch (err) {
      return fail(err.message);
    }
    const before = selected.length;
    selected = selected.filter((f) => result.names.has(f.name));
    info(result.everything
      ? `--only-changed since ${opts.since}: everything, because ${result.everything}`
      : `--only-changed since ${opts.since}: ${selected.length} of ${before} functions reach a changed file`);
  }

  const batches = planBatches(selected, opts);
  const summary = new Map();
  for (const b of batches) {
    const s = summary.get(b.region) || { functions: 0, batches: 0 };
    s.functions += b.names.length;
    s.batches += 1;
    summary.set(b.region, s);
  }
  info(`to deploy: ${selected.length} functions in ${batches.length} batch${batches.length === 1 ? "" : "es"} of up to ${opts.batchSize}`
    + (batches.length ? ` (${[...summary.entries()].map(([r, s]) => `${r}: ${s.functions} in ${s.batches}`).join("; ")})` : ""));
  batches.forEach((b, i) => lines.push(`BATCH\t${i + 1}\t${b.region}\t${b.names.join(",")}`));
  finish(0);
}

if (require.main === module) main();
else module.exports = { parseArgs, loadFunctions, planBatches, changedFunctions };
