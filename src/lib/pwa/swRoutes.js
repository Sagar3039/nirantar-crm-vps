/**
 * Decisions the service worker makes, as plain functions so they can be unit-tested (tests/pwa.test.js).
 * vite-plugin-pwa.js copies their source text into dist/sw.js (fn.toString()), so each one must stay
 * self-contained: no imports, no module constants, only each other by name (all of them are copied).
 *
 *   swRoute(req)                      what to do with a request: "navigate" | "asset" | "static" | "bypass"
 *   safePushPath(link)                an in-app path from a push payload, or "" (never another site)
 *   pushNotificationFrom(payload)     the notification to show for a push message ({ data } from server/src/push)
 */

/**
 * req: { url, method, mode, origin (the service worker's origin), hasAuthorization, hasRange }.
 *
 *   bypass    not touched: the browser goes to the network exactly as without a service worker. Everything that is
 *             not ours to cache: other sites (Firestore, Cloud Functions, Firebase Auth, Razorpay / Stripe, Google
 *             APIs), every non-GET, anything carrying credentials (Authorization) or a Range, the server endpoints
 *             (/api, /webhooks, /auth, /oauth, Firebase's reserved /__/ URLs), published sites (/s/), the chat widget,
 *             landing-page kit and audio, the manifest and the service worker itself.
 *   navigate  an app page: always from the network; only when the network fails, the offline page.
 *   asset     a content-hashed build file (/assets/name-HASH.ext): it never changes, so cache first.
 *   static    the app icons: cached, refreshed in the background.
 */
export function swRoute(req) {
  if (!req || String(req.method || "GET").toUpperCase() !== "GET") return "bypass";
  let u;
  try {
    u = new URL(String(req.url));
  } catch {
    return "bypass";
  }
  if (u.origin !== String(req.origin || "")) return "bypass";
  if (req.hasAuthorization || req.hasRange) return "bypass";
  const p = u.pathname;
  if (/^\/(api|webhooks|auth|oauth|__|s|widget|taste|audio)(\/|$)/.test(p)) return "bypass";
  if (p === "/sw.js" || p === "/manifest.webmanifest") return "bypass";
  if (req.mode === "navigate") {
    // A file (robots.txt, sitemap.xml, a download) is not an app page.
    if (/\.[A-Za-z0-9]+$/.test(p) && !/\.html$/.test(p)) return "bypass";
    return "navigate";
  }
  if (u.search) return "bypass"; // build files never carry a query string
  if (/^\/assets\/[^/]+-[A-Za-z0-9_-]{8}\.(js|mjs|css|woff2?|ttf|png|jpe?g|svg|webp|avif|gif|ico|wasm)$/.test(p)) return "asset";
  if (/^\/(icons\/[A-Za-z0-9_.-]+\.png|favicon\.svg|favicon-48\.png|favicon\.ico|apple-touch-icon\.png)$/.test(p)) return "static";
  return "bypass";
}

/**
 * An in-app path ("/account/x/contacts/y?tab=z") or "". One leading slash not followed by another slash or a
 * backslash; no whitespace, control characters or backslashes anywhere (browsers strip tabs and newlines, so
 * "/<tab>/evil.com" would become "//evil.com"). Same rules as the bell (safeLink, cleanLink on the server).
 */
export function safePushPath(link) {
  const s = String(link == null ? "" : link);
  if (!/^\/(?![/\\])/.test(s)) return "";
  if (/[\s\\\u0000-\u001f\u007f-\u009f]/.test(s)) return "";
  return s.length > 500 ? "" : s;
}

/**
 * The notification for one push. payload: what FCM delivered (event.data.json()): { data: { title, body, link, tag,
 * nid, icon, ts, test } } - a "notification" block is read too. Anything missing or unsafe falls back, so a malformed
 * push still shows something (browsers require every push to show a notification unless the app is focused).
 * Returns { title, options, test } (options for registration.showNotification).
 */
export function pushNotificationFrom(payload) {
  const obj = (v) => (v && typeof v === "object" ? v : {});
  const p = obj(payload);
  const d = obj(p.data);
  const n = obj(p.notification);
  const clip = (v, max) => {
    const s = String(v == null ? "" : v).replace(/\s+/g, " ").trim();
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
  };
  const tag = /^[A-Za-z0-9_:.-]{1,150}$/.test(String(d.tag || "")) ? String(d.tag) : "nirantar-push";
  const icon = /^https:\/\/[^\s"'<>]+$/.test(String(d.icon || "")) ? String(d.icon) : "/icons/icon-192.png";
  const ts = Number(d.ts);
  return {
    title: clip(d.title || n.title, 120) || "New notification", // i18n-ignore: the service worker has no i18n runtime
    test: d.test === "1",
    options: {
      body: clip(d.body || n.body, 240),
      tag,
      icon,
      badge: "/icons/badge-96.png",
      ...(Number.isFinite(ts) && ts > 0 ? { timestamp: ts } : {}),
      data: { link: safePushPath(d.link) || "/dashboard", nid: clip(d.nid, 200) },
    },
  };
}
