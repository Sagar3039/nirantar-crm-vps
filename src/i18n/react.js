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

export { useTranslation, Trans, Translation } from "react-i18next";
