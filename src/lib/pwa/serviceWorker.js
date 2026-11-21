/**
 * Registers the service worker (dist/sw.js, see src/lib/pwa/serviceWorkerSource.js) and runs the update flow:
 *
 *   a new version installed while this tab runs an older build -> onUpdateAvailable listeners ("New version
 *   available - Reload") -> applyUpdate(): the waiting worker takes over, then this tab reloads once.
 *
 * A tab that already runs the new build (it loaded the new HTML before the new worker finished installing) lets the
 * waiting worker take over silently: there is nothing to reload. Chunk-load recovery (src/lib/lazyWithRetry.js) is
 * unaffected: app pages always come from the network, so its reload always gets the newest build.
 *
 * Only in production builds, over https (or localhost), on the app's own hosts (never on a customer's custom domain,
 * which serves their published site).
 */
import { isAppHost } from "@/lib/publicPaths";

/* global __APP_BUILD_ID__ */
const PAGE_BUILD = typeof __APP_BUILD_ID__ !== "undefined" ? __APP_BUILD_ID__ : "dev";
const CHECK_EVERY_MS = 60 * 60 * 1000; // an installed app can stay open for days
const MIN_CHECK_GAP_MS = 5 * 60 * 1000;

/** The app's own host (not a customer's domain). */
export function pwaHostAllowed() {
  if (typeof window === "undefined") return false;
  return isAppHost(window.location.hostname, import.meta.env?.VITE_APP_HOSTS);
}

export function serviceWorkerSupported() {
  return typeof window !== "undefined" && typeof navigator !== "undefined" && "serviceWorker" in navigator && window.isSecureContext === true;
}

export function serviceWorkerEnabled() {
  return Boolean(import.meta.env?.PROD) && serviceWorkerSupported() && pwaHostAllowed();
}

let registrationPromise = null;
let updateReady = false;
let userAccepted = false;
let reloading = false;
let lastCheck = 0;
const listeners = new Set();

function announce() {
  if (updateReady) return;
  updateReady = true;
  listeners.forEach((fn) => {
    try {
      fn();
    } catch (err) {
      console.warn("[pwa] update listener failed:", err?.message);
    }
  });
}

/** The build id of a waiting worker (null when it doesn't answer). */
function versionOf(worker) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(null), 2000);
    channel.port1.onmessage = (e) => {
      clearTimeout(timer);
      resolve(e.data?.buildId || null);
    };
    try {
      worker.postMessage({ type: "GET_VERSION" }, [channel.port2]);
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

async function onWaiting(reg) {
  const waiting = reg.waiting;
  if (!waiting || !navigator.serviceWorker.controller) return; // first install: nothing to update
  const version = await versionOf(waiting);
  if (version && version === PAGE_BUILD) {
    waiting.postMessage({ type: "SKIP_WAITING" }); // this tab already runs it: take over quietly, no reload
    return;
  }
  announce();
}

function watch(reg) {
  if (reg.waiting) onWaiting(reg);
  reg.addEventListener("updatefound", () => {
    const worker = reg.installing;
    if (!worker) return;
    worker.addEventListener("statechange", () => {
      if (worker.state === "installed") onWaiting(reg);
    });
  });
}

function checkForUpdate(reg) {
  const now = Date.now();
  if (now - lastCheck < MIN_CHECK_GAP_MS) return;
  lastCheck = now;
  reg.update().catch(() => {}); // offline: try again later
}

/** Registers once; resolves with the registration, or null when the service worker is off here. */
export function registerServiceWorker() {
  if (!serviceWorkerEnabled()) return Promise.resolve(null);
  if (registrationPromise) return registrationPromise;
  registrationPromise = navigator.serviceWorker
    .register("/sw.js", { scope: "/", updateViaCache: "none" })
    .then((reg) => {
      lastCheck = Date.now();
      watch(reg);
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (!userAccepted || reloading) return;
        reloading = true;
        window.location.reload();
      });
      setInterval(() => checkForUpdate(reg), CHECK_EVERY_MS);
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") checkForUpdate(reg);
      });
      return reg;
    })
    .catch((err) => {
      console.warn("[pwa] service worker not registered:", err?.message);
      registrationPromise = null;
      return null;
    });
  return registrationPromise;
}

/** The registration when there is one (registering if needed), for push. */
export function serviceWorkerRegistration() {
  return registerServiceWorker();
}

/** cb() once a newer version is waiting. Returns an unsubscribe function. */
export function onUpdateAvailable(cb) {
  listeners.add(cb);
  if (updateReady) cb();
  return () => listeners.delete(cb);
}

/** "Reload": the waiting version takes over, then this tab reloads (once). */
export async function applyUpdate() {
  const reg = registrationPromise ? await registrationPromise : null;
  const waiting = reg?.waiting;
  if (!waiting) {
    window.location.reload();
    return;
  }
  userAccepted = true;
  waiting.postMessage({ type: "SKIP_WAITING" });
  // Should the controller never change (another tab already activated it), reload anyway.
  setTimeout(() => {
    if (!reloading) {
      reloading = true;
      window.location.reload();
    }
  }, 4000);
}
