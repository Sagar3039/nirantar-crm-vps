/**
 * What screens import to translate: `import { useTranslation } from "@/i18n/react"`.
 *
 * The same hooks as react-i18next, but importing them from here also starts the i18n runtime (src/i18n/index.js), so
 * a screen mounted on its own (a page test, a lazily loaded route) never renders raw keys. English is bundled, so
 * the first paint is always in English or the person's language, never empty.
 *
 *   const { t } = useTranslation("contacts");      t("list.actions.add") -> "Add Contact" / "Agregar contacto"
 *   t("common:actions.cancel")                       a shared word from another namespace
 *   t("list.selected", { count })                    plurals: list.selected_one / list.selected_other (+ _many in es)
 *
 * Dates, numbers and relative times: src/i18n/format.js (the person's language; the time zone is passed separately).
 */
import "./index.js";
import { useTranslation as useTranslationHook } from "react-i18next";

export { useTranslation, Trans, Translation } from "react-i18next";

/**
 * A translated word where a hook is awkward (shadcn primitives written as arrow functions):
 *   <span className="sr-only"><Tr k="actions.close" /></span>     ns defaults to "common"; other props are {{values}}.
 */
export function Tr({ k, ns = "common", ...values }) {
  const { t } = useTranslationHook(ns);
  return t(k, values);
}
