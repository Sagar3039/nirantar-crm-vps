/**
 * Which backend serves the billing / payments callables, and the VPS route each maps to. Pure: no Firebase, no "@/"
 * imports (Node tests load it). The HTTP client is src/lib/billingApi.js (invoke()).
 *
 * Feature flag (build-time, Vite env), like contacts / workflows:
 *   VITE_BILLING_BACKEND        "firestore" (default) | "postgres"
 *   VITE_BILLING_PG_ACCOUNTS    optional comma list of sub-account ids whose Payments moved; empty = every sub-account
 *   VITE_CRM_API_URL            the VPS API
 * Platform billing (`billing`, `access`) is platform-wide: with the flag every agency's billing is read from PostgreSQL
 * (the importer loads BillingAccount & co. first). Sub-account Payments (`paymentsHub`, `createPaymentLinkForContact`)
 * move per sub-account and only after that sub-account's contacts did (payments read and create contacts).
 * The public pay page (`paymentsPublic`) tries the VPS first and falls back to Firebase for a link the VPS does not know
 * (a sub-account not moved yet).
 */
import { contactsBackendFor } from "./contactsApiModel.js";

const PLATFORM = new Set(["billing", "access"]);
const ACCOUNT = new Set(["paymentsHub", "createPaymentLinkForContact"]);
const PUBLIC = new Set(["paymentsPublic"]);
const TENANCY = new Set(["saas"]);

const flagOn = (env) => String(env.VITE_BILLING_BACKEND || "firestore").trim().toLowerCase() === "postgres" && Boolean(env.VITE_CRM_API_URL);

/** "postgres" | "firestore" | "postgres_then_firestore" for one call. */
export function billingBackendFor(name, data = {}, env = {}) {
  // SaaS reselling (plans, clients) is tenancy: always on the VPS (server/src/admin/saas.js).
  if (TENANCY.has(name)) return env.VITE_CRM_API_URL ? "postgres" : "firestore";
  // Platform billing is platform-wide, not per sub-account: with the one backend list (src/lib/backendFlagsModel.js)
  // it has its own switch, VITE_BILLING_PLATFORM_BACKEND (runtime `platformBilling`). Without it: the old rule.
  if (PLATFORM.has(name) && env.VITE_BILLING_PLATFORM_BACKEND !== undefined) {
    return String(env.VITE_BILLING_PLATFORM_BACKEND).trim().toLowerCase() === "postgres" && env.VITE_CRM_API_URL ? "postgres" : "firestore";
  }
  if (!flagOn(env)) return "firestore";
  if (PLATFORM.has(name)) return "postgres";
  if (PUBLIC.has(name)) return "postgres_then_firestore";
  if (ACCOUNT.has(name)) {
    const accountId = data?.accountId || null;
    if (contactsBackendFor(accountId, env) !== "postgres") return "firestore";
    const only = String(env.VITE_BILLING_PG_ACCOUNTS || "").split(",").map((s) => s.trim()).filter(Boolean);
    if (!only.length) return "postgres";
    return accountId && only.includes(accountId) ? "postgres" : "firestore";
  }
  return "firestore"; // createSubAccount, subAccountLifecycle, legacy payments / publicPayments: not on the VPS yet
}

/** -> { path, auth } of the VPS route for a callable (POST, body = the callable data), or null. */
export function callableRoute(name) {
  if (PLATFORM.has(name) || ACCOUNT.has(name) || TENANCY.has(name)) return { path: `/v1/callables/${name}`, auth: true };
  if (PUBLIC.has(name)) return { path: "/v1/public/payments", auth: false };
  return null;
}

/** A VPS answer that means "this public link is not on the VPS" (fall back to Firebase). */
export const isUnknownPublicLink = (err) => err?.status === 400 && /does not exist/i.test(String(err?.message || ""));
