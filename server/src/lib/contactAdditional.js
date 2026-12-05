/**
 * Additional emails / phones: lists that belong to the contact's primary Email / Phone (contact.additional_emails,
 * contact.additional_phones), never separate custom fields. Matches GoHighLevel: the CSV columns "Additional Emails"
 * and "Additional Phones" hold several values in one cell, at most 10 per contact are kept on import, values are
 * merged with what the contact already has, and when the primary is blank the first additional value becomes it.
 *
 *   splitAdditional(value, kind)                       one cell (or a list) -> trimmed values; separators , ; | and
 *                                                      new lines (and / for phones)
 *   normalizeAdditionalPhone(value, dialCode)          "(407) 555-0100" + "1" -> "+14075550100" (also takes a country,
 *                                                      "US"); numbers written with a country code keep it; "" when
 *                                                      not a number (lib/phoneDefault.js). The default is the
 *                                                      SUB-ACCOUNT's calling code, never the contact's own country.
 *   cleanAdditional({ primary, values, kind, dialCode, existing, max })
 *                                                      -> { primary, list }: merged with `existing`, normalised,
 *                                                      once each, without the primary; a blank primary takes the first
 *
 * Pure: src/lib/contactAdditional.js and server/src/lib/contactAdditional.js are the same file
 * (server/test/contact-location.test.js keeps them equal).
 */
import { dialCodeForCountry } from "./timezoneRegion.js";
import { normalizePhoneWithDefault, hasOwnCountryCode } from "./phoneDefault.js";

export const ADDITIONAL_IMPORT_LIMIT = 10;
/** The most a contact keeps (contactModel.js textList). */
export const ADDITIONAL_STORE_LIMIT = 50;

/** Splits one cell (or flattens a list of cells). */
export function splitAdditional(value, kind = "email") {
  const sep = kind === "phone" ? /[,;|\n\r/]+/ : /[,;|\n\r]+/;
  const cells = Array.isArray(value) ? value : [value];
  const out = [];
  for (const cell of cells) {
    if (cell === null || cell === undefined) continue;
    for (const part of String(cell).split(sep)) {
      const s = part.trim().replace(/^mailto:/i, "");
      if (s) out.push(s);
    }
  }
  return out;
}

const digitsOf = (v) => String(v ?? "").replace(/\D/g, "");

/**
 * A phone in international form (+<country><number>): a number written without a country code takes `dial` (the
 * sub-account's calling code, "1"; an ISO country, "US", is read as its code). Without one,
 * or when it can't be read, it is kept as written.
 */
export function normalizeAdditionalPhone(value, dial = null) {
  const raw = String(value ?? "").trim().replace(/^'/, "");
  const digits = digitsOf(raw);
  if (digits.length < 7 || digits.length > 15) return "";
  const code = /^\+?\d{1,4}$/.test(String(dial ?? "").trim()) ? digitsOf(dial) : dialCodeForCountry(dial);
  if (!code && !hasOwnCountryCode(raw)) return raw;
  // A value that can't be read with the default (a 7-digit local number) is kept as written, never lost.
  return normalizePhoneWithDefault(raw, code) || raw;
}

/** The value two entries are compared by: lower-cased email, last 10 digits of a phone. */
export function additionalKey(value, kind = "email") {
  if (kind === "phone") {
    const d = digitsOf(value);
    return d.length >= 7 ? d.slice(-10) : d;
  }
  return String(value ?? "").trim().toLowerCase();
}

const looksLikeEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

/**
 * -> { primary, list } (see the file comment). `values`: the incoming cell(s); `existing`: what the contact has.
 * Emails that are not addresses and phones that are not numbers are left out (`rejected`, `dropped` = how many);
 * values past `max` are in `extra` (`over` = how many). `promote: false` never fills a blank primary.
 */
export function cleanAdditional({ primary = "", values = [], kind = "email", dialCode = null, countryCode = null, existing = [], max = ADDITIONAL_STORE_LIMIT, promote = true } = {}) {
  const incoming = splitAdditional(values, kind);
  const rejected = [];
  const norm = (v) => {
    if (kind === "phone") {
      const p = normalizeAdditionalPhone(v, dialCode || countryCode);
      if (!p) rejected.push(v);
      return p;
    }
    const e = String(v).trim();
    if (!looksLikeEmail(e)) { rejected.push(v); return ""; }
    return e;
  };
  const merged = [...(Array.isArray(existing) ? existing.map((v) => String(v ?? "").trim()) : []), ...incoming.map(norm)].filter(Boolean);
  let first = String(primary ?? "").trim();
  if (!first && promote && merged.length) first = merged.shift();
  const seen = new Set(first ? [additionalKey(first, kind)] : []);
  const list = [];
  for (const v of merged) {
    const k = additionalKey(v, kind);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    list.push(v);
  }
  return { primary: first, list: list.slice(0, max), dropped: rejected.length, rejected, extra: list.slice(max), over: Math.max(0, list.length - max) };
}
