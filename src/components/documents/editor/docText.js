/**
 * Words of the plain document models (editorModel.js, renderModel.js) in the person's language.
 *
 * Those modules stay plain (node tests import them without Vite), so they never import "@/i18n". tr() reads
 * i18next directly once the app has started it; until then (node tests) and in English it returns the English text
 * given at the call site, with {{values}} filled in, so English output is exactly what it was.
 *
 *   tr("documents:editor.model.hint.name", {}, "Give the document a name.")
 *   tr("documents:editor.model.hint.orphans", { count }, { one: "A field …", other: "{{count}} fields …" })
 *
 * Call it at display or creation time (in a getter or a function), never while a module loads.
 */
import i18next from "i18next";

const pluralEn = new Intl.PluralRules("en");

function english(values = {}, fallback = "") {
  let text = fallback;
  if (fallback && typeof fallback === "object") {
    const n = Number(values?.count);
    text = (Number.isFinite(n) ? fallback[pluralEn.select(n)] : null) ?? fallback.other ?? fallback.one ?? "";
  }
  return String(text ?? "").replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m, name) => (values && values[name] !== undefined && values[name] !== null ? String(values[name]) : m));
}

/** "documents:<key>" in the current language; English (and node tests) give `fallback` with its {{values}}. */
export function tr(key, values = {}, fallback = "") {
  const en = english(values, fallback);
  if (!i18next.isInitialized) return en;
  const lng = String(i18next.resolvedLanguage || i18next.language || "en");
  if (lng.startsWith("en")) return en;
  try {
    if (!i18next.hasLoadedNamespace("documents")) i18next.loadNamespaces("documents").catch(() => {});
    return i18next.t(String(key), { ...values, defaultValue: en }) || en;
  } catch {
    return en;
  }
}
