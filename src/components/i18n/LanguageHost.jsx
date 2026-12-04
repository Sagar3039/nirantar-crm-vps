import { useEffect, useLayoutEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/lib/AuthContext";
import { isThemedPath } from "@/lib/themeModel";
import { applyDocumentLanguage, forgetPick, pickedThisVisit, setLanguage } from "@/i18n";
import { LANGUAGE_KEY, LANGUAGE_PROFILE_FIELD, isEnabledLanguage } from "@/i18n/languages";

// What index.html (or a public page) set before the CRM touched it: restored on pages that keep their own language.
const original = typeof document !== "undefined"
  ? { lang: document.documentElement.getAttribute("lang") || "en", dir: document.documentElement.getAttribute("dir") }
  : { lang: "en", dir: null };

/**
 * Keeps the CRM's own screens in the chosen language (<html lang dir>), brings the language saved on the person's
 * profile to this device once per sign-in, and follows a switch made in another tab of this browser.
 * Booking pages, forms, sites, checkout and the member portal are customer-facing: they keep their own language.
 */
export default function LanguageHost() {
  const { pathname } = useLocation();
  const { user } = useAuth();
  const { i18n } = useTranslation();
  const lang = i18n.resolvedLanguage || i18n.language;

  useLayoutEffect(() => {
    const html = document.documentElement;
    if (isThemedPath(pathname)) {
      applyDocumentLanguage(lang);
    } else {
      html.setAttribute("lang", original.lang);
      if (original.dir) html.setAttribute("dir", original.dir);
      else html.removeAttribute("dir");
    }
  }, [lang, pathname]);

  // Once per sign-in (the profile can arrive a moment after the person does); a pick made in this visit wins.
  const uid = user?.uid || null;
  const saved = user?.[LANGUAGE_PROFILE_FIELD];
  const last = useRef({ uid: null, taken: false });
  useEffect(() => {
    if (last.current.uid !== uid) {
      if (last.current.uid) forgetPick();
      last.current = { uid, taken: false };
    }
    if (!uid || last.current.taken || pickedThisVisit() || !isEnabledLanguage(saved)) return;
    last.current.taken = true;
    setLanguage(saved);
  }, [uid, saved]);

  useEffect(() => {
    const onStorage = (e) => {
      if (e.key === LANGUAGE_KEY && e.newValue) setLanguage(e.newValue, { remember: false });
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  return null;
}
