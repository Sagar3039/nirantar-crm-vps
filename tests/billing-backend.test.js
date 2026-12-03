/** The billing / payments backend flag and the callable -> VPS route mapping (src/lib/billingApiModel.js). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { billingBackendFor, callableRoute, isUnknownPublicLink } from "../src/lib/billingApiModel.js";

const PG = { VITE_BILLING_BACKEND: "postgres", VITE_CRM_API_URL: "https://api.example.test" };

test("Firestore stays the default; no API URL means no switch", () => {
  assert.equal(billingBackendFor("billing", {}, {}), "firestore");
  assert.equal(billingBackendFor("billing", {}, { VITE_BILLING_BACKEND: "postgres" }), "firestore");
  assert.equal(billingBackendFor("access", {}, PG), "postgres");
  assert.equal(billingBackendFor("billing", { scope: "agency" }, PG), "postgres");
});

test("sub-account payments move only with that sub-account's contacts (and the optional list)", () => {
  assert.equal(billingBackendFor("paymentsHub", { accountId: "S1" }, PG), "firestore", "contacts still on Firestore");
  const both = { ...PG, VITE_CONTACTS_BACKEND: "postgres" };
  assert.equal(billingBackendFor("paymentsHub", { accountId: "S1" }, both), "postgres");
  assert.equal(billingBackendFor("createPaymentLinkForContact", { accountId: "S1" }, both), "postgres");
  const only = { ...both, VITE_BILLING_PG_ACCOUNTS: "S1" };
  assert.equal(billingBackendFor("paymentsHub", { accountId: "S2" }, only), "firestore");
  assert.equal(billingBackendFor("paymentsHub", { accountId: "S1" }, only), "postgres");
});

test("public pay page: VPS first, Firebase for links the VPS does not know; other callables stay on Firebase", () => {
  assert.equal(billingBackendFor("paymentsPublic", { token: "x" }, PG), "postgres_then_firestore");
  assert.equal(billingBackendFor("saas", {}, PG), "postgres", "SaaS reselling is tenancy: always the VPS");
  assert.equal(billingBackendFor("saas", {}, {}), "firestore", "only a build without the API address");
  assert.equal(billingBackendFor("createSubAccount", {}, PG), "firestore");
  assert.deepEqual(callableRoute("billing"), { path: "/v1/callables/billing", auth: true });
  assert.deepEqual(callableRoute("paymentsHub"), { path: "/v1/callables/paymentsHub", auth: true });
  assert.deepEqual(callableRoute("paymentsPublic"), { path: "/v1/public/payments", auth: false });
  assert.deepEqual(callableRoute("saas"), { path: "/v1/callables/saas", auth: true });
  assert.equal(isUnknownPublicLink({ status: 400, message: "This payment page does not exist." }), true);
  assert.equal(isUnknownPublicLink({ status: 400, message: "This invoice is paid." }), false);
});
