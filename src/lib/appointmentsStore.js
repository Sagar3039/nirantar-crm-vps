/**
 * Appointment / BookingCalendar reads and writes for the screens OUTSIDE the calendars page (contact page, pipeline
 * modal Appointments tab, global search, workflow builder lookups, the site editor): the VPS API
 * (src/lib/calendarsApi.js) for sub-accounts VITE_CALENDARS_BACKEND moves to PostgreSQL, else the caller's own
 * Firestore code (`firestore` callback), so every screen keeps one code path and the same document shape.
 *
 *   contactAppointments(accountId, contactId, firestore)   -> [appointment]
 *   accountAppointments(accountId, firestore, { limit })    -> [appointment] (search: newest first, bounded; asSnap() for
 *                                                              callers that read Firestore snapshots)
 *   bookingCalendars(accountId, firestore)                  -> [calendar]
 *   addAppointment(accountId, data, firestore)              -> { ...appointment } (the VPS writes the "Scheduled" activity itself)
 *   updateAppointment(accountId, id, data, firestore) / deleteAppointment(accountId, id, firestore)
 */
import { usesPgCalendars, calList, calAdd, calUpdate, calDelete, pgListAppointments } from "@/lib/calendarsApi";

/** A list (VPS) or a Firestore query snapshot -> a snapshot-like { docs: [{ id, data() }] } (search reads snapshots). */
export const asSnap = (res) => (Array.isArray(res) ? { docs: res.map(({ id, ...data }) => ({ id, data: () => data })) } : res);

export const appointmentsOnVps = (accountId) => Boolean(accountId) && usesPgCalendars(accountId);

export async function contactAppointments(accountId, contactId, firestore) {
  if (!appointmentsOnVps(accountId)) return firestore();
  return (await calList(accountId, "Appointment", { contact_id: contactId })).filter((a) => a.type !== "blocked" && a.status !== "blocked");
}

export async function accountAppointments(accountId, firestore, { limit = 200 } = {}) {
  if (!appointmentsOnVps(accountId)) return firestore();
  const now = Date.now();
  const list = await pgListAppointments(accountId, { type: "appointments", from: new Date(now - 365 * 86400000).toISOString() });
  return list.sort((a, b) => String(b.start_time || "").localeCompare(String(a.start_time || ""))).slice(0, limit);
}

export async function bookingCalendars(accountId, firestore) {
  if (!appointmentsOnVps(accountId)) return firestore();
  return calList(accountId, "BookingCalendar");
}

export async function addAppointment(accountId, data, firestore) {
  if (!appointmentsOnVps(accountId)) return firestore();
  const row = await calAdd(accountId, "Appointment", data);
  return { ...data, ...(row || {}), id: row?.id };
}

export async function updateAppointment(accountId, id, data, firestore) {
  if (!appointmentsOnVps(accountId)) return firestore();
  return calUpdate(accountId, "Appointment", id, data);
}

export async function deleteAppointment(accountId, id, firestore) {
  if (!appointmentsOnVps(accountId)) return firestore();
  return calDelete(accountId, "Appointment", id);
}
