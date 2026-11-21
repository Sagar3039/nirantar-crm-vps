/**
 * Web push (Firebase Cloud Messaging) for the bell. Firestore and Messaging are injected so the tests run on an
 * in-memory database and a fake FCM (functions/test/push.test.js); ./index.js binds the real ones.
 *
 * PushDevice/{id}  one browser that switched push on. id = sha256(token) (first 40 hex), so the same browser is one
 *                  doc whoever registers it: when another person signs in there and switches push on, the device
 *                  moves to them. { user_id, token, label, platform, created_at, updated_at }.
 *                  Written only here (firestore.rules: the owner may read their own docs, nobody writes).
 *
 *   register(uid, { token, label, platform })  add / refresh this browser for uid (at most MAX_DEVICES per person;
 *                                               the longest-unused ones go first)
 *   unregister(uid, { token })                  remove this browser. Holding the token proves it is this browser,
 *                                               so it is removed whoever it belonged to (a new person signing in on a
 *                                               shared computer clears the previous person's registration).
 *   sendTest(uid, { token, link })              one test notification to this browser only
 *   sendForNotification(id, notification)      a new bell entry -> its owner's devices, if their switches allow
 *                                               (prefs.js). Devices FCM reports as gone are deleted.
 *
 * Pushes are FCM data messages: the service worker (src/lib/pwa/serviceWorkerSource.js) builds the notification,
 * so a click can open the right page inside the app and nothing is shown while the app is in front.
 */
const crypto = require("node:crypto");
const { HttpsError } = require("firebase-functions/v2/https");
const { pushBlockedReason } = require("./prefs");

const COLLECTION = "PushDevice";
const MAX_DEVICES = 10;
/** FCM expires tokens of devices that have been offline this long; ours re-register every few days while in use. */
const STALE_AFTER_MS = 270 * 24 * 3600 * 1000;
/** A bell entry older than this when its trigger runs (a retry, a restore, a migration) is not pushed. */
const MAX_AGE_MS = 60 * 60 * 1000;
const TTL_SECONDS = 24 * 3600;
/** Only these mean "this token is dead". Anything else (bad payload, credentials, quota) never deletes devices. */
const DEAD_TOKEN_CODES = new Set(["messaging/registration-token-not-registered", "messaging/invalid-registration-token"]);
const PLATFORMS = new Set(["android", "ios", "desktop"]);

const deviceIdFor = (token) => crypto.createHash("sha256").update(String(token)).digest("hex").slice(0, 40);
const validToken = (t) => typeof t === "string" && t.length >= 32 && t.length <= 4096 && /^[A-Za-z0-9_:.-]+$/.test(t);
const cleanText = (s, max) => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const clip = (s, max) => {
  const t = cleanText(s, 10000);
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/** Same rule as lib/notify.js cleanLink: an in-app path, never another site. */
const cleanPath = (link) => {
  const s = String(link ?? "");
  return /^\/(?![/\\])/.test(s) && !/[\s\\\u0000-\u001f\u007f]/.test(s) && s.length <= 500 ? s : "";
};

/** Is this write a new arrival in the bell (created, or re-armed with a new created_at), not a read flip? */
function isArrival(before, after, now = Date.now()) {
  if (!after || after.read === true || !after.user_id) return false;
  if (before && before.created_at === after.created_at) return false;
  const created = Date.parse(after.created_at || "");
  return !Number.isFinite(created) || now - created <= MAX_AGE_MS;
}

/** The FCM data payload (all strings) for one bell entry. */
function pushData(id, n, { icon = "" } = {}) {
  const fallback = /^[A-Za-z0-9_-]{1,128}$/.test(String(n.sub_account_id || "")) ? `/account/${n.sub_account_id}/dashboard` : "/dashboard";
  const ts = Date.parse(n.created_at || "");
  return {
    v: "1",
    nid: String(id).slice(0, 300),
    type: cleanText(n.type, 60),
    title: clip(n.title || "New notification", 120),
    body: clip([n.sub_account_name, n.body].map((x) => cleanText(x, 300)).filter(Boolean).join(" · "), 240),
    link: cleanPath(n.link) || fallback,
    tag: `nirantar-${String(id).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 120)}`,
    icon: /^https:\/\/[^\s"'<>]+$/.test(String(icon || "")) ? String(icon).slice(0, 1000) : "",
    ts: String(Number.isFinite(ts) ? ts : Date.now()),
  };
}

function createPushService({ db, messaging, now = () => Date.now() }) {
  const getDb = typeof db === "function" ? db : () => db;
  const getMessaging = typeof messaging === "function" ? messaging : () => messaging;
  const col = () => getDb().collection(COLLECTION);
  const iso = () => new Date(now()).toISOString();

  async function devicesOf(uid) {
    const snap = await col().where("user_id", "==", uid).limit(50).get();
    return snap.docs.map((d) => ({ id: d.id, ref: d.ref || col().doc(d.id), ...d.data() }));
  }

  async function register(uid, { token, label, platform } = {}) {
    if (!uid) throw new HttpsError("unauthenticated", "You must be signed in.");
    if (!validToken(token)) throw new HttpsError("invalid-argument", "This browser's push address isn't valid. Switch push off and on again.");
    const id = deviceIdFor(token);
    const ref = col().doc(id);
    const snap = await ref.get();
    const prev = snap.exists ? snap.data() : null;
    const at = iso();
    await ref.set({
      user_id: uid,
      token,
      label: cleanText(label, 80) || "Browser",
      platform: PLATFORMS.has(platform) ? platform : "other",
      created_at: prev && prev.user_id === uid && prev.created_at ? prev.created_at : at,
      updated_at: at,
    });
    // At most MAX_DEVICES per person: drop the ones unused the longest.
    const mine = (await devicesOf(uid)).sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || "")));
    for (const d of mine.slice(MAX_DEVICES)) await d.ref.delete().catch(() => null);
    return { ok: true, id, moved: Boolean(prev && prev.user_id && prev.user_id !== uid) };
  }

  async function unregister(uid, { token } = {}) {
    if (!uid) throw new HttpsError("unauthenticated", "You must be signed in.");
    if (!validToken(token)) throw new HttpsError("invalid-argument", "token is required.");
    const ref = col().doc(deviceIdFor(token));
    const snap = await ref.get();
    if (!snap.exists || snap.data().token !== token) return { ok: true, removed: false };
    await ref.delete();
    return { ok: true, removed: true };
  }

  /** Sends to the given devices; deletes the ones FCM says are gone. Returns { sent, failed, removed }. */
  async function deliver(devices, data) {
    if (!devices.length) return { sent: 0, failed: 0, removed: 0 };
    const res = await getMessaging().sendEachForMulticast({
      tokens: devices.map((d) => d.token),
      data,
      webpush: { headers: { Urgency: "high", TTL: String(TTL_SECONDS) } },
    });
    let removed = 0;
    let failed = 0;
    const responses = res?.responses || [];
    for (let i = 0; i < responses.length; i++) {
      const r = responses[i];
      if (r?.success) continue;
      failed++;
      const code = r?.error?.code || r?.error?.errorInfo?.code || "";
      if (DEAD_TOKEN_CODES.has(code) && devices[i]) {
        await devices[i].ref.delete().catch(() => null);
        removed++;
      } else {
        console.warn(`[push] not delivered (${code || "unknown error"}):`, r?.error?.message || "");
      }
    }
    return { sent: responses.length - failed, failed, removed };
  }

  async function sendTest(uid, { token, link } = {}) {
    if (!uid) throw new HttpsError("unauthenticated", "You must be signed in.");
    if (!validToken(token)) throw new HttpsError("invalid-argument", "token is required.");
    const ref = col().doc(deviceIdFor(token));
    const snap = await ref.get();
    if (!snap.exists || snap.data().user_id !== uid || snap.data().token !== token) {
      throw new HttpsError("failed-precondition", "This browser isn't set up for push any more. Switch push off and on again.");
    }
    const data = {
      ...pushData(`test_${Date.now()}`, {
        type: "test",
        title: "Push notifications are working",
        body: "New leads, messages and bookings will show up like this on this device.",
        link: cleanPath(link) || "/dashboard",
        created_at: iso(),
      }),
      tag: "nirantar-test",
      test: "1",
    };
    const out = await deliver([{ id: snap.id || ref.id, ref, ...snap.data() }], data);
    if (out.removed) throw new HttpsError("failed-precondition", "This browser's push registration has expired. Switch push off and on again.");
    if (!out.sent) throw new HttpsError("unavailable", "The test notification couldn't be sent. Try again in a minute.");
    return { ok: true };
  }

  const iconCache = new Map();
  /** The agency's app icon (Company > White Label > Mobile app), shown on its people's notifications. */
  async function brandIcon(agencyId) {
    if (!agencyId || typeof agencyId !== "string") return "";
    if (!iconCache.has(agencyId)) {
      iconCache.set(agencyId, getDb().collection("Agency").doc(agencyId).get()
        .then((s) => (s.exists ? String(s.data()?.mobile_app_icon?.url || "") : ""))
        .catch(() => ""));
    }
    return iconCache.get(agencyId);
  }

  /** A new bell entry -> its owner's devices. Never throws. Returns what happened (for logs / tests). */
  async function sendForNotification(id, n) {
    try {
      if (!n || !n.user_id) return { skipped: "no_user" };
      const userSnap = await getDb().collection("Users").doc(String(n.user_id)).get();
      const user = userSnap.exists ? userSnap.data() : null;
      const blocked = pushBlockedReason(user, n.type);
      if (blocked) return { skipped: blocked };
      const cutoff = now() - STALE_AFTER_MS;
      const devices = [];
      for (const d of await devicesOf(String(n.user_id))) {
        const seen = Date.parse(d.updated_at || d.created_at || "");
        if (Number.isFinite(seen) && seen < cutoff) await d.ref.delete().catch(() => null);
        else if (validToken(d.token)) devices.push(d);
      }
      if (!devices.length) return { skipped: "no_devices" };
      return await deliver(devices, pushData(id, n, { icon: await brandIcon(user.agency_id) }));
    } catch (err) {
      console.warn(`[push] ${n?.type || "notification"} not pushed:`, err?.message);
      return { skipped: "error" };
    }
  }

  return { register, unregister, sendTest, sendForNotification, devicesOf };
}

module.exports = { createPushService, isArrival, pushData, deviceIdFor, validToken, COLLECTION, MAX_DEVICES, DEAD_TOKEN_CODES };
