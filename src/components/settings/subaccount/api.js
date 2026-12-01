/**
 * Sub-account settings: thin wrappers around the agency wave callables (functions/src/wave/agency.js)
 * plus small Firestore helpers for fields stored on the SubAccount doc.
 * Kept local to this folder so it never collides with the agency-level src/lib/agencyApi.js.
 */
import { httpsCallable } from "@/lib/callable";
import { functions } from "@/lib/firebase";
import { accountOnVps, vpsRequest } from "@/lib/vpsRecords";
import { readSubAccount, writeSubAccount } from "@/lib/tenancyWrites";

const call = async (name, data = {}) => {
  const res = await httpsCallable(functions, name)(data);
  return res.data;
};

/** Public: { maintenanceMode, maintenanceMessage, allowSelfRegistration }. */
export const getPlatformStatus = () => call("getPlatformStatus", {});

/** { totalBytes, fileCount, byType } for one sub-account (on the VPS: its stored files there, server/src/files/usage.js). */
export const getStorageUsage = (accountId) => (accountOnVps(accountId)
  ? vpsRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/storage-usage`)
  : call("getStorageUsage", { accountId }));

/**
 * Recomputes Contact.score for every contact of the sub-account from SubAccount.scoring_rules. Firebase: done in the
 * call -> { scanned, updated }. A sub-account on the VPS: a background job (server/src/scoring/index.js, safe for the
 * largest accounts) -> { queued: true, total, job }; its progress shows under Bulk Actions.
 */
export const recomputeContactScores = (accountId) => {
  if (accountOnVps(accountId)) return vpsRequest("POST", `/v1/accounts/${encodeURIComponent(accountId)}/contacts/scores/recompute`, { body: {} });
  return call("recomputeContactScores", { accountId });
};

/** SubAccount/{id}: the VPS copy for a VPS sub-account (src/lib/tenancyWrites.js), else Firestore. */
export const loadSubAccount = (accountId) => readSubAccount(accountId);

/**
 * Writes fields on the SubAccount doc (firestore.rules let sub-account admins and the agency owner do this). A VPS
 * sub-account: the VPS first (it is the master), then the Firestore copy (src/lib/tenancyWrites.js).
 */
export async function saveSubAccountFields(accountId, patch) {
  await writeSubAccount(accountId, { ...patch, updated_at: new Date().toISOString() });
}

/** Human readable byte size. */
export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(v >= 10 ? 0 : 1)} ${units[i]}`;
}

/** True for a Firestore or callable "permission-denied" error. */
export const isPermissionDenied = (err) => err?.code === "permission-denied" || err?.code === "functions/permission-denied";

/**
 * Turns a Firebase callable error into a sentence the user can act on. Callers use it for loads and saves alike,
 * so the permission wording stays neutral (not "change this").
 */
export function errorText(err, fallback = "Something went wrong. Try again.") {
  if (!err) return fallback;
  if (err.code === "functions/not-found" || /not[- ]found/i.test(err.code || "")) {
    return "This feature is not deployed yet. Ask your agency admin to deploy the latest Cloud Functions.";
  }
  if (isPermissionDenied(err)) {
    return "You don't have permission to do this. Ask an admin of this account.";
  }
  return err.message || fallback;
}
