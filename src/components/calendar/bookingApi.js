import { httpsCallable } from "@/lib/callable";
import { functions } from "@/lib/firebase";

/**
 * Public booking + appointment self-service callables (functions/src/calendarBooking.js).
 * None of these need a signed-in user; the server validates slugs / signed tokens and rate limits.
 */
const call = async (name, data) => (await httpsCallable(functions, name)(data)).data;

export const getPublicCalendar = (accountId, slug) => call("getPublicBookingCalendar", { accountId, slug });
export const getPublicSlots = (accountId, slug, from, to) => call("getPublicBookingAvailability", { accountId, slug, from, to });
/** payload: { start, timezone, consent, notes, contact: { name, email, phone, guests, answers } } */
export const bookPublic = (accountId, slug, payload) => call("createPublicBooking", { accountId, slug, ...payload });
/** Starts the booking function while the visitor picks a time (the server answers at once, nothing is booked). */
export const warmUpBooking = () => call("createPublicBooking", { warmup: true }).catch(() => null);

export const getAppointmentByToken = (token) => call("getAppointmentByToken", { token });
export const getRescheduleSlots = (token, from, to) => call("getRescheduleAvailability", { token, from, to });
export const rescheduleAppointment = (token, start) => call("rescheduleAppointment", { token, start });
export const cancelAppointment = (token, reason) => call("cancelAppointment", { token, reason });

/** Firebase callable error -> message a visitor can act on. */
export function bookingErrorMessage(err, fallback = "Something went wrong. Please try again.") {
  if (err?.message) err = { code: err.code, message: String(err.message).replace(/\s*\[\d{3}\]\s*$/, "") };
  const code = String(err?.code || "").replace(/^functions\//, "");
  if (code === "not-found") return err.message || "This page doesn't exist anymore.";
  if (["invalid-argument", "failed-precondition", "resource-exhausted"].includes(code)) return err.message || fallback;
  if (code === "unavailable" || code === "deadline-exceeded") return "We couldn't reach the server. Check your connection and try again.";
  return fallback;
}
