/**
 * Agency mobile-app settings (Company > White Label > Mobile app) and the device checks behind the Mobile App page.
 * Pure: no React, no Firebase, no window (callers pass what they read from the browser), so tests import it directly.
 *
 *   Agency.mobile_app_urls = { ios, android }  store links of the agency's own native app ("" = none). https only,
 *                                              on the store's own host; firestore.rules enforce the same patterns.
 *   Agency.mobile_app_icon = { url, size }     square https image, at least 512 px: the installed web app's icon.
 */

export const STORE_HOSTS = Object.freeze({
  ios: ["apps.apple.com", "itunes.apple.com", "testflight.apple.com"],
  android: ["play.google.com"],
});

const STORE_NAME = { ios: "App Store", android: "Google Play" };
export const MIN_APP_ICON_SIZE = 512;
const MAX_URL = 500;

/** One store link: "" is allowed (no link). Returns { ok, url, error }. */
export function checkStoreUrl(kind, value) {
  const raw = String(value ?? "").trim();
  if (!raw) return { ok: true, url: "" };
  const where = STORE_NAME[kind] || "store";
  if (raw.length > MAX_URL) return { ok: false, url: raw, error: `The ${where} link is too long.` };
  let u;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, url: raw, error: `The ${where} link isn't a web address. Copy it from your app's ${where} page.` };
  }
  if (u.protocol !== "https:") return { ok: false, url: raw, error: `The ${where} link must start with https://.` };
  if (!(STORE_HOSTS[kind] || []).includes(u.hostname.toLowerCase()) || u.pathname.length < 2 || u.username || u.password || u.port) {
    return { ok: false, url: raw, error: `The ${where} link must be a ${STORE_HOSTS[kind]?.[0] || "store"} address.` };
  }
  return { ok: true, url: u.toString() };
}

/** Both links. Returns { ok, value: { ios, android }, errors: { ios?, android? } }. */
export function checkStoreUrls(input = {}) {
  const ios = checkStoreUrl("ios", input.ios);
  const android = checkStoreUrl("android", input.android);
  const errors = {};
  if (!ios.ok) errors.ios = ios.error;
  if (!android.ok) errors.android = android.error;
  return { ok: ios.ok && android.ok, value: { ios: ios.ok ? ios.url : "", android: android.ok ? android.url : "" }, errors };
}

/** The valid store links of an agency doc, for the Mobile App page: { ios, android } (null = none). */
export function storeLinksOf(agency) {
  const cfg = agency?.mobile_app_urls || {};
  const ios = checkStoreUrl("ios", cfg.ios);
  const android = checkStoreUrl("android", cfg.android);
  return { ios: ios.ok && ios.url ? ios.url : null, android: android.ok && android.url ? android.url : null };
}

/** An app icon the browser loaded: { url, width, height } -> { ok, value: { url, size }, error }. "" url clears it. */
export function checkAppIcon({ url, width, height } = {}) {
  const raw = String(url ?? "").trim();
  if (!raw) return { ok: true, value: null };
  let u;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, error: "The app icon must be a full https:// address of an image." };
  }
  if (u.protocol !== "https:" || raw.length > 1000) return { ok: false, error: "The app icon must be a full https:// address of an image." };
  const w = Number(width);
  const h = Number(height);
  if (!w || !h) return { ok: false, error: "That image couldn't be loaded. Check the address opens the image itself." };
  if (w !== h) return { ok: false, error: `The app icon must be square (this one is ${w} × ${h} px).` };
  if (w < MIN_APP_ICON_SIZE) return { ok: false, error: `The app icon must be at least ${MIN_APP_ICON_SIZE} × ${MIN_APP_ICON_SIZE} px (this one is ${w} × ${h} px).` };
  return { ok: true, value: { url: u.toString(), size: Math.min(w, 4096) } };
}

/* ------------------------------------------------------------------ devices ------------------------------------------------------------------ */

/**
 * Which phone / computer and browser this is, from navigator values:
 *   { userAgent, maxTouchPoints, standalone (navigator.standalone), displayStandalone (display-mode: standalone) }
 * Returns { os: "ios" | "android" | "desktop", browser: "safari" | "chrome" | "edge" | "samsung" | "firefox" | "other",
 *           installed }. iPadOS reports itself as a Mac: a Mac with a touch screen is an iPad.
 */
export function detectDevice({ userAgent = "", maxTouchPoints = 0, standalone = false, displayStandalone = false } = {}) {
  const ua = String(userAgent);
  const ipad = /Macintosh/.test(ua) && Number(maxTouchPoints) > 1;
  const os = /iPhone|iPad|iPod/.test(ua) || ipad ? "ios" : /Android/i.test(ua) ? "android" : "desktop";
  let browser = "other";
  if (/EdgiOS|EdgA|Edg\//.test(ua)) browser = "edge";
  else if (/SamsungBrowser/.test(ua)) browser = "samsung";
  else if (/FxiOS|Firefox\//.test(ua)) browser = "firefox";
  else if (/CriOS|Chrome\/|Chromium\//.test(ua)) browser = "chrome";
  else if (/Safari\//.test(ua) && /Version\//.test(ua)) browser = "safari";
  return { os, browser, installed: Boolean(standalone || displayStandalone) };
}

/**
 * How to install here. canPrompt: the browser handed us its install prompt (beforeinstallprompt).
 *   installed        already running as the installed app
 *   prompt           show our "Install app" button
 *   ios-safari       Share > Add to Home Screen
 *   ios-other        another iPhone browser: Share > Add to Home Screen works on iOS 16.4+, Safari always
 *   android          browser menu > Install app / Add to Home screen (the prompt isn't available right now)
 *   desktop          Chrome / Edge: the install icon in the address bar, or the browser menu
 *   desktop-safari   Safari on a Mac: File > Add to Dock
 *   unsupported      Firefox on a computer: cannot install web apps
 */
export function installMethod(device, { canPrompt = false } = {}) {
  if (device?.installed) return "installed";
  if (canPrompt) return "prompt";
  if (device?.os === "ios") return device.browser === "safari" ? "ios-safari" : "ios-other";
  if (device?.os === "android") return "android";
  if (device?.browser === "safari") return "desktop-safari";
  if (device?.browser === "firefox") return "unsupported";
  return "desktop";
}
