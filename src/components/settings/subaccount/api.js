/**
 * Sub-account settings: thin wrappers around the agency wave callables (functions/src/wave/agency.js)
 * plus small Firestore helpers for fields stored on the SubAccount doc.
 * Kept local to this folder so it never collides with the agency-level src/lib/agencyApi.js.
 */
import { httpsCallable } from "firebase/functions";
import { doc, getDoc, updateDoc } from "firebase/firestore";
import { db, functions } from "@/lib/firebase";

const call = async (name, data = {}) => {
  const res = await httpsCallable(functions, name)(data);
  return res.data;
};

/** { items, nextCursor } - AuditLog docs for one sub-account, newest first. */
export const listSubAccountAuditLogs = ({ accountId, category, search, pageSize = 25, cursor = null }) =>
  call("listAuditLogs", { scope: "sub_account", accountId, category: category || undefined, search: search || undefined, pageSize, cursor });

/** Public: { maintenanceMode, maintenanceMessage, allowSelfRegistration }. */
export const getPlatformStatus = () => call("getPlatformStatus", {});

/** { totalBytes, fileCount, byType } for one sub-account. */
export const getStorageUsage = (accountId) => call("getStorageUsage", { accountId });

/** Recomputes Contact.score for every contact of the sub-account from SubAccount.scoring_rules. */
export const recomputeContactScores = (accountId) => call("recomputeContactScores", { accountId });

export async function loadSubAccount(accountId) {
  const snap = await getDoc(doc(db, "SubAccount", accountId));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

/** Writes fields on the SubAccount doc (firestore.rules let sub-account admins and the agency owner do this). */
export async function saveSubAccountFields(accountId, patch) {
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

/** Turns a Firebase callable error into a sentence the user can act on. */
export function errorText(err, fallback = "Something went wrong. Try again.") {
  if (!err) return fallback;
  if (err.code === "functions/not-found" || /not[- ]found/i.test(err.code || "")) {
    return "This feature is not deployed yet. Ask your agency admin to deploy the latest Cloud Functions.";
  }
  if (err.code === "permission-denied" || err.code === "functions/permission-denied") {
    return "You do not have permission to change this. Ask a sub-account admin.";
  }
  return err.message || fallback;
}
