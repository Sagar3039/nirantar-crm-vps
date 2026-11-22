/**
 * Locale defaults for display: time zone, country, currency and phone examples.
 *
 * Rule everywhere: an explicit setting (sub-account / agency `timezone`, `business_currency`, a contact's country)
 * wins. Only when nothing is set do we fall back to the viewer's browser, and only when the browser can't tell us
 * either to the product's home market (India). Before this, unset values silently became America/New_York, "EDT"
 * and USD for Indian agencies.
 *
 * Pure: no DOM or Firebase, importable from Node tests.
 */

export const PRODUCT_DEFAULT_TIMEZONE = "Asia/Kolkata";
export const PRODUCT_DEFAULT_COUNTRY = "IN";

// Older builds and some browsers report names that are aliases (Chrome long returned "Asia/Calcutta") or not
// IANA at all ("America/New_York_EDT" was saved by an earlier settings form).
const TIMEZONE_ALIASES = {
  "Asia/Calcutta": "Asia/Kolkata",
  "America/New_York_EDT": "America/New_York",
  "Asia/Katmandu": "Asia/Kathmandu",
  "Asia/Saigon": "Asia/Ho_Chi_Minh",
};

export function canonicalTimeZone(tz) {
  if (typeof tz !== "string") return "";
  const t = tz.trim();
  return TIMEZONE_ALIASES[t] || t;
}

export function isValidTimeZone(tz) {
  if (!tz || typeof tz !== "string") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The viewer's own time zone (canonical IANA name), or the product default when the browser can't say. */
export function browserTimeZone() {
  try {
    const tz = canonicalTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
    if (isValidTimeZone(tz)) return tz;
  } catch {
    /* Intl unavailable */
  }
  return PRODUCT_DEFAULT_TIMEZONE;
}

/** First valid zone among the candidates (explicit settings, most specific first); else the browser's zone. */
export function resolveTimeZone(...candidates) {
  for (const c of candidates) {
    const tz = canonicalTimeZone(c);
    if (isValidTimeZone(tz)) return tz;
  }
  return browserTimeZone();
}

/** Short zone name for a column header: "IST" / "GMT+5:30" / "EDT" (depends on the locale's naming). */
export function timeZoneAbbr(tz, { date = new Date(), locale } = {}) {
  try {
    const parts = new Intl.DateTimeFormat(locale, { timeZone: tz, timeZoneName: "short" }).formatToParts(date);
    return parts.find((p) => p.type === "timeZoneName")?.value || tz;
  } catch {
    return "";
  }
}

/** "Nov 21, 2026, 3:07 PM" in the given zone; "" for empty / invalid dates. */
export function formatDateTimeInZone(value, tz, { locale = "en-US" } = {}) {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(typeof value?.toDate === "function" ? value.toDate() : value);
  if (Number.isNaN(d.getTime())) return "";
  const opts = { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" };
  try {
    return d.toLocaleString(locale, isValidTimeZone(tz) ? { ...opts, timeZone: tz } : opts);
  } catch {
    return d.toLocaleString(locale, opts);
  }
}

/**
 * The viewer's local calendar day of a moment as "YYYY-MM-DD" ("" for invalid input). Use it for day buckets:
 * `toISOString().slice(0, 10)` is the UTC day, which is a different day for part of every day in IST.
 */
export function localDayKey(value) {
  if (value === undefined || value === null || value === "") return "";
  const d = value instanceof Date ? value : new Date(typeof value?.toDate === "function" ? value.toDate() : value);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * A date-only value ("YYYY-MM-DD") as that calendar day at local midnight; other values as a Date (null if invalid).
 * `new Date("2026-11-22")` is UTC midnight, i.e. the 21st anywhere west of UTC.
 */
export function parseCalendarDay(value) {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    const [y, m, d] = value.trim().split("-").map(Number);
    return new Date(y, m - 1, d);
  }
  if (value === undefined || value === null || value === "") return null;
  const d = value instanceof Date ? value : new Date(typeof value?.toDate === "function" ? value.toDate() : value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/* ------------------------------------------------------------------ country ------------------------------------------------------------------ */

const COUNTRY_BY_ZONE = {
  "Asia/Kolkata": "IN",
  "Europe/London": "GB",
  "Asia/Dubai": "AE",
  "Asia/Singapore": "SG",
  "Asia/Riyadh": "SA",
  "Asia/Kathmandu": "NP",
  "Asia/Dhaka": "BD",
  "Asia/Colombo": "LK",
  "Asia/Karachi": "PK",
  "Pacific/Auckland": "NZ",
  "Africa/Johannesburg": "ZA",
  "America/Toronto": "CA",
  "America/Vancouver": "CA",
};

/**
 * Best guess at the viewer's country (ISO code). Time zone first: Indian users often run an en-US browser but
 * always sit in Asia/Kolkata. Then the language's region ("en-GB" -> GB). Then the product's home market.
 */
export function guessCountryCode({ timeZone, language } = {}) {
  const tz = canonicalTimeZone(timeZone || browserTimeZone());
  if (COUNTRY_BY_ZONE[tz]) return COUNTRY_BY_ZONE[tz];
  if (/^America\/(New_York|Chicago|Denver|Los_Angeles|Phoenix|Anchorage|Detroit)$/.test(tz) || tz === "Pacific/Honolulu") return "US";
  if (tz.startsWith("Australia/")) return "AU";
  let lang = language;
  if (lang === undefined) {
    try { lang = typeof navigator !== "undefined" ? navigator.language : ""; } catch { lang = ""; }
  }
  const region = /^[a-z]{2,3}[-_]([A-Za-z]{2})\b/.exec(String(lang || ""))?.[1];
  if (region) return region.toUpperCase();
  return PRODUCT_DEFAULT_COUNTRY;
}

/* ----------------------------------------------------------------- currency ----------------------------------------------------------------- */

const EURO = ["DE", "FR", "IT", "ES", "NL", "IE", "BE", "AT", "PT", "FI", "GR", "LU"];
const CURRENCY_BY_COUNTRY = {
  IN: "INR", US: "USD", CA: "CAD", GB: "GBP", AU: "AUD", NZ: "NZD", AE: "AED", SA: "SAR", SG: "SGD", ZA: "ZAR",
  JP: "JPY", NP: "NPR", BD: "BDT", LK: "LKR", PK: "PKR", MY: "MYR", PH: "PHP", ID: "IDR",
  ...Object.fromEntries(EURO.map((c) => [c, "EUR"])),
};
const COUNTRY_CODE_BY_NAME = {
  india: "IN", "united states": "US", usa: "US", "united states of america": "US", canada: "CA",
  "united kingdom": "GB", uk: "GB", australia: "AU", "new zealand": "NZ", "united arab emirates": "AE", uae: "AE",
  "saudi arabia": "SA", singapore: "SG", "south africa": "ZA", japan: "JP", nepal: "NP", bangladesh: "BD",
  "sri lanka": "LK", pakistan: "PK", malaysia: "MY", philippines: "PH", indonesia: "ID", germany: "DE", france: "FR",
  italy: "IT", spain: "ES", netherlands: "NL", ireland: "IE", belgium: "BE", austria: "AT", portugal: "PT",
  finland: "FI", greece: "GR", luxembourg: "LU",
};

/** "India" / "IN" -> "INR"; null when the country is unknown. */
export function currencyForCountry(country) {
  const raw = String(country || "").trim();
  if (!raw) return null;
  const code = raw.length === 2 ? raw.toUpperCase() : COUNTRY_CODE_BY_NAME[raw.toLowerCase()];
  return (code && CURRENCY_BY_COUNTRY[code]) || null;
}

/** The currency to assume when an account has none saved: the viewer's country's, else INR. */
export function defaultCurrency(env) {
  return currencyForCountry(guessCountryCode(env)) || "INR";
}

/**
 * Currency of an account / agency document: its saved `business_currency` / `currency` wins, then the currency of
 * its country, then the viewer's.
 */
export function currencyForAccount(account, env) {
  const saved = String(account?.business_currency || account?.currency || "").trim().toUpperCase();
  if (/^[A-Z]{3}$/.test(saved)) return saved;
  return currencyForCountry(account?.country) || defaultCurrency(env);
}

/* ------------------------------------------------------------------- phone ------------------------------------------------------------------- */

const PHONE_EXAMPLES = {
  IN: { dial: "91", national: "98765 43210" },
  US: { dial: "1", national: "201 555 0123" },
  CA: { dial: "1", national: "506 234 5678" },
  GB: { dial: "44", national: "7400 123456" },
  AU: { dial: "61", national: "412 345 678" },
  AE: { dial: "971", national: "50 123 4567" },
  SG: { dial: "65", national: "8123 4567" },
  SA: { dial: "966", national: "51 234 5678" },
  NZ: { dial: "64", national: "21 123 4567" },
  NP: { dial: "977", national: "984 1234567" },
  BD: { dial: "880", national: "1812 345678" },
};

/** Example national number for a country's phone field ("98765 43210" for IN); "Phone number" when unknown. */
export function phoneExample(countryCode) {
  return PHONE_EXAMPLES[String(countryCode || "").toUpperCase()]?.national || "Phone number";
}

/** Example full international number for free-text phone fields ("+91 98765 43210"). */
export function phoneExampleE164(countryCode = guessCountryCode()) {
  const ex = PHONE_EXAMPLES[String(countryCode || "").toUpperCase()] || PHONE_EXAMPLES[PRODUCT_DEFAULT_COUNTRY];
  return `+${ex.dial} ${ex.national}`;
}

/* ------------------------------------------------------------ contact form defaults ------------------------------------------------------------ */

const COUNTRY_NAME_BY_CODE = { IN: "India", US: "United States", GB: "United Kingdom", CA: "Canada", AU: "Australia", DE: "Germany", FR: "France" };

/**
 * Defaults for a contact that has no country / time zone saved: the viewer's own (an Indian team gets India and IST),
 * picked from the form's option lists so the select shows it. The lists use "Asia/Calcutta" for IST.
 */
export function contactFormDefaults({ timezones = [], countries = [], timeZone, language } = {}) {
  const code = guessCountryCode({ timeZone, language });
  const name = COUNTRY_NAME_BY_CODE[code];
  const country = name && countries.includes(name) ? name : "";
  const tz = canonicalTimeZone(timeZone || browserTimeZone());
  const timezone = timezones.find((option) => canonicalTimeZone(option) === tz) || "";
  return { country, timezone };
}
