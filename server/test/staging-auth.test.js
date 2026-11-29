/** Staging-only test sign-in (src/auth/stagingTestAuth.js): never on in production, only for listed uids. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { signStagingToken, readStagingToken, stagingTestAuthState, withStagingTestAuth } from "../src/auth/stagingTestAuth.js";

const SECRET = "s".repeat(40);
const env = (extra = {}) => ({ STAGING_TEST_AUTH_SECRET: SECRET, STAGING_TEST_AUTH_UIDS: "u1,u2", NODE_ENV: "staging", DATABASE_URL: "postgres://x@db:5432/nirantar_staging", ...extra });
const base = { async verifyToken(t) { if (t === "firebase-ok") return { uid: "fb" }; throw new Error("bad"); }, async loadAccess() { return {}; } };

test("refused in production, on the production database, with a weak secret or no uid list", () => {
  assert.equal(stagingTestAuthState(env(), "nirantar_staging").enabled, true);
  assert.equal(stagingTestAuthState(env({ NODE_ENV: "production" }), "nirantar_staging").enabled, false);
  assert.equal(stagingTestAuthState(env(), "nirantar").enabled, false);
  assert.equal(stagingTestAuthState(env({ DATABASE_URL: "postgres://x@db:5432/nirantar" }), "other").enabled, false);
  assert.equal(stagingTestAuthState(env(), "").enabled, false);
  assert.equal(stagingTestAuthState(env({ STAGING_TEST_AUTH_SECRET: "short" }), "nirantar_staging").enabled, false);
  assert.equal(stagingTestAuthState(env({ STAGING_TEST_AUTH_UIDS: "" }), "nirantar_staging").enabled, false);
  assert.equal(stagingTestAuthState({}, "nirantar_staging").enabled, false);
});

test("tokens: signature, expiry, max lifetime and the uid allowlist", () => {
  const now = Date.now();
  const t = signStagingToken(SECRET, "u1", { now });
  assert.equal(readStagingToken(SECRET, t, { uids: ["u1"], now }).uid, "u1");
  assert.equal(readStagingToken("x".repeat(40), t, { uids: ["u1"], now }), null);
  assert.equal(readStagingToken(SECRET, t, { uids: ["u2"], now }), null);
  assert.equal(readStagingToken(SECRET, t, { uids: ["u1"], now: now + 2 * 3600 * 1000 }), null);
  assert.equal(readStagingToken(SECRET, t.slice(0, -2) + "AA", { uids: ["u1"], now }), null);
});

test("the wrapped identity accepts test tokens only when enabled and keeps Firebase tokens working", async () => {
  const on = withStagingTestAuth(base, { env: env(), dbName: "nirantar_staging" });
  assert.equal((await on.verifyToken(signStagingToken(SECRET, "u2"))).uid, "u2");
  assert.equal((await on.verifyToken("firebase-ok")).uid, "fb");
  await assert.rejects(on.verifyToken(signStagingToken(SECRET, "intruder")));
  const prod = withStagingTestAuth(base, { env: env({ NODE_ENV: "production" }), dbName: "nirantar" });
  assert.equal(prod, base);
  await assert.rejects(prod.verifyToken(signStagingToken(SECRET, "u1")));
});
