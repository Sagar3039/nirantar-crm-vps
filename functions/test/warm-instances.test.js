// Warm instances (index.js WARM_FUNCTIONS) and the deploy-time env switch (src/lib/deployEnv.js).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { deployEnv } = require("../src/lib/deployEnv");

const FUNCTIONS_DIR = path.join(__dirname, "..");
const WARM = ["recordingNotice", "voiceInbound", "voiceOutbound", "voicemailGreeting"];

/** Loads index.js the way the Firebase CLI does at deploy time and returns { name: minInstances } for every function. */
function minInstancesByFunction(extraEnv) {
  const script = `
    const m = require("./index.js");
    const out = {};
    for (const [k, v] of Object.entries(m)) if (v && v.__endpoint) out[k] = JSON.parse(JSON.stringify(v.__endpoint)).minInstances;
    process.stdout.write(JSON.stringify(out));
    process.exit(0);`;
  const env = { ...process.env, GCLOUD_PROJECT: "demo-warm-test" };
  delete env.WARM_INSTANCES;
  Object.assign(env, extraEnv);
  return JSON.parse(execFileSync(process.execPath, ["-e", script], { cwd: FUNCTIONS_DIR, env, encoding: "utf8" }));
}

// A deployer's own functions/.env may switch warming off for their project; the default is what is checked here.
const localSetting = deployEnv("WARM_INSTANCES", { env: {} });

test("only the live-call TwiML endpoints keep a warm instance", { skip: localSetting !== undefined && "functions/.env sets WARM_INSTANCES" }, () => {
  const byName = minInstancesByFunction({});
  const warm = Object.keys(byName).filter((n) => byName[n]).sort();
  assert.deepStrictEqual(warm, WARM);
  for (const n of WARM) assert.strictEqual(byName[n], 1);
  // Status callbacks and recording webhooks are not latency-sensitive: no idle instance to pay for.
  for (const n of ["outboundCallStatus", "voicemailRecorded", "recordingStatus", "smsInbound"]) assert.ok(!byName[n], n);
});

test("WARM_INSTANCES=0 switches every warm instance off", () => {
  const byName = minInstancesByFunction({ WARM_INSTANCES: "0" });
  assert.deepStrictEqual(Object.keys(byName).filter((n) => byName[n]), []);
});

test("deployEnv reads the dotenv files the CLI does not pass at deploy time", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deploy-env-"));
  try {
    fs.writeFileSync(path.join(dir, ".env"), "OTHER=1\nWARM_INSTANCES=1\n");
    fs.writeFileSync(path.join(dir, ".env.demo-staging"), "# staging\r\nWARM_INSTANCES = \"0\"\r\n");
    assert.strictEqual(deployEnv("WARM_INSTANCES", { dir, env: { GCLOUD_PROJECT: "demo-staging" } }), "0", ".env.<project> wins");
    assert.strictEqual(deployEnv("WARM_INSTANCES", { dir, env: { GCLOUD_PROJECT: "demo-prod" } }), "1", "falls back to .env");
    assert.strictEqual(deployEnv("WARM_INSTANCES", { dir, env: { GCLOUD_PROJECT: "demo-staging", WARM_INSTANCES: "2" } }), "2", "process env wins");
    assert.strictEqual(deployEnv("MISSING", { dir, env: {} }), undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
