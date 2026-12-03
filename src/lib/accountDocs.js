/**
 * Account-scoped reads on the VPS API (src/lib/vpsRecords.js): replaces the page-local
 *     getDocs(query(collection(db, coll), where("sub_account_id", "==", accountId), where(k, "==", v)...))
 * helpers. Firebase-zero: every sub-account is on the VPS; a collection the VPS can't answer this way
 * (vpsRecordsModel.listRequest -> null) is refused ("unimplemented") instead of reaching Firestore.
 */
import { listRequest } from "./vpsRecordsModel.js";
import { vpsGet, vpsList } from "./vpsRecords.js";

/** Does the VPS answer `coll` (with these equality filters) for this sub-account? */
export const servedByVps = (coll, accountId, filters = {}) => Boolean(accountId) && Boolean(listRequest(accountId, coll, filters));

/** Documents of `coll` in the sub-account matching the equality filters ({ field: value }). */
export async function scopedList(coll, accountId, filters = {}) {
  if (!accountId) return [];
  return vpsList(accountId, coll, filters);
}

/** One document of the sub-account, or null. */
export async function scopedGet(coll, accountId, id) {
  if (!accountId || !id) return null;
  return vpsGet(accountId, coll, id);
}
