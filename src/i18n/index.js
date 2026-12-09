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
import { setServerErrorTranslator } from "../lib/serverErrorText.js";
import { setLibTranslator } from "../lib/libText.js";
import { setUtilsTranslator } from "../utils/utilsText.js";

/** Loaded with the app: the shell (menus, the language menu) and the words every screen shares. */
export const CORE_NAMESPACES = ["common", "nav"];
/** Loaded when a module's screen first asks for them (useTranslation("contacts")), per language. */
export const MODULE_NAMESPACES = ["contacts", "conversations", "automation", "billing", "lib", "payments", "reputation", "sites", "settings", "shell", "search", "platform", "pipeline", "marketing", "onboarding", "support", "notifications", "auth", "access", "ai", "audit", "bulk", "calendar", "dashboard", "errors", "portal", "public", "recordings", "snippets", "utils", "suggestions", "subaccounts", "documents", "whatsapp", "memberships", "pages"];
export const NAMESPACES = [...CORE_NAMESPACES, ...MODULE_NAMESPACES];

/*
 * Layout (scripts/lib/i18n-resources.mjs reads it the same way for the CI gates):
 *   resources/<lng>/<ns>.json                 one file per namespace, or
 *   resources/<lng>/<ns>/<section>.json       a large module split in sections: contacts/list.json is the "list"
 *                                             branch of the contacts namespace (t("contacts:list.actions.add")).
 * English is bundled (the first paint and every fallback have text); every other language is fetched per namespace,
 * the first time a screen of that module is shown in that language.
 */
// English server errors are not bundled: in English the API's own message is shown (see setServerErrorTranslator).
const english = import.meta.glob(["./resources/en/*.json", "./resources/en/*/*.json", "!./resources/en/errors/**"], { eager: true, import: "default" });
const others = import.meta.glob(["./resources/*/*.json", "./resources/*/*/*.json", "!./resources/en/**"], { import: "default" });

/** "./resources/es/contacts/list.json" -> { lng: "es", ns: "contacts", section: "list" } */
function partOf(file) {
  const parts = file.replace(/^\.\/resources\//, "").replace(/\.json$/, "").split("/");
  return parts.length === 3 ? { lng: parts[0], ns: parts[1], section: parts[2] } : { lng: parts[0], ns: parts[1], section: null };
}
const put = (target, section, data) => (section ? { ...(target || {}), [section]: data } : { ...(target || {}), ...data });

const englishResources = {};
for (const [file, data] of Object.entries(english)) {
  const { ns, section } = partOf(file);
  englishResources[ns] = put(englishResources[ns], section, data);
}
/** "es/contacts" -> [{ section, load }] */
const loaders = new Map();
for (const [file, load] of Object.entries(others)) {
  const { lng, ns, section } = partOf(file);
  const id = `${lng}/${ns}`;
  if (!loaders.has(id)) loaders.set(id, []);
  loaders.get(id).push({ section, load });
}

/** Loads one language's namespace on demand; a language or namespace we don't ship yet just falls back to English. */
const lazyBackend = {
  type: "backend",
  init() {},
  read(lng, ns, done) {
    const parts = loaders.get(`${lng}/${ns}`);
    if (!parts) return done(null, {});
    Promise.all(parts.map((p) => p.load().then((data) => [p.section, data])))
      .then((loaded) => done(null, loaded.reduce((acc, [section, data]) => put(acc, section, data), {})), (err) => done(err, null));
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
    ns: CORE_NAMESPACES,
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
// API errors that carry a stable key (server/src/lib/errorKeys.js) show in the person's language; English otherwise.
// English keeps the server's exact text (some messages name the module or action).
// Another language reads errors:server.<key>; that namespace loads with the language, so the first error is translated too.
const isEnglish = () => String(currentLanguage()).startsWith(DEFAULT_LANGUAGE);
const loadErrorTexts = () => {
  if (!isEnglish() && !i18next.hasLoadedNamespace("errors")) i18next.loadNamespaces("errors").catch(() => {});
};
i18next.on("languageChanged", loadErrorTexts);
loadErrorTexts();
setServerErrorTranslator((key, params, message) => {
  if (isEnglish()) return message;
  loadErrorTexts();
  return i18next.t(`errors:server.${key}`, { ...params, defaultValue: message });
});
// Labels of the shared src/lib models (src/lib/libText.js): English keeps the text given at the call site; another
// language reads lib:<key>, loading the namespace the first time (screens re-render on "loaded" through useTranslation).
setLibTranslator((key, values, english) => {
  if (String(currentLanguage()).startsWith(DEFAULT_LANGUAGE)) return english;
  if (!i18next.hasLoadedNamespace("lib")) i18next.loadNamespaces("lib").catch(() => {});
  return i18next.t(`lib:${key}`, { ...values, defaultValue: english });
});
// Labels of the plain src/utils modules (src/utils/utilsText.js), read from utils:<key> the same way.
setUtilsTranslator((key, values, english) => {
  if (String(currentLanguage()).startsWith(DEFAULT_LANGUAGE)) return english;
  if (!i18next.hasLoadedNamespace("utils")) i18next.loadNamespaces("utils").catch(() => {});
  return i18next.t(`utils:${key}`, { ...values, defaultValue: english });
});
export default i18next;
