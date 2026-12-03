/**
 * Every new sub-account is created on the VPS and is live there from its first second (rules and step order in
 * src/lib/subAccountCreateModel.js; server: server/src/admin/accounts.js createSubAccount).
 *
 *   createSubAccount({ agencyId, account, isPlatformAdmin })  -> { id, ...doc, onVps, mirrored, warnings: [] }
 *       1. VPS check (validation, rate limit, plan limit; nothing written). "firestore_default" -> the old callable.
 *       2. agency owner: the Firebase createSubAccount callable makes the Firestore copy (only server code may create
 *          SubAccount documents for them; its owner trigger still creates the owner's login and e-mails it).
 *       3. VPS create (with that copy's id): row, pipelines, owner access, audit, pg_accounts - one transaction.
 *       4. platform admin: the Firestore copy is written here with the VPS id.
 *       5. the backend switch is read again, so this page treats the new id as a VPS sub-account at once.
 *     A missing Firestore copy never fails the create (a warning; lists add VPS-born sub-accounts themselves).
 *   adoptLateSubAccounts(fsAccounts)  safety net: Firestore sub-accounts created on Firebase after the switch and not
 *                                     on the VPS are moved there when empty (POST /v1/callables/adoptSubAccount).
 *   withVpsBornSubAccounts(list, { agencyId })  a Firestore SubAccount list + VPS-born ones it lacks (GET /v1/me).
 */
import { doc, setDoc } from "firebase/firestore";
import { httpsCallable } from "@/lib/callable";
import { db, functions } from "@/lib/firebase";
import { backendEnv, refreshBackendConfig, currentBackendConfig } from "@/lib/backendEnv";
import { newAccountsOnVps } from "@/lib/backendFlagsModel";
import { vpsRequest, accountOnVps } from "@/lib/vpsRecords";
import { createSteps, isFirestoreDefault, mirrorDocOf, adoptCandidates, mergeBorn } from "@/lib/subAccountCreateModel";

const cleanError = (err) => {
  const e = new Error(err?.message?.replace(/^.*?:\s*(?=[A-Z])/, "").replace(/\s*\[\d{3}\]\s*$/, "") || "Something went wrong. Please try again.");
  e.code = err?.code;
  return e;
};

async function firebaseCreate(agencyId, account) {
  try {
    const res = await httpsCallable(functions, "createSubAccount")({ agencyId, account });
    return res.data;
  } catch (err) {
    throw cleanError(err);
  }
}

const vpsCall = (name, body) => vpsRequest("POST", `/v1/callables/${name}`, { body });

export async function createSubAccount({ agencyId, account, isPlatformAdmin = false }) {
  const warnings = [];
  let steps = createSteps({ vps: newAccountsOnVps(backendEnv), isPlatformAdmin });
  if (steps[0] === "check") {
    try {
      await vpsCall("createSubAccount", { agencyId, account, check: true });
    } catch (err) {
      if (!isFirestoreDefault(err)) throw cleanError(err);
      steps = ["firebase"];
    }
  }
  if (steps[0] === "firebase") return { ...(await firebaseCreate(agencyId, account)), onVps: false, mirrored: true, warnings };

  let mirrorId = null;
  if (steps.includes("firebase_mirror")) {
    try {
      mirrorId = (await firebaseCreate(agencyId, account))?.id || null;
    } catch (err) {
      warnings.push(`The Firebase copy could not be made (${err.message}); the sub-account works on the new servers.`);
    }
  }
  let created;
  try {
    created = await vpsCall("createSubAccount", { agencyId, account, ...(mirrorId ? { mirrorId } : {}) });
  } catch (err) {
    if (!mirrorId) throw cleanError(err);
    // The Firebase copy exists: move that one onto the VPS instead (safety net), never a second sub-account.
    const adopted = await vpsCall("adoptSubAccount", { accountId: mirrorId }).catch(() => null);
    if (!adopted?.ok) throw cleanError(err);
    created = { id: mirrorId, ...account, agency_id: agencyId, onVps: true, mirrored: true };
  }
  if (steps.includes("mirror_write")) {
    try {
      await setDoc(doc(db, "SubAccount", created.id), mirrorDocOf(created));
      created = { ...created, mirrored: true };
    } catch (err) {
      warnings.push(`The Firebase copy could not be written (${err?.message || err}); the sub-account works on the new servers.`);
    }
  }
  await refreshBackendConfig().catch(() => null);
  return { ...created, warnings };
}

let adopting = null;
/** -> { adopted: [ids], withData: [ids] } (never throws). */
export async function adoptLateSubAccounts(fsAccounts = []) {
  if (!newAccountsOnVps(backendEnv)) return { adopted: [], withData: [] };
  const ids = adoptCandidates(fsAccounts, currentBackendConfig());
  if (!ids.length || adopting) return { adopted: [], withData: [] };
  adopting = (async () => {
    const out = { adopted: [], withData: [] };
    for (const id of ids.slice(0, 10)) {
      try {
        const r = await vpsCall("adoptSubAccount", { accountId: id });
        if (r?.adopted) out.adopted.push(id);
        else if (r?.reason === "has_data") out.withData.push(id);
      } catch (err) {
        console.warn(`Sub-account ${id} could not be moved onto the new servers:`, err?.code || err?.message);
      }
    }
    if (out.adopted.length) await refreshBackendConfig().catch(() => null);
    return out;
  })();
  try {
    return await adopting;
  } finally {
    adopting = null;
  }
}

/**
 * The Firestore list + sub-accounts created on the VPS that have no Firestore copy (yet); sub-accounts on the VPS show
 * their VPS name / status / lifecycle (the master). Never throws.
 */
export async function withVpsBornSubAccounts(list = [], { agencyId = null } = {}) {
  const born = currentBackendConfig()?.bornAccounts || [];
  const have = new Set((list || []).map((a) => a.id));
  const missing = born.some((id) => !have.has(id));
  if (!backendEnv.VITE_CRM_API_URL || (!missing && !(list || []).some((a) => accountOnVps(a.id)))) return list;
  try {
    const me = await vpsRequest("GET", "/v1/me", { query: agencyId ? { agency_id: agencyId } : undefined });
    return mergeBorn(list, me?.subAccounts || [], born, accountOnVps);
  } catch {
    return list;
  }
}
