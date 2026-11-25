/** Light / dark mode: the chosen theme, kept on this device, shared by every tab, put on <html data-theme>. */
import { useSyncExternalStore } from "react";
import { DEFAULT_THEME, THEME_BAR_COLOR, THEME_KEY, isTheme, themeForPath } from "./themeModel.js";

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
  setTheme(next);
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
  if ((html.getAttribute("data-theme") || null) !== attr) {
    html.setAttribute("data-theme-switching", "");
    if (attr) html.setAttribute("data-theme", attr);
    else html.removeAttribute("data-theme");
    window.setTimeout(() => html.removeAttribute("data-theme-switching"), 60);
  }
  const bar = document.querySelector('meta[name="theme-color"]');
  if (bar) bar.setAttribute("content", THEME_BAR_COLOR[want] || THEME_BAR_COLOR.dark);
  if (applied !== want) {
    applied = want;
    notify();
  }
}

/** The theme the person picked: "dark" | "light". */
export const useTheme = () => useSyncExternalStore(subscribe, () => theme, () => DEFAULT_THEME);
/** The theme on screen now: "dark" | "light", or null on pages with their own look. */
export const useAppliedTheme = () => useSyncExternalStore(subscribe, () => applied, () => null);
