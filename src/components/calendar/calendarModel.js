/**
 * Pure helpers for the calendar screens (Calendars page, Settings > Calendars, booking pages), unit tested in
 * tests/calendars-sweep.test.js. No React / Firebase here; relative imports only (the tests load this in Node).
 */
import { canonicalTimeZone, isValidTimeZone, PRODUCT_DEFAULT_TIMEZONE } from "../../lib/localeDefaults.js";
import { ianaOfScheduleZone } from "../settings/calendar/constants.js";

const MIN = 60000;

/** "09:30 AM" | "9:30 pm" | "17:00" -> minutes after midnight, or null. */
export function minutesOf(value) {
  const s = String(value || "").trim();
  let m = /^(\d{1,2}):(\d{2})\s*([AaPp][Mm])$/.exec(s);
  if (m) return ((Number(m[1]) % 12) + (/p/i.test(m[3]) ? 12 : 0)) * 60 + Number(m[2]);
  m = /^(\d{1,2}):(\d{2})$/.exec(s);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/**
 * Date-specific hours: "" when fine, else the message to show. The server reads an end at or before the start as no
 * hours at all, so such an override silently blocked the whole day. "12:00 AM" as the end means midnight (end of day).
 */
export function overrideError({ date, unavailable, startTime, endTime } = {}) {
  if (!date) return "Pick a date first.";
  if (unavailable) return "";
  const s = minutesOf(startTime);
  let e = minutesOf(endTime);
  if (s === null || e === null) return "Pick a start and an end time.";
  if (e === 0) e = 24 * 60;
  return e > s ? "" : "The end time must be after the start time.";
}

/** Offset (minutes east of UTC) of a zone at an instant. */
export function zoneOffsetMinutes(tz, at = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(at);
  const g = (t) => Number(parts.find((p) => p.type === t)?.value);
  return Math.round((Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute")) - Math.floor(at.getTime() / MIN) * MIN) / MIN);
}

/**
 * The schedule's hours are in a different zone from the sub-account's: what 8:00 AM in the schedule is in the
 * account's zone ({ scheduleZone, accountZone, example }), or null when they agree / either is unknown.
 * Shown next to the time zone so "New York by accident" is visible before contacts book at 6:30 PM.
 */
export function zoneMismatch(scheduleZoneValue, accountZoneValue, at = new Date()) {
  const scheduleZone = ianaOfScheduleZone(scheduleZoneValue);
  const accountZone = canonicalTimeZone(accountZoneValue || "");
  if (!scheduleZone || !isValidTimeZone(accountZone) || scheduleZone === accountZone) return null;
  const diff = zoneOffsetMinutes(accountZone, at) - zoneOffsetMinutes(scheduleZone, at);
  if (diff === 0) return null;
  const eight = (((8 * 60 + diff) % 1440) + 1440) % 1440;
  const h = Math.floor(eight / 60);
  const example = `${h % 12 || 12}:${String(eight % 60).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`;
  return { scheduleZone, accountZone, example };
}

// ---------------------------------------------------------------- appointments ----

const READ_ONLY_SOURCES = new Set(["calendly", "calcom"]);
export const isReadOnlySource = (src) => READ_ONLY_SOURCES.has(src);

/** Upcoming = not cancelled and not started. The rail counted cancelled bookings as "N scheduled". */
export function upcomingAppointments(list, now = Date.now()) {
  return (list || [])
    .filter((a) => a && a.status !== "cancelled" && new Date(a.start_time).getTime() >= now)
    .sort((a, b) => new Date(a.start_time) - new Date(b.start_time));
}

/**
 * Extra fields when staff move an appointment to another time (edit dialog or drag): reminders start over for the
 * new time and the move is recorded. Without this, a 24 h reminder already sent for the old time meant none for the
 * new one, and reminders for the old time could still fire. {} when the start did not change.
 */
export function movedFields(before, nextStartIso, nowIso = new Date().toISOString()) {
  const prev = new Date(before?.start_time || 0).getTime();
  const next = new Date(nextStartIso).getTime();
  if (!before?.start_time || !Number.isFinite(next) || prev === next) return {};
  return { previous_start_time: before.start_time, rescheduled_at: nowIso, reminders_sent: {} };
}

/** Drag and drop: whether this appointment can be moved in the calendar view. */
export function canDragAppointment(appt) {
  return Boolean(appt?.id && appt.start_time && !isReadOnlySource(appt.source) && appt.status !== "cancelled" && !appt.all_day && appt.sync_display !== "muted");
}

/**
 * New { start_time, end_time } (ISO) for an appointment dropped on a calendar cell, keeping its length.
 * day: local Date of the target day; hour: target hour (week / day grids) or undefined (month grid keeps the
 * appointment's own time of day, like GHL). Returns null when nothing would change.
 */
export function dropTimes(appt, day, hour) {
  const start = new Date(appt?.start_time);
  if (Number.isNaN(start.getTime()) || !(day instanceof Date)) return null;
  const end = new Date(appt.end_time || appt.start_time);
  const length = Math.max(0, end.getTime() - start.getTime());
  const next = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour ?? start.getHours(), hour === undefined ? start.getMinutes() : 0, 0, 0);
  if (next.getTime() === start.getTime()) return null;
  return { start_time: next.toISOString(), end_time: new Date(next.getTime() + length).toISOString() };
}

// ---------------------------------------------------------------- booking pages ----

/**
 * Visitor zone for a booking page: a valid ?tz= wins, else the browser's (canonical: "Asia/Calcutta" -> "Asia/Kolkata"),
 * else India. An invalid ?tz= used to be sent to the server and shown as the zone name.
 */
export function bookingPageTimezone(param, browserZone) {
  const p = canonicalTimeZone(param || "");
  if (p && isValidTimeZone(p)) return p;
  const b = canonicalTimeZone(browserZone || "");
  return b && isValidTimeZone(b) ? b : PRODUCT_DEFAULT_TIMEZONE;
}

/** Booking errors after which the visitor must pick another time (the slot is gone): back to the time picker. */
export const isSlotGoneMessage = (msg) => /no longer available|just booked/i.test(String(msg || ""));
