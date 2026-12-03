/**
 * Push notifications in the browser, the pure parts (tests import this file; no Firebase, no React).
 *
 *   checkVapidKey(key)      is the server's VAPID key (VAPID_PUBLIC_KEY, server/src/push) a web push public key?
 *                           (fail closed: no key, no push)
 *   urlBase64ToUint8Array   the key as PushManager.subscribe wants it
 *   pushSupport(env)        can this browser get push right now, and if not, what to tell the person
 *   push state (localStorage "nirantar_push_device"): { uid, token, id, at, kind } - the push subscription endpoint
 *                           this browser registered (kind "webpush"; older states are Firebase Cloud Messaging tokens),
 *                           for whom, and when (re-registered every few days so the server can drop dead devices)
 *   PUSH_GROUPS             which bell types each per-event switch covers. Must match functions/src/push/prefs.js
 *                           and server/src/push/index.js (tests/pwa.test.js compares them).
 */

/** base64url -> Uint8Array (PushManager.subscribe applicationServerKey). */
export function urlBase64ToUint8Array(value) {
  const s = String(value || "").replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(s + "=".repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

export const PUSH_STATE_KEY = "nirantar_push_device";
export const REFRESH_AFTER_MS = 3 * 24 * 3600 * 1000;

/**
 * The VAPID public key the server hands out (pushDevice { action: "config" }; VAPID_PUBLIC_KEY on the VPS): an
 * uncompressed P-256 point, 65 bytes, base64url (87 characters, starting with "B").
 */
export function checkVapidKey(key) {
  const k = String(key || "").trim().replace(/=+$/, "");
  if (!k) return { ok: false, reason: "missing" };
  if (!/^[A-Za-z0-9_-]+$/.test(k) || k.length !== 87 || k[0] !== "B") return { ok: false, reason: "invalid" };
  return { ok: true, key: k };
}

/**
 * env: { vapidKey, secure, serviceWorker, pushManager, notification, os, installed, permission, hostAllowed }
 *   vapidKey undefined = not loaded from the server yet (not judged; enablePush checks it once loaded)
 * Returns { state, message }:
 *   ok                 push can be switched on
 *   not-configured     no (valid) web push key in this build
 *   host               this address isn't one of the app's own (a custom domain)
 *   insecure           not https
 *   ios-install-first  iPhone / iPad in the browser: Apple only allows push for apps added to the Home Screen
 *   unsupported        the browser has no web push
 *   denied             the person blocked notifications for this site
 */
export function pushSupport(env = {}) {
  const vapid = env.vapidKey === undefined ? { ok: true } : checkVapidKey(env.vapidKey);
  if (!vapid.ok) {
    return {
      state: "not-configured",
      message: vapid.reason === "missing"
        ? "Push notifications aren't set up on the server yet: the web push keys (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY) are missing. Ask your platform admin to add them."
        : "Push notifications aren't set up correctly: the server's web push key (VAPID_PUBLIC_KEY) isn't valid. Ask your platform admin to check it.",
    };
  }
  if (env.hostAllowed === false) return { state: "host", message: "Push notifications only work on the app's main address, not on this domain." };
  if (!env.secure) return { state: "insecure", message: "Push notifications need a secure (https) connection." };
  if (env.os === "ios" && !env.installed) {
    return { state: "ios-install-first", message: "On iPhone and iPad, add this app to your Home Screen first, then open it from there and switch this on." };
  }
  if (!env.serviceWorker || !env.pushManager || !env.notification) {
    return { state: "unsupported", message: "This browser can't receive push notifications. Try Chrome, Edge, Firefox or Safari." };
  }
  if (env.permission === "denied") {
    return { state: "denied", message: "Notifications are blocked for this site. Allow them in your browser's site settings, then switch this on again." };
  }
  return { state: "ok", message: "" };
}

export function parsePushState(raw) {
  let o = null;
  try {
    o = raw ? JSON.parse(raw) : null;
  } catch {
    o = null;
  }
  if (!o || typeof o !== "object") return null;
  if (typeof o.uid !== "string" || !o.uid || typeof o.token !== "string" || !o.token) return null;
  return { uid: o.uid, token: o.token, id: typeof o.id === "string" ? o.id : "", at: Number(o.at) || 0, kind: o.kind === "webpush" ? "webpush" : "fcm" };
}

function storage() {
  try {
    return typeof window !== "undefined" && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function readPushState() {
  try {
    return parsePushState(storage()?.getItem(PUSH_STATE_KEY));
  } catch {
    return null;
  }
}

export function writePushState(state) {
  try {
    storage()?.setItem(PUSH_STATE_KEY, JSON.stringify(state));
  } catch (err) {
    console.debug("[push] could not save the device state:", err?.message);
  }
}

export function clearPushState() {
  try {
    storage()?.removeItem(PUSH_STATE_KEY);
  } catch {
    /* storage unavailable */
  }
}

/** Is push registered on this browser for this person? */
export function pushOnFor(state, uid) {
  return Boolean(state && uid && state.uid === uid);
}

/** Time to re-register (the server drops devices that haven't checked in for a long time). */
export function needsRefresh(state, now = Date.now(), maxAgeMs = REFRESH_AFTER_MS) {
  return !state || !state.at || now - state.at > maxAgeMs;
}

/** "Chrome on Android", "Safari on iPhone", ... (shown in device lists; no version numbers). */
export function deviceLabel(userAgent = "", maxTouchPoints = 0) {
  const ua = String(userAgent);
  const ipad = /iPad/.test(ua) || (/Macintosh/.test(ua) && Number(maxTouchPoints) > 1);
  const os = /iPhone|iPod/.test(ua) ? "iPhone" : ipad ? "iPad" : /Android/i.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows"
    : /Mac OS X|Macintosh/.test(ua) ? "Mac" : /CrOS/.test(ua) ? "ChromeOS" : /Linux/.test(ua) ? "Linux" : "this device";
  const browser = /EdgiOS|EdgA|Edg\//.test(ua) ? "Edge" : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /FxiOS|Firefox\//.test(ua) ? "Firefox"
    : /OPR\/|Opera/.test(ua) ? "Opera" : /CriOS|Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  return `${browser} on ${os}`;
}

/** Same groups as functions/src/push/prefs.js PUSH_GROUPS (a per-event switch -> the bell types it covers). */
export const PUSH_GROUPS = Object.freeze({
  push_leads: ["new_lead", "contact_assigned", "form_submitted"],
  push_messages: ["client_reply", "missed_call"],
  push_appointments: ["appointment_booked", "appointment_cancelled"],
  push_tasks: ["task_assigned"],
  push_payments: ["payment_received", "payment_failed", "estimate_answered"],
  push_deals: ["new_deal", "deal_assigned"],
});
export const PUSH_OTHER = "push_other";
