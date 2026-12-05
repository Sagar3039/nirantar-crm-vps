/**
 * Contact phone numbers written WITHOUT a leading "+" are read with the SUB-ACCOUNT's country (owner, 2026-12: "if a
 * contact doesn't have the + in the front then it will use the sub account location", "it's only by default"). A
 * number that starts with "+" (or the international "00") keeps its own country code. Never the contact's own country
 * / state and never the viewer's browser locale. The phone input still lets the user pick another country.
 *
 *   normalizePhoneWithDefault(raw, defaultDialCode)  -> "+<digits>" (E.164) or "" when it can't be read
 *        "13174134633", "1"   -> "+13174134633"  (already carries the default code, plausible length: just add "+")
 *        "(317) 413-4633", "1" -> "+13174134633"  (national length: prefix the code)
 *        "09876543210", "91"  -> "+919876543210"  (leading 0 trunk prefix dropped)
 *        "07700 900123", "44" -> "+447700900123"
 *        "0044 7700 900123"   -> "+447700900123"  ("00" = international)
 *        "+44 7700 900123"    -> "+447700900123"  (its own code, whatever the default)
 *        "919876543210", "1"  -> "+919876543210"  (longer than a national number, starts with a known code and has
 *                                                    that country's length: an international one without "+")
 *        "n/a", "12345", "1.31741E+10" -> ""
 *   subAccountDialCode(sub, fallback = "1")          -> "1" / "91" / "44": its phone country code setting, else the
 *                                                       country of its country / time zone (contactLocation.js
 *                                                       subAccountLocation), else `fallback`
 *   subAccountPhoneCountry(sub)                      -> "US" / "IN" / null (the phone input's default flag)
 *   hasOwnCountryCode(raw)                           -> true for "+..." / "00..."
 *
 * Pure: src/lib/phoneDefault.js and server/src/lib/phoneDefault.js are the same file (server/test/phone-default.test.js
 * keeps them equal).
 */
import { dialCodeForCountry, countryForDialCode } from "./timezoneRegion.js";
import { subAccountLocation } from "./contactLocation.js";

/** Digits after the country code a number of that country has: [min, max]. Others: 7 to 15 - code length. */
const NSN = {
  1: [10, 10], 7: [10, 10], 20: [9, 10], 27: [9, 9], 30: [10, 10], 31: [9, 9], 32: [8, 9], 33: [9, 9], 34: [9, 9],
  36: [8, 9], 39: [6, 11], 40: [9, 9], 41: [9, 9], 43: [7, 13], 44: [9, 10], 45: [8, 8], 46: [7, 9], 47: [8, 8],
  48: [9, 9], 49: [6, 13], 51: [8, 9], 52: [10, 10], 54: [10, 11], 55: [10, 11], 56: [9, 9], 57: [10, 10],
  58: [10, 10], 60: [7, 10], 61: [9, 9], 62: [8, 12], 63: [8, 10], 64: [8, 10], 65: [8, 8], 66: [8, 9], 81: [9, 10],
  82: [8, 10], 84: [9, 10], 86: [10, 11], 90: [10, 10], 91: [10, 10], 92: [9, 10], 94: [9, 9], 98: [10, 10],
  212: [9, 9], 213: [8, 9], 216: [8, 8], 234: [8, 10], 254: [9, 9], 351: [9, 9], 353: [7, 9], 358: [6, 10], 380: [9, 9], 420: [9, 9],
  371: [8, 8], 502: [8, 8], 503: [8, 8], 504: [8, 8], 505: [8, 8], 506: [8, 8], 507: [7, 8], 852: [8, 8], 880: [9, 10], 886: [8, 9], 961: [7, 8], 962: [8, 9], 964: [10, 10], 965: [8, 8], 966: [9, 9],
  967: [9, 9], 968: [8, 8], 971: [8, 9], 972: [8, 9], 973: [8, 8], 974: [8, 8],
};
/** Countries whose leading 0 is part of the number (not a trunk prefix). */
const KEEP_ZERO = new Set(["39"]);

const digitsOf = (v) => String(v ?? "").replace(/\D/g, "");
const intl = (d) => (d.length >= 7 && d.length <= 15 && d[0] !== "0" ? `+${d}` : "");

/** "+..." or "00...": the number names its own country. */
export function hasOwnCountryCode(raw) {
  const s = String(raw ?? "").trim().replace(/^'+/, "").replace(/^(tel:|whatsapp:)/i, "").trim();
  return s.startsWith("+") || /^\(?00/.test(s);
}

/** Starts with a calling code of the table and has that country's length after it. */
function knownInternational(digits) {
  for (const len of [1, 2, 3]) {
    const r = NSN[digits.slice(0, len)];
    if (r && digits.length - len >= r[0] && digits.length - len <= r[1]) return true;
  }
  return false;
}

export function normalizePhoneWithDefault(raw, defaultDialCode = "") {
  let s = String(raw ?? "").trim().replace(/^'+/, "").replace(/^(tel:|whatsapp:)/i, "").trim();
  if (!s) return "";
  if (/\d[.,]?\d*e\+?\d+$/i.test(s)) return ""; // a spreadsheet's "1.31741E+10": the digits are gone
  s = s.replace(/\s*(?:#|x|ext\.?|extension)\s*\d{1,6}$/i, "").trim(); // an extension
  if (!/^\+?[\d\s().\-/‐-―−]+$/.test(s)) return ""; // letters, a second "+", other text (any dash is fine)
  const digits = digitsOf(s);
  if (s.startsWith("+")) return intl(digits);
  if (digits.startsWith("00")) return intl(digits.slice(2));
  const dial = digitsOf(defaultDialCode);
  if (!dial) return "";
  const [min, max] = NSN[dial] || [7, 15 - dial.length];
  const fits = (n) => n >= min && n <= max;
  // Already written with the default code ("13174134633" for +1, "919876543210" for +91): just add "+".
  if (digits.startsWith(dial) && fits(digits.length - dial.length)) return intl(digits);
  let national = digits;
  if (national.startsWith("0") && !KEEP_ZERO.has(dial)) {
    national = national.replace(/^0/, "");
    if (national.startsWith(dial) && fits(national.length - dial.length)) return intl(national); // "0919876543210"
  }
  if (fits(national.length)) return `+${dial}${national}`;
  // Longer than any number of the default country: an international number written without its "+", when it starts
  // with a known calling code and has that country's length ("61412345678" -> +61 412 345 678). Otherwise unreadable.
  if (national === digits && digits.length > max && knownInternational(digits)) return intl(digits);
  return "";
}

/** The sub-account's calling code for numbers written without one (see the file comment). */
export function subAccountDialCode(sub, fallback = "1") {
  if (!sub) return fallback;
  return subAccountLocation(sub).dialCode || fallback;
}

/** The sub-account's phone country (ISO, e.g. "US"): the phone input's default flag. */
export function subAccountPhoneCountry(sub) {
  if (!sub) return null;
  const loc = subAccountLocation(sub);
  if (loc.countryCode && (!loc.dialCode || dialCodeForCountry(loc.countryCode) === loc.dialCode)) return loc.countryCode;
  return loc.dialCode ? countryForDialCode(loc.dialCode) : null;
}
