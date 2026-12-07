/**
 * Labels of the shared src/lib models in the person's language (namespace `lib`, src/i18n/resources/<lng>/lib/*.json).
 *
 * These modules stay plain (node unit tests import them without Vite), so they never import "@/i18n": the i18n
 * runtime registers the translator at start-up (src/i18n/index.js), the same way as src/lib/serverErrorText.js.
 * Until then, and always in English, lt() returns the English text given at the call site, so English output is
 * exactly what it was.
 *
 *   lt("smartListFilter.ops.contains", {}, "contains")
 *   lt("bulkAction.summary", { count }, { one: "{{count}} contact", other: "{{count}} contacts" })
 *
 * Call it at display time (in a getter or a function), never while a module loads: a constant built at import time
 * stays English. Values the code compares, saves or sends (ids, keys, enum values, CSV headers) never go through it.
 */
let translate = null;

/** fn(key, values, englishText) -> text in the current language (or null/"" to keep the English text). */
export function setLibTranslator(fn) { translate = typeof fn === "function" ? fn : null; }

const pluralEn = new Intl.PluralRules("en");

/** The English text: `fallback` is a string or { one, other } (picked by values.count), with {{name}} filled in. */
export function libEnglish(values = {}, fallback = "") {
  let text = fallback;
  if (fallback && typeof fallback === "object") {
    const n = Number(values?.count);
    text = (Number.isFinite(n) ? fallback[pluralEn.select(n)] : null) ?? fallback.other ?? fallback.one ?? "";
  }
  return String(text ?? "").replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m, name) => (values && values[name] !== undefined && values[name] !== null ? String(values[name]) : m));
}

/** Translate `lib:<key>`; English (and no runtime) gives `fallback` with its {{values}}. */
export function lt(key, values = {}, fallback = "") {
  const english = libEnglish(values, fallback);
  if (!translate) return english;
  try {
    return translate(String(key), values || {}, english) || english;
  } catch {
    return english;
  }
}
