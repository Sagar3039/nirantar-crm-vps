/**
 * Client wrappers for the agency Cloud Functions (functions/src/wave/agency.js).
 * Contracts: integration-proposals/agency.md.
 */
import { httpsCallable } from "@/lib/callable";
import { doc, getDoc } from "firebase/firestore";
import { functions, db } from "@/lib/firebase";
import { functionsBaseUrl, vpsPublicApiBase } from "@/lib/functionsBaseUrl";
import { platformOnVps } from "@/lib/backendFlagsModel";
import { backendEnv } from "@/lib/backendEnv";
import { accountOnVps, vpsRequest } from "@/lib/vpsRecords";
import { mergeAgencyUsage } from "@/lib/storageUsageModel";
import { tenancyBackendIsPostgres, getAgencyDoc, patchAgencySettings } from "@/lib/tenancyApi";
import { writeAgency } from "@/lib/tenancyWrites";

async function invoke(name, payload = {}) {
  try {
    const res = await httpsCallable(functions, name)(payload);
    return res.data;
  } catch (err) {
    const e = new Error(err?.message?.replace(/^.*?:\s*(?=[A-Z])/, "").replace(/\s*\[\d{3}\]\s*$/, "") || "Something went wrong. Try again.");
    e.code = err?.code;
    e.details = err?.details;
    throw e;
  }
}

export const revokeMySessions = () => invoke("revokeMySessions");
/** Public: { maintenanceMode, maintenanceMessage, allowSelfRegistration, legal: { terms_url, privacy_url, refund_url } }. */
export const getPlatformStatus = () => invoke("getPlatformStatus");
/** Platform admins: facts about every platform service for Platform Settings > Overview (functions/src/agency/health.js). */
export const getPlatformHealth = () => invoke("platformHealth");
/**
 * { totalBytes, fileCount, byType, subAccounts?: [{ id, name, bytes, files }] }. A sub-account on the VPS: its stored
 * files there (GET /v1/accounts/:a/storage-usage, server/src/files/usage.js); an agency while sub-accounts run on the
 * VPS: the VPS numbers for those, the callable's for the rest (src/lib/storageUsageModel.js).
 */
export async function getStorageUsage(params = {}) {
  if (params.accountId) {
    if (accountOnVps(params.accountId)) return vpsRequest("GET", `/v1/accounts/${encodeURIComponent(params.accountId)}/storage-usage`);
    return invoke("getStorageUsage", params);
  }
  if (!params.agencyId || !platformOnVps(backendEnv)) return invoke("getStorageUsage", params);
  const [firebase, vps] = await Promise.all([
    invoke("getStorageUsage", params).catch(() => null),
    vpsRequest("GET", `/v1/agencies/${encodeURIComponent(params.agencyId)}/storage-usage`),
  ]);
  return mergeAgencyUsage(firebase, vps, accountOnVps);
}
/** Suggestions board; use src/lib/suggestionsApi.js. */
export const ideasApi = (action, data = {}) => invoke("ideas", { action, ...data });
/** Customer support; use src/lib/supportApi.js. */
export const supportApi = (action, data = {}) => invoke("support", { action, ...data });
export const agencyAffiliate = (action = "get", data = {}) => invoke("agencyAffiliate", { action, ...data });

/**
 * Base URL of the public REST API, version included (".../v1"): the VPS (https://<app host>/api/v1) when sub-accounts run
 * there, else the `api` HTTP function.
 */
export const publicApiBaseUrl = () => (platformOnVps(backendEnv) && vpsPublicApiBase() ? `${vpsPublicApiBase()}/v1` : `${functionsBaseUrl()}/api/v1`);

/* Agency API keys: the VPS keys (/v1/agencies/:id/api-keys, server/src/routes/apiKeys.js) when sub-accounts run there. */
export const apiKeysOnVps = () => platformOnVps(backendEnv);
const keysPath = (agencyId, rest = "") => `/v1/agencies/${encodeURIComponent(agencyId)}/api-keys${rest}`;
export const listApiKeysVps = async (agencyId) => (await vpsRequest("GET", keysPath(agencyId))).keys || [];
/** -> the new key's secret (shown once) */
export const createApiKeyVps = async (agencyId, name) => (await vpsRequest("POST", keysPath(agencyId), { body: { name } })).key?.key || "";
export const revokeApiKeyVps = (agencyId, keyId) => vpsRequest("POST", keysPath(agencyId, `/${encodeURIComponent(keyId)}/revoke`), { body: {} });

/** Reads the agency document (client-readable by members of the agency). */
export async function loadAgencyDoc(agencyId) {
  if (!agencyId) return null;
  // Tenancy on the VPS (VITE_TENANCY_BACKEND=postgres): GET /v1/agencies/:id (same Agency read rule).
  if (tenancyBackendIsPostgres()) {
    const a = await getAgencyDoc(agencyId);
    return a ? { id: agencyId, ...a } : null;
  }
  const snap = await getDoc(doc(db, "Agency", agencyId));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

/** Merges fields into the agency document (agency owner / platform admin, per firestore.rules). */
export async function saveAgencyFields(agencyId, fields) {
  if (!agencyId) throw new Error("No agency is selected. Pick an agency first.");
  // VPS: PATCH /v1/agencies/:id/settings (owner-editable fields only, audited as agency.updated).
  if (tenancyBackendIsPostgres()) {
    await patchAgencySettings(agencyId, fields);
    return;
  }
  // Firestore (the agency's master until tenancy moves), with the VPS copy updated first once the app runs there.
  await writeAgency(agencyId, { ...fields, updated_at: new Date().toISOString() });
}

/** Cached platform status so every layout does not call the function again. */
let statusPromise = null;
export function getPlatformStatusCached() {
  if (!statusPromise) {
    statusPromise = getPlatformStatus().catch((err) => {
      statusPromise = null;
      console.warn("getPlatformStatus failed:", err?.message);
      return { maintenanceMode: false, maintenanceMessage: "", allowSelfRegistration: true };
    });
  }
  return statusPromise;
}

export function newId() {
  const bytes = new Uint8Array(6);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function formatBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let x = v / 1024;
  let i = 0;
  while (x >= 1024 && i < units.length - 1) { x /= 1024; i++; }
  return `${x.toFixed(x < 10 ? 1 : 0)} ${units[i]}`;
}
