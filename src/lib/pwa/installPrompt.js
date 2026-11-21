/**
 * The browser's own install prompt (Chrome / Edge / Samsung Internet on Android and computers: beforeinstallprompt).
 * Captured as soon as this module loads (the app shell imports it) and kept until the Mobile App page offers it:
 * the browser fires the event once per page load, usually long before anyone opens that page. Its automatic
 * mini-bar is suppressed, so people install from the Mobile App page (or the browser menu), never by surprise.
 */
import { useSyncExternalStore } from "react";
import { detectDevice } from "./mobileApp";

let deferred = null;
let installedNow = false;
let captured = false;
let snapshot = { canPrompt: false, installed: false };
const listeners = new Set();

function update() {
  snapshot = { canPrompt: Boolean(deferred), installed: installedNow || runningInstalled() };
  listeners.forEach((fn) => fn());
}

/** True when this page runs as the installed app (home-screen icon / app window). */
export function runningInstalled() {
  if (typeof window === "undefined") return false;
  try {
    return window.matchMedia?.("(display-mode: standalone)")?.matches === true || window.navigator?.standalone === true;
  } catch {
    return false;
  }
}

export function captureInstallPrompt() {
  if (captured || typeof window === "undefined") return;
  captured = true;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e;
    update();
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    installedNow = true;
    update();
  });
  update();
}

/** Shows the browser's install dialog. Resolves "accepted" | "dismissed" | "unavailable". */
export async function promptInstall() {
  const e = deferred;
  if (!e) return "unavailable";
  deferred = null; // a prompt event can only be used once
  update();
  try {
    await e.prompt();
    const choice = await e.userChoice;
    return choice?.outcome === "accepted" ? "accepted" : "dismissed";
  } catch (err) {
    console.warn("[pwa] install prompt failed:", err?.message);
    return "unavailable";
  }
}

function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** { canPrompt, installed } for this page, kept current. */
export function useInstallPrompt() {
  return useSyncExternalStore(subscribe, () => snapshot, () => snapshot);
}

/** This device and browser (see detectDevice). */
export function currentDevice() {
  if (typeof navigator === "undefined") return detectDevice({});
  return detectDevice({
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints,
    standalone: navigator.standalone === true,
    displayStandalone: runningInstalled(),
  });
}

captureInstallPrompt();
