import { collection, getDocs, limit, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { accountOnVps, vpsRequest } from "@/lib/vpsRecords";

/** The contacts of one business (its name as it is stored), for sub-accounts whose contacts are not all loaded. */
export async function contactsOfCompany(accountId, name, max = 100) {
  if (!accountId || !name) return [];
  if (accountOnVps(accountId)) {
    // VPS: the contacts search by name, then the exact company / business name (the same equality as the query below)
    const r = await vpsRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/contacts`, { query: { q: name, limit: 200 } });
    return (r.contacts || []).filter((c) => c.company === name || c.business_name === name).slice(0, max * 2);
  }
  const parts = await Promise.all(["company", "business_name"].map((field) =>
    getDocs(query(collection(db, "Contact"), where("sub_account_id", "==", accountId), where(field, "==", name), limit(max)))
      .then((snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() })))));
  return [...new Map(parts.flat().map((c) => [c.id, c])).values()];
}
