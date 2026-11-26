// Run with: cd functions && node --test test/entry-modules-init.test.js
// A deployed function loads only the module entryPoints.json names (src/lib/entryPoints.js). If that module does not
// load lib/admin.js when it is loaded, the first Firebase call (often a permission check through lib/guard.js) fails
// with "The default Firebase app does not exist" - which silently broke billingNoticeOnAccount, tenantLockOnAgency and
// recoverMissedTexts in production. Every entry module must reach lib/admin.js through module-level requires.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const admin = path.join(root, "src", "lib", "admin.js");

function resolve(from, spec) {
  const base = path.resolve(path.dirname(from), spec);
  for (const c of [base, `${base}.js`, path.join(base, "index.js")]) if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  return null;
}

const cache = new Map();
/** Requires made while the module loads: lines that start at column 0 (not inside a function). */
function moduleLevelRequires(file) {
  if (cache.has(file)) return cache.get(file);
  const out = [];
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    if (/^\s/.test(line) || /^\s*(\/\/|\*)/.test(line)) continue;
    for (const m of line.matchAll(/require\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g)) {
      const r = resolve(file, m[1]);
      if (r) out.push(r);
    }
  }
  cache.set(file, out);
  return out;
}

function loadsAdmin(start) {
  const seen = new Set([start]);
  const queue = [start];
  while (queue.length) {
    const f = queue.shift();
    if (f === admin) return true;
    for (const d of moduleLevelRequires(f)) if (!seen.has(d)) { seen.add(d); queue.push(d); }
  }
  return false;
}

test("every module a function is deployed from sets up the Firebase app when it loads", () => {
  const entry = JSON.parse(fs.readFileSync(path.join(root, "src", "entryPoints.json"), "utf8"));
  delete entry._comment;
  const modules = [...new Set(Object.values(entry).map(([mod]) => mod))];
  assert.ok(modules.length > 20, "entryPoints.json lists the function modules");
  const missing = modules.filter((mod) => !loadsAdmin(path.join(root, mod)));
  assert.deepEqual(missing, [], `add require("<path>/lib/admin") at the top of: ${missing.join(", ")}`);
});
