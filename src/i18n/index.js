/**
 * The interface-language runtime (i18next + react-i18next).
 *
 * - English (the source language) is bundled with the app, so the first paint and any missing key always have text.
 * - Every other language is a separate chunk per namespace (src/i18n/resources/<code>/<namespace>.json), fetched
 *   the first time that language is shown and cached like any other versioned asset.
 * - The language starts from this device's last choice or the browser's languages (src/i18n/languages.js);
 *   LanguageHost then brings the one saved on the person's profile once they are signed in.
 *
 * In components: const { t } = useTranslation("nav"); t("main.contacts").
 * Plain modules: import { t } from "@/i18n" (outside React; re-render is the caller's business).
 */
import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import { DEFAULT_LANGUAGE, ENABLED_LANGUAGES, LANGUAGE_KEY, resolveLanguage, matchLanguage, directionOf } from "./languages.js";

export const NAMESPACES = ["common", "nav"];

const english = import.meta.glob("./resources/en/*.json", { eager: true, import: "default" });
const others = import.meta.glob(["./resources/*/*.json", "!./resources/en/*.json"], { import: "default" });

const fileOf = (lng, ns) => `./resources/${lng}/${ns}.json`;
const englishResources = Object.fromEntries(
  Object.entries(english).map(([file, data]) => [file.split("/").pop().replace(/\.json$/, ""), data]),
);

/** Loads one language's namespace on demand; a language or namespace we don't ship yet just falls back to English. */
const lazyBackend = {
  type: "backend",
  init() {},
  read(lng, ns, done) {
    const load = others[fileOf(lng, ns)];
    if (!load) return done(null, {});
    load().then((data) => done(null, data), (err) => done(err, null));
  },
};

const safeStorage = () => {
  try { return globalThis.localStorage || null; } catch { return null; }
};

/** This device's last choice, if any (a value saved by something else is ignored). */
export function savedLanguage() {
  try { return matchLanguage(safeStorage()?.getItem(LANGUAGE_KEY)); } catch { return null; }
}

function browserLanguages() {
  const nav = globalThis.navigator;
  if (!nav) return [];
  return Array.isArray(nav.languages) && nav.languages.length ? [...nav.languages] : [nav.language].filter(Boolean);
}

export const initialLanguage = () => resolveLanguage({ saved: savedLanguage(), browser: browserLanguages() });

const missing = new Set();
i18next
  .use(lazyBackend)
  .use(initReactI18next)
  .init({
    lng: initialLanguage(),
    fallbackLng: DEFAULT_LANGUAGE,
    supportedLngs: ENABLED_LANGUAGES.map((l) => l.code),
    load: "currentOnly",
    ns: NAMESPACES,
    defaultNS: "common",
    resources: { [DEFAULT_LANGUAGE]: englishResources },
    partialBundledLanguages: true,
    interpolation: { escapeValue: false }, // React escapes what it renders
    returnNull: false,
    showSupportNotice: false, // no vendor banner in the person's console
    react: { useSuspense: false, bindI18n: "languageChanged loaded" },
    saveMissing: Boolean(import.meta.env?.DEV),
    missingKeyHandler: (lngs, ns, key) => {
      const id = `${ns}:${key}`;
      if (missing.has(id)) return;
      missing.add(id);
      console.warn(`[i18n] missing key ${id} (${[].concat(lngs).join(", ")})`);
    },
  });

/** Keys asked for in development that English doesn't have (shown once each in the console). */
export const missingKeys = () => [...missing];

export const currentLanguage = () => i18next.resolvedLanguage || i18next.language || DEFAULT_LANGUAGE;

/**
 * Switch the interface language: loads its dictionaries, then re-renders everything that uses `t`.
 * `remember` keeps it as this device's choice. Unknown or not-yet-enabled codes are refused (returns false).
 */
export async function setLanguage(code, { remember = true } = {}) {
  const lng = matchLanguage(code);
  if (!lng) return false;
  if (remember) {
    try { safeStorage()?.setItem(LANGUAGE_KEY, lng); } catch { /* private mode: this visit only */ }
  }
  if (currentLanguage() !== lng) await i18next.changeLanguage(lng);
  return true;
}

/** Did the person pick a language in this visit? Then the one saved on their profile doesn't override it. */
let picked = false;
export const notePick = () => { picked = true; };
export const forgetPick = () => { picked = false; };
export const pickedThisVisit = () => picked;

/** <html lang dir> for the CRM's own screens. */
export function applyDocumentLanguage(code, doc = globalThis.document) {
  if (!doc?.documentElement) return;
  doc.documentElement.setAttribute("lang", code);
  doc.documentElement.setAttribute("dir", directionOf(code));
}

export const t = (...args) => i18next.t(...args);
export default i18next;
