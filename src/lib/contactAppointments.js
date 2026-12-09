/**
 * Books an appointment for a contact at a date and time chosen by hand (GHL "Custom date/time"), without a booking
 * calendar's free slots. Shared by the contact page's "Book appointment" form and the right-rail Appointments panel,
 * so both save the same Appointment fields (title, date, time, duration, start_time / end_time, contact, assignee) and
 * existing appointments keep showing everywhere. The VPS writes the "Scheduled" timeline entry with it.
 * Errors the person can fix are thrown with `reason` (missing | bad_range).
 */
import { calAdd } from "@/lib/calendarsApi";

const reasonError = (reason) => Object.assign(new Error(reason), { reason });
const minutesOf = (hhmm) => { const [h, m] = String(hhmm || "").split(":").map(Number); return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : NaN; };

/**
 * input: { title, date: "YYYY-MM-DD", start: "HH:MM", end?: "HH:MM", duration?: minutes, calendarId?, calendarName?,
 *          assignee?: { id, email, name }, notes }
 * ctx:   { contact, contactId, agencyId, fallbackAssigneeEmail }
 * -> the saved appointment
 */
export async function bookCustomAppointment(accountId, input, ctx = {}) {
  const title = String(input.title || "").trim();
  const date = String(input.date || "");
  const time = input.start || "10:00";
  if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw reasonError("missing");
  const duration = input.end ? minutesOf(input.end) - minutesOf(time) : Number(input.duration) || 30;
  if (!Number.isFinite(duration) || duration <= 0) throw reasonError("bad_range");
  const startAt = new Date(`${date}T${time}`);
  if (Number.isNaN(startAt.getTime())) throw reasonError("missing");
  const c = ctx.contact || {};
  const payload = {
    title,
    date,
    time,
    duration: String(duration),
    notes: String(input.notes || "").trim(),
    status: "scheduled",
    start_time: startAt.toISOString(),
    end_time: new Date(startAt.getTime() + duration * 60000).toISOString(),
    agency_id: ctx.agencyId || null,
    source: "local",
    contact_id: ctx.contactId,
    contact_name: `${c.first_name || ""} ${c.last_name || ""}`.trim() || "Contact", // i18n-ignore (saved record)
    contact_email: c.email || "",
    contact_phone: c.phone || "",
    // Owner column on the Calendars page.
    assigned_to: input.assignee?.email || ctx.fallbackAssigneeEmail || "",
    // The host (owner_uid) is the person it is assigned to; left out, the server makes the person booking it the host.
    ...(input.assignee?.id ? { owner_uid: input.assignee.id, assigned_user_name: input.assignee.name || "" } : {}),
    ...(input.calendarId ? { booking_calendar_id: input.calendarId, calendar_name: input.calendarName || "" } : {}),
    sub_account_id: accountId,
    created_date: new Date().toISOString(),
  };
  const row = await calAdd(accountId, "Appointment", payload);
  return { ...payload, ...(row || {}), id: row?.id };
}
