import { httpsCallable } from "@/lib/callable";
import { collection, getDocs, query, where } from "firebase/firestore";
import { db, functions } from "@/lib/firebase";
import { accountOnVps, vpsRequest } from "@/lib/vpsRecords";

/**
 * Callables of the "crm" wave (functions/src/wave/crm.js) plus the review-request callable owned
 * by the growth module. Every wrapper resolves to the callable's `data`.
 */
const call = async (name, data) => (await httpsCallable(functions, name)(data)).data;

/** True when the callable is not deployed (yet) rather than failing on its own terms. */
export function isCallableMissing(err) {
  const code = String(err?.code || "");
  const msg = String(err?.message || "").trim().toLowerCase();
  // An undeployed function answers HTTP 404, which the SDK reports as code "not-found" with no
  // description of its own (a real "not found" from the function carries a sentence).
  if (code === "functions/unimplemented") return true;
  return code === "functions/not-found" && (msg === "" || msg === "not-found" || msg === "not_found" || msg === "not found");
}

/** Copies legacy Opportunity docs into Deal and deletes them. -> { migrated, mirrorsRemoved, total } */
export const migrateOpportunities = (accountId) => call("migrateOpportunities", { accountId });

/** -> { primaryId, mergedCount, moved, skipped, contact } */
export const mergeContacts = ({ accountId, primaryId, duplicateIds, fieldChoices }) =>
  call("mergeContacts", { accountId, primaryId, duplicateIds, fieldChoices });

/** -> { invoices: [...], transactions: [...] } */
export const listContactPayments = (accountId, contactId) => (accountOnVps(accountId)
  // a sub-account on the VPS: its invoices / payments are in PostgreSQL (server/src/records/contactPayments.js)
  ? vpsRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/contacts/${encodeURIComponent(contactId)}/payments`)
  : call("crmListContactPayments", { accountId, contactId }));

/**
 * People who can own / follow records in the sub-account: [{ id, name, email }].
 * Uses crmListAssignees; falls back to listSubAccountStaff and a scoped Users query.
 */
export async function listAssignees(accountId) {
  if (!accountId) return [];
  try {
    return (await call("crmListAssignees", { accountId }))?.users || [];
  } catch (err) {
    if (!isCallableMissing(err)) console.warn("crmListAssignees failed, trying fallbacks:", err?.message);
  }
  try {
    const staff = (await call("listSubAccountStaff", { accountId }))?.staff || [];
    return staff
      .filter((m) => (m.status || "active") === "active")
      .map((m) => ({ id: m.id || m.uid, name: m.display_name || m.email || "Team member", email: m.email || null }));
  } catch {
    /* staff without admin rights cannot call listSubAccountStaff */
  }
  try {
    const snap = await getDocs(query(collection(db, "Users"), where("assigned_subaccounts", "array-contains", accountId)));
    return snap.docs.map((d) => {
      const u = d.data();
      const name = u.display_name || (u.first_name ? `${u.first_name} ${u.last_name || ""}`.trim() : null) || u.email || "Team member";
      return { id: d.id, name, email: u.email || null };
    });
  } catch {
    return [];
  }
}

/**
 * Review requests (callable implemented by the growth module).
 * Resolves { ok: true, ...data } or { ok: false, unavailable: true } when the callable is not deployed.
 */
export async function sendReviewRequest({ accountId, contactIds, channel }) {
  try {
    const data = await call("sendReviewRequest", { accountId, contactIds, channel });
    return { ok: true, ...(data || {}) };
  } catch (err) {
    if (isCallableMissing(err)) return { ok: false, unavailable: true };
    throw err;
  }
}
