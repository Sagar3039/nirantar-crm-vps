/**
 * Stable keys on API errors (server/src/lib/errorKeys.js): the error handler adds `key` / `params` for the messages
 * people see most; the English `message` and `code` are unchanged; other messages get no key.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { errorKey, ERROR_KEYS } from "../src/lib/errorKeys.js";

test("errorKey: exact messages, patterns with values, unknown messages", () => {
  assert.deepEqual(errorKey("Contact not found."), { key: "contact_not_found" });
  assert.deepEqual(errorKey("That workflow no longer exists."), { key: "workflow_not_found" });
  assert.deepEqual(errorKey("You do not have permission to edit contacts."), { key: "no_permission" });
  assert.deepEqual(errorKey("You are using the AI very quickly. Wait 12 seconds and try again."), { key: "ai_too_fast", params: { seconds: "12" } });
  assert.equal(errorKey("Contact not found"), null); // exact text only
  assert.equal(errorKey("where must be a JSON object."), null);
  assert.equal(errorKey(undefined), null);
  assert.ok(ERROR_KEYS.length >= 20);
});

let db;
let app;
before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: "s", corsOrigins: [] } });
  await app.ready();
});
after(async () => { await app?.close(); await db?.stop(); });

test("API: 401 / 404 / 403 carry the key next to the unchanged code and message", async () => {
  const anon = await app.inject({ method: "GET", url: "/v1/accounts/S1/contacts/nope" });
  assert.equal(anon.statusCode, 401);
  assert.deepEqual(anon.json().error, { code: "unauthenticated", message: "You must be signed in.", key: "signed_out" });

  const missing = await app.inject({ method: "GET", url: "/v1/accounts/S1/contacts/nope", headers: auth("staff") });
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().error.message, "Contact not found.");
  assert.equal(missing.json().error.key, "contact_not_found");

  const stranger = await app.inject({ method: "GET", url: "/v1/accounts/S1/contacts/nope", headers: auth("outsider") });
  assert.equal(stranger.statusCode, 403);
  assert.equal(stranger.json().error.code, "permission-denied");
  assert.equal(stranger.json().error.key, "no_sub_account_access");
});
