/** The tenancy backend flag and the callables routed to the VPS (src/lib/tenancyApiModel.js). */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { tenancyOnPostgres, tenancyCallableRoute, TENANCY_CALLABLES, PUBLIC_CALLABLES, profileChanged } from "../src/lib/tenancyApiModel.js";

const PG = { VITE_TENANCY_BACKEND: "postgres", VITE_CRM_API_URL: "https://api.example.test" };

test("tenancy is always on the VPS (no flag); only a build without the API address has none", () => {
  assert.equal(tenancyOnPostgres({}), false);
  assert.equal(tenancyOnPostgres({ VITE_TENANCY_BACKEND: "firestore", VITE_CRM_API_URL: "https://api.example.test" }), true, "the old flag is ignored");
  assert.equal(tenancyOnPostgres(PG), true);
  assert.equal(tenancyCallableRoute("setUserStatus", {}), null);
});

test("tenancy callables go to /v1/callables/<name>; others stay on Firebase", () => {
  assert.deepEqual(tenancyCallableRoute("inviteSubAccountStaff", PG), { path: "/v1/callables/inviteSubAccountStaff", auth: true });
  assert.deepEqual(tenancyCallableRoute("getSubAccountInvite", PG), { path: "/v1/callables/getSubAccountInvite", auth: false });
  assert.equal(tenancyCallableRoute("getTwilioNumbers", PG), null);
  assert.equal(tenancyCallableRoute("billing", PG), null, "billing has its own flag");
  for (const n of ["authConfig", "sendOtp", "verifyOtp", "passwordReset", "requestPasswordReset"]) assert.equal(tenancyCallableRoute(n, PG).auth, false, n);
  for (const n of ["bootstrapFirstAdmin", "pushDevice", "saas", "linkPhoneNumber", "authEmail", "revokeMySessions"]) assert.equal(tenancyCallableRoute(n, PG).auth, true, n);
});

test("every routed callable is registered by the server", () => {
  const server = fs.readFileSync(new URL("../server/src/admin/register.js", import.meta.url), "utf8");
  for (const name of [...TENANCY_CALLABLES, ...PUBLIC_CALLABLES]) assert.ok(server.includes(`${name}`), name);
});

test("profile polling only reports real changes", () => {
  assert.equal(profileChanged({ a: 1 }, { a: 1 }), false);
  assert.equal(profileChanged({ a: 1 }, { a: 2 }), true);
});
