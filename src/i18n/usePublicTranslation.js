/**
 * useTranslation for the pages a sub-account's customers open: the language is the visitor's (src/i18n/publicLanguage.js),
 * never the CRM's current one, so a CRM user who opens a customer link sees what their customer sees.
 *
 *   const { t, lng } = usePublicTranslation();     t("sign.actions.finish"); formatDate(value, { locale: lng })
 */
import { useMemo } from "react";
import { useTranslation } from "./react.js";
import { visitorLanguage } from "./publicLanguage.js";

export function usePublicTranslation(ns = "public") {
  const lng = useMemo(() => visitorLanguage(), []);
  const { t, i18n, ready } = useTranslation(ns, { lng });
  return { t, i18n, ready, lng };
}
