/**
 * Which backend serves tenancy (profiles, team, sub-account / agency / platform settings), the audit log, the bell and
 * the reports, and the VPS route of each callable. Pure: no Firebase, no "@/" imports (Node tests load it).
 *
 * Tenancy is served by the VPS only (branch firebase-zero-tenancy): the old VITE_TENANCY_BACKEND flag is gone, the
 * only requirement is VITE_CRM_API_URL (the VPS API). Login stays on Firebase Authentication (DECISIONS.md #9); the
 * VPS manages the logins with firebase-admin (server/src/auth/firebaseAdmin.js).
 */

/** Callables the VPS answers at POST /v1/callables/<name> with the same data and result (server/src/admin/register.js). */
export const TENANCY_CALLABLES = new Set([
  "ensureUserProfile", "listUsers", "setUserStatus", "addTeamMember", "listSubAccountStaff", "inviteSubAccountStaff", "resendStaffInvite",
  "updateSubAccountStaff", "assignSubAccountStaff", "removeSubAccountStaff", "assignSubAccountOwner", "createSubAccountInvite", "acceptSubAccountInvite",
  "listSubAccountInvites", "revokeSubAccountInvite", "createSubAccount", "subAccountLifecycle", "subAccountContact", "listAgencies", "createAgency",
  "updateAgency", "deleteAgency", "auditLogs", "reportSummary",
  // server/src/admin/extras.js + customSchema.js
  "requestAccess", "resolveAccessRequest", "exportAccountData", "accountDeletion", "snapshots", "customSchema",
  // were Cloud Functions (server/src/admin/signIn.js, push.js, saas.js, team.js)
  "bootstrapFirstAdmin", "linkPhoneNumber", "authEmail", "revokeMySessions", "pushDevice", "saas",
]);
/**
 * Tenancy callables that work on ONE sub-account's data (data.accountId). For a sub-account served by the VPS
 * (backend_config pg_accounts) they go to the VPS whatever VITE_TENANCY_BACKEND says, so its custom fields, folders
 * and custom values live where its workflows and merge tags read them (docs/vps/FIRESTORE_LEFTOVERS.md).
 */
export const ACCOUNT_TENANCY_CALLABLES = new Set(["customSchema"]);
/**
 * Callables about ONE sub-account whose master is the VPS once that sub-account is there: pause / resume / delete /
 * undo (subAccountLifecycle, data.accountId) and snapshot deploys into it (snapshots deploy: targetSubAccountId,
 * deploy_many: every targetSubAccountIds entry). -> the sub-account ids the call is about, or null (not such a call).
 * `mirror`: the Firebase callable is also called afterwards, best effort, so the Firestore copy that the
 * Firebase-side lists still read shows the same lifecycle (firestore.rules keep those fields server-only).
 */
export function accountCallableTargets(name, data = {}) {
  if (name === "subAccountLifecycle") return data?.accountId ? { ids: [String(data.accountId)], mirror: true } : null;
  if (name === "snapshots" && data?.action === "deploy") return data?.targetSubAccountId ? { ids: [String(data.targetSubAccountId)], mirror: false } : null;
  if (name === "snapshots" && data?.action === "deploy_many") {
    const ids = Array.isArray(data?.targetSubAccountIds) ? data.targetSubAccountIds.map(String).filter(Boolean) : [];
    return ids.length ? { ids, mirror: false } : null;
  }
  return null;
}
/**
 * Platform-wide callables the VPS serves for everyone once the app runs against the VPS (at least one sub-account on
 * PostgreSQL): customer support and the suggestions board (server/src/support). Their data was moved by the importer
 * step `support`, so they no longer go to Firebase at all then.
 */
export const PLATFORM_VPS_CALLABLES = new Set(["support", "ideas"]);
export function platformCallableOnVps(name, env = {}) {
  return PLATFORM_VPS_CALLABLES.has(name) && Boolean(env.VITE_CRM_API_URL) && String(env.VITE_CONTACTS_BACKEND || "").trim().toLowerCase() === "postgres";
}
/** Answered without a sign-in. */
export const PUBLIC_CALLABLES = new Set(["getSubAccountInvite", "getPlatformStatus", "authConfig", "sendOtp", "verifyOtp", "passwordReset", "requestPasswordReset"]);

/** Tenancy always runs on the VPS; false only in a build without the API address (tests, a broken build). */
export function tenancyOnPostgres(env = {}) {
  return Boolean(env.VITE_CRM_API_URL);
}

/** -> { path, auth } for a callable that moves with the flag, or null (stays on Firebase). */
export function tenancyCallableRoute(name, env = {}) {
  if (!tenancyOnPostgres(env)) return null;
  if (TENANCY_CALLABLES.has(name)) return { path: `/v1/callables/${name}`, auth: true };
  if (PUBLIC_CALLABLES.has(name)) return { path: `/v1/callables/${name}`, auth: false };
  return null;
}

/** How often the profile is re-read while the tab is open (instead of a Firestore listener): the 30 s of DECISIONS.md #5. */
export const PROFILE_POLL_MS = 30000;

/** Has the stored profile changed in a way the app cares about? (avoids re-rendering on every poll) */
export function profileChanged(prev, next) {
  return JSON.stringify(prev || null) !== JSON.stringify(next || null);
}
