import { collection, getDocs, limit, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";

/** The contacts of one business (its name as it is stored), for sub-accounts whose contacts are not all loaded. */
export async function contactsOfCompany(accountId, name, max = 100) {
  if (!accountId || !name) return [];
  const parts = await Promise.all(["company", "business_name"].map((field) =>
    getDocs(query(collection(db, "Contact"), where("sub_account_id", "==", accountId), where(field, "==", name), limit(max)))
      .then((snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() })))));
  return [...new Map(parts.flat().map((c) => [c.id, c])).values()];
}
