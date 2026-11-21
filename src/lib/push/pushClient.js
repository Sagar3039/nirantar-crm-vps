/**
 * Push notifications on this browser (Firebase Cloud Messaging, web push). The person switches it on with a click
 * (Notifications > Alerts on this device > Push on this device): only then is the notification permission asked.
 *
 *   enablePush(uid)        permission -> FCM token for our service worker -> pushDevice({ action: "register" })
 *   disablePush()          pushDevice({ action: "unregister" }) + the browser's push subscription is cancelled,
 *                          which also kills the token at FCM
 *   sendTestPush(link)     a test notification to this browser only
 *   syncPushDevice(uid)    on every app start: re-registers every few days (or when FCM rotated the token); when
 *                          someone else signs in on this browser, the previous person's registration is dropped
 *   pushDeviceStillRegistered(uid)  the server removes dead registrations; the settings switch follows
 *
 * Server side: functions/src/push (PushDevice docs, the pushDevice callable, pushes for new bell entries).
 * firebase/messaging is loaded only here, on demand.
 */
import { doc, getDoc } from "firebase/firestore";
import app, { db, functions } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";
import { serviceWorkerRegistration, serviceWorkerSupported, pwaHostAllowed } from "@/lib/pwa/serviceWorker";
import { currentDevice } from "@/lib/pwa/installPrompt";
import {
  checkVapidKey, clearPushState, deviceLabel, needsRefresh, pushOnFor, pushSupport, readPushState, writePushState,
} from "./pushModel";

const VAPID_KEY = import.meta.env?.VITE_FCM_VAPID_KEY || "";

const callPushDevice = (data) => httpsCallable(functions, "pushDevice")(data).then((r) => r.data || {});

export class PushError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** What this browser can do right now ({ state, message }, see pushSupport). */
export function currentPushSupport() {
  const device = currentDevice();
  return pushSupport({
    vapidKey: VAPID_KEY,
    hostAllowed: pwaHostAllowed(),
    secure: typeof window !== "undefined" && window.isSecureContext === true,
    serviceWorker: serviceWorkerSupported(),
    pushManager: typeof window !== "undefined" && "PushManager" in window,
    notification: typeof window !== "undefined" && "Notification" in window,
    os: device.os,
    installed: device.installed,
    permission: typeof window !== "undefined" && "Notification" in window ? window.Notification.permission : "default",
  });
}

export function pushOnHere(uid) {
  return pushOnFor(readPushState(), uid);
}

function askPermission() {
  if (!("Notification" in window)) return Promise.resolve("denied");
  if (window.Notification.permission !== "default") return Promise.resolve(window.Notification.permission);
  return new Promise((resolve) => {
    try {
      const r = window.Notification.requestPermission((p) => resolve(p)); // older Safari: callback only
      if (r && typeof r.then === "function") r.then(resolve, () => resolve(window.Notification.permission));
    } catch {
      resolve(window.Notification.permission);
    }
  });
}

async function readyRegistration() {
  const reg = await serviceWorkerRegistration();
  if (!reg) throw new PushError("unsupported", "Push notifications need the installable app, which isn't available in this browser or on this address.");
  await navigator.serviceWorker.ready;
  return reg;
}

async function fcmToken(reg) {
  const { getMessaging, getToken, isSupported } = await import("firebase/messaging");
  if (!(await isSupported().catch(() => false))) throw new PushError("unsupported", "This browser can't receive push notifications.");
  const vapid = checkVapidKey(VAPID_KEY);
  if (!vapid.ok) throw new PushError("not-configured", currentPushSupport().message);
  const token = await getToken(getMessaging(app), { vapidKey: vapid.key, serviceWorkerRegistration: reg });
  if (!token) throw new PushError("no-token", "This browser didn't give us a push address. Try again.");
  return token;
}

async function register(uid, token) {
  const res = await callPushDevice({
    action: "register",
    token,
    label: deviceLabel(navigator.userAgent, navigator.maxTouchPoints),
    platform: currentDevice().os,
  });
  writePushState({ uid, token, id: res.id || "", at: Date.now() });
  return res;
}

/** Cancels this browser's push subscription: FCM then refuses the old token, so nothing more arrives here. */
async function unsubscribeHere() {
  try {
    const reg = serviceWorkerSupported() ? await navigator.serviceWorker.getRegistration("/") : null;
    const sub = await reg?.pushManager?.getSubscription();
    if (sub) await sub.unsubscribe();
  } catch (err) {
    console.debug("[push] could not cancel the push subscription:", err?.message);
  }
}

/** Switch push on for this browser (call from a click). Throws PushError with a message to show. */
export async function enablePush(uid) {
  if (!uid) throw new PushError("signed-out", "Sign in first.");
  const support = currentPushSupport();
  if (support.state !== "ok") throw new PushError(support.state, support.message);
  const permission = await askPermission();
  if (permission !== "granted") {
    throw new PushError(permission === "denied" ? "denied" : "dismissed", permission === "denied"
      ? "Notifications are blocked for this site. Allow them in your browser's site settings, then switch this on again."
      : "Notifications weren't allowed, so push stays off.");
  }
  const reg = await readyRegistration();
  let token;
  try {
    token = await fcmToken(reg);
  } catch (err) {
    if (err instanceof PushError) throw err;
    console.warn("[push] token request failed:", err?.code || err?.message);
    throw new PushError("no-token", "Couldn't set up push for this browser. Check your connection and try again.");
  }
  return register(uid, token);
}

/** Switch push off for this browser. Never throws. */
export async function disablePush() {
  const state = readPushState();
  clearPushState();
  if (state?.token) await callPushDevice({ action: "unregister", token: state.token }).catch((err) => console.debug("[push] unregister failed:", err?.message));
  await unsubscribeHere();
}

export async function sendTestPush(link) {
  const state = readPushState();
  if (!state?.token) throw new PushError("off", "Push is off for this browser.");
  return callPushDevice({ action: "test", token: state.token, link });
}

/** Is this browser still registered on the server? (It removes registrations FCM reports as dead.) */
export async function pushDeviceStillRegistered(uid) {
  const state = readPushState();
  if (!pushOnFor(state, uid) || !state.id) return pushOnFor(state, uid);
  try {
    const snap = await getDoc(doc(db, "PushDevice", state.id));
    if (snap.exists()) return true;
    clearPushState();
    return false;
  } catch {
    return true; // can't tell (offline): leave the switch as it is
  }
}

/**
 * App start for a signed-in person (uid) or a sign-out (uid null). Returns what it did, for logs and tests:
 * "off" | "signed-out" | "other-user" | "permission-lost" | "fresh" | "refreshed".
 */
export async function syncPushDevice(uid) {
  const state = readPushState();
  if (!state) return "off";
  if (!uid) return "signed-out";
  if (state.uid !== uid) {
    // Someone else used push on this browser: their alerts must not keep arriving here.
    clearPushState();
    await callPushDevice({ action: "unregister", token: state.token }).catch(() => null);
    await unsubscribeHere();
    return "other-user";
  }
  if (!("Notification" in window) || window.Notification.permission !== "granted") {
    await disablePush();
    return "permission-lost";
  }
  if (!needsRefresh(state)) return "fresh";
  const reg = await readyRegistration();
  const token = await fcmToken(reg);
  if (token !== state.token) await callPushDevice({ action: "unregister", token: state.token }).catch(() => null);
  await register(uid, token);
  return "refreshed";
}
