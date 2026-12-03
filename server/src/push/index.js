/**
 * Browser push for the bell on the VPS (functions/src/push on Firebase, with standard Web Push / VAPID instead of
 * Firebase Cloud Messaging: src/push/webPush.js).
 *
 *   POST /v1/callables/pushDevice   the signed-in, active person; 20 calls a minute
 *     { action: "config" }                                         -> { configured, publicKey }
 *     { action: "register", subscription: { endpoint, keys: { p256dh, auth } }, label?, platform? } -> { ok, id, moved }
 *     { action: "unregister", endpoint }                           -> { ok, removed }
 *     { action: "status", endpoint }                               -> { registered }
 *     { action: "test", endpoint, link? }                          -> { ok }
 *   worker (startPushWorker, src/worker.js): every few seconds, new bell entries (staff_notifications rows of the last
 *     hour not pushed yet, whoever wrote them: workflows, the email / SMS / form / billing modules, the admin module)
 *     go to their owner's browsers, unless the person's switches say no (functions/src/push/prefs.js rules). Browsers
 *     the push service reports as gone (404 / 410) are removed.
 *
 * The payload is the FCM data message the service worker already reads ({ data: { v, nid, type, title, body, link,
 * tag, icon, ts } }, src/lib/pwa/swRoutes.js pushNotificationFrom), encrypted for each browser.
 * Settings: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (deploy/vps/init-secrets.sh generates the pair).
 */
import { createHash } from "node:crypto";
import { activeCaller } from "../admin/people.js";
import { getAgencyDoc, getUserDoc } from "../repo/tenancy.js";
import { hit } from "../lib/rateLimit.js";
import { allowedEndpoint, sendWebPush, vapidConfig } from "./webPush.js";

export const MAX_DEVICES = 10;
const STALE_AFTER_MS = 270 * 24 * 3600 * 1000;
const PLATFORMS = new Set(["android", "ios", "desktop"]);
const KEY = /^[A-Za-z0-9_-]{16,200}={0,2}$/;

// functions/src/push/prefs.js (src/lib/push/pushModel.js holds the same groups for the settings screen)
export const PUSH_GROUPS = Object.freeze({
  push_leads: ["new_lead", "contact_assigned", "form_submitted"],
  push_messages: ["client_reply", "missed_call"],
  push_appointments: ["appointment_booked", "appointment_cancelled"],
  push_tasks: ["task_assigned"],
  push_payments: ["payment_received", "payment_failed", "estimate_answered"],
  push_deals: ["new_deal", "deal_assigned"],
});
const GROUP_OF_TYPE = new Map(Object.entries(PUSH_GROUPS).flatMap(([group, types]) => types.map((t) => [t, group])));
const GROUP_PREFIXES = [[/^appointment/, "push_appointments"], [/^task/, "push_tasks"], [/^(payment|invoice)/, "push_payments"], [/^(deal|opportunity)/, "push_deals"],
  [/^(lead|form|contact)/, "push_leads"], [/(reply|message|call|sms|chat|whatsapp)/, "push_messages"]];
export function pushGroupOf(type) {
  const t = String(type || "").toLowerCase();
  if (GROUP_OF_TYPE.has(t)) return GROUP_OF_TYPE.get(t);
  for (const [re, group] of GROUP_PREFIXES) if (re.test(t)) return group;
  return "push_other";
}
/** null when the person should get the push, else why not. */
export function pushBlockedReason(user, type) {
  if (!user || (user.status || "active") !== "active") return "inactive";
  const prefs = user.notifications && typeof user.notifications === "object" ? user.notifications : {};
  if (prefs.in_app === false) return "bell_off";
  if (prefs.push === false) return "push_off";
  if (prefs[pushGroupOf(type)] === false) return "type_off";
  return null;
}

export const deviceIdFor = (endpoint) => createHash("sha256").update(String(endpoint)).digest("hex").slice(0, 40);
const cleanText = (s, max) => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const clip = (s, max) => {
  const t = cleanText(s, 10000);
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};
const cleanPath = (link) => {
  const s = String(link ?? "");
  return /^\/(?![/\\])/.test(s) && !/[\s\\\u0000-\u001f\u007f]/.test(s) && s.length <= 500 ? s : "";
};
const iso = (v) => (v instanceof Date ? v.toISOString() : v || null);

/** functions/src/push/service.js pushData: the data message (all strings) for one bell entry. */
export function pushData(id, n, { icon = "" } = {}) {
  const fallback = /^[A-Za-z0-9_-]{1,128}$/.test(String(n.sub_account_id || "")) ? `/account/${n.sub_account_id}/dashboard` : "/dashboard";
  const ts = Date.parse(iso(n.created_at) || "");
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

class PushError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function createPushService({ pool, env = process.env, cfg = vapidConfig(env), fetchImpl = fetch, now = () => Date.now(), log = () => {} }) {
  const devicesOf = async (uid) => (await pool.query("SELECT * FROM push_subscriptions WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 50", [uid])).rows;

  function readSubscription(s) {
    const endpoint = String(s?.endpoint || "");
    const p256dh = String(s?.keys?.p256dh || "");
    const auth = String(s?.keys?.auth || "");
    if (!allowedEndpoint(endpoint, cfg.extraHosts) || !KEY.test(p256dh) || !KEY.test(auth)) {
      throw new PushError(400, "invalid-argument", "This browser's push address isn't valid. Switch push off and on again.");
    }
    return { endpoint, p256dh, auth };
  }

  async function register(uid, { subscription, label, platform } = {}) {
    if (!cfg.configured) throw new PushError(412, "failed-precondition", "Push notifications aren't set up on the server yet (VAPID keys).");
    const sub = readSubscription(subscription);
    const id = deviceIdFor(sub.endpoint);
    const { rows: prev } = await pool.query("SELECT user_id FROM push_subscriptions WHERE id = $1", [id]);
    await pool.query(
      `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, label, platform) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (id) DO UPDATE SET user_id = EXCLUDED.user_id, endpoint = EXCLUDED.endpoint, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth,
         label = EXCLUDED.label, platform = EXCLUDED.platform, updated_at = now(),
         created_at = CASE WHEN push_subscriptions.user_id = EXCLUDED.user_id THEN push_subscriptions.created_at ELSE now() END`,
      [id, uid, sub.endpoint, sub.p256dh, sub.auth, cleanText(label, 80) || "Browser", PLATFORMS.has(platform) ? platform : "other"],
    );
    // at most MAX_DEVICES per person: the ones unused the longest go
    await pool.query(
      "DELETE FROM push_subscriptions WHERE user_id = $1 AND id NOT IN (SELECT id FROM push_subscriptions WHERE user_id = $1 ORDER BY updated_at DESC LIMIT $2)",
      [uid, MAX_DEVICES],
    );
    return { ok: true, id, moved: Boolean(prev[0] && prev[0].user_id !== uid) };
  }

  /** Holding the endpoint proves it is this browser: removed whoever it belonged to (a shared computer). */
  async function unregister(_uid, { endpoint } = {}) {
    if (!endpoint || typeof endpoint !== "string") throw new PushError(400, "invalid-argument", "endpoint is required.");
    const { rowCount } = await pool.query("DELETE FROM push_subscriptions WHERE id = $1 AND endpoint = $2", [deviceIdFor(endpoint), endpoint]);
    return { ok: true, removed: rowCount > 0 };
  }

  async function status(uid, { endpoint } = {}) {
    if (!endpoint || typeof endpoint !== "string") return { registered: false };
    const { rows } = await pool.query("SELECT 1 FROM push_subscriptions WHERE id = $1 AND endpoint = $2 AND user_id = $3", [deviceIdFor(endpoint), endpoint, uid]);
    return { registered: Boolean(rows[0]) };
  }

  /** Sends to the devices; removes the ones the push service says are gone. -> { sent, failed, removed } */
  async function deliver(devices, data) {
    let sent = 0, failed = 0, removed = 0;
    for (const d of devices) {
      try {
        const r = await sendWebPush(cfg, d, { data }, { fetchImpl, now: now(), topic: null });
        if (r.ok) { sent++; continue; }
        failed++;
        if (r.gone) {
          await pool.query("DELETE FROM push_subscriptions WHERE id = $1", [d.id]).catch(() => null);
          removed++;
        } else log(`[push] not delivered (${r.error})`);
      } catch (err) {
        failed++;
        log(`[push] not delivered: ${err.message}`);
      }
    }
    return { sent, failed, removed };
  }

  async function sendTest(uid, { endpoint, link } = {}) {
    if (!cfg.configured) throw new PushError(412, "failed-precondition", "Push notifications aren't set up on the server yet (VAPID keys).");
    const { rows } = await pool.query("SELECT * FROM push_subscriptions WHERE id = $1 AND endpoint = $2 AND user_id = $3", [deviceIdFor(endpoint || ""), String(endpoint || ""), uid]);
    if (!rows[0]) throw new PushError(412, "failed-precondition", "This browser isn't set up for push any more. Switch push off and on again.");
    const data = {
      ...pushData(`test_${now()}`, { type: "test", title: "Push notifications are working", body: "New leads, messages and bookings will show up like this on this device.", link: cleanPath(link) || "/dashboard", created_at: new Date(now()).toISOString() }),
      tag: "nirantar-test",
      test: "1",
    };
    const out = await deliver(rows, data);
    if (out.removed) throw new PushError(412, "failed-precondition", "This browser's push registration has expired. Switch push off and on again.");
    if (!out.sent) throw new PushError(503, "unavailable", "The test notification couldn't be sent. Try again in a minute.");
    return { ok: true };
  }

  const iconCache = new Map();
  async function brandIcon(agencyId) {
    if (!agencyId) return "";
    if (!iconCache.has(agencyId)) {
      iconCache.set(agencyId, getAgencyDoc(pool, agencyId).then((a) => String(a?.mobile_app_icon?.url || "")).catch(() => ""));
      setTimeout(() => iconCache.delete(agencyId), 10 * 60 * 1000).unref?.();
    }
    return iconCache.get(agencyId);
  }

  /** A new bell entry -> its owner's browsers. Never throws. */
  async function sendForNotification(n) {
    try {
      if (!cfg.configured) return { skipped: "not_configured" };
      if (!n?.user_id) return { skipped: "no_user" };
      const user = await getUserDoc(pool, String(n.user_id));
      const blocked = pushBlockedReason(user, n.type);
      if (blocked) return { skipped: blocked };
      const cutoff = new Date(now() - STALE_AFTER_MS).toISOString();
      await pool.query("DELETE FROM push_subscriptions WHERE user_id = $1 AND updated_at < $2", [n.user_id, cutoff]);
      const devices = await devicesOf(String(n.user_id));
      if (!devices.length) return { skipped: "no_devices" };
      return await deliver(devices, pushData(n.id, n, { icon: await brandIcon(user.agency_id) }));
    } catch (err) {
      log(`[push] ${n?.type || "notification"} not pushed: ${err?.message}`);
      return { skipped: "error" };
    }
  }

  /** New bell entries of people with a browser registered (created in the last hour, not pushed since). -> count */
  async function runOnce({ limit = 50 } = {}) {
    if (!cfg.configured) return 0;
    const { rows } = await pool.query(
      `UPDATE staff_notifications n SET pushed_at = now() FROM (
         SELECT id FROM staff_notifications
          WHERE created_at > now() - interval '1 hour' AND (pushed_at IS NULL OR pushed_at < created_at) AND NOT read
            AND user_id IN (SELECT user_id FROM push_subscriptions)
          ORDER BY created_at LIMIT $1 FOR UPDATE SKIP LOCKED) x
       WHERE n.id = x.id RETURNING n.*`,
      [limit],
    );
    for (const r of rows) await sendForNotification(r);
    return rows.length;
  }

  return { cfg, register, unregister, status, sendTest, sendForNotification, runOnce, devicesOf };
}

/** POST /v1/callables/pushDevice (inside /v1). */
export function pushRoutes(api, { pool, HttpError, service }) {
  api.post("/callables/pushDevice", async (req) => {
    let caller;
    try { caller = await activeCaller(pool, req); } catch (err) {
      if (err?.code && !err.statusCode) throw new HttpError(err.code === "unauthenticated" ? 401 : 403, err.code, err.message);
      throw err;
    }
    // registering happens once per browser every few days; a test is a button: anything faster is a loop
    if (!(await hit(pool, "push_device", caller.uid, 20)).ok) throw new HttpError(429, "resource-exhausted", "Too many requests. Try again in a minute.");
    const d = req.body && typeof req.body === "object" ? req.body : {};
    try {
      switch (d.action) {
        case "config": return { configured: service.cfg.configured, publicKey: service.cfg.configured ? service.cfg.publicKey : "" };
        case "register": return await service.register(caller.uid, d);
        case "unregister": return await service.unregister(caller.uid, d);
        case "status": return await service.status(caller.uid, d);
        case "test": return await service.sendTest(caller.uid, d);
        default: throw new HttpError(400, "invalid-argument", "action must be config, register, unregister, status or test.");
      }
    } catch (err) {
      if (err instanceof PushError) throw new HttpError(err.status, err.code, err.message);
      throw err;
    }
  });
}

/** Worker loop: pushes new bell entries every `everyMs`. -> { stop() } */
export function startPushWorker(pool, { env = process.env, log = () => {}, everyMs = 5000, fetchImpl = fetch } = {}) {
  const service = createPushService({ pool, env, fetchImpl, log });
  if (!service.cfg.configured) {
    log(`[push] browser push is off: ${service.cfg.problem}`);
    return { stop() {} };
  }
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      while ((await service.runOnce()) >= 50);
    } catch (err) {
      log(`[push] ${err.message}`);
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(tick, everyMs);
  return { stop() { clearInterval(timer); } };
}
