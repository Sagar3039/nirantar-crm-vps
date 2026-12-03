import { vpsRequest } from "@/lib/vpsRecords";

/** The contacts of one business (its name as it is stored), for sub-accounts whose contacts are not all loaded. */
export async function contactsOfCompany(accountId, name, max = 100) {
  if (!accountId || !name) return [];
  // the contacts search by name, then the exact company / business name
  const r = await vpsRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/contacts`, { query: { q: name, limit: 200 } });
  return (r.contacts || []).filter((c) => c.company === name || c.business_name === name).slice(0, max * 2);
}
