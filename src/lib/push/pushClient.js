/**
 * Push notifications on this browser: standard Web Push (VAPID) from the VPS (server/src/push), no Firebase. The
 * person switches it on with a click (Notifications > Alerts on this device > Push on this device): only then is the
 * notification permission asked.
 *
 *   loadPushConfig()       the server's VAPID public key (pushDevice { action: "config" }), fetched once
 *   enablePush(uid)        permission -> PushManager.subscribe(server key) on our service worker -> pushDevice register
 *   disablePush()          pushDevice unregister + the browser's push subscription is cancelled
 *   sendTestPush(link)     a test notification to this browser only
 *   syncPushDevice(uid)    on every app start: re-registers every few days (or when the browser changed the
 *                          subscription, or it was a Firebase Cloud Messaging one); when someone else signs in on this
 *                          browser, the previous person's registration is dropped
 *   pushDeviceStillRegistered(uid)  the server removes dead registrations; the settings switch follows
 *
 * The push state of this browser (pushModel.js) keeps the subscription endpoint as `token`.
 */
import { functions } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";
import { serviceWorkerRegistration, serviceWorkerSupported, pwaHostAllowed } from "@/lib/pwa/serviceWorker";
import { currentDevice } from "@/lib/pwa/installPrompt";
import {
  checkVapidKey, clearPushState, deviceLabel, needsRefresh, pushOnFor, pushSupport, readPushState, writePushState, urlBase64ToUint8Array,
} from "./pushModel";

const callPushDevice = (data) => httpsCallable(functions, "pushDevice")(data).then((r) => r.data || {});

export class PushError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

let config = null; // { configured, publicKey } once loaded
let loading = null;
/** The server's VAPID public key (cached; null when it could not be read). */
export function loadPushConfig() {
  if (config) return Promise.resolve(config);
  if (!loading) {
    loading = callPushDevice({ action: "config" })
      .then((c) => { config = { configured: c.configured === true, publicKey: String(c.publicKey || "") }; return config; })
      .catch((err) => { console.debug("[push] config not loaded:", err?.message); return null; })
      .finally(() => { loading = null; });
  }
  return loading;
}

/** What this browser can do right now ({ state, message }, see pushSupport). Before the key is loaded it is not judged. */
export function currentPushSupport() {
  const device = currentDevice();
  return pushSupport({
    vapidKey: config ? (config.configured ? config.publicKey : "") : undefined,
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

const sameKey = (sub, key) => {
  try {
    const a = new Uint8Array(sub.options?.applicationServerKey || []);
    const b = urlBase64ToUint8Array(key);
    return a.length === b.length && a.every((x, i) => x === b[i]);
  } catch {
    return false;
  }
};

/** This browser's push subscription for the server's key (a subscription made for another key is replaced). */
async function subscription(reg) {
  const cfg = await loadPushConfig();
  const vapid = checkVapidKey(cfg?.configured ? cfg.publicKey : "");
  if (!vapid.ok) throw new PushError("not-configured", currentPushSupport().message || "Push notifications aren't set up on the server yet.");
  if (!reg.pushManager) throw new PushError("unsupported", "This browser can't receive push notifications.");
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub, vapid.key)) {
    await sub.unsubscribe().catch(() => null); // made for Firebase Cloud Messaging or an older key
    sub = null;
  }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(vapid.key) });
  const json = sub.toJSON ? sub.toJSON() : sub;
  if (!json?.endpoint || !json?.keys?.p256dh || !json?.keys?.auth) throw new PushError("no-token", "This browser didn't give us a push address. Try again.");
  return { endpoint: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth } };
}

async function register(uid, sub) {
  const res = await callPushDevice({
    action: "register",
    subscription: sub,
    label: deviceLabel(navigator.userAgent, navigator.maxTouchPoints),
    platform: currentDevice().os,
  });
  writePushState({ uid, token: sub.endpoint, id: res.id || "", at: Date.now(), kind: "webpush" });
  return res;
}

/** Cancels this browser's push subscription: the push service then refuses it, so nothing more arrives here. */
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
  await loadPushConfig();
  const support = currentPushSupport();
  if (support.state !== "ok") throw new PushError(support.state, support.message);
  const permission = await askPermission();
  if (permission !== "granted") {
    throw new PushError(permission === "denied" ? "denied" : "dismissed", permission === "denied"
      ? "Notifications are blocked for this site. Allow them in your browser's site settings, then switch this on again."
      : "Notifications weren't allowed, so push stays off.");
  }
  const reg = await readyRegistration();
  let sub;
  try {
    sub = await subscription(reg);
  } catch (err) {
    if (err instanceof PushError) throw err;
    console.warn("[push] subscription failed:", err?.name || err?.message);
    throw new PushError("no-token", "Couldn't set up push for this browser. Check your connection and try again.");
  }
  return register(uid, sub);
}

/** Switch push off for this browser. Never throws. */
export async function disablePush() {
  const state = readPushState();
  clearPushState();
  if (state?.token && state.kind === "webpush") await callPushDevice({ action: "unregister", endpoint: state.token }).catch((err) => console.debug("[push] unregister failed:", err?.message));
  await unsubscribeHere();
}

export async function sendTestPush(link) {
  const state = readPushState();
  if (!state?.token) throw new PushError("off", "Push is off for this browser.");
  return callPushDevice({ action: "test", endpoint: state.token, link });
}

/** Is this browser still registered on the server? (It removes registrations the push service reports as dead.) */
export async function pushDeviceStillRegistered(uid) {
  const state = readPushState();
  if (!pushOnFor(state, uid)) return false;
  if (state.kind !== "webpush") return true; // a Firebase Cloud Messaging registration: syncPushDevice moves it
  try {
    const { registered } = await callPushDevice({ action: "status", endpoint: state.token });
    if (registered) return true;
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
    if (state.kind === "webpush") await callPushDevice({ action: "unregister", endpoint: state.token }).catch(() => null);
    await unsubscribeHere();
    return "other-user";
  }
  if (!("Notification" in window) || window.Notification.permission !== "granted") {
    await disablePush();
    return "permission-lost";
  }
  if (state.kind === "webpush" && !needsRefresh(state)) return "fresh";
  const reg = await readyRegistration();
  const sub = await subscription(reg);
  if (state.kind === "webpush" && sub.endpoint !== state.token) await callPushDevice({ action: "unregister", endpoint: state.token }).catch(() => null);
  await register(uid, sub);
  return "refreshed";
}
