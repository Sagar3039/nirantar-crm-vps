/**
 * Firebase-zero guard (docs/vps/FIREBASE_ZERO.md): Firebase is used for Authentication only. Fails when a file under
 * src/ (or the public chat widget) imports the Cloud Functions or Cloud Storage SDK, or names a cloudfunctions.net
 * address. The allowlist is ONLY for files owned by ports that have not landed yet; each entry says whose it is.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { FIREBASE_LEFTOVERS } from "../src/lib/callableRoutesModel.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** path (posix, from the repo root) -> why it may still use the Functions SDK. */
const ALLOWLIST = {
  "src/lib/firebaseLeftovers.js": "the one place left that calls Cloud Functions: the FIREBASE_LEFTOVERS callables (auth admin of agent z1; push, platform health / affiliate, media zip)",
};

const SDK_IMPORT = /(?:from\s*|import\s*\(\s*|require\s*\(\s*)["']firebase\/(functions|storage)["']/;
const FUNCTIONS_HOST = /cloudfunctions\.net/;

function files(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...files(p));
    else if (/\.(m?js|jsx|ts|tsx|html)$/.test(name)) out.push(p);
  }
  return out;
}

test("no src/ file uses Cloud Functions, Cloud Storage or a cloudfunctions.net address", () => {
  const bad = [];
  for (const f of [...files(join(ROOT, "src")), ...files(join(ROOT, "public", "widget"))]) {
    const rel = relative(ROOT, f).split(sep).join("/");
    if (ALLOWLIST[rel]) continue;
    const text = readFileSync(f, "utf8");
    const m = SDK_IMPORT.exec(text);
    if (m) bad.push(`${rel}: imports firebase/${m[1]}`);
    if (FUNCTIONS_HOST.test(text)) bad.push(`${rel}: names a cloudfunctions.net address`);
  }
  assert.deepEqual(bad, [], `Firebase is for sign-in only; serve these from the VPS API:\n${bad.join("\n")}`);
});

test("the allowlist names files that exist and still need it", () => {
  for (const rel of Object.keys(ALLOWLIST)) {
    const text = readFileSync(join(ROOT, rel), "utf8");
    assert.ok(SDK_IMPORT.test(text) || FUNCTIONS_HOST.test(text), `${rel} no longer needs its allowlist entry: remove it`);
  }
  if (!Object.keys(FIREBASE_LEFTOVERS).length) assert.fail("FIREBASE_LEFTOVERS is empty: delete src/lib/firebaseLeftovers.js and its allowlist entry");
});

test("the callables of the Firebase-zero callables port are never Firebase leftovers", () => {
  const ported = [
    "dispatchCampaign", "getCampaignStats", "sendCampaignTest", "sendTemplateTest", "sendTestEmail",
    "startMailboxOAuth", "disconnectMailbox", "listMailboxConnections", "setDefaultMailbox", "socialInvite", "publishSite", "unpublishSite",
    "getTwilioNumbers", "listTwilioStatuses", "platformEmail", "getStorageUsage", "recomputeContactScores",
    "bulkJobs", "contactsQuery", "controlBulkAction", "startBulkMessage", "sendBulkTestEmail",
    "crmListAssignees", "mergeContacts", "migrateOpportunities", "crmListContactPayments", "sendEmail", "sendTestEmail",
  ];
  for (const name of ported) assert.equal(Object.hasOwn(FIREBASE_LEFTOVERS, name), false, name);
  const owners = new Set(Object.values(FIREBASE_LEFTOVERS));
  for (const o of owners) assert.ok(["auth", "push", "platform", "media"].includes(o), `unknown owner ${o}`);
});

test("Firebase Storage and Functions are gone from the web app's Firebase setup", () => {
  const fb = readFileSync(join(ROOT, "src/lib/firebase.js"), "utf8");
  assert.equal(/storageBucket|getStorageInstance|getFunctions/.test(fb), false);
});
