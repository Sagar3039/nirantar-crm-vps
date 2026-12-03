import { listScoped } from "@/lib/tenantScope";
import { vpsList, vpsAdd, vpsUpdate, vpsDelete, vpsGet, vpsRequest, routeAccountId } from "@/lib/vpsRecords";
import { listRequest, vpsReadable, vpsWritable } from "@/lib/vpsRecordsModel";
import { writeSubAccount } from "@/lib/tenancyWrites";
import { getAgencyDoc, getSubAccountDoc } from "@/lib/tenancyApi";

/*
 * The generic record helpers (the name is historical). Firebase-zero (docs/vps/FIREBASE_ZERO.md): every sub-account is
 * on the VPS and Firebase is sign-in only, so every read and write goes to the VPS API:
 *   - the collections the VPS serves through these helpers (vpsRecordsModel.js: account records, module lists,
 *     browser-written activities), for the document's / filter's sub_account_id, else the page's (/account/:id);
 *   - SubAccount / Agency documents through the tenancy API (src/lib/tenancyApi.js, src/lib/tenancyWrites.js);
 *   - QuickNote (a person's own notes) through /v1/me/quick-notes (server/src/records/quickNotes.js).
 * Anything else answers with a clear error instead of reaching Firestore.
 */

export const cleanData = (obj) => {
  if (!obj || typeof obj !== "object") return obj;
  return Object.fromEntries(
    Object.entries(obj).filter(([_, v]) => v !== undefined)
  );
};

/** The error for a record the VPS does not keep through these helpers (never a silent Firestore fallback). */
function notOnServer(coll, what) {
  return Object.assign(new Error(`${coll} ${what} is not available here. Reload the page and try again.`), { code: "unimplemented" });
}

const QUICK_NOTES = "/v1/me/quick-notes";

/** The sub-account a read / write of `coll` goes to: `hint` or the page's; null when the VPS has no such path. */
function vpsAccountFor(coll, hint = null, { write = false, filters = null } = {}) {
  const accountId = hint || routeAccountId();
  if (!accountId) return null;
  if (write) return vpsWritable(coll) ? accountId : null;
  if (!vpsReadable(coll)) return null;
  return filters && !listRequest(accountId, coll, filters) ? null : accountId;
}
const enc = encodeURIComponent;

export const _getDocs = async (coll, filters) => {
  if (coll === "QuickNote") return (await vpsRequest("GET", QUICK_NOTES)).notes || [];
  const vps = vpsAccountFor(coll, filters?.sub_account_id, { filters: filters || {} });
  if (vps) return vpsList(vps, coll, filters || {});
  throw notOnServer(coll, "list");
};

export const _listDocs = async (coll, sortField, limitNum) => {
  let results = await listScoped(coll);
  if (sortField) {
    const desc = sortField.startsWith("-");
    const field = desc ? sortField.slice(1) : sortField;
    results.sort((a, b) => {
      const aVal = a[field] || "";
      const bVal = b[field] || "";
      return desc ? (bVal > aVal ? 1 : -1) : (aVal > bVal ? 1 : -1);
    });
  }
  if (limitNum) {
    results = results.slice(0, limitNum);
  }
  return results;
};

export const _addDoc = async (coll, data) => {
  if (coll === "QuickNote") return vpsRequest("POST", QUICK_NOTES, { body: cleanData(data) });
  const vps = vpsAccountFor(coll, data?.sub_account_id, { write: true });
  if (vps) return vpsAdd(vps, coll, cleanData(data));
  throw notOnServer(coll, "create");
};

/** `accountId`: the document's sub-account when `data` does not name it (agency pages, where the page has none). */
export const _updateDoc = async (coll, id, data, { accountId = null } = {}) => {
  if (coll === "SubAccount") {
    const { vps } = await writeSubAccount(id, cleanData(data));
    return { ...(vps || {}), ...cleanData(data), id };
  }
  if (coll === "QuickNote") return vpsRequest("PATCH", `${QUICK_NOTES}/${enc(id)}`, { body: cleanData(data) });
  const vps = vpsAccountFor(coll, accountId || data?.sub_account_id, { write: true });
  if (vps) return { id, ...(await vpsUpdate(vps, coll, id, cleanData(data))) };
  throw notOnServer(coll, "change");
};

export const _deleteDoc = async (coll, id, { accountId = null } = {}) => {
  if (coll === "QuickNote") { await vpsRequest("DELETE", `${QUICK_NOTES}/${enc(id)}`); return true; }
  const vps = vpsAccountFor(coll, accountId, { write: true });
  if (vps) return vpsDelete(vps, coll, id);
  throw notOnServer(coll, "delete");
};

export const _getDoc = async (coll, id) => {
  if (coll === "SubAccount") return getSubAccountDoc(id);
  if (coll === "Agency") return getAgencyDoc(id);
  const vps = vpsAccountFor(coll, null, { filters: {} });
  if (vps) return vpsGet(vps, coll, id);
  throw notOnServer(coll, "record");
};
