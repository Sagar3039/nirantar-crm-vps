/**
 * The CRM's interface languages: the pure part (no React, no DOM, no i18next), so tests and the server can read it.
 *
 * - LANGUAGES is the registry: every language the product knows about, with its native name and writing direction.
 * - `enabled` languages are offered in the language menu. A language is enabled only once its dictionaries pass the
 *   coverage checks (tests/i18n-resources.test.js); the others may already be stored on a profile (the server accepts
 *   every registry code) and fall back to English until they ship.
 * - The interface language is only about the CRM's own screens. It never changes a contact's data, the time zone,
 *   the currency or what customers see on booking pages, forms and sites (those keep their own language).
 */
export const LANGUAGES = Object.freeze([
  { code: "en", nativeName: "English", englishName: "English", dir: "ltr", enabled: true },
  { code: "es", nativeName: "Español", englishName: "Spanish", dir: "ltr", enabled: true },
  { code: "pt-BR", nativeName: "Português (Brasil)", englishName: "Portuguese (Brazil)", dir: "ltr", enabled: false },
  { code: "fr", nativeName: "Français", englishName: "French", dir: "ltr", enabled: false },
  { code: "de", nativeName: "Deutsch", englishName: "German", dir: "ltr", enabled: false },
  { code: "hi", nativeName: "हिन्दी", englishName: "Hindi", dir: "ltr", enabled: false },
  { code: "ar", nativeName: "العربية", englishName: "Arabic", dir: "rtl", enabled: false },
]);

/** Source language: every key exists in English, and anything missing elsewhere falls back to it. */
export const DEFAULT_LANGUAGE = "en";
/** This device's last choice (also what a signed-out page such as /login starts in). */
export const LANGUAGE_KEY = "nirantar:language";
/** The field on the person's profile (Users/{uid}), so the choice follows them to their other devices. */
export const LANGUAGE_PROFILE_FIELD = "preferred_language";

const BY_CODE = new Map(LANGUAGES.map((l) => [l.code.toLowerCase(), l]));
export const LANGUAGE_CODES = LANGUAGES.map((l) => l.code);
export const ENABLED_LANGUAGES = LANGUAGES.filter((l) => l.enabled);

/** The registry entry for an exact code (case-insensitive), or null. */
export const languageInfo = (code) => (typeof code === "string" ? BY_CODE.get(code.trim().toLowerCase()) || null : null);
export const isKnownLanguage = (code) => Boolean(languageInfo(code));
export const isEnabledLanguage = (code) => Boolean(languageInfo(code)?.enabled);

/**
 * A browser or profile tag -> the registry code it means, or null: "es-MX" -> "es", "pt" / "pt-PT" -> "pt-BR"
 * (the only Portuguese we have), "EN_us" -> "en". Only enabled languages when `enabledOnly`.
 */
export function matchLanguage(tag, { enabledOnly = true } = {}) {
  if (typeof tag !== "string" || !tag.trim()) return null;
  const clean = tag.trim().replace(/_/g, "-");
  const ok = (l) => l && (!enabledOnly || l.enabled);
  const exact = languageInfo(clean);
  if (ok(exact)) return exact.code;
  const base = clean.split("-")[0].toLowerCase();
  const same = LANGUAGES.find((l) => l.code.split("-")[0].toLowerCase() === base && ok(l));
  return same ? same.code : null;
}

/**
 * Which language to show, in the plan's order of precedence:
 *   1. the language saved on the signed-in person's profile,
 *   2. this device's last choice,
 *   3. the browser's languages (first visit only: a suggestion, never stronger than a choice),
 *   4. English.
 * Unknown or not-yet-enabled codes are skipped, never trusted.
 */
export function resolveLanguage({ profile = null, saved = null, browser = [] } = {}) {
  for (const tag of [profile, saved]) {
    const m = matchLanguage(tag);
    if (m) return m;
  }
  for (const tag of Array.isArray(browser) ? browser : [browser]) {
    const m = matchLanguage(tag);
    if (m) return m;
  }
  return DEFAULT_LANGUAGE;
}

/** "ltr" | "rtl" for <html dir>; taken from the registry, never from the client. */
export const directionOf = (code) => languageInfo(code)?.dir || "ltr";
