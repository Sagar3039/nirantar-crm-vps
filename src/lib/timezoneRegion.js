/**
 * A sub-account's location from its time zone (owner: "the default phone number should be according to the
 * sub-account's location which is defined by its timezone"). Pure: no Firebase, no "@/" imports (Node tests load it).
 *
 *   regionForTimezone(tz)          -> { country, dialCode, areaCodes, region } | null
 *                                     country: ISO 3166 alpha-2 ("US"); dialCode: "1"; areaCodes: preferred local area
 *                                     codes for number searches (US / CA / AU only; [] elsewhere); region: a label
 *   phoneSearchDefaults(tz)        -> { country, area_code, areaCodes, region } for the Twilio number search (the first
 *                                     preferred area code; the person can change both)
 *   phoneCountryForSubAccount(sub, nameToCode?) -> ISO country for contact phone inputs: the time zone first, then the country /
 *                                     phone_country_code fields of the sub-account, else null
 *   timezoneForCountry(country)    -> a sensible default time zone for a country (create wizard), or ""
 */

/** US / Canada / Australia: zone -> area codes (most recognisable first) and a label. */
const AREA = {
  // United States
  "America/New_York": ["US", ["212", "646", "917", "718", "347"], "New York"],
  "America/Detroit": ["US", ["313", "248", "734"], "Michigan"],
  "America/Kentucky/Louisville": ["US", ["502"], "Kentucky"],
  "America/Indiana/Indianapolis": ["US", ["317"], "Indiana"],
  "America/Chicago": ["US", ["312", "773", "872"], "Chicago"],
  "America/Denver": ["US", ["303", "720"], "Denver"],
  "America/Boise": ["US", ["208"], "Idaho"],
  "America/Phoenix": ["US", ["602", "480", "623"], "Arizona"],
  "America/Los_Angeles": ["US", ["213", "310", "415", "424", "323"], "California"],
  "America/Anchorage": ["US", ["907"], "Alaska"],
  "Pacific/Honolulu": ["US", ["808"], "Hawaii"],
  // Canada
  "America/Toronto": ["CA", ["416", "647", "437"], "Toronto"],
  "America/Montreal": ["CA", ["514", "438"], "Montreal"],
  "America/Vancouver": ["CA", ["604", "778"], "Vancouver"],
  "America/Edmonton": ["CA", ["780", "587", "403"], "Alberta"],
  "America/Winnipeg": ["CA", ["204"], "Manitoba"],
  "America/Regina": ["CA", ["306"], "Saskatchewan"],
  "America/Halifax": ["CA", ["902"], "Nova Scotia"],
  "America/St_Johns": ["CA", ["709"], "Newfoundland"],
  // Australia (area code = the trunk-less "0X" digit)
  "Australia/Sydney": ["AU", ["2"], "New South Wales"],
  "Australia/Canberra": ["AU", ["2"], "ACT"],
  "Australia/Melbourne": ["AU", ["3"], "Victoria"],
  "Australia/Hobart": ["AU", ["3"], "Tasmania"],
  "Australia/Brisbane": ["AU", ["7"], "Queensland"],
  "Australia/Adelaide": ["AU", ["8"], "South Australia"],
  "Australia/Perth": ["AU", ["8"], "Western Australia"],
  "Australia/Darwin": ["AU", ["8"], "Northern Territory"],
};

/** Old / alternative names of the zones above. */
const ALIAS = {
  "US/Eastern": "America/New_York", "US/Central": "America/Chicago", "US/Mountain": "America/Denver", "US/Pacific": "America/Los_Angeles",
  "US/Arizona": "America/Phoenix", "US/Alaska": "America/Anchorage", "US/Hawaii": "Pacific/Honolulu", "America/Indianapolis": "America/Indiana/Indianapolis",
  "America/Louisville": "America/Kentucky/Louisville", "Canada/Eastern": "America/Toronto", "Canada/Pacific": "America/Vancouver", "Canada/Central": "America/Winnipeg",
  "Canada/Mountain": "America/Edmonton", "Canada/Atlantic": "America/Halifax", "Canada/Newfoundland": "America/St_Johns", "Australia/ACT": "Australia/Canberra",
  "Australia/NSW": "Australia/Sydney", "Australia/Victoria": "Australia/Melbourne", "Australia/Queensland": "Australia/Brisbane", "Australia/West": "Australia/Perth",
  "Australia/South": "Australia/Adelaide", "Australia/North": "Australia/Darwin", "Australia/Tasmania": "Australia/Hobart", "Asia/Calcutta": "Asia/Kolkata",
  "Asia/Saigon": "Asia/Ho_Chi_Minh", "Asia/Katmandu": "Asia/Kathmandu", "Europe/Kiev": "Europe/Kyiv", "America/Buenos_Aires": "America/Argentina/Buenos_Aires",
};

/** Other zones -> country (no preferred area code). */
const COUNTRY_OF_ZONE = {
  "Asia/Kolkata": "IN", "Europe/London": "GB", "Europe/Dublin": "IE", "Europe/Paris": "FR", "Europe/Berlin": "DE", "Europe/Madrid": "ES",
  "Europe/Rome": "IT", "Europe/Amsterdam": "NL", "Europe/Brussels": "BE", "Europe/Zurich": "CH", "Europe/Vienna": "AT", "Europe/Stockholm": "SE",
  "Europe/Oslo": "NO", "Europe/Copenhagen": "DK", "Europe/Helsinki": "FI", "Europe/Warsaw": "PL", "Europe/Lisbon": "PT", "Europe/Prague": "CZ",
  "Europe/Athens": "GR", "Europe/Bucharest": "RO", "Europe/Budapest": "HU", "Europe/Istanbul": "TR", "Europe/Kyiv": "UA", "Europe/Moscow": "RU",
  "Asia/Dubai": "AE", "Asia/Riyadh": "SA", "Asia/Qatar": "QA", "Asia/Kuwait": "KW", "Asia/Bahrain": "BH", "Asia/Muscat": "OM", "Asia/Jerusalem": "IL",
  "Asia/Karachi": "PK", "Asia/Dhaka": "BD", "Asia/Kathmandu": "NP", "Asia/Colombo": "LK", "Asia/Singapore": "SG", "Asia/Kuala_Lumpur": "MY",
  "Asia/Bangkok": "TH", "Asia/Jakarta": "ID", "Asia/Manila": "PH", "Asia/Ho_Chi_Minh": "VN", "Asia/Hong_Kong": "HK", "Asia/Shanghai": "CN",
  "Asia/Taipei": "TW", "Asia/Tokyo": "JP", "Asia/Seoul": "KR", "Pacific/Auckland": "NZ", "Africa/Johannesburg": "ZA", "Africa/Lagos": "NG",
  "Africa/Nairobi": "KE", "Africa/Cairo": "EG", "Africa/Casablanca": "MA", "Africa/Accra": "GH", "America/Mexico_City": "MX",
  "America/Sao_Paulo": "BR", "America/Argentina/Buenos_Aires": "AR", "America/Santiago": "CL", "America/Bogota": "CO", "America/Lima": "PE",
  "America/Puerto_Rico": "PR", "America/Jamaica": "JM",
};

const DIAL = {
  US: "1", CA: "1", PR: "1", JM: "1", AU: "61", IN: "91", GB: "44", IE: "353", FR: "33", DE: "49", ES: "34", IT: "39", NL: "31", BE: "32", CH: "41",
  AT: "43", SE: "46", NO: "47", DK: "45", FI: "358", PL: "48", PT: "351", CZ: "420", GR: "30", RO: "40", HU: "36", TR: "90", UA: "380", RU: "7",
  AE: "971", SA: "966", QA: "974", KW: "965", BH: "973", OM: "968", IL: "972", PK: "92", BD: "880", NP: "977", LK: "94", SG: "65", MY: "60",
  TH: "66", ID: "62", PH: "63", VN: "84", HK: "852", CN: "86", TW: "886", JP: "81", KR: "82", NZ: "64", ZA: "27", NG: "234", KE: "254", EG: "20",
  MA: "212", GH: "233", MX: "52", BR: "55", AR: "54", CL: "56", CO: "57", PE: "51",
};

/** Default zone per country (create wizard: the time zone follows the country until the person picks one). */
const ZONE_OF_COUNTRY = {
  US: "America/New_York", CA: "America/Toronto", AU: "Australia/Sydney", IN: "Asia/Kolkata", GB: "Europe/London", IE: "Europe/Dublin",
  NZ: "Pacific/Auckland", AE: "Asia/Dubai", SG: "Asia/Singapore", ZA: "Africa/Johannesburg", DE: "Europe/Berlin", FR: "Europe/Paris",
  ES: "Europe/Madrid", IT: "Europe/Rome", NL: "Europe/Amsterdam", PH: "Asia/Manila", MY: "Asia/Kuala_Lumpur", PK: "Asia/Karachi",
  BD: "Asia/Dhaka", NP: "Asia/Kathmandu", LK: "Asia/Colombo", SA: "Asia/Riyadh", QA: "Asia/Qatar", MX: "America/Mexico_City",
  BR: "America/Sao_Paulo", NG: "Africa/Lagos", KE: "Africa/Nairobi", JP: "Asia/Tokyo", HK: "Asia/Hong_Kong",
};

const canonical = (tz) => {
  const t = String(tz || "").trim();
  return ALIAS[t] || t;
};

export function regionForTimezone(tz) {
  const zone = canonical(tz);
  if (!zone) return null;
  const a = AREA[zone];
  if (a) return { country: a[0], dialCode: DIAL[a[0]], areaCodes: [...a[1]], region: a[2] };
  const country = COUNTRY_OF_ZONE[zone];
  if (country) return { country, dialCode: DIAL[country] || "", areaCodes: [], region: null };
  // Any other zone in these countries' areas: the country only (e.g. America/Indiana/Knox, Australia/Lindeman).
  if (zone.startsWith("Australia/")) return { country: "AU", dialCode: "61", areaCodes: [], region: null };
  if (/^America\/(Indiana|Kentucky|North_Dakota)\//.test(zone)) return { country: "US", dialCode: "1", areaCodes: [], region: null };
  return null;
}

export function phoneSearchDefaults(tz) {
  const r = regionForTimezone(tz);
  if (!r) return { country: "", area_code: "", areaCodes: [], region: null };
  return { country: r.country, area_code: r.areaCodes[0] || "", areaCodes: r.areaCodes, region: r.region };
}

/** "+1", "1", "India", "IN" -> ISO country (best effort; "1" is US). */
function countryFromFields(sub = {}, nameToCode = () => null) {
  const c = String(sub.country || "").trim();
  if (/^[A-Za-z]{2}$/.test(c)) return c.toUpperCase();
  const byName = c ? nameToCode(c) : null;
  if (byName) return byName;
  const dial = String(sub.phone_country_code || "").replace(/\D/g, "");
  if (dial) {
    if (dial === "1") return "US";
    const hit = Object.entries(DIAL).find(([, d]) => d === dial);
    if (hit) return hit[0];
  }
  return null;
}

/** `nameToCode(name)`: the app's country-name lookup ("India" -> "IN"), passed in to keep this module pure. */
export function phoneCountryForSubAccount(sub, nameToCode = () => null) {
  if (!sub) return null;
  return regionForTimezone(sub.timezone)?.country || countryFromFields(sub, nameToCode) || null;
}

export function timezoneForCountry(country) {
  return ZONE_OF_COUNTRY[String(country || "").trim().toUpperCase()] || "";
}

/** A zone's current IANA name ("US/Eastern" -> "America/New_York", "Asia/Calcutta" -> "Asia/Kolkata"); "" for blank. */
export function canonicalZone(tz) {
  return canonical(tz);
}

/** "US" -> "1", "IN" -> "91"; "" when unknown. */
export function dialCodeForCountry(country) {
  return DIAL[String(country || "").trim().toUpperCase()] || "";
}

/** The ISO country of a dial code ("44" -> "GB"; "1" -> "US"); null when unknown. */
export function countryForDialCode(dial) {
  const d = String(dial || "").replace(/\D/g, "");
  if (!d) return null;
  if (d === "1") return "US";
  const hit = Object.entries(DIAL).find(([, x]) => x === d);
  return hit ? hit[0] : null;
}

/** The main zone of any country this file knows (the wizard default, else the first zone listed for it), or "". */
export function mainZoneForCountry(country) {
  const c = String(country || "").trim().toUpperCase();
  if (!c) return "";
  if (ZONE_OF_COUNTRY[c]) return ZONE_OF_COUNTRY[c];
  const hit = Object.entries(COUNTRY_OF_ZONE).find(([, x]) => x === c);
  return hit ? hit[0] : "";
}
