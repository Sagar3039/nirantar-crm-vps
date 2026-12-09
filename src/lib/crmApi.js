import { httpsCallable } from "@/lib/callable";
import { functions } from "@/lib/firebase";
import { vpsRequest } from "@/lib/vpsRecords";

/**
 * CRM helpers on the VPS API (Firebase-zero: the "crm" wave callables of functions/src/wave/crm.js are replaced by
 * REST routes) plus the review-request callable (POST /v1/callables/sendReviewRequest).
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

/**
 * Copied legacy Opportunity docs into Deal on Firebase. Every sub-account's deals live in PostgreSQL now (the importer
 * moved them), so there is nothing to migrate: -> { migrated: 0, mirrorsRemoved: 0, total: 0 }.
 */
export const migrateOpportunities = async () => ({ migrated: 0, mirrorsRemoved: 0, total: 0 });

/** -> { primaryId, mergedCount, moved, skipped, contact } (the VPS merge, src/lib/contactsWrite.js). */
export const mergeContacts = async (args) => (await import("@/lib/contactsWrite")).mergeContacts(args);

/** -> { invoices: [...], transactions: [...] }: PostgreSQL (server/src/records/contactExtras.js). */
export const listContactPayments = (accountId, contactId) =>
  vpsRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/contacts/${encodeURIComponent(contactId)}/payments`);

/** One entry per person: the same id, or the same email ignoring case, shows once (the first). */
export function uniqueMembers(list) {
  const seen = new Set();
  const out = [];
  for (const m of list || []) {
    const id = m?.id || m?.uid ? `id:${m.id || m.uid}` : "";
    const email = m?.email ? `em:${String(m.email).trim().toLowerCase()}` : "";
    if (!id && !email) continue;
    if ((id && seen.has(id)) || (email && seen.has(email))) continue;
    if (id) seen.add(id);
    if (email) seen.add(email);
    out.push(m);
  }
  return out;
}

/** People who can own / follow records in the sub-account: [{ id, name, email }] (GET /v1/accounts/:a/assignees). */
export async function listAssignees(accountId) {
  if (!accountId) return [];
  try {
    return uniqueMembers((await vpsRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/assignees`)).users || []);
  } catch (err) {
    console.warn("The list of team members could not be loaded:", err?.message);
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
