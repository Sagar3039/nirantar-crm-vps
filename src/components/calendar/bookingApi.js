import { pubAppointment, pubBook, pubCalendar, pubCancel, pubReschedule, pubRescheduleSlots, pubSlots } from "@/lib/calendarsApi";

/**
 * Public booking + appointment self-service on the VPS public routes (server/src/calendars/routes.js). None of these
 * need a signed-in user; the server validates slugs / signed tokens and rate limits.
 */
export const getPublicCalendar = (accountId, slug) => pubCalendar(accountId, slug);
export const getPublicSlots = (accountId, slug, from, to) => pubSlots(accountId, slug, from, to);
/** payload: { start, timezone, consent, notes, contact: { name, email, phone, guests, answers } } */
export const bookPublic = (accountId, slug, payload) => pubBook(accountId, slug, payload);
/** Kept for the booking page (the VPS needs no warm-up). */
export const warmUpBooking = () => Promise.resolve(null);

export const getAppointmentByToken = (token) => pubAppointment(token);
export const getRescheduleSlots = (token, from, to) => pubRescheduleSlots(token, from, to);
export const rescheduleAppointment = (token, start) => pubReschedule(token, start);
export const cancelAppointment = (token, reason) => pubCancel(token, reason);

/** API error -> message a visitor can act on. */
export function bookingErrorMessage(err, fallback = "Something went wrong. Please try again.") {
  if (err?.message) err = { code: err.code, message: String(err.message).replace(/\s*\[\d{3}\]\s*$/, "") };
  const code = String(err?.code || "").replace(/^functions\//, "");
  if (code === "not-found") return err.message || "This page doesn't exist anymore.";
  if (["invalid-argument", "failed-precondition", "resource-exhausted"].includes(code)) return err.message || fallback;
  if (code === "unavailable" || code === "deadline-exceeded") return "We couldn't reach the server. Check your connection and try again.";
  return fallback;
}
