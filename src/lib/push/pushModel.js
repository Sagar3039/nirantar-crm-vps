/**
 * Push notifications in the browser, the pure parts (tests import this file; no Firebase, no React).
 *
 *   checkVapidKey(key)      is VITE_FCM_VAPID_KEY a web push public key? (fail closed: no key, no push)
 *   pushSupport(env)        can this browser get push right now, and if not, what to tell the person
 *   push state (localStorage "nirantar_push_device"): { uid, token, id, at } - the FCM token this browser registered,
 *                           for whom, and when (re-registered every few days so the server can drop dead devices)
 *   PUSH_GROUPS             which bell types each per-event switch covers. Must match functions/src/push/prefs.js
 *                           (tests/pwa.test.js compares them).
 */

export const PUSH_STATE_KEY = "nirantar_push_device";
export const REFRESH_AFTER_MS = 3 * 24 * 3600 * 1000;

/**
 * The VAPID public key from Firebase console > Project settings > Cloud Messaging > Web Push certificates: an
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
  const vapid = checkVapidKey(env.vapidKey);
  if (!vapid.ok) {
    return {
      state: "not-configured",
      message: vapid.reason === "missing"
        ? "Push notifications aren't set up for this app yet: the web push key (VITE_FCM_VAPID_KEY) is missing. Ask your platform admin to add it."
        : "Push notifications aren't set up correctly: the web push key (VITE_FCM_VAPID_KEY) isn't valid. Ask your platform admin to check it.",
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
  return { uid: o.uid, token: o.token, id: typeof o.id === "string" ? o.id : "", at: Number(o.at) || 0 };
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
