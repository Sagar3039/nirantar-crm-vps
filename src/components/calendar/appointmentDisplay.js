/**
 * How the Calendars page shows an Appointment's fields. Pure (no React / Firebase), unit-tested in
 * tests/field-sweep.test.js.
 *
 *  - Status: workflows write "confirmed" (functions/src/automation/runner.js), which the page had no label for, so a
 *    confirmed appointment showed as "Scheduled".
 *  - Source: calendar sync writes "outlook" as well as google / calendly / calcom.
 *  - All-day events (calendar sync, `all_day: true`) are stored as UTC midnight of their date
 *    (functions/src/calendar/providers.js). Read as a moment, that is 5:30 AM in IST and the previous afternoon in the
 *    Americas; they are shown as "All day" on their own date instead.
 *  - Owner: `assigned_to` (an email). Appointments made on the contact / opportunity page have none, and the page
 *    showed whoever was looking at it as the owner.
 */

export const APPOINTMENT_SOURCE_LABELS = Object.freeze({ google: "Google", outlook: "Outlook", calendly: "Calendly", calcom: "Cal.com" });

/** When the appointment starts, as a Date for day bucketing (all-day: local midnight of its date). null if unknown. */
export function appointmentStart(ev) {
  const raw = ev?.start_time;
  if (!raw) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return ev.all_day ? new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) : d;
}

/** "3:30 PM", or "All day" for all-day events ("" when there is no start). */
export function appointmentTimeLabel(ev, locale) {
  if (ev?.all_day) return "All day";
  const d = appointmentStart(ev);
  return d ? d.toLocaleTimeString(locale || [], { hour: "numeric", minute: "2-digit" }) : "";
}

/** The appointment's owner as stored, or "" (never the person viewing the page). */
export function appointmentOwner(ev) {
  return String(ev?.assigned_to || ev?.owner_email || "").trim();
}
