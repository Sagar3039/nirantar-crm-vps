/**
 * Builder labels that live in plain modules (section library, field types, contact fields): read through i18next
 * when they are shown, never at import, so a language picked later still applies. These modules are also imported
 * outside the app (node tests), where i18next is not started: there a label reads as its key.
 * Dictionary: src/i18n/resources/<lng>/sites/*.json.
 */
import i18next from "i18next";

export const tr = (key, options) => (i18next.isInitialized ? i18next.t(key, options) : key);

/** Defines a translated getter on `obj`: labelled({ key: "sm" }, "label", "sites:blocks.paddings.sm"). */
export function labelled(obj, prop, key) {
  Object.defineProperty(obj, prop, { get: () => tr(key), enumerable: true, configurable: true });
  return obj;
}
