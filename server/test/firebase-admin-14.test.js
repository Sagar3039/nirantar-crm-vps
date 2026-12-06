/**
 * firebase-admin 14 on the server (security agent, 2026-12-06). 14 removed the namespaced API (admin.credential,
 * admin.auth, admin.apps) that src/auth/firebaseAdmin.js used, so code sign-in (custom tokens) and every login admin
 * call would have thrown "Cannot read properties of undefined" after the upgrade. This test drives the real library
 * offline with a throwaway service-account key: a custom token is signed by that key for that service account, and
 * the same app is reused on the next call.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, createVerify } from "node:crypto";
import { readFileSync } from "node:fs";
import { createAuthAdmin, loadFirebaseAdmin } from "../src/auth/firebaseAdmin.js";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const key = {
  type: "service_account",
  project_id: "inasuitcase-test",
  private_key_id: "test-key",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
  client_email: "vps-auth@inasuitcase-test.iam.gserviceaccount.com",
  client_id: "1",
};
const env = { FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify(key) };
const b64json = (s) => JSON.parse(Buffer.from(s, "base64url").toString("utf8"));

test("server package pins firebase-admin 14 or newer", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.ok(Number(String(pkg.dependencies["firebase-admin"]).replace(/^[^0-9]*/, "").split(".")[0]) >= 14);
});

test("the modular entry points the server uses exist", async () => {
  const { app, auth } = await loadFirebaseAdmin();
  for (const fn of ["initializeApp", "getApps", "cert"]) assert.equal(typeof app[fn], "function", `firebase-admin/app ${fn}`);
  assert.equal(typeof auth.getAuth, "function");
});

test("customToken is signed by the configured service account with the real library", async () => {
  const admin = createAuthAdmin({ env });
  assert.equal(admin.enabled, true);
  const token = await admin.customToken("uid-123", { role: "member" });
  const [h, p, sig] = token.split(".");
  const header = b64json(h);
  const payload = b64json(p);
  assert.equal(header.alg, "RS256");
  assert.equal(payload.iss, key.client_email);
  assert.equal(payload.sub, key.client_email);
  assert.equal(payload.uid, "uid-123");
  assert.deepEqual(payload.claims, { role: "member" });
  assert.match(payload.aud, /identitytoolkit\.googleapis\.com/);
  const ok = createVerify("RSA-SHA256").update(`${h}.${p}`).verify(publicKey, Buffer.from(sig, "base64url"));
  assert.ok(ok, "signature made with the service-account key");

  // A second instance reuses the named app instead of failing with "app already exists".
  const again = await createAuthAdmin({ env }).customToken("uid-456");
  assert.equal(b64json(again.split(".")[1]).uid, "uid-456");
});
