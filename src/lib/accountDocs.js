/**
 * Account-scoped reads with the backend switch built in: the same call reads Firestore for a sub-account still on
 * Firebase and the VPS API for a sub-account on the VPS (src/lib/vpsRecords.js). Replaces the page-local
 *     getDocs(query(collection(db, coll), where("sub_account_id", "==", accountId), where(k, "==", v)...))
 * helpers. Collections the VPS can't answer this way (vpsRecordsModel.listRequest -> null) keep reading Firestore and
 * are listed in docs/vps/FIRESTORE_LEFTOVERS.md.
 */
import { collection, doc, getDoc, getDocs, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { listRequest } from "./vpsRecordsModel.js";
import { accountOnVps, vpsGet, vpsList } from "./vpsRecords.js";

const docsOf = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));

/** Does the VPS answer `coll` (with these equality filters) for this sub-account? */
export const servedByVps = (coll, accountId, filters = {}) => accountOnVps(accountId) && Boolean(listRequest(accountId, coll, filters));

/** Documents of `coll` in the sub-account matching the equality filters ({ field: value }). */
export async function scopedList(coll, accountId, filters = {}) {
  if (!accountId) return [];
  if (servedByVps(coll, accountId, filters)) return vpsList(accountId, coll, filters);
  const conds = [where("sub_account_id", "==", accountId)];
  for (const [k, v] of Object.entries(filters || {})) if (v !== undefined && k !== "sub_account_id") conds.push(where(k, "==", v));
  return docsOf(await getDocs(query(collection(db, coll), ...conds)));
}

/** One document of the sub-account, or null (also when it belongs to another sub-account). */
export async function scopedGet(coll, accountId, id) {
  if (!accountId || !id) return null;
  if (servedByVps(coll, accountId, {})) return vpsGet(accountId, coll, id);
  const snap = await getDoc(doc(db, coll, id));
  if (!snap.exists()) return null;
  const d = { id: snap.id, ...snap.data() };
  return d.sub_account_id && d.sub_account_id !== accountId ? null : d;
}
