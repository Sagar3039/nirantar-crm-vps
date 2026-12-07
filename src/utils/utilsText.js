/**
 * Labels of the plain src/utils modules in the person's language (namespace `utils`, src/i18n/resources/<lng>/utils.json).
 * The sibling of src/lib/libText.js: these modules stay plain (node unit tests import them without Vite), so they never
 * import "@/i18n"; the runtime registers the translator at start-up (src/i18n/index.js). Until then, and always in
 * English, ut() returns the English text given at the call site.
 *
 *   ut("onboarding.industries.healthcare", {}, "Healthcare & Clinics")
 *
 * Call it at display time (a getter or a function), never while a module loads. Values the code compares, saves or
 * sends (ids, CSV headers, saved industry names) never go through it.
 */
import { libEnglish } from "../lib/libText.js";

let translate = null;

/** fn(key, values, englishText) -> text in the current language (or null/"" to keep the English text). */
export function setUtilsTranslator(fn) { translate = typeof fn === "function" ? fn : null; }

/** Translate `utils:<key>`; English (and no runtime) gives `fallback` ("text" or { one, other }) with its {{values}}. */
export function ut(key, values = {}, fallback = "") {
  const english = libEnglish(values, fallback);
  if (!translate) return english;
  try {
    return translate(String(key), values || {}, english) || english;
  } catch {
    return english;
  }
}
