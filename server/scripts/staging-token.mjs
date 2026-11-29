#!/usr/bin/env node
// Prints a staging test token (server/src/auth/stagingTestAuth.js) for <uid>, valid [hours] (default 2, max 24).
// The secret comes from the environment only (never a file in git):
//   STAGING_TEST_AUTH_SECRET=... node server/scripts/staging-token.mjs <uid> [hours]
import { signStagingToken } from "../src/auth/stagingTestAuth.js";

const [uid, hours = "2"] = process.argv.slice(2);
const secret = process.env.STAGING_TEST_AUTH_SECRET || "";
if (!uid || secret.length < 32) {
  console.error("usage: STAGING_TEST_AUTH_SECRET=<32+ chars> node server/scripts/staging-token.mjs <uid> [hours]");
  process.exit(2);
}
process.stdout.write(signStagingToken(secret, uid, { ttlS: Math.round(Number(hours) * 3600) }) + "\n");
