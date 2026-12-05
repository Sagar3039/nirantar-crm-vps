/**
 * Locale-aware formatting for the CRM's own screens: dates, times, numbers, currency and relative time follow the
 * person's interface language through the Intl APIs, never a hard-coded "en-US".
 *
 * Kept separate on purpose (src/i18n/languages.js):
 *   - time zone: pass `timeZone` (the sub-account's or the person's); the language never implies one,
 *   - currency: always passed in (the invoice's or the sub-account's); the language never implies one.
 *
 * Every function takes an optional `locale`; by default it is the current interface language.
 * Bad input gives "" rather than "Invalid Date" or "NaN".
 */
import i18next from "i18next";
import { DEFAULT_LANGUAGE } from "./languages.js";

const current = () => i18next.resolvedLanguage || i18next.language || DEFAULT_LANGUAGE;

const cache = new Map();
function formatter(Kind, locale, options) {
  const key = `${Kind.name}|${locale}|${JSON.stringify(options || {})}`;
  let f = cache.get(key);
  if (!f) {
    try {
      f = new Kind(locale, options);
    } catch {
      f = new Kind(DEFAULT_LANGUAGE, options); // a locale or option the runtime doesn't know
    }
    if (cache.size > 500) cache.clear();
    cache.set(key, f);
  }
  return f;
}

function toDate(value) {
  if (value === null || value === undefined || value === "") return null;
  const d = value instanceof Date ? value : new Date(typeof value === "object" && typeof value.toDate === "function" ? value.toDate() : value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** 4 Dec 2026 / 4 dic 2026 (medium date). */
export function formatDate(value, { locale = current(), timeZone, ...options } = {}) {
  const d = toDate(value);
  if (!d) return "";
  const opts = Object.keys(options).length ? options : { dateStyle: "medium" };
  return formatter(Intl.DateTimeFormat, locale, { ...opts, ...(timeZone ? { timeZone } : {}) }).format(d);
}

/** 4 Dec 2026, 9:41 PM / 4 dic 2026, 21:41. */
export function formatDateTime(value, { locale = current(), timeZone, ...options } = {}) {
  const d = toDate(value);
  if (!d) return "";
  const opts = Object.keys(options).length ? options : { dateStyle: "medium", timeStyle: "short" };
  return formatter(Intl.DateTimeFormat, locale, { ...opts, ...(timeZone ? { timeZone } : {}) }).format(d);
}

/** 9:41 PM / 21:41. */
export function formatTime(value, { locale = current(), timeZone, ...options } = {}) {
  const d = toDate(value);
  if (!d) return "";
  const opts = Object.keys(options).length ? options : { timeStyle: "short" };
  return formatter(Intl.DateTimeFormat, locale, { ...opts, ...(timeZone ? { timeZone } : {}) }).format(d);
}

/** 1,234.5 / 1.234,5. */
export function formatNumber(value, { locale = current(), ...options } = {}) {
  const n = typeof value === "number" ? value : Number(value);
  if (value === null || value === undefined || value === "" || !Number.isFinite(n)) return "";
  return formatter(Intl.NumberFormat, locale, options).format(n);
}

/** 12% from 0.12 (the Intl convention); pass `{ fromPercent: true }` when the value is already 12. */
export function formatPercent(value, { fromPercent = false, maximumFractionDigits = 1, ...rest } = {}) {
  const n = Number(value);
  if (value === null || value === undefined || value === "" || !Number.isFinite(n)) return "";
  return formatNumber(fromPercent ? n / 100 : n, { style: "percent", maximumFractionDigits, ...rest });
}

/** $1,234.50 / 1234,50 US$. The currency code is required: it is never guessed from the language. */
export function formatCurrency(value, currency, { locale = current(), ...options } = {}) {
  if (typeof currency !== "string" || !/^[A-Za-z]{3}$/.test(currency)) throw new TypeError("formatCurrency needs an ISO 4217 currency code, e.g. \"USD\"");
  return formatNumber(value, { locale, style: "currency", currency: currency.toUpperCase(), ...options });
}

const UNITS = [
  ["year", 365 * 24 * 3600], ["month", 30 * 24 * 3600], ["week", 7 * 24 * 3600], ["day", 24 * 3600], ["hour", 3600], ["minute", 60], ["second", 1],
];

/** "3 days ago" / "hace 3 días", "in 2 hours" / "dentro de 2 horas"; "now" under 45 seconds. */
export function formatRelative(value, { now = Date.now(), locale = current(), numeric = "auto", style = "long" } = {}) {
  const d = toDate(value);
  if (!d) return "";
  const seconds = Math.round((d.getTime() - (now instanceof Date ? now.getTime() : now)) / 1000);
  const rtf = formatter(Intl.RelativeTimeFormat, locale, { numeric, style });
  if (Math.abs(seconds) < 45) return rtf.format(0, "second");
  for (const [unit, size] of UNITS) {
    if (Math.abs(seconds) >= size || unit === "second") return rtf.format(Math.round(seconds / size), unit);
  }
  return "";
}

/** "Ana, Luis and Marta" / "Ana, Luis y Marta". */
export function formatList(items, { locale = current(), type = "conjunction", style = "long" } = {}) {
  const list = (Array.isArray(items) ? items : []).map(String).filter(Boolean);
  if (!list.length) return "";
  if (typeof Intl.ListFormat !== "function") return list.join(", ");
  return formatter(Intl.ListFormat, locale, { type, style }).format(list);
}

/**
 * A country / region name in the interface language ("ES" -> "Spain" / "España"), or "" when unknown.
 * Screens keep their own English list for English (its wording is what the page tests and people know) and use this
 * for every other language: `isEnglish() ? c.name : formatRegion(c.code) || c.name`.
 */
export function formatRegion(code, { locale = current() } = {}) {
  if (typeof code !== "string" || !/^[A-Za-z]{2}$|^\d{3}$/.test(code) || typeof Intl.DisplayNames !== "function") return "";
  try {
    const name = formatter(Intl.DisplayNames, locale, { type: "region" }).of(code.toUpperCase());
    return name && name !== code.toUpperCase() ? name : "";
  } catch {
    return "";
  }
}

/** Is the interface in English (any English)? For lists that keep their own English wording. */
export const isEnglish = (locale = current()) => String(locale || "").toLowerCase().startsWith("en");
