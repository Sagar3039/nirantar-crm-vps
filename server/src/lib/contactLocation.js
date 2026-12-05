/**
 * THE rule for a contact's country and time zone (owner, 2026-12: "the default should be as the sub-account's
 * location, timezone"; GoHighLevel never shows the viewer's own locale for a contact). In order:
 *
 *   1. the contact's own stored value (a time zone written "GMT-5 US/Eastern (EST)" is read as America/New_York);
 *   2. else inferred from the contact's own address / phone:
 *        a US state (name or abbreviation) -> United States and that state's main zone (Florida -> America/New_York,
 *        Texas -> America/Chicago, California -> America/Los_Angeles, Arizona -> America/Phoenix); likewise Canadian
 *        provinces and Australian states;
 *        the contact's own country -> its zone (a country with one zone, or its main zone);
 *        a phone written with a country code ("+44 ...") -> that country;
 *   3. else the sub-account's: its time zone (`timezone`), its country (`country`, else `phone_country_code`, else the
 *      country of its time zone).
 * NEVER the viewer's browser or locale.
 *
 * TIME ZONE is different (owner, 2026-12-05): a contact's time zone is the SUB-ACCOUNT's time zone, whatever its
 * country or state. Only the contact's own stored value wins (an uploaded file's mapped time zone column, or a zone
 * picked by hand). State / country inference is used only when the sub-account has no time zone at all.
 *
 *   effectiveContactLocation(contact, subAccount) -> { country, countryCode, timezone, countrySource, timezoneSource }
 *        sources: "contact" | "state" | "country" | "phone" | "sub_account" | null
 *   locationFill(contact, subAccount) -> { country?, timezone? }   the values to SAVE for a contact's blanks (never an
 *        explicit value); used by import, Add Contact, forms / lead ads, the API and the backfill job
 *   normalizeTimeZone(value) -> IANA name or ""      countryCode(value) -> ISO code or null      countryName(code)
 *   subAccountLocation(sub) -> { country, countryCode, timezone, dialCode }   dialCode: the calling code a phone
 *        written without "+" is read with (its phone country code setting, else its country's; lib/phoneDefault.js)
 *
 * Pure (no DOM, no database): src/lib/contactLocation.js and server/src/lib/contactLocation.js are the same file
 * (server/test/contact-location.test.js keeps them equal).
 */
import { canonicalZone, regionForTimezone, mainZoneForCountry, countryForDialCode, dialCodeForCountry } from "./timezoneRegion.js";

/* ---- countries ------------------------------------------------------------------------------------------------- */

const COUNTRY_TABLE =
  "AD:Andorra|AE:United Arab Emirates|AF:Afghanistan|AG:Antigua & Barbuda|AI:Anguilla|AL:Albania|AM:Armenia|" +
  "AO:Angola|AQ:Antarctica|AR:Argentina|AS:American Samoa|AT:Austria|AU:Australia|AW:Aruba|AX:Åland Islands|" +
  "AZ:Azerbaijan|BA:Bosnia & Herzegovina|BB:Barbados|BD:Bangladesh|BE:Belgium|BF:Burkina Faso|BG:Bulgaria|" +
  "BH:Bahrain|BI:Burundi|BJ:Benin|BL:St. Barthélemy|BM:Bermuda|BN:Brunei|BO:Bolivia|BR:Brazil|BS:Bahamas|" +
  "BT:Bhutan|BV:Bouvet Island|BW:Botswana|BY:Belarus|BZ:Belize|CA:Canada|CC:Cocos (Keeling) Islands|" +
  "CD:Congo (DRC)|CF:Central African Republic|CG:Congo|CH:Switzerland|CI:Côte d'Ivoire|CK:Cook Islands|CL:Chile|" +
  "CM:Cameroon|CN:China|CO:Colombia|CR:Costa Rica|CU:Cuba|CV:Cape Verde|CW:Curaçao|CX:Christmas Island|CY:Cyprus|" +
  "CZ:Czechia|DE:Germany|DJ:Djibouti|DK:Denmark|DM:Dominica|DO:Dominican Republic|DZ:Algeria|EC:Ecuador|" +
  "EE:Estonia|EG:Egypt|EH:Western Sahara|ER:Eritrea|ES:Spain|ET:Ethiopia|FI:Finland|FJ:Fiji|FK:Falkland Islands|" +
  "FM:Micronesia|FO:Faroe Islands|FR:France|GA:Gabon|GB:United Kingdom|GD:Grenada|GE:Georgia|GF:French Guiana|" +
  "GG:Guernsey|GH:Ghana|GI:Gibraltar|GL:Greenland|GM:Gambia|GN:Guinea|GP:Guadeloupe|GQ:Equatorial Guinea|" +
  "GR:Greece|GS:South Georgia & South Sandwich Islands|GT:Guatemala|GU:Guam|GW:Guinea-Bissau|GY:Guyana|" +
  "HK:Hong Kong|HM:Heard & McDonald Islands|HN:Honduras|HR:Croatia|HT:Haiti|HU:Hungary|ID:Indonesia|IE:Ireland|" +
  "IL:Israel|IM:Isle of Man|IN:India|IO:British Indian Ocean Territory|IQ:Iraq|IR:Iran|IS:Iceland|IT:Italy|" +
  "JE:Jersey|JM:Jamaica|JO:Jordan|JP:Japan|KE:Kenya|KG:Kyrgyzstan|KH:Cambodia|KI:Kiribati|KM:Comoros|" +
  "KN:St. Kitts & Nevis|KP:North Korea|KR:South Korea|KW:Kuwait|KY:Cayman Islands|KZ:Kazakhstan|LA:Laos|" +
  "LB:Lebanon|LC:St. Lucia|LI:Liechtenstein|LK:Sri Lanka|LR:Liberia|LS:Lesotho|LT:Lithuania|LU:Luxembourg|" +
  "LV:Latvia|LY:Libya|MA:Morocco|MC:Monaco|MD:Moldova|ME:Montenegro|MF:St. Martin|MG:Madagascar|" +
  "MH:Marshall Islands|MK:North Macedonia|ML:Mali|MM:Myanmar|MN:Mongolia|MO:Macau|MP:Northern Mariana Islands|" +
  "MQ:Martinique|MR:Mauritania|MS:Montserrat|MT:Malta|MU:Mauritius|MV:Maldives|MW:Malawi|MX:Mexico|MY:Malaysia|" +
  "MZ:Mozambique|NA:Namibia|NC:New Caledonia|NE:Niger|NF:Norfolk Island|NG:Nigeria|NI:Nicaragua|NL:Netherlands|" +
  "NO:Norway|NP:Nepal|NR:Nauru|NU:Niue|NZ:New Zealand|OM:Oman|PA:Panama|PE:Peru|PF:French Polynesia|" +
  "PG:Papua New Guinea|PH:Philippines|PK:Pakistan|PL:Poland|PM:St. Pierre & Miquelon|PN:Pitcairn Islands|" +
  "PR:Puerto Rico|PS:Palestine|PT:Portugal|PW:Palau|PY:Paraguay|QA:Qatar|RE:Réunion|RO:Romania|RS:Serbia|" +
  "RU:Russia|RW:Rwanda|SA:Saudi Arabia|SB:Solomon Islands|SC:Seychelles|SD:Sudan|SE:Sweden|SG:Singapore|" +
  "SH:St. Helena|SI:Slovenia|SJ:Svalbard & Jan Mayen|SK:Slovakia|SL:Sierra Leone|SM:San Marino|SN:Senegal|" +
  "SO:Somalia|SR:Suriname|SS:South Sudan|ST:São Tomé & Príncipe|SV:El Salvador|SX:Sint Maarten|SY:Syria|" +
  "SZ:Eswatini|TC:Turks & Caicos Islands|TD:Chad|TF:French Southern Territories|TG:Togo|TH:Thailand|" +
  "TJ:Tajikistan|TK:Tokelau|TL:Timor-Leste|TM:Turkmenistan|TN:Tunisia|TO:Tonga|TR:Türkiye|TT:Trinidad & Tobago|" +
  "TV:Tuvalu|TW:Taiwan|TZ:Tanzania|UA:Ukraine|UG:Uganda|UM:U.S. Outlying Islands|" +
  "US:United States|UY:Uruguay|UZ:Uzbekistan|VA:Vatican City|VC:St. Vincent & Grenadines|VE:Venezuela|" +
  "VG:British Virgin Islands|VI:U.S. Virgin Islands|VN:Vietnam|VU:Vanuatu|WF:Wallis & Futuna|WS:Samoa|YE:Yemen|" +
  "YT:Mayotte|ZA:South Africa|ZM:Zambia|ZW:Zimbabwe|";

/** ISO code -> English name ("US" -> "United States"). */
export const COUNTRY_NAMES = Object.freeze(Object.fromEntries(
  COUNTRY_TABLE.split("|").filter(Boolean).map((e) => { const i = e.indexOf(":"); return [e.slice(0, i), e.slice(i + 1)]; }),
));

const key = (v) => String(v ?? "").trim().toLowerCase().replace(/[.’']/g, "").replace(/&/g, "and").replace(/[\s_-]+/g, " ");

/** Other ways a country is written. */
const COUNTRY_ALIASES = {
  usa: "US", us: "US", "u s": "US", "u s a": "US", america: "US", "united states of america": "US", "the united states": "US",
  uk: "GB", "great britain": "GB", britain: "GB", england: "GB", scotland: "GB", wales: "GB", "northern ireland": "GB",
  uae: "AE", emirates: "AE", "republic of india": "IN", bharat: "IN", "south korea": "KR", korea: "KR", "hong kong": "HK",
  "czech republic": "CZ", holland: "NL", "the netherlands": "NL", "russian federation": "RU", "viet nam": "VN",
  "ivory coast": "CI", "cote divoire": "CI", burma: "MM", macao: "MO", "democratic republic of the congo": "CD",
  "republic of the congo": "CG", turkiye: "TR", swaziland: "SZ", "east timor": "TL", "cape verde": "CV",
};
const BY_NAME = new Map([
  ...Object.entries(COUNTRY_NAMES).map(([c, n]) => [key(n), c]),
  ...Object.entries(COUNTRY_ALIASES),
]);

/** "United States" / "USA" / "us" / "US" -> "US"; null when not a country. */
export function countryCode(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  if (/^[A-Za-z]{2}$/.test(raw) && COUNTRY_NAMES[raw.toUpperCase()]) return raw.toUpperCase();
  return BY_NAME.get(key(raw)) || null;
}

/** "US" -> "United States"; "" when unknown. */
export function countryName(code) {
  return COUNTRY_NAMES[String(code || "").toUpperCase()] || "";
}

/* ---- time zones ------------------------------------------------------------------------------------------------ */

const ZONE_WORDS = {
  est: "America/New_York", edt: "America/New_York", et: "America/New_York", eastern: "America/New_York", "eastern time": "America/New_York",
  cst: "America/Chicago", cdt: "America/Chicago", ct: "America/Chicago", central: "America/Chicago", "central time": "America/Chicago",
  mst: "America/Denver", mdt: "America/Denver", mt: "America/Denver", mountain: "America/Denver", "mountain time": "America/Denver",
  pst: "America/Los_Angeles", pdt: "America/Los_Angeles", pt: "America/Los_Angeles", pacific: "America/Los_Angeles", "pacific time": "America/Los_Angeles",
  akst: "America/Anchorage", hst: "Pacific/Honolulu", ist: "Asia/Kolkata", "india standard time": "Asia/Kolkata",
  gmt: "UTC", utc: "UTC", bst: "Europe/London", aest: "Australia/Sydney", awst: "Australia/Perth",
};

const validZone = (tz) => {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

/**
 * A stored / imported time zone as an IANA name: "America/New_York", "US/Eastern", "GMT-5 US/Eastern (EST)",
 * "(GMT-05:00) America/New_York", "EST", "Asia/Calcutta" (-> "Asia/Kolkata"). "" when it can't be read.
 */
export function normalizeTimeZone(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  const direct = canonicalZone(raw);
  if (direct.includes("/") && validZone(direct)) return direct;
  if (/^(utc|gmt|etc\/utc)$/i.test(raw)) return "UTC";
  const named = raw.match(/[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+/g) || [];
  for (const n of named) {
    const z = canonicalZone(n);
    if (validZone(z)) return z;
  }
  const words = key(raw.replace(/\(.*?\)/g, " ").replace(/(gmt|utc)\s*[+-]\s*\d{1,2}(:?\d{2})?/gi, " "));
  if (ZONE_WORDS[words]) return ZONE_WORDS[words];
  const paren = /\(([A-Za-z ]+)\)/.exec(raw)?.[1];
  if (paren && ZONE_WORDS[key(paren)]) return ZONE_WORDS[key(paren)];
  return "";
}

/* ---- states / provinces ---------------------------------------------------------------------------------------- */

const NY = "America/New_York";
const CHI = "America/Chicago";
const DEN = "America/Denver";
const LA = "America/Los_Angeles";
/** [abbreviation, name, main zone] (multi-zone states: the zone most of their people live in). */
const US_STATES = [
  ["AL", "Alabama", CHI], ["AK", "Alaska", "America/Anchorage"], ["AZ", "Arizona", "America/Phoenix"], ["AR", "Arkansas", CHI],
  ["CA", "California", LA], ["CO", "Colorado", DEN], ["CT", "Connecticut", NY], ["DE", "Delaware", NY], ["DC", "District of Columbia", NY],
  ["FL", "Florida", NY], ["GA", "Georgia", NY], ["HI", "Hawaii", "Pacific/Honolulu"], ["ID", "Idaho", DEN], ["IL", "Illinois", CHI],
  ["IN", "Indiana", NY], ["IA", "Iowa", CHI], ["KS", "Kansas", CHI], ["KY", "Kentucky", NY], ["LA", "Louisiana", CHI], ["ME", "Maine", NY],
  ["MD", "Maryland", NY], ["MA", "Massachusetts", NY], ["MI", "Michigan", NY], ["MN", "Minnesota", CHI], ["MS", "Mississippi", CHI],
  ["MO", "Missouri", CHI], ["MT", "Montana", DEN], ["NE", "Nebraska", CHI], ["NV", "Nevada", LA], ["NH", "New Hampshire", NY],
  ["NJ", "New Jersey", NY], ["NM", "New Mexico", DEN], ["NY", "New York", NY], ["NC", "North Carolina", NY], ["ND", "North Dakota", CHI],
  ["OH", "Ohio", NY], ["OK", "Oklahoma", CHI], ["OR", "Oregon", LA], ["PA", "Pennsylvania", NY], ["RI", "Rhode Island", NY],
  ["SC", "South Carolina", NY], ["SD", "South Dakota", CHI], ["TN", "Tennessee", CHI], ["TX", "Texas", CHI], ["UT", "Utah", DEN],
  ["VT", "Vermont", NY], ["VA", "Virginia", NY], ["WA", "Washington", LA], ["WV", "West Virginia", NY], ["WI", "Wisconsin", CHI],
  ["WY", "Wyoming", DEN], ["PR", "Puerto Rico", "America/Puerto_Rico"],
];
const CA_PROVINCES = [
  ["AB", "Alberta", "America/Edmonton"], ["BC", "British Columbia", "America/Vancouver"], ["MB", "Manitoba", "America/Winnipeg"],
  ["NB", "New Brunswick", "America/Halifax"], ["NL", "Newfoundland and Labrador", "America/St_Johns"], ["NS", "Nova Scotia", "America/Halifax"],
  ["NT", "Northwest Territories", "America/Edmonton"], ["NU", "Nunavut", "America/Toronto"], ["ON", "Ontario", "America/Toronto"],
  ["PE", "Prince Edward Island", "America/Halifax"], ["QC", "Quebec", "America/Toronto"], ["SK", "Saskatchewan", "America/Regina"],
  ["YT", "Yukon", "America/Whitehorse"],
];
const AU_STATES = [
  ["NSW", "New South Wales", "Australia/Sydney"], ["VIC", "Victoria", "Australia/Melbourne"], ["QLD", "Queensland", "Australia/Brisbane"],
  ["SA", "South Australia", "Australia/Adelaide"], ["WA", "Western Australia", "Australia/Perth"], ["TAS", "Tasmania", "Australia/Hobart"],
  ["NT", "Northern Territory", "Australia/Darwin"], ["ACT", "Australian Capital Territory", "Australia/Sydney"],
];
const EXTRA_STATE_NAMES = {
  US: { "washington dc": "DC", "washington d c": "DC", "d c": "DC", "new york state": "NY", "n y": "NY" },
  CA: { newfoundland: "NL", labrador: "NL", "pei": "PE", "québec": "QC", "nfld": "NL" },
  AU: { "n s w": "NSW", victoria: "VIC", queensland: "QLD" },
};
const stateIndex = (country, list) => {
  const m = new Map();
  for (const [abbr, name, zone] of list) {
    m.set(key(abbr), { country, state: abbr, zone });
    m.set(key(name), { country, state: abbr, zone });
  }
  for (const [alias, abbr] of Object.entries(EXTRA_STATE_NAMES[country] || {})) {
    const hit = m.get(key(abbr));
    if (hit) m.set(key(alias), hit);
  }
  return m;
};
const STATES = { US: stateIndex("US", US_STATES), CA: stateIndex("CA", CA_PROVINCES), AU: stateIndex("AU", AU_STATES) };

/**
 * A state / province as { country, state, zone }, or null. `country` (ISO) narrows the search; without it the
 * sub-account's country is tried first ("WA" in an Australian sub-account is Western Australia), then US, CA, AU.
 */
export function stateLocation(state, { country = null, prefer = null } = {}) {
  const k = key(state);
  if (!k) return null;
  if (country) return STATES[country]?.get(k) || null;
  const order = [...new Set([prefer, "US", "CA", "AU"].filter((c) => c && STATES[c]))];
  for (const c of order) {
    const hit = STATES[c].get(k);
    if (hit) return hit;
  }
  return null;
}

/* ---- phone ----------------------------------------------------------------------------------------------------- */

/** The country of a phone written with its country code ("+44 20 ..." -> "GB"); "+1" is the sub-account's when it is US / CA. */
export function phoneCountry(phone, { prefer = null } = {}) {
  const s = String(phone ?? "").trim();
  if (!/^(\+|00)/.test(s)) return null;
  const digits = s.replace(/\D/g, "").replace(/^00/, "");
  if (digits.length < 8) return null;
  for (const len of [1, 2, 3]) {
    const c = countryForDialCode(digits.slice(0, len));
    if (!c) continue;
    if (c === "US" && (prefer === "CA" || prefer === "US")) return prefer;
    return c;
  }
  return null;
}

/* ---- the rule -------------------------------------------------------------------------------------------------- */

const text = (v) => (typeof v === "string" ? v.trim() : v === null || v === undefined ? "" : String(v).trim());

/** The sub-account's own location: { country (name), countryCode, timezone, dialCode } (blank parts are ""/null). */
export function subAccountLocation(sub) {
  const s = sub || {};
  const data = s.data && typeof s.data === "object" ? s.data : s.doc && typeof s.doc === "object" ? s.doc : {};
  const timezone = normalizeTimeZone(s.timezone || s.time_zone || data.timezone || "");
  const dialField = [s.phone_country_code, data.phone_country_code, s.country_code, data.country_code, s.settings?.default_country_code, data.settings?.default_country_code]
    .map((v) => String(v ?? "").trim()).find((v) => /^\+?\d{1,4}$/.test(v)) || "";
  const dial = dialField.replace(/\D/g, "");
  const fromDial = dial ? countryForDialCode(dial) : null;
  const code = countryCode(s.country || data.country) || countryCode(s.country_code || data.country_code) || fromDial || regionForTimezone(timezone)?.country || null;
  return { country: code ? countryName(code) || code : "", countryCode: code, timezone, dialCode: dial || (code ? dialCodeForCountry(code) : "") || "" };
}

/**
 * The contact's effective country and time zone by the rule in the file comment.
 * `contact`: document shape (country, timezone, state, phone at the top level; an `address` object is read too).
 */
export function effectiveContactLocation(contact, sub) {
  const c = contact || {};
  const addr = c.address && typeof c.address === "object" ? c.address : {};
  const own = (k) => text(c[k] ?? addr[k]);
  const home = sub && sub.countryCode !== undefined && sub.timezone !== undefined && !sub.id ? sub : subAccountLocation(sub);

  const storedCountry = own("country");
  const storedTz = own("timezone");
  const ownCode = countryCode(storedCountry);
  const st = stateLocation(own("state"), { country: ownCode, prefer: home.countryCode });

  let code = ownCode;
  let country = storedCountry;
  let countrySource = storedCountry ? "contact" : null;
  if (!storedCountry) {
    const fromPhone = st ? null : phoneCountry(own("phone"), { prefer: home.countryCode });
    if (st) { code = st.country; countrySource = "state"; }
    else if (fromPhone) { code = fromPhone; countrySource = "phone"; }
    else if (home.countryCode) { code = home.countryCode; countrySource = "sub_account"; }
    country = code ? countryName(code) || code : "";
  }

  let timezone = "";
  let timezoneSource = null;
  if (storedTz) {
    timezone = normalizeTimeZone(storedTz) || storedTz;
    timezoneSource = "contact";
  } else if (home.timezone) {
    // Owner, 2026-12-05: contact time zone = sub-account time zone, whatever the contact's country or state. Only a
    // value the contact already has (an imported time zone column, or one picked by hand) differs.
    timezone = home.timezone;
    timezoneSource = "sub_account";
  } else if (st && (!code || st.country === code)) {
    timezone = st.zone;
    timezoneSource = "state";
  } else if (code && mainZoneForCountry(code)) {
    timezone = mainZoneForCountry(code);
    timezoneSource = "country";
  }
  return { country, countryCode: code || null, timezone, countrySource, timezoneSource };
}

/**
 * What to SAVE for a contact's blank country / time zone (nothing for a value it has). New data's time zone is saved
 * as its IANA name. -> { country?, timezone?, countrySource?, timezoneSource? } (empty when nothing to fill).
 */
export function locationFill(contact, sub) {
  const c = contact || {};
  const addr = c.address && typeof c.address === "object" ? c.address : {};
  const eff = effectiveContactLocation(c, sub);
  const out = {};
  if (!text(c.country ?? addr.country) && eff.country) {
    out.country = eff.country;
    out.countrySource = eff.countrySource;
  }
  if (!text(c.timezone ?? addr.timezone) && eff.timezone) {
    out.timezone = eff.timezone;
    out.timezoneSource = eff.timezoneSource;
  }
  return out;
}
