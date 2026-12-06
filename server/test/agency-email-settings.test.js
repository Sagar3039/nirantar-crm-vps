/**
 * Agency-level email settings (QA B4): Agency Settings > Email Services and the Agency Launchpad "verify email sender"
 * step call the email callables with subAccountId "agency_default". They answered 400 "Open a sub-account to change its
 * email settings."; now an agency owner (or a platform admin) reads and writes the `agency_default:<agencyId>` row the
 * sender resolver falls back to, and everyone else gets 403.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { createFakeTransport } from "../src/email/transport.js";

let db;
let app;

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  app = buildApp({
    pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null,
    config: { logger: false, streamSecret: "s", corsOrigins: [], emailTransport: createFakeTransport(), emailEnv: { EMAIL_MAX_RATE: "1000" } },
  });
  await app.ready();
});
after(async () => {
  await app?.close();
  await db?.stop();
});

const call = (name, uid, body = {}) => app.inject({ method: "POST", url: `/v1/callables/${name}`, headers: { ...auth(uid), "content-type": "application/json" }, payload: JSON.stringify(body) });

test("an agency owner reads and saves the agency's default sender (agency_default:<agencyId>)", async () => {
  let r = await call("getEmailStatus", "agencyOwner", { subAccountId: "agency_default" });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().mode, "platform");
  assert.equal(r.json().from_email, "");

  r = await call("saveEmailSettings", "agencyOwner", { subAccountId: "agency_default", sender_name: "Agency One Team", reply_to: "help@agency-one.example" });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().sender_name, "Agency One Team");
  const { rows } = await db.pool.query("SELECT sub_account_id, agency_id, sender_name, reply_to FROM email_sender_settings WHERE sub_account_id LIKE 'agency_default%'");
  assert.deepEqual(rows, [{ sub_account_id: "agency_default:A1", agency_id: "A1", sender_name: "Agency One Team", reply_to: "help@agency-one.example" }]);

  // the explicit key works too, and the sub-accounts of the agency now fall back to it
  r = await call("getEmailStatus", "agencyOwner", { subAccountId: "agency_default:A1" });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().sender_name, "Agency One Team");
  r = await call("getEmailStatus", "owner1", { subAccountId: "S1" });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().effective_name, "Agency One Team", "S1 has no settings of its own: the agency's name");
  assert.equal(r.json().effective_reply_to, "help@agency-one.example");
});

test("a platform admin opens the agency named; others get 403, never another agency's row", async () => {
  let r = await call("getEmailStatus", "platform", { subAccountId: "agency_default", agencyId: "A1" });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().sender_name, "Agency One Team");

  assert.equal((await call("getEmailStatus", "otherOwner", { subAccountId: "agency_default:A1" })).statusCode, 403, "another agency's owner");
  assert.equal((await call("getEmailStatus", "otherOwner", { subAccountId: "agency_default", agencyId: "A1" })).statusCode, 403, "naming another agency");
  r = await call("getEmailStatus", "otherOwner", { subAccountId: "agency_default" });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().sender_name, "", "A2's own (empty) row, not A1's");
  assert.equal((await call("getEmailStatus", "staff", { subAccountId: "agency_default" })).statusCode, 403, "a sub-account user");
  assert.equal((await call("saveEmailSettings", "subAdmin", { subAccountId: "agency_default", sender_name: "x" })).statusCode, 403, "a sub-account admin");
  assert.equal((await call("getEmailStatus", "agencyOwner", { subAccountId: "agency_default:bad key" })).statusCode, 400);

  const { rows } = await db.pool.query("SELECT sender_name FROM email_sender_settings WHERE sub_account_id = 'agency_default:A1'");
  assert.equal(rows[0].sender_name, "Agency One Team", "unchanged by the refused calls");
});
