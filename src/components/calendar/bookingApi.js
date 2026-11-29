import { httpsCallable } from "@/lib/callable";
import { functions } from "@/lib/firebase";
import { pgTokenBackend, pubAppointment, pubBook, pubCalendar, pubCancel, pubReschedule, pubRescheduleSlots, pubSlots, usesPgCalendars } from "@/lib/calendarsApi";

/**
 * Public booking + appointment self-service callables (functions/src/calendarBooking.js), or the VPS public routes
 * (server/src/calendars/routes.js) for sub-accounts on PostgreSQL (VITE_CALENDARS_BACKEND, src/lib/calendarsApiModel.js).
 * None of these need a signed-in user; the server validates slugs / signed tokens and rate limits.
 */
const call = async (name, data) => (await httpsCallable(functions, name)(data)).data;

export const getPublicCalendar = (accountId, slug) => (usesPgCalendars(accountId) ? pubCalendar(accountId, slug) : call("getPublicBookingCalendar", { accountId, slug }));
export const getPublicSlots = (accountId, slug, from, to) => (usesPgCalendars(accountId) ? pubSlots(accountId, slug, from, to) : call("getPublicBookingAvailability", { accountId, slug, from, to }));
/** payload: { start, timezone, consent, notes, contact: { name, email, phone, guests, answers } } */
export const bookPublic = (accountId, slug, payload) => (usesPgCalendars(accountId) ? pubBook(accountId, slug, payload) : call("createPublicBooking", { accountId, slug, ...payload }));
/** Starts the booking function while the visitor picks a time (the server answers at once, nothing is booked). */
export const warmUpBooking = () => call("createPublicBooking", { warmup: true }).catch(() => null);

/**
 * /appointment/:token links carry no sub-account. With every sub-account on the VPS the VPS answers; with only some,
 * the VPS is asked first and Firebase when the VPS does not know the link (calendarsApiModel.tokenBackend).
 */
async function byToken(vps, firebase) {
  const mode = pgTokenBackend();
  if (mode === "firestore") return firebase();
  if (mode === "postgres") return vps();
  try {
    return await vps();
  } catch (err) {
    if (err?.status === 404) return firebase();
    throw err;
  }
}
export const getAppointmentByToken = (token) => byToken(() => pubAppointment(token), () => call("getAppointmentByToken", { token }));
export const getRescheduleSlots = (token, from, to) => byToken(() => pubRescheduleSlots(token, from, to), () => call("getRescheduleAvailability", { token, from, to }));
export const rescheduleAppointment = (token, start) => byToken(() => pubReschedule(token, start), () => call("rescheduleAppointment", { token, start }));
export const cancelAppointment = (token, reason) => byToken(() => pubCancel(token, reason), () => call("cancelAppointment", { token, reason }));

/** Firebase callable error -> message a visitor can act on. */
export function bookingErrorMessage(err, fallback = "Something went wrong. Please try again.") {
  if (err?.message) err = { code: err.code, message: String(err.message).replace(/\s*\[\d{3}\]\s*$/, "") };
  const code = String(err?.code || "").replace(/^functions\//, "");
  if (code === "not-found") return err.message || "This page doesn't exist anymore.";
  if (["invalid-argument", "failed-precondition", "resource-exhausted"].includes(code)) return err.message || fallback;
  if (code === "unavailable" || code === "deadline-exceeded") return "We couldn't reach the server. Check your connection and try again.";
  return fallback;
}
