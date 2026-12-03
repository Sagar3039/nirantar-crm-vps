/**
 * Appointment / BookingCalendar reads and writes for the screens OUTSIDE the calendars page (contact page, pipeline
 * modal Appointments tab, global search, workflow builder lookups, the site editor): always the VPS API
 * (src/lib/calendarsApi.js). Every sub-account is on the VPS; the old `firestore` callback argument is accepted and
 * ignored, so callers outside the calendars area keep compiling until they drop it.
 *
 *   contactAppointments(accountId, contactId, _firestore)   -> [appointment]
 *   accountAppointments(accountId, _firestore, { limit })    -> [appointment] (search: newest first, bounded; asSnap() for
 *                                                              callers that read Firestore snapshots)
 *   bookingCalendars(accountId, _firestore)                  -> [calendar]
 *   addAppointment(accountId, data, _firestore)              -> { ...appointment } (the VPS writes the "Scheduled" activity itself)
 *   updateAppointment(accountId, id, data, _firestore) / deleteAppointment(accountId, id, _firestore)
 */
import { calList, calAdd, calUpdate, calDelete, pgListAppointments } from "@/lib/calendarsApi";

/** A list (VPS) or a Firestore query snapshot -> a snapshot-like { docs: [{ id, data() }] } (search reads snapshots). */
export const asSnap = (res) => (Array.isArray(res) ? { docs: res.map(({ id, ...data }) => ({ id, data: () => data })) } : res);

/** Every sub-account is on the VPS (kept for callers that still ask). */
export const appointmentsOnVps = (accountId) => Boolean(accountId);

export async function contactAppointments(accountId, contactId, _firestore) {
  return (await calList(accountId, "Appointment", { contact_id: contactId })).filter((a) => a.type !== "blocked" && a.status !== "blocked");
}

export async function accountAppointments(accountId, _firestore, { limit = 200 } = {}) {
  const now = Date.now();
  const list = await pgListAppointments(accountId, { type: "appointments", from: new Date(now - 365 * 86400000).toISOString() });
  return list.sort((a, b) => String(b.start_time || "").localeCompare(String(a.start_time || ""))).slice(0, limit);
}

export async function bookingCalendars(accountId, _firestore) {
  return calList(accountId, "BookingCalendar");
}

export async function addAppointment(accountId, data, _firestore) {
  const row = await calAdd(accountId, "Appointment", data);
  return { ...data, ...(row || {}), id: row?.id };
}

export async function updateAppointment(accountId, id, data, _firestore) {
  return calUpdate(accountId, "Appointment", id, data);
}

export async function deleteAppointment(accountId, id, _firestore) {
  return calDelete(accountId, "Appointment", id);
}
