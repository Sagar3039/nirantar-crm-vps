import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { db, auth } from "@/lib/firebase";
import { listScoped } from "@/lib/tenantScope";
import { withActorStamp } from "@/lib/auditStamp";

/** Audited collections get the "who made this write" stamp (Settings > Audit Logs, src/lib/auditStamp.js). */
const stamped = (coll, data) => withActorStamp(coll, data, auth?.currentUser?.uid || null);

export const cleanData = (obj) => {
  if (!obj || typeof obj !== "object") return obj;
  return Object.fromEntries(
    Object.entries(obj).filter(([_, v]) => v !== undefined)
  );
};

export const _getDocs = async (coll, filters) => {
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
  const sanitized = stamped(coll, cleanData(data));
  const ref = await addDoc(collection(db, coll), sanitized);
  return { id: ref.id, ...sanitized };
};

export const _updateDoc = async (coll, id, data) => {
  const sanitized = stamped(coll, cleanData(data));
  await updateDoc(doc(db, coll, id), sanitized);
  return { id, ...sanitized };
};

export const _deleteDoc = async (coll, id) => {
  await deleteDoc(doc(db, coll, id));
  return true;
};

export const _getDoc = async (coll, id) => {
  const snap = await getDoc(doc(db, coll, id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
};
