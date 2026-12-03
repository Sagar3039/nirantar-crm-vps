/**
 * Web push on the VPS (port of functions/src/push): the pushDevice callable and the push of new bell entries.
 *
 *   pushDevice({ action: "register", token, label?, platform? } | { action: "unregister", token } | { action: "test", token, link? })
 *   GET /v1/me/push-devices/:id          is this browser still registered? ({ registered })
 *   pushNewNotifications()               worker: bell entries (staff_notifications) created since the last run ->
 *                                        their owners' devices (unless their switches say no, vendor/pushPrefs.cjs)
 *
 * Sending uses Firebase Cloud Messaging through firebase-admin (same service-account key as the Auth admin,
 * src/auth/firebaseAdmin.js; IAM: "Firebase Cloud Messaging API Admin"). Without the key registrations are kept and
 * nothing is sent. Tests pass `messaging` ({ sendEachForMulticast }).
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import * as tenancy from "../repo/tenancy.js";
import { authAdminCredentials } from "../auth/firebaseAdmin.js";
import { fail, activeCaller } from "./people.js";
import { hit } from "../lib/rateLimit.js";

const require = createRequire(import.meta.url);
const { pushBlockedReason } = require("./vendor/pushPrefs.cjs");

const MAX_DEVICES = 10;
const STALE_AFTER_MS = 270 * 24 * 3600 * 1000;
const MAX_AGE_MS = 60 * 60 * 1000;
const TTL_SECONDS = 24 * 3600;
const DEAD_TOKEN_CODES = new Set(["messaging/registration-token-not-registered", "messaging/invalid-registration-token"]);
const PLATFORMS = new Set(["android", "ios", "desktop"]);

export const deviceIdFor = (token) => createHash("sha256").update(String(token)).digest("hex").slice(0, 40);
const validToken = (t) => typeof t === "string" && t.length >= 32 && t.length <= 4096 && /^[A-Za-z0-9_:.-]+$/.test(t);
const cleanText = (s, max) => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const clip = (s, max) => {
  const t = cleanText(s, 10000);
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};
const cleanPath = (link) => {
  const s = String(link ?? "");
  return /^\/(?![/\\])/.test(s) && !/[\s\\\u0000-\u001f\u007f]/.test(s) && s.length <= 500 ? s : "";
};

export function pushData(id, n, { icon = "" } = {}) {
  const fallback = /^[A-Za-z0-9_-]{1,128}$/.test(String(n.sub_account_id || "")) ? `/account/${n.sub_account_id}/dashboard` : "/dashboard";
  const ts = Date.parse(n.created_at || "");
  return {
    v: "1", nid: String(id).slice(0, 300), type: cleanText(n.type, 60), title: clip(n.title || "New notification", 120),
    body: clip([n.sub_account_name, n.body].map((x) => cleanText(x, 300)).filter(Boolean).join(" · "), 240),
    link: cleanPath(n.link) || fallback, tag: `nirantar-${String(id).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 120)}`,
    icon: /^https:\/\/[^\s"'<>]+$/.test(String(icon || "")) ? String(icon).slice(0, 1000) : "", ts: String(Number.isFinite(ts) ? ts : Date.now()),
  };
}

/** firebase-admin messaging from the service-account key in env, or null. */
export function messagingFromEnv(env = process.env, load = () => import("firebase-admin")) {
  const creds = authAdminCredentials(env);
  if (!creds) return null;
  let p = null;
  const get = () => {
    if (!p) {
      p = (async () => {
        const { readFileSync } = await import("node:fs");
        const mod = await load();
        const admin = mod.default || mod;
        const json = creds.credentialJson || JSON.parse(readFileSync(creds.keyFile, "utf8"));
        const name = "nirantar-vps-push";
        const app = admin.apps?.find?.((a) => a?.name === name) || admin.initializeApp({ credential: admin.credential.cert(json), projectId: env.FIREBASE_PROJECT_ID || json.project_id }, name);
        return admin.messaging(app);
      })().catch((err) => { p = null; throw err; });
    }
    return p;
  };
  return { sendEachForMulticast: async (msg) => (await get()).sendEachForMulticast(msg) };
}

export function createPush({ pool, messaging = null, now = () => Date.now(), log = () => {} }) {
  const iso = () => new Date(now()).toISOString();
  const devicesOf = async (uid) => (await pool.query("SELECT * FROM push_devices WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 50", [uid])).rows;
  const remove = (id) => pool.query("DELETE FROM push_devices WHERE id = $1", [id]).catch(() => null);

  async function deliver(devices, data) {
    if (!devices.length) return { sent: 0, failed: 0, removed: 0 };
    if (!messaging) return { sent: 0, failed: devices.length, removed: 0, unavailable: true };
    const res = await messaging.sendEachForMulticast({ tokens: devices.map((d) => d.token), data, webpush: { headers: { Urgency: "high", TTL: String(TTL_SECONDS) } } });
    let removed = 0;
    let failed = 0;
    const responses = res?.responses || [];
    for (let i = 0; i < responses.length; i++) {
      const r = responses[i];
      if (r?.success) continue;
      failed++;
      const code = r?.error?.code || r?.error?.errorInfo?.code || "";
      if (DEAD_TOKEN_CODES.has(code) && devices[i]) { await remove(devices[i].id); removed++; } else log(`[push] not delivered (${code || "unknown error"})`);
    }
    return { sent: responses.length - failed, failed, removed };
  }

  async function pushDevice(req, data = {}) {
    const c = await activeCaller(pool, req);
    const uid = c.uid;
    const r = await hit(pool, "push_device", uid, 20, { now: now() });
    if (!r.ok) throw fail("resource-exhausted", "Too many requests. Try again in a minute.");
    const token = data.token;
    if (data.action === "register") {
      if (!validToken(token)) throw fail("invalid-argument", "This browser's push address isn't valid. Switch push off and on again.");
      const id = deviceIdFor(token);
      const prev = (await pool.query("SELECT user_id FROM push_devices WHERE id = $1", [id])).rows[0] || null;
      await pool.query(
        `INSERT INTO push_devices (id, user_id, token, label, platform, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, now(), now())
         ON CONFLICT (id) DO UPDATE SET user_id = EXCLUDED.user_id, token = EXCLUDED.token, label = EXCLUDED.label, platform = EXCLUDED.platform, updated_at = now(),
           created_at = CASE WHEN push_devices.user_id = EXCLUDED.user_id THEN push_devices.created_at ELSE now() END`,
        [id, uid, token, cleanText(data.label, 80) || "Browser", PLATFORMS.has(data.platform) ? data.platform : "other"],
      );
      const mine = await devicesOf(uid);
      for (const d of mine.slice(MAX_DEVICES)) await remove(d.id);
      return { ok: true, id, moved: Boolean(prev && prev.user_id && prev.user_id !== uid) };
    }
    if (data.action === "unregister") {
      if (!validToken(token)) throw fail("invalid-argument", "token is required.");
      const r2 = await pool.query("DELETE FROM push_devices WHERE id = $1 AND token = $2", [deviceIdFor(token), token]);
      return { ok: true, removed: r2.rowCount > 0 };
    }
    if (data.action === "test") {
      if (!validToken(token)) throw fail("invalid-argument", "token is required.");
      const d = (await pool.query("SELECT * FROM push_devices WHERE id = $1", [deviceIdFor(token)])).rows[0];
      if (!d || d.user_id !== uid || d.token !== token) throw fail("failed-precondition", "This browser isn't set up for push any more. Switch push off and on again.");
      const payload = { ...pushData(`test_${now()}`, { type: "test", title: "Push notifications are working", body: "New leads, messages and bookings will show up like this on this device.", link: cleanPath(data.link) || "/dashboard", created_at: iso() }), tag: "nirantar-test", test: "1" };
      const out = await deliver([d], payload);
      if (out.unavailable) throw fail("unavailable", "Push notifications are not set up on this server yet.");
      if (out.removed) throw fail("failed-precondition", "This browser's push registration has expired. Switch push off and on again.");
      if (!out.sent) throw fail("unavailable", "The test notification couldn't be sent. Try again in a minute.");
      return { ok: true };
    }
    throw fail("invalid-argument", "action must be register, unregister or test.");
  }

  async function deviceRegistered(req, id) {
    const { rows } = await pool.query("SELECT 1 FROM push_devices WHERE id = $1 AND user_id = $2", [String(id || ""), req.uid]);
    return { registered: rows.length > 0 };
  }

  const iconCache = new Map();
  async function brandIcon(agencyId) {
    if (!agencyId) return "";
    if (!iconCache.has(agencyId)) iconCache.set(agencyId, tenancy.getAgencyDoc(pool, agencyId).then((a) => String(a?.mobile_app_icon?.url || "")).catch(() => ""));
    return iconCache.get(agencyId);
  }

  async function sendForNotification(n) {
    try {
      if (!n?.user_id) return { skipped: "no_user" };
      const user = await tenancy.getUserDoc(pool, String(n.user_id));
      const blocked = pushBlockedReason(user, n.type);
      if (blocked) return { skipped: blocked };
      const cutoff = now() - STALE_AFTER_MS;
      const devices = [];
      for (const d of await devicesOf(String(n.user_id))) {
        if (new Date(d.updated_at).getTime() < cutoff) await remove(d.id);
        else if (validToken(d.token)) devices.push(d);
      }
      if (!devices.length) return { skipped: "no_devices" };
      return await deliver(devices, pushData(n.id, { ...n, created_at: n.created_at instanceof Date ? n.created_at.toISOString() : n.created_at }, { icon: await brandIcon(user?.agency_id) }));
    } catch (err) {
      log(`[push] ${n?.type || "notification"} not pushed: ${err?.message}`);
      return { skipped: "error" };
    }
  }

  /** Worker: new unread bell entries since the cursor (platform_settings "push_cursor"), at most an hour old. */
  async function pushNewNotifications({ max = 200 } = {}) {
    const cur = await tenancy.getPlatformSetting(pool, "push_cursor").catch(() => null);
    const since = cur?.at ? new Date(cur.at) : new Date(now() - 60000);
    const floor = new Date(Math.max(since.getTime(), now() - MAX_AGE_MS));
    const { rows } = await pool.query(
      "SELECT * FROM staff_notifications WHERE created_at > $1 AND read = false ORDER BY created_at LIMIT $2", [floor, max]);
    let last = since;
    let sent = 0;
    for (const n of rows) {
      if (messaging) {
        const r = await sendForNotification(n);
        sent += r?.sent || 0;
      }
      last = new Date(n.created_at);
    }
    if (rows.length || !cur) await tenancy.upsertPlatformSetting(pool, "push_cursor", { at: last.toISOString() });
    return { checked: rows.length, sent };
  }

  return { pushDevice, deviceRegistered, sendForNotification, pushNewNotifications, deliver };
}
