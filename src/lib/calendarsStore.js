/**
 * Snapshot-shaped calls for the calendar settings screens (Settings > Calendars, the calendar editor), always on the
 * VPS API (src/lib/calendarsApi.js): every sub-account is on the VPS. The answers keep the snapshot shape the screens
 * read:
 *   storeQuery(accountId, coll, _ignored, { slug })       -> { docs: [{ id, data(), exists() }], empty, size }
 *   storeGet(accountId, coll, id)                         -> { id, exists(), data() }
 *   storeSet (merge) / storeAdd / storeUpdate / storeDelete
 * Collections: BookingCalendar, CalendarGroup, CalendarSchedule (<account>_<uid>), CalendarPreferences (<account>).
 */
import { calList, calGet, calAdd, calUpdate, calDelete, calGetSchedule, calSetSchedule, calGetPreferences, calSetPreferences } from "@/lib/calendarsApi";

const snapOf = (id, data) => ({ id, exists: () => Boolean(data), data: () => (data ? { ...data } : undefined) });
const querySnap = (rows) => {
  const docs = rows.map((r) => snapOf(r.id, r));
  return { docs, empty: docs.length === 0, size: docs.length, forEach: (fn) => docs.forEach(fn) };
};
const userOf = (accountId, id) => String(id).slice(String(accountId).length + 1) || "default";

export async function storeQuery(accountId, coll, _ignored, { slug = null } = {}) {
  return querySnap(await calList(accountId, coll, slug ? { slug } : {}));
}

export async function storeGet(accountId, coll, id) {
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
  if (coll === "CalendarSchedule") return calSetSchedule(accountId, userOf(accountId, id), data);
  if (coll === "CalendarPreferences") return calSetPreferences(accountId, data);
  return calUpdate(accountId, coll, id, data);
}

export async function storeAdd(accountId, coll, data) {
  const row = await calAdd(accountId, coll, data);
  return { id: row?.id };
}

export async function storeUpdate(accountId, coll, id, data) {
  return calUpdate(accountId, coll, id, data);
}

export async function storeDelete(accountId, coll, id) {
  return calDelete(accountId, coll, id);
}
