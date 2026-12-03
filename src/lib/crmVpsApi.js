/**
 * VPS-only reads shared by the CRM pages (opportunities, tasks, calendars, dashboard): every account is on the VPS.
 *   vpsListAssignees(accountId)   people who can own / follow records: [{ id, name, email }] (GET /assignees)
 */
import { vpsRequest } from "@/lib/vpsRecords";
import { toSettingsBody } from "@/lib/tenancyWritesModel";

export async function vpsListAssignees(accountId) {
  if (!accountId) return [];
  return (await vpsRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/assignees`)).users || [];
}

/** The sub-account document ({ id, ...fields }) from the VPS, or null. */
export async function vpsReadSubAccount(accountId) {
  if (!accountId) return null;
  try {
    const r = await vpsRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}`);
    return r.subAccount ? { ...r.subAccount, id: accountId } : null;
  } catch (err) {
    if (err.code === "not-found") return null;
    throw err;
  }
}

/** Saves plain fields of the sub-account on the VPS (PATCH /accounts/:a/settings). -> the saved sub-account */
export async function vpsSaveSubAccount(accountId, patch) {
  const r = await vpsRequest("PATCH", `/v1/accounts/${encodeURIComponent(accountId)}/settings`, { body: toSettingsBody(patch) });
  return r.subAccount || null;
}
