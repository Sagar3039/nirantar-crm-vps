/**
 * Option lists for a contact's Country and Time Zone pickers (contact page, drawer, filters): every country by its
 * English name ("United States" first, as most sub-accounts are there) and every IANA time zone the browser knows.
 * Values are what is stored on the contact (lib/contactLocation.js reads both).
 */
import { COUNTRY_NAMES } from "./contactLocation.js";

const FIRST = ["United States", "Canada", "United Kingdom", "Australia", "India"];

export const CONTACT_COUNTRY_OPTIONS = Object.freeze([
  ...FIRST,
  ...Object.values(COUNTRY_NAMES).filter((n) => !FIRST.includes(n)).sort((a, b) => a.localeCompare(b)),
]);

const FALLBACK_ZONES = [
  "America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles", "America/Anchorage",
  "Pacific/Honolulu", "America/Toronto", "America/Vancouver", "Europe/London", "Europe/Paris", "Asia/Dubai", "Asia/Kolkata",
  "Asia/Singapore", "Australia/Sydney", "Pacific/Auckland", "UTC",
];

function allZones() {
  try {
    const list = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
    if (list.length) return [...new Set(["UTC", ...list])];
  } catch {
    /* older browser */
  }
  return FALLBACK_ZONES;
}

export const CONTACT_TIMEZONE_OPTIONS = Object.freeze(allZones());

/** The options with `value` added at the top when the list lacks it (an older or free-text stored value). */
export function withValue(options, value) {
  const v = String(value ?? "").trim();
  return !v || options.includes(v) ? options : [v, ...options];
}
