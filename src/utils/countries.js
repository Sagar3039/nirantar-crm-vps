// Country list with ISO codes, names, and dial codes.
// Used to auto-populate the sub-account phone country code based on address country.
import { browserTimeZone, canonicalTimeZone } from "../lib/localeDefaults.js";

export const COUNTRIES = [
  { code: "US", name: "United States", dialCode: "1" },
  { code: "CA", name: "Canada", dialCode: "1" },
  { code: "GB", name: "United Kingdom", dialCode: "44" },
  { code: "IN", name: "India", dialCode: "91" },
  { code: "AU", name: "Australia", dialCode: "61" },
  { code: "AE", name: "United Arab Emirates", dialCode: "971" },
  { code: "SA", name: "Saudi Arabia", dialCode: "966" },
  { code: "SG", name: "Singapore", dialCode: "65" },
  { code: "DE", name: "Germany", dialCode: "49" },
  { code: "FR", name: "France", dialCode: "33" },
  { code: "ES", name: "Spain", dialCode: "34" },
  { code: "IT", name: "Italy", dialCode: "39" },
  { code: "NL", name: "Netherlands", dialCode: "31" },
  { code: "BE", name: "Belgium", dialCode: "32" },
  { code: "CH", name: "Switzerland", dialCode: "41" },
  { code: "SE", name: "Sweden", dialCode: "46" },
  { code: "NO", name: "Norway", dialCode: "47" },
  { code: "DK", name: "Denmark", dialCode: "45" },
  { code: "FI", name: "Finland", dialCode: "358" },
  { code: "IE", name: "Ireland", dialCode: "353" },
  { code: "PT", name: "Portugal", dialCode: "351" },
  { code: "AT", name: "Austria", dialCode: "43" },
  { code: "PL", name: "Poland", dialCode: "48" },
  { code: "RU", name: "Russia", dialCode: "7" },
  { code: "UA", name: "Ukraine", dialCode: "380" },
  { code: "TR", name: "Turkey", dialCode: "90" },
  { code: "GR", name: "Greece", dialCode: "30" },
  { code: "CZ", name: "Czech Republic", dialCode: "420" },
  { code: "RO", name: "Romania", dialCode: "40" },
  { code: "HU", name: "Hungary", dialCode: "36" },
  { code: "ZA", name: "South Africa", dialCode: "27" },
  { code: "NG", name: "Nigeria", dialCode: "234" },
  { code: "EG", name: "Egypt", dialCode: "20" },
  { code: "KE", name: "Kenya", dialCode: "254" },
  { code: "MA", name: "Morocco", dialCode: "212" },
  { code: "JP", name: "Japan", dialCode: "81" },
  { code: "KR", name: "South Korea", dialCode: "82" },
  { code: "CN", name: "China", dialCode: "86" },
  { code: "HK", name: "Hong Kong", dialCode: "852" },
  { code: "TW", name: "Taiwan", dialCode: "886" },
  { code: "TH", name: "Thailand", dialCode: "66" },
  { code: "VN", name: "Vietnam", dialCode: "84" },
  { code: "ID", name: "Indonesia", dialCode: "62" },
  { code: "MY", name: "Malaysia", dialCode: "60" },
  { code: "PH", name: "Philippines", dialCode: "63" },
  { code: "PK", name: "Pakistan", dialCode: "92" },
  { code: "BD", name: "Bangladesh", dialCode: "880" },
  { code: "LK", name: "Sri Lanka", dialCode: "94" },
  { code: "NZ", name: "New Zealand", dialCode: "64" },
  { code: "MX", name: "Mexico", dialCode: "52" },
  { code: "BR", name: "Brazil", dialCode: "55" },
  { code: "AR", name: "Argentina", dialCode: "54" },
  { code: "CL", name: "Chile", dialCode: "56" },
  { code: "CO", name: "Colombia", dialCode: "57" },
  { code: "PE", name: "Peru", dialCode: "51" },
  { code: "VE", name: "Venezuela", dialCode: "58" },
  { code: "IL", name: "Israel", dialCode: "972" },
  { code: "IR", name: "Iran", dialCode: "98" },
  { code: "IQ", name: "Iraq", dialCode: "964" },
  { code: "JO", name: "Jordan", dialCode: "962" },
  { code: "LB", name: "Lebanon", dialCode: "961" },
  { code: "KW", name: "Kuwait", dialCode: "965" },
  { code: "QA", name: "Qatar", dialCode: "974" },
  { code: "BH", name: "Bahrain", dialCode: "973" },
  { code: "OM", name: "Oman", dialCode: "968" },
  { code: "YE", name: "Yemen", dialCode: "967" }
];

// i18n-ignore below: GMT offsets, IANA zone ids and zone abbreviations (the same in every language)
export const TIMEZONES = [
  { value: "Pacific/Midway", label: "GMT-11:00 Midway (SST)" }, // i18n-ignore
  { value: "Pacific/Honolulu", label: "GMT-10:00 Hawaii/Honolulu (HST)" }, // i18n-ignore
  { value: "America/Anchorage", label: "GMT-09:00 Alaska (AKST)" }, // i18n-ignore
  { value: "America/Los_Angeles", label: "GMT-08:00 America/Los_Angeles (PST)" }, // i18n-ignore
  { value: "America/Denver", label: "GMT-07:00 America/Denver (MST)" }, // i18n-ignore
  { value: "America/Chicago", label: "GMT-06:00 America/Chicago (CST)" }, // i18n-ignore
  { value: "America/New_York", label: "GMT-05:00 America/New_York (Eastern, EST/EDT)" }, // i18n-ignore
  { value: "America/Caracas", label: "GMT-04:30 America/Caracas (VEST)" }, // i18n-ignore
  { value: "America/Halifax", label: "GMT-04:00 America/Halifax (AST)" }, // i18n-ignore
  { value: "America/Sao_Paulo", label: "GMT-03:00 America/Sao_Paulo (BRT)" }, // i18n-ignore
  { value: "America/St_Johns", label: "GMT-03:30 America/St_Johns (NST)" }, // i18n-ignore
  { value: "Atlantic/Azores", label: "GMT-01:00 Atlantic/Azores (AZOT)" }, // i18n-ignore
  { value: "Europe/London", label: "GMT+00:00 Europe/London (GMT)" }, // i18n-ignore
  { value: "Europe/Paris", label: "GMT+01:00 Europe/Paris (CET)" }, // i18n-ignore
  { value: "Europe/Athens", label: "GMT+02:00 Europe/Athens (EET)" }, // i18n-ignore
  { value: "Europe/Moscow", label: "GMT+03:00 Europe/Moscow (MSK)" }, // i18n-ignore
  { value: "Asia/Tehran", label: "GMT+03:30 Asia/Tehran (IRST)" }, // i18n-ignore
  { value: "Asia/Dubai", label: "GMT+04:00 Asia/Dubai (GST)" }, // i18n-ignore
  { value: "Asia/Kabul", label: "GMT+04:30 Asia/Kabul (AFT)" }, // i18n-ignore
  { value: "Asia/Karachi", label: "GMT+05:00 Asia/Karachi (PKT)" }, // i18n-ignore
  { value: "Asia/Kolkata", label: "GMT+05:30 Asia/Kolkata (IST)" }, // i18n-ignore
  { value: "Asia/Kathmandu", label: "GMT+05:45 Asia/Kathmandu (NPT)" }, // i18n-ignore
  { value: "Asia/Dhaka", label: "GMT+06:00 Asia/Dhaka (BST)" }, // i18n-ignore
  { value: "Asia/Bangkok", label: "GMT+07:00 Asia/Bangkok (ICT)" }, // i18n-ignore
  { value: "Asia/Shanghai", label: "GMT+08:00 Asia/Shanghai (CST)" }, // i18n-ignore
  { value: "Asia/Tokyo", label: "GMT+09:00 Asia/Tokyo (JST)" }, // i18n-ignore
  { value: "Australia/Sydney", label: "GMT+10:00 Australia/Sydney (AEDT)" }, // i18n-ignore
  { value: "Pacific/Noumea", label: "GMT+11:00 Pacific/Noumea (NFT)" }, // i18n-ignore
  { value: "Pacific/Auckland", label: "GMT+12:00 Pacific/Auckland (NZST)" } // i18n-ignore
];

/**
 * Normalise a saved time zone to a valid IANA name. Legacy / alias values ("America/New_York_EDT" saved by older
 * builds, "Asia/Calcutta") map to the real zone. Nothing saved -> `fallback`, which defaults to the viewer's own
 * zone (it used to be America/New_York, so Indian agencies saw "EDT" everywhere).
 */
export function normalizeTimezone(tz, fallback = browserTimeZone()) {
  if (!tz || typeof tz !== "string") return fallback;
  return canonicalTimeZone(tz) || fallback;
}

/** The TIMEZONES options plus `tz` when it is a zone the list doesn't have (e.g. the browser's Europe/Berlin). */
export function timezoneOptionsWith(tz) {
  const zone = tz ? canonicalTimeZone(tz) : "";
  if (!zone || TIMEZONES.some((t) => t.value === zone)) return TIMEZONES;
  return [...TIMEZONES, { value: zone, label: zone.replace(/_/g, " ") }];
}

// Returns the dial code (with +) for a given country name or ISO code.
export function getDialCodeForCountry(countryValue) {
  if (!countryValue) return "";
  const c = COUNTRIES.find(
    (x) => x.name.toLowerCase() === String(countryValue).toLowerCase() ||
           x.code.toLowerCase() === String(countryValue).toLowerCase()
  );
  return c ? `+${c.dialCode}` : "";
}