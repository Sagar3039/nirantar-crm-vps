/** src/lib/callableRoutesModel.js: every callable is answered by the VPS API (Firebase-zero). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { vpsCallableRoute, isFirebaseLeftover, PUBLIC_VPS_CALLABLES } from "../src/lib/callableRoutesModel.js";

test("callables with a REST counterpart map to it", () => {
  assert.deepEqual(vpsCallableRoute("publishSite", { accountId: "S1", siteId: "x" }), { method: "POST", path: "/v1/accounts/S1/sites/x/publish", body: {}, auth: true });
  assert.deepEqual(vpsCallableRoute("unpublishSite", { accountId: "S1", siteId: "x" }).path, "/v1/accounts/S1/sites/x/unpublish");
  assert.deepEqual(vpsCallableRoute("sendTestEmail", { subAccountId: "S1", to: "a@b.c" }), { method: "POST", path: "/v1/accounts/S1/email/test", body: { to: "a@b.c" }, auth: true });
  assert.deepEqual(vpsCallableRoute("getTwilioNumbers", { accountId: "S1" }), { method: "GET", path: "/v1/accounts/S1/phone/numbers", auth: true });
  assert.equal(vpsCallableRoute("getStorageUsage", { agencyId: "A1" }).path, "/v1/agencies/A1/storage-usage");
  assert.equal(vpsCallableRoute("recomputeContactScores", { accountId: "S1" }).path, "/v1/accounts/S1/contacts/scores/recompute");
  assert.deepEqual(vpsCallableRoute("socialInvite", { op: "get", token: "t" }), { method: "POST", path: "/v1/public/social/invite", body: { op: "get", token: "t" }, auth: false });
});

test("agency-level phone keys and everything else: POST /v1/callables/<name> with the same payload", () => {
  assert.deepEqual(vpsCallableRoute("saveTwilioCredentials", { accountId: "agency_default", account_sid: "AC1" }), { method: "POST", path: "/v1/callables/saveTwilioCredentials", body: { accountId: "agency_default", account_sid: "AC1" }, auth: true });
  assert.equal(vpsCallableRoute("listTwilioStatuses", { agencyId: "A1" }).path, "/v1/callables/listTwilioStatuses");
  assert.equal(vpsCallableRoute("startMailboxOAuth", { provider: "google" }).path, "/v1/callables/startMailboxOAuth");
  assert.equal(vpsCallableRoute("platformEmail", { action: "get" }).path, "/v1/callables/platformEmail");
  assert.equal(vpsCallableRoute("getPlatformStatus").auth, false);
  assert.ok(PUBLIC_VPS_CALLABLES.has("getSubAccountInvite"));
});

test("only the named leftovers still reach Firebase", () => {
  assert.equal(isFirebaseLeftover("bulkJobs"), false);
  assert.equal(isFirebaseLeftover("platformHealth"), true);
  for (const n of ["sendOtp", "verifyOtp", "authConfig", "passwordReset", "requestPasswordReset", "authEmail", "linkPhoneNumber", "revokeMySessions", "bootstrapFirstAdmin", "pushDevice"]) assert.equal(isFirebaseLeftover(n), false, `${n} is on the VPS`);
  assert.equal(isFirebaseLeftover("listMailboxConnections"), false);
  assert.equal(isFirebaseLeftover("dispatchCampaign"), false);
  assert.equal(isFirebaseLeftover("toString"), false);
});
