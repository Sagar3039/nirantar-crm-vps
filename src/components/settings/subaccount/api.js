/**
 * Sub-account settings: thin wrappers around the agency wave callables (functions/src/wave/agency.js)
 * plus small Firestore helpers for fields stored on the SubAccount doc.
 * Kept local to this folder so it never collides with the agency-level src/lib/agencyApi.js.
 */
import { httpsCallable } from "@/lib/callable";
import { doc, getDoc, updateDoc } from "firebase/firestore";
import { db, functions } from "@/lib/firebase";
import { tenancyBackendIsPostgres, getSubAccountDoc, patchSubAccountSettings } from "@/lib/tenancyApi";
import { accountOnVps, vpsRequest } from "@/lib/vpsRecords";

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

/** Recomputes Contact.score for every contact of the sub-account from SubAccount.scoring_rules. */
// A sub-account on the VPS: the Cloud Function would write the scores into Firestore contacts, so it is not called
// (docs/vps/FIRESTORE_LEFTOVERS.md: contact scoring is still open on the VPS).
export const recomputeContactScores = (accountId) => {
  if (accountOnVps(accountId)) return Promise.reject(Object.assign(new Error("Recalculating scores isn't available on the new servers yet. New scores apply as contacts change."), { code: "unimplemented" }));
  return call("recomputeContactScores", { accountId });
};

export async function loadSubAccount(accountId) {
  if (tenancyBackendIsPostgres()) return getSubAccountDoc(accountId);
  const snap = await getDoc(doc(db, "SubAccount", accountId));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

/** Writes fields on the SubAccount doc (firestore.rules let sub-account admins and the agency owner do this). */
export async function saveSubAccountFields(accountId, patch) {
  if (tenancyBackendIsPostgres()) { await patchSubAccountSettings(accountId, { ...patch, updated_at: new Date().toISOString() }); return; }
  await updateDoc(doc(db, "SubAccount", accountId), { ...patch, updated_at: new Date().toISOString() });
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
