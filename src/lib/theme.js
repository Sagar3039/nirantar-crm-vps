/**
 * The chosen theme (themeModel.js: dark, light, dark-nav, light-nav), kept on this device, shared by every tab.
 * The content's look goes on <html data-theme>; the layouts put the nav's look on their sidebars and top bar.
 */
import { useSyncExternalStore } from "react";
import { DEFAULT_THEME, THEME_BAR_COLOR, THEME_KEY, isTheme, navTheme, themeForPath } from "./themeModel.js";

function readStored() {
  try {
    const v = window.localStorage.getItem(THEME_KEY);
    return isTheme(v) ? v : null;
  } catch {
    return null; // storage switched off: the choice lasts for this visit
  }
}

let theme = (typeof window !== "undefined" && readStored()) || DEFAULT_THEME;
let applied = null;
let appliedTheme = null; // the theme last put on the page (the nav may change while <html> stays as it is)
let pickedHere = false; // the person used the toggle in this visit: a theme saved on their profile no longer replaces it
const listeners = new Set();
const notify = () => listeners.forEach((fn) => fn());

function onStorage(e) {
  if (e.key !== THEME_KEY && e.key !== null) return;
  const next = readStored() || DEFAULT_THEME;
  if (next === theme) return;
  theme = next;
  notify();
}

function subscribe(fn) {
  if (listeners.size === 0) window.addEventListener("storage", onStorage);
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0) window.removeEventListener("storage", onStorage);
  };
}

export const getTheme = () => theme;

/** A theme the person clicked. */
export function pickTheme(next) {
  pickedHere = true;
  // Where the browser can, the whole screen melts from one look into the other instead of flashing.
  const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (calm || typeof document.startViewTransition !== "function") { setTheme(next); return; }
  document.startViewTransition(() => {
    setTheme(next);
    return new Promise((done) => { window.setTimeout(done, 0); }); // React puts the new look on the page first
  });
}

/** The theme saved on the profile of the person who signed in (nothing saved, or one picked here already: keep this). */
export function adoptTheme(saved) {
  if (!pickedHere && isTheme(saved)) setTheme(saved);
}

/** Someone else signs in on this device: their saved theme may apply again. */
export function forgetPick() {
  pickedHere = false;
}

function setTheme(next) {
  if (!isTheme(next)) return;
  try { window.localStorage.setItem(THEME_KEY, next); } catch { /* storage full or switched off */ }
  if (next === theme) return;
  theme = next;
  notify();
}

/** Puts the theme on the page for this path. Transitions pause for the switch, so everything changes at once. */
export function applyTheme(pathname) {
  const html = document.documentElement;
  const want = themeForPath(theme, pathname);
  const attr = want === "light" ? "light" : null;
  const changed = (html.getAttribute("data-theme") || null) !== attr || (appliedTheme !== null && appliedTheme !== theme);
  if (changed) {
    html.setAttribute("data-theme-switching", "");
    window.setTimeout(() => html.removeAttribute("data-theme-switching"), 60);
  }
  appliedTheme = theme;
  if ((html.getAttribute("data-theme") || null) !== attr) {
    if (attr) html.setAttribute("data-theme", attr);
    else html.removeAttribute("data-theme");
  }
  const bar = document.querySelector('meta[name="theme-color"]');
  if (bar) bar.setAttribute("content", want ? THEME_BAR_COLOR[navTheme(theme)] : THEME_BAR_COLOR.dark);
  if (applied !== want) {
    applied = want;
    notify();
  }
}

/** The theme the person picked: "dark" | "light" | "dark-nav" | "light-nav". */
export const useTheme = () => useSyncExternalStore(subscribe, () => theme, () => DEFAULT_THEME);
/** The look of the sidebars and top bar: "dark" | "light" (put it on them as data-theme). */
export const useNavTheme = () => navTheme(useTheme());
/** The look of the page content on screen now: "dark" | "light", or null on pages with their own look. */
export const useAppliedTheme = () => useSyncExternalStore(subscribe, () => applied, () => null);
