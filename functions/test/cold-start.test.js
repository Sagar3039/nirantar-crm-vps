/**
 * Cold starts (live audit: form 4.2 s, submitForm 6.1 s, getPublicBookingCalendar 5.1 s, createPublicBooking 12.5 s,
 * documentSigningLink 5 s, doc 5.6 s). index.js now loads only the module of the function an instance serves
 * (FUNCTION_TARGET -> src/entryPoints.json -> src/lib/entryPoints.js) instead of all ~680 modules.
 *
 *  - entryPoints.json is current, and every entry is the very function object the full index exports
 *  - a timing harness: each public endpoint's start-up in a fresh process, against the full index (module counts are
 *    asserted; times are printed - they depend on the machine)
 * Run: cd functions && node --test test/cold-start.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.join(__dirname, "..");

test("every entry point loads the same function object the full index exports", (t) => {
  delete process.env.FUNCTION_TARGET;
  const all = require("../index.js");
  const { loadTarget, entryMap } = require("../src/lib/entryPoints");
  const names = Object.keys(entryMap()).filter((n) => !n.startsWith("_"));
  assert.ok(names.length > 150, "the map covers the codebase");
  for (const name of names) {
    const one = loadTarget(name, { log: { warn: () => {}, error: () => {} } });
    assert.ok(one, `${name} has no entry point`);
    assert.strictEqual(one[name], all[name], `${name}: entry point gives a different function`);
  }
  // A new function missing from the map still works (its instances load the full index): reported, not failed.
  const exported = Object.entries(all).filter(([, v]) => v && v.__endpoint).map(([k]) => k);
  const missing = exported.filter((k) => !names.includes(k));
  if (missing.length) t.diagnostic(`not in entryPoints.json yet (run node scripts/entryPoints.js): ${missing.join(", ")}`);
  assert.equal(loadTarget("noSuchFunction"), null);
  assert.equal(loadTarget(""), null);
});

/** Loads index.js in a fresh Node process as Cloud Functions would for `target`: { ms, modules, exports }. */
function coldLoad(target) {
  const script = "const t=process.hrtime.bigint();const m=require('./index.js');const ms=Number(process.hrtime.bigint()-t)/1e6;"
    + "process.stdout.write(JSON.stringify({ms,modules:Object.keys(require.cache).length,exports:Object.keys(m)}))";
  const env = { ...process.env };
  if (target) env.FUNCTION_TARGET = target;
  else delete env.FUNCTION_TARGET;
  const r = spawnSync(process.execPath, ["-e", script], { cwd: root, encoding: "utf8", env });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test("timing harness: the public endpoints start without loading the rest of the codebase", (t) => {
  const full = coldLoad(null);
  t.diagnostic(`full index: ${full.ms.toFixed(0)} ms, ${full.modules} modules, ${full.exports.length} functions`);
  for (const target of ["sitesPublic", "submitForm", "getPublicBookingCalendar", "createPublicBooking", "documentSigningLink", "documentsPublic", "reportSummary"]) {
    const one = coldLoad(target);
    t.diagnostic(`${target}: ${one.ms.toFixed(0)} ms, ${one.modules} modules`);
    assert.deepEqual(one.exports, [target]);
    assert.ok(one.modules < full.modules * 0.65, `${target} loads ${one.modules} of ${full.modules} modules`);
  }
  // The public form / site endpoints no longer load the Firestore-trigger SDK (sites/triggers.js holds the trigger).
  const script = "require('./index.js');process.stdout.write(String(Object.keys(require.cache).some((f)=>/firebase-functions[\\\\/]lib[\\\\/]v2[\\\\/]providers[\\\\/]firestore/.test(f))))";
  for (const target of ["sitesPublic", "submitForm", "getPublicBookingCalendar"]) {
    const r = spawnSync(process.execPath, ["-e", script], { cwd: root, encoding: "utf8", env: { ...process.env, FUNCTION_TARGET: target } });
    assert.equal(r.stdout, "false", `${target} loads the Firestore trigger SDK`);
  }
});
