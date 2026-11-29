/**
 * Firestore-shaped calls for the calendar settings screens (Settings > Calendars, the calendar editor): Firestore for
 * sub-accounts still on Firebase, the VPS API (src/lib/calendarsApi.js) for those on PostgreSQL
 * (VITE_CALENDARS_BACKEND). The answers look like Firestore snapshots, so the screens keep one code path:
 *   storeQuery(accountId, coll, firestoreQuery, { slug })  -> { docs: [{ id, data(), exists() }], empty, size }
 *   storeGet(accountId, coll, id)                         -> { id, exists(), data() }
 *   storeSet (merge) / storeAdd / storeUpdate / storeDelete
 * Collections: BookingCalendar, CalendarGroup, CalendarSchedule (<account>_<uid>), CalendarPreferences (<account>).
 */
import { addDoc, collection, deleteDoc, doc, getDoc, getDocs, setDoc, updateDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { usesPgCalendars, calList, calGet, calAdd, calUpdate, calDelete, calGetSchedule, calSetSchedule, calGetPreferences, calSetPreferences } from "@/lib/calendarsApi";

const snapOf = (id, data) => ({ id, exists: () => Boolean(data), data: () => (data ? { ...data } : undefined) });
const querySnap = (rows) => {
  const docs = rows.map((r) => snapOf(r.id, r));
  return { docs, empty: docs.length === 0, size: docs.length, forEach: (fn) => docs.forEach(fn) };
};
const userOf = (accountId, id) => String(id).slice(String(accountId).length + 1) || "default";

export async function storeQuery(accountId, coll, firestoreQuery, { slug = null } = {}) {
  if (!usesPgCalendars(accountId)) return getDocs(firestoreQuery);
  return querySnap(await calList(accountId, coll, slug ? { slug } : {}));
}

export async function storeGet(accountId, coll, id) {
  if (!usesPgCalendars(accountId)) return getDoc(doc(db, coll, id));
  if (coll === "CalendarSchedule") {
    const s = await calGetSchedule(accountId, userOf(accountId, id));
    return snapOf(id, s);
  }
  if (coll === "CalendarPreferences") {
    const p = await calGetPreferences(accountId);
    return snapOf(id, p && Object.keys(p).some((k) => !["id", "sub_account_id"].includes(k)) ? p : null);
  }
  return snapOf(id, await calGet(accountId, coll, id));
}

/** setDoc(..., { merge: true }) */
export async function storeSet(accountId, coll, id, data) {
  if (!usesPgCalendars(accountId)) return setDoc(doc(db, coll, id), data, { merge: true });
  if (coll === "CalendarSchedule") return calSetSchedule(accountId, userOf(accountId, id), data);
  if (coll === "CalendarPreferences") return calSetPreferences(accountId, data);
  return calUpdate(accountId, coll, id, data);
}

export async function storeAdd(accountId, coll, data) {
  if (!usesPgCalendars(accountId)) return addDoc(collection(db, coll), data);
  const row = await calAdd(accountId, coll, data);
  return { id: row?.id };
}

export async function storeUpdate(accountId, coll, id, data) {
  if (!usesPgCalendars(accountId)) return updateDoc(doc(db, coll, id), data);
  return calUpdate(accountId, coll, id, data);
}

export async function storeDelete(accountId, coll, id) {
  if (!usesPgCalendars(accountId)) return deleteDoc(doc(db, coll, id));
  return calDelete(accountId, coll, id);
}
