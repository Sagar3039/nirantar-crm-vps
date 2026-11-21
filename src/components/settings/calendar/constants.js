import { browserTimeZone, canonicalTimeZone } from "@/lib/localeDefaults";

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

// Stored timezone values (the label is shown as-is).
export const TIMEZONES = [
  { value: "GMT-05:00 America/New_York (EST)", label: "GMT-05:00 America/New_York (EST)" },
  { value: "GMT-06:00 America/Chicago (CST)", label: "GMT-06:00 America/Chicago (CST)" },
  { value: "GMT-07:00 America/Denver (MST)", label: "GMT-07:00 America/Denver (MST)" },
  { value: "GMT-08:00 America/Los_Angeles (PST)", label: "GMT-08:00 America/Los_Angeles (PST)" },
  { value: "GMT+00:00 Europe/London (GMT)", label: "GMT+00:00 Europe/London (GMT)" },
  { value: "GMT+01:00 Europe/Paris (CET)", label: "GMT+01:00 Europe/Paris (CET)" },
  { value: "GMT+02:00 Europe/Athens (EET)", label: "GMT+02:00 Europe/Athens (EET)" },
  { value: "GMT+04:00 Asia/Dubai (GST)", label: "GMT+04:00 Asia/Dubai (GST)" },
  { value: "GMT+05:30 Asia/Kolkata (IST)", label: "GMT+05:30 Asia/Kolkata (IST)" },
  { value: "GMT+08:00 Asia/Singapore (SGT)", label: "GMT+08:00 Asia/Singapore (SGT)" },
  { value: "GMT+09:00 Asia/Tokyo (JST)", label: "GMT+09:00 Asia/Tokyo (JST)" },
  { value: "GMT+10:00 Australia/Sydney (AEST)", label: "GMT+10:00 Australia/Sydney (AEST)" },
  { value: "GMT+00:00 UTC (UTC)", label: "GMT+00:00 UTC (UTC)" }
];

/**
 * Time zone for a schedule nobody has saved yet: the entry for the viewer's own zone, else India (the product's home
 * market). It used to be New York for everyone.
 */
export function defaultCalendarTimezone(zone = browserTimeZone()) {
  const tz = canonicalTimeZone(zone);
  const match = TIMEZONES.find((t) => t.value.split(" ")[1] === tz);
  return (match || TIMEZONES.find((t) => t.value.includes("Asia/Kolkata"))).value;
}

export const WEEK_DAYS = [
  { key: "Sun", label: "Sunday" },
  { key: "Mon", label: "Monday" },
  { key: "Tue", label: "Tuesday" },
  { key: "Wed", label: "Wednesday" },
  { key: "Thu", label: "Thursday" },
  { key: "Fri", label: "Friday" },
  { key: "Sat", label: "Saturday" }
];
