/**
 * Firebase-zero: where every Cloud Functions callable the web app still names is answered on the VPS. Pure (no
 * Firebase, no "@/" imports; Node tests load it: tests/callable-routes.test.js). src/lib/callable.js uses it.
 *
 *   vpsCallableRoute(name, data) -> { method, path, body?, query?, auth } of the VPS API. Callables with a REST
 *     counterpart map to it (conversations / phone, sites, campaigns, media, storage usage, social invite, payments, ...);
 *     everything else is POST /v1/callables/<name> with the callable's own payload (tenancy, apps, mailboxes, agency
 *     phone settings, platformEmail, support, ideas, ...). No per-sub-account backend switch: every sub-account is on
 *     the VPS (backend-config pgAccounts = "*"), so a Firebase branch is never taken.
 *   FIREBASE_LEFTOVERS: callables the VPS does not answer yet, by the work that owns them. Only these still reach a
 *     Cloud Function (src/lib/firebaseLeftovers.js); each owner deletes its names once its VPS port is in.
 */
import { callableRoute as conversationsRoute } from "./conversationsApiModel.js";
import { membershipCallRequest } from "./sitesApiModel.js";

export const FIREBASE_LEFTOVERS = Object.freeze({
  // auth admin (agent z1): need Firebase Authentication admin (custom tokens, user updates) on the VPS
  authConfig: "auth", authEmail: "auth", passwordReset: "auth", requestPasswordReset: "auth", bootstrapFirstAdmin: "auth",
  sendOtp: "auth", verifyOtp: "auth", linkPhoneNumber: "auth", revokeMySessions: "auth",
  // bulk messaging agent
  bulkJobs: "bulk", contactsQuery: "bulk", controlBulkAction: "bulk", startBulkMessage: "bulk", sendBulkTestEmail: "bulk",
  // CRM basics agent
  crmListAssignees: "crm", mergeContacts: "crm", migrateOpportunities: "crm", crmListContactPayments: "crm",
  // not ported (docs/vps/FIREBASE_ZERO.md): browser push is Firebase Cloud Messaging; platform health / affiliate / media zip
  pushDevice: "push", platformHealth: "platform", agencyAffiliate: "platform", mediaZip: "media",
});

/** Answered without a sign-in (the token is sent when there is one). */
export const PUBLIC_VPS_CALLABLES = new Set(["getSubAccountInvite", "getPlatformStatus", "socialInvite", "paymentsPublic"]);

const enc = encodeURIComponent;
const acc = (a) => `/v1/accounts/${enc(a)}`;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const realAccount = (a) => typeof a === "string" && ID.test(a) && !a.startsWith("agency_default") && a !== "validate";
const omit = (o, keys) => Object.fromEntries(Object.entries(o || {}).filter(([k, v]) => !keys.includes(k) && v !== undefined));

export function vpsCallableRoute(name, data = {}) {
  const d = data && typeof data === "object" ? data : {};
  const a = d.accountId;
  // conversations + phone system of a real sub-account (agency-level phone keys: /v1/callables/<name>, src/phone/agencyRoutes.js)
  if (realAccount(a)) {
    const r = conversationsRoute(name, d);
    if (r) return { ...r, auth: true };
  }
  const m = membershipCallRequest(name, d);
  if (m && realAccount(a)) return { ...m, auth: true };
  switch (name) {
    case "publishSite": case "unpublishSite":
      if (realAccount(a) && d.siteId) return { method: "POST", path: `${acc(a)}/sites/${enc(d.siteId)}/${name === "publishSite" ? "publish" : "unpublish"}`, body: {}, auth: true };
      break;
    case "sendTestEmail":
      if (realAccount(d.subAccountId)) return { method: "POST", path: `${acc(d.subAccountId)}/email/test`, body: d.to ? { to: d.to } : {}, auth: true };
      break;
    case "sendEmail":
      if (realAccount(d.subAccountId)) return { method: "POST", path: `${acc(d.subAccountId)}/messages/email`, body: omit(d, ["subAccountId", "transport"]), auth: true };
      break;
    case "getStorageUsage":
      if (realAccount(a)) return { method: "GET", path: `${acc(a)}/storage-usage`, auth: true };
      if (realAccount(d.agencyId)) return { method: "GET", path: `/v1/agencies/${enc(d.agencyId)}/storage-usage`, auth: true };
      break;
    case "recomputeContactScores":
      if (realAccount(a)) return { method: "POST", path: `${acc(a)}/contacts/scores/recompute`, body: {}, auth: true };
      break;
    case "socialInvite":
      return { method: "POST", path: "/v1/public/social/invite", body: d, auth: false };
    case "paymentsPublic":
      return { method: "POST", path: "/v1/public/payments", body: d, auth: false };
    default:
      break;
  }
  return { method: "POST", path: `/v1/callables/${enc(name)}`, body: d, auth: !PUBLIC_VPS_CALLABLES.has(name) };
}

export const isFirebaseLeftover = (name) => Object.hasOwn(FIREBASE_LEFTOVERS, name);
