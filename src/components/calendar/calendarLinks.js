import { BRAND } from "../../lib/brand.js";
/** "Add to calendar" helpers shared by the booking confirmation and the appointment page. */
const stamp = (iso) => new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const esc = (s) => String(s ?? "").replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");

export function googleCalendarUrl({ title, start, end, details, location }) {
  const q = new URLSearchParams({ action: "TEMPLATE", text: title || "Appointment", dates: `${stamp(start)}/${stamp(end)}` });
  if (details) q.set("details", details);
  if (location) q.set("location", location);
  return `https://calendar.google.com/calendar/render?${q}`;
}

export function outlookCalendarUrl({ title, start, end, details, location }) {
  const q = new URLSearchParams({ path: "/calendar/action/compose", rru: "addevent", subject: title || "Appointment", startdt: new Date(start).toISOString(), enddt: new Date(end).toISOString() });
  if (details) q.set("body", details);
  if (location) q.set("location", location);
  return `https://outlook.live.com/calendar/0/deeplink/compose?${q}`;
}

export function buildIcs({ uid, title, start, end, details, location, url }) {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `PRODID:-//${BRAND.name}//Booking//EN`,
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${esc(uid || stamp(start))}@nirantarcrm`,
    `DTSTAMP:${stamp(new Date().toISOString())}`,
    `DTSTART:${stamp(start)}`,
    `DTEND:${stamp(end)}`,
    `SUMMARY:${esc(title || "Appointment")}`,
    details ? `DESCRIPTION:${esc(details)}` : null,
    location ? `LOCATION:${esc(location)}` : null,
    url ? `URL:${esc(url)}` : null,
    "STATUS:CONFIRMED",
    "END:VEVENT",
    "END:VCALENDAR",
  ]
    .filter(Boolean)
    .join("\r\n");
}

export function downloadIcs(event, filename = "appointment.ics") {
  const blob = new Blob([buildIcs(event)], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
