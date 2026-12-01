import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { db, auth } from "@/lib/firebase";
import { listScoped } from "@/lib/tenantScope";
import { withActorStamp } from "@/lib/auditStamp";
import { vpsAccountFor, vpsList, vpsAdd, vpsUpdate, vpsDelete, vpsGet } from "@/lib/vpsRecords";
import { readSubAccount, writeSubAccount, subAccountOnVps } from "@/lib/tenancyWrites";

/*
 * Backend switch: for a sub-account on the VPS (backend_config pg_accounts, src/lib/vpsRecords.js) the collections the
 * VPS serves through these helpers (vpsRecordsModel.js: account records, module lists, browser-written activities)
 * are read and written there, never in Firestore. The sub-account is the document's / filter's sub_account_id, else
 * the page's (/account/:id). Everything else, and every sub-account still on Firestore, works exactly as before.
 * SubAccount/{id} of a VPS sub-account is read from the VPS and written there first, then mirrored to Firestore
 * (src/lib/tenancyWrites.js).
 */

/** Audited collections get the "who made this write" stamp (Settings > Audit Logs, src/lib/auditStamp.js). */
const stamped = (coll, data) => withActorStamp(coll, data, auth?.currentUser?.uid || null);

export const cleanData = (obj) => {
  if (!obj || typeof obj !== "object") return obj;
  return Object.fromEntries(
    Object.entries(obj).filter(([_, v]) => v !== undefined)
  );
};

export const _getDocs = async (coll, filters) => {
  const vps = vpsAccountFor(coll, filters?.sub_account_id, { filters: filters || {} });
  if (vps) return vpsList(vps, coll, filters || {});
  let q = collection(db, coll);
  if (filters) {
    for (const [k, v] of Object.entries(filters)) {
      if (v !== undefined && v !== null) q = query(q, where(k, "==", v));
    }
  }
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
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
  const vps = vpsAccountFor(coll, data?.sub_account_id, { write: true });
  if (vps) return vpsAdd(vps, coll, cleanData(data));
  const sanitized = stamped(coll, cleanData(data));
  const ref = await addDoc(collection(db, coll), sanitized);
  return { id: ref.id, ...sanitized };
};

/** `accountId`: the document's sub-account when `data` does not name it (agency pages, where the page has none). */
export const _updateDoc = async (coll, id, data, { accountId = null } = {}) => {
  if (coll === "SubAccount" && subAccountOnVps(id)) {
    const { vps } = await writeSubAccount(id, cleanData(data));
    return { ...(vps || {}), ...cleanData(data), id };
  }
  const vps = vpsAccountFor(coll, accountId || data?.sub_account_id, { write: true });
  if (vps) return { id, ...(await vpsUpdate(vps, coll, id, cleanData(data))) };
  const sanitized = stamped(coll, cleanData(data));
  await updateDoc(doc(db, coll, id), sanitized);
  return { id, ...sanitized };
};

export const _deleteDoc = async (coll, id, { accountId = null } = {}) => {
  const vps = vpsAccountFor(coll, accountId, { write: true });
  if (vps) return vpsDelete(vps, coll, id);
  await deleteDoc(doc(db, coll, id));
  return true;
};

export const _getDoc = async (coll, id) => {
  if (coll === "SubAccount") {
    if (subAccountOnVps(id)) return readSubAccount(id);
    const snap = await getDoc(doc(db, coll, id));
    return snap.exists() ? { id: snap.id, ...snap.data() } : null;
  }
  const vps = vpsAccountFor(coll, null, { filters: {} });
  if (vps) return vpsGet(vps, coll, id);
  const snap = await getDoc(doc(db, coll, id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
};
