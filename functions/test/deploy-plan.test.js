// scripts/lib/deploy-plan.cjs: the function list, batches and --only-changed selection behind scripts/deploy.sh.
const test = require("node:test");
const assert = require("node:assert");
const plan = require("../../scripts/lib/deploy-plan.cjs");

const fns = plan.loadFunctions("demo-deploy-plan");
const names = (set) => [...set].sort();

test("the function list comes from index.js, each function in its region", () => {
  const byName = new Map(fns.map((f) => [f.name, f]));
  assert.ok(fns.length > 150, `only ${fns.length} functions found`);
  assert.deepStrictEqual(byName.get("voiceInbound").regions, ["us-central1"], "webhooks stay in us-central1");
  const regions = require("../src/functionRegions.json");
  for (const region of ["us-east1", "us-west1"]) {
    for (const name of regions[region]) assert.ok(byName.get(name).regions.includes(region), `${name} should deploy to ${region}`);
  }
  assert.ok(!byName.has("ringTargets"), "helpers exported next to functions are not functions");
  assert.ok(byName.get("sendEmail").secrets.includes("MAILBOX_TOKEN_ENCRYPTION_KEY"), "secret bindings drive --with-secret");
  assert.deepStrictEqual(byName.get("voiceInbound").secrets, []);
});

test("batches: one region each, at most the batch size, every function exactly once", () => {
  const batches = plan.planBatches(fns, { batchSize: 10, together: [] });
  const regionOf = new Map(fns.map((f) => [f.name, f.regions.join("+")]));
  const seen = [];
  for (const b of batches) {
    assert.ok(b.names.length >= 1 && b.names.length <= 10);
    for (const n of b.names) assert.strictEqual(regionOf.get(n), b.region);
    seen.push(...b.names);
  }
  assert.deepStrictEqual(seen.slice().sort(), fns.map((f) => f.name).sort());
  assert.strictEqual(batches[0].region, "us-central1");
  assert.notStrictEqual(batches[1].region, batches[0].region, "regions take turns");
});

test("--together goes out first as one batch, whatever the regions", () => {
  const together = ["voiceInbound", "invoke", "lifecycleTick"];
  const batches = plan.planBatches(fns, { batchSize: 10, together });
  assert.deepStrictEqual(batches[0].names.slice().sort(), together.slice().sort());
  assert.strictEqual(batches[0].region.split("+").length, 3);
  assert.ok(batches.slice(1).every((b) => !b.names.some((n) => together.includes(n))));
});

test("--only-changed: a module change selects the functions that can reach it", () => {
  const voice = plan.changedFunctions(fns, ["functions/src/voiceWebhooks.js"]);
  assert.strictEqual(voice.everything, null);
  assert.deepStrictEqual(names(voice.names), ["outboundCallStatus", "voiceInbound", "voiceOutbound", "voicemailGreeting", "voicemailRecorded"]);

  // required inside handlers (lazy), not only at the top of a file
  const hooks = plan.changedFunctions(fns, ["functions/src/billing/hooks.js"]);
  assert.ok(hooks.names.has("voicemailRecorded") && hooks.names.has("recordingStatus"));

  const guard = plan.changedFunctions(fns, ["functions/src/lib/guard.js"]);
  assert.ok(guard.names.size > fns.length / 2, "a shared library reaches most functions");
});

test("--only-changed: tests, scripts and docs select nothing; anything every function loads selects everything", () => {
  const none = plan.changedFunctions(fns, ["functions/test/a.test.js", "functions/scripts/x.js", "functions/NOTES.md"]);
  assert.strictEqual(none.names.size, 0);
  for (const file of ["functions/index.js", "functions/src/functionRegions.json", "functions/src/lib/deployEnv.js", "functions/package-lock.json", "functions/package.json", "functions/.npmrc", "firebase.json"]) {
    const all = plan.changedFunctions(fns, [file]);
    assert.ok(all.everything, `${file} should deploy everything`);
    assert.strictEqual(all.names.size, fns.length);
  }
});

test("arguments", () => {
  assert.throws(() => plan.parseArgs([]), /--project-id is required/);
  assert.throws(() => plan.parseArgs(["--project-id", "p", "--only-changed"]), /--since/);
  assert.throws(() => plan.parseArgs(["--project-id", "p", "--batch-size", "0"]), /batch-size/);
  const o = plan.parseArgs(["--project-id", "p", "--functions", "a, b,a", "--together", "c"]);
  assert.deepStrictEqual(o.functions, ["a", "b"]);
  assert.deepStrictEqual(o.together, ["c"]);
});
