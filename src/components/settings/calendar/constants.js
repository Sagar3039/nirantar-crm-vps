// Relative import (not "@/"): tests/calendars-sweep.test.js loads this file in Node.
import { browserTimeZone, canonicalTimeZone, isValidTimeZone } from "../../../lib/localeDefaults.js";

// Time slots from 12:00 AM to 11:30 PM, every 30 minutes.
export const TIME_OPTIONS = [
  "12:00 AM", "12:30 AM", "01:00 AM", "01:30 AM", "02:00 AM", "02:30 AM",
  "03:00 AM", "03:30 AM", "04:00 AM", "04:30 AM", "05:00 AM", "05:30 AM",
  "06:00 AM", "06:30 AM", "07:00 AM", "07:30 AM", "08:00 AM", "08:30 AM",
  "09:00 AM", "09:30 AM", "10:00 AM", "10:30 AM", "11:00 AM", "11:30 AM",
  "12:00 PM", "12:30 PM", "01:00 PM", "01:30 PM", "02:00 PM", "02:30 PM",
  "03:00 PM", "03:30 PM", "04:00 PM", "04:30 PM", "05:00 PM", "05:30 PM",
  "06:00 PM", "06:30 PM", "07:00 PM", "07:30 PM", "08:00 PM", "08:30 PM",
  "09:00 PM", "09:30 PM", "10:00 PM", "10:30 PM", "11:00 PM", "11:30 PM"
];

// Stored timezone values (the label is shown as-is, in every language: zone names are data).
export const TIMEZONES = [
  { value: "GMT-05:00 America/New_York (EST)", label: "GMT-05:00 America/New_York (EST)" }, // i18n-ignore
  { value: "GMT-06:00 America/Chicago (CST)", label: "GMT-06:00 America/Chicago (CST)" }, // i18n-ignore
  { value: "GMT-07:00 America/Denver (MST)", label: "GMT-07:00 America/Denver (MST)" }, // i18n-ignore
  { value: "GMT-08:00 America/Los_Angeles (PST)", label: "GMT-08:00 America/Los_Angeles (PST)" }, // i18n-ignore
  { value: "GMT+00:00 Europe/London (GMT)", label: "GMT+00:00 Europe/London (GMT)" }, // i18n-ignore
  { value: "GMT+01:00 Europe/Paris (CET)", label: "GMT+01:00 Europe/Paris (CET)" }, // i18n-ignore
  { value: "GMT+02:00 Europe/Athens (EET)", label: "GMT+02:00 Europe/Athens (EET)" }, // i18n-ignore
  { value: "GMT+04:00 Asia/Dubai (GST)", label: "GMT+04:00 Asia/Dubai (GST)" }, // i18n-ignore
  { value: "GMT+05:30 Asia/Kolkata (IST)", label: "GMT+05:30 Asia/Kolkata (IST)" }, // i18n-ignore
  { value: "GMT+08:00 Asia/Singapore (SGT)", label: "GMT+08:00 Asia/Singapore (SGT)" }, // i18n-ignore
  { value: "GMT+09:00 Asia/Tokyo (JST)", label: "GMT+09:00 Asia/Tokyo (JST)" }, // i18n-ignore
  { value: "GMT+10:00 Australia/Sydney (AEST)", label: "GMT+10:00 Australia/Sydney (AEST)" }, // i18n-ignore
  { value: "GMT+00:00 UTC (UTC)", label: "GMT+00:00 UTC (UTC)" } // i18n-ignore
];

export const IST_SCHEDULE_ZONE = "GMT+05:30 Asia/Kolkata (IST)";
/** The value every unsaved schedule used to show (and many saved without touching it). */
export const LEGACY_DEFAULT_SCHEDULE_ZONE = "GMT-05:00 America/New_York (EST)";

/** "GMT-05:00 America/New_York (EST)" | "America/New_York" | "GMT+00:00 UTC (UTC)" -> IANA zone ("" when none). */
export function ianaOfScheduleZone(value) {
  const s = String(value || "").trim();
  if (!s) return "";
  const canon = canonicalTimeZone(s);
  if (isValidTimeZone(canon) && !/\s/.test(canon)) return canon;
  const m = /([A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+)/.exec(s);
  if (m && isValidTimeZone(m[1])) return canonicalTimeZone(m[1]);
  return /\bUTC\b/.test(s) ? "UTC" : "";
}

/**
 * Stored label for any IANA zone: the list entry when there is one, else one in the same shape
 * ("GMT+05:45 Asia/Kathmandu (GMT+5:45)") - the server reads the zone name out of it.
 */
export function scheduleZoneLabel(zone, at = new Date()) {
  const tz = canonicalTimeZone(zone);
  if (!isValidTimeZone(tz)) return "";
  const listed = TIMEZONES.find((t) => ianaOfScheduleZone(t.value) === tz);
  if (listed) return listed.value;
  let abbr = tz;
  let offsetMin = 0;
  try {
    abbr = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" }).formatToParts(at).find((p) => p.type === "timeZoneName")?.value || tz;
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(at);
    const g = (t) => Number(parts.find((p) => p.type === t)?.value);
    offsetMin = Math.round((Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute")) - Math.floor(at.getTime() / 60000) * 60000) / 60000);
  } catch {
    /* keep the defaults */
  }
  const sign = offsetMin < 0 ? "-" : "+";
  const abs = Math.abs(offsetMin);
  return `GMT${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")} ${tz} (${abbr})`;
}

/**
 * Time zone for a schedule nobody has saved yet: the first explicit candidate (the sub-account's zone), else the
 * viewer's own, else India (the product's home market). It used to be New York for everyone, and the calendar editor
 * fell back to New York for any browser zone missing from TIMEZONES - including "Asia/Calcutta", the name Chrome
 * reports on many Indian PCs.
 */
export function defaultCalendarTimezone(...zones) {
  const candidates = zones.length ? [...zones, browserTimeZone()] : [browserTimeZone()];
  for (const z of candidates) {
    const label = scheduleZoneLabel(z);
    if (label) return label;
  }
  return IST_SCHEDULE_ZONE;
}

/** `key` is stored in weekly_hours; the screen shows t(labelKey) (namespace "settings"). */
export const WEEK_DAYS = [
  { key: "Sun", labelKey: "calendar.week_days.sun" },
  { key: "Mon", labelKey: "calendar.week_days.mon" },
  { key: "Tue", labelKey: "calendar.week_days.tue" },
  { key: "Wed", labelKey: "calendar.week_days.wed" },
  { key: "Thu", labelKey: "calendar.week_days.thu" },
  { key: "Fri", labelKey: "calendar.week_days.fri" },
  { key: "Sat", labelKey: "calendar.week_days.sat" }
];

/** overrideError() (calendarModel) returns English sentences; screens show t(OVERRIDE_ERROR_KEYS[msg]) (namespace "settings"). */
export const OVERRIDE_ERROR_KEYS = {
  "Pick a date first.": "calendar.overrides.pick_date", // i18n-ignore
  "Pick a start and an end time.": "calendar.overrides.pick_times", // i18n-ignore
  "The end time must be after the start time.": "calendar.overrides.end_after_start", // i18n-ignore
};
