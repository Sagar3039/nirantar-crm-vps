/**
 * Platform events over HTTP (registered from src/app.js; docs/vps/PLATFORM_EVENTS.md lists every route).
 *
 * Platform admins (Platform Settings > System workflows / Broadcasts / Delivery log):
 *   GET    /v1/platform/events/catalogue                 events, channels, recipients, roles, broadcast types
 *   GET    /v1/platform/events?type=&limit=              recent events and how many messages each queued
 *   GET    /v1/platform/system-workflows                 the rules (the shipped ones first)
 *   POST   /v1/platform/system-workflows                 a new rule
 *   PUT    /v1/platform/system-workflows/:id             edit (name, event, conditions, actions, delay, enabled)
 *   POST   /v1/platform/system-workflows/:id/enabled     { enabled }
 *   POST   /v1/platform/system-workflows/:id/restore     a shipped rule back to how it shipped
 *   POST   /v1/platform/system-workflows/:id/test        every action to the caller, with sample data
 *   DELETE /v1/platform/system-workflows/:id             an admin's own rule (shipped ones are disabled instead)
 *   GET    /v1/platform/broadcasts                       list (+ statistics)
 *   POST   /v1/platform/broadcasts                       a draft;  PUT /v1/platform/broadcasts/:id  edit a draft / scheduled one
 *   POST   /v1/platform/broadcasts/audience              { audience } -> { count, sample }
 *   POST   /v1/platform/broadcasts/:id/test              to the caller only, every channel
 *   POST   /v1/platform/broadcasts/:id/send              now, or at its send_at (scheduled)
 *   POST   /v1/platform/broadcasts/:id/cancel            scheduled -> cancelled; ends a maintenance banner
 *   GET    /v1/platform/broadcasts/:id/stats             per channel: queued / sent / failed / skipped / read
 *   DELETE /v1/platform/broadcasts/:id                   drafts only
 *   GET    /v1/platform/delivery-log?status=&channel=&source=&q=&rule=&broadcast=&cursor=
 * Everyone signed in:
 *   GET    /v1/me/platform-messages                      pop-ups and highlights to show now
 *   POST   /v1/me/platform-messages/:id/seen | /dismiss | /click
 *   GET    /v1/me/notification-preferences               PUT { prefs }
 * Public:
 *   GET    /v1/platform-notices                          scheduled / running maintenance (the banner, also on the sign-in page)
 *   GET    /v1/unsubscribe/platform?t=                   confirm page;  POST (also List-Unsubscribe one-click) unsubscribes
 *   GET    /v1/pm/open?t=                                email open pixel (marks the message read)
 */
import { activeCaller, isPlatformAdmin, actorOf } from "../admin/people.js";
import { withTx } from "../db/tx.js";
import { writeAudit } from "../admin/audit.js";
import {
  CATALOGUE, EVENT_GROUPS, CHANNELS, RECIPIENTS, AUDIENCE_ROLES, BROADCAST_TYPES, TRIAL_STATUSES, PREF_CATEGORIES, DEFAULT_RULES,
  validateRule, validateBroadcast, cleanAudience, cleanPrefs, maintenanceState, broadcastType, categoryOfEvent, eventInfo,
} from "./model.js";
import {
  newId, listRules, getRule, saveRule, ensureDefaultRules, ruleDoc, getBroadcast, broadcastDoc, audienceCount, audienceSample, expandBroadcast,
  queueTest, broadcastStats, deliveryLog, getPrefs, setPrefs, unsubscribe, varsFor, renderAction, insertMessage, userById,
} from "./store.js";
import { dispatchDue, platformEventsConfig } from "./worker.js";

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);

/** Sample payloads for "Send me a test" of a rule (the merge fields show real-looking values). */
const SAMPLE = {
  ticket: { ticket: { id: "sample", subject: "Can't connect my phone number", status: "open", link: "/support", reply: "Thanks for writing in. We fixed it." }, requester: { name: "Asha Rao" }, replied_by: "Support" },
  account: { invitee: { name: "Asha Rao", email: "asha@example.com", label: "Asha Rao" }, role_label: "Staff", invite: { link: "/login", expires_on: "12 December 2026" }, target: { name: "Sample Sub-Account" }, scope_label: "sub-account" },
  trial: { trial: { days_left: 3, end_date: "8 December 2026" }, plan: { name: "Pro" } },
  payment: { payment: { amount: "₹4,999", invoice_number: "INV-0001", due_date: "8 December 2026" } },
  subscription: { plan: { name: "Pro" }, subscription: { period_end: "8 January 2027" } },
};

export function registerPlatformEventsApi(api, { pool, HttpError, config = {}, env = process.env, email = undefined }) {
  const cfg = platformEventsConfig(env, config);
  let mailer = email !== undefined ? email : config.platformEventsEmail;
  const mailerOf = async () => {
    if (mailer !== undefined) return mailer;
    try {
      const { createMarketingContext } = await import("../email/register.js");
      mailer = createMarketingContext({ pool, config, env }).email || null;
    } catch { mailer = null; }
    return mailer;
  };
  let defaultsReady = null;
  const defaults = () => (defaultsReady ||= ensureDefaultRules(pool).catch((e) => { defaultsReady = null; throw e; }));

  const callerOf = async (req) => {
    try { return await activeCaller(pool, req); } catch (err) {
      throw new HttpError(err.code === "unauthenticated" ? 401 : 403, err.code || "permission-denied", err.message);
    }
  };
  const admin = async (req) => {
    const c = await callerOf(req);
    if (!isPlatformAdmin(c.profile)) throw new HttpError(403, "permission-denied", "This action requires a platform admin.");
    return c;
  };
  const bad = (errors) => { throw Object.assign(new HttpError(400, "invalid-argument", errors[0]), { details: { errors } }); };
  const idOf = (req) => {
    const id = String(req.params?.id || "");
    if (!ID.test(id)) throw new HttpError(400, "invalid-argument", "Unknown id.");
    return id;
  };
  const audit = (db, c, action, targetId, summary, metadata) => writeAudit(db, { agencyId: "platform", actor: c, action, targetType: "platform", targetId, summary, metadata });
  const tx = (c, fn) => withTx(pool, actorOf(c), fn);

  /* ---- catalogue + events ------------------------------------------------------------------------------------ */

  api.get("/platform/events/catalogue", async (req) => {
    await admin(req);
    return { groups: EVENT_GROUPS, events: CATALOGUE, channels: CHANNELS, recipients: RECIPIENTS, roles: AUDIENCE_ROLES, broadcast_types: BROADCAST_TYPES, trial_statuses: TRIAL_STATUSES, pref_categories: PREF_CATEGORIES };
  });

  api.get("/platform/events", async (req) => {
    await admin(req);
    const type = String(req.query?.type || "");
    const limit = Math.max(1, Math.min(200, Number(req.query?.limit) || 50));
    const { rows } = await pool.query(
      `SELECT e.id, e.topic, e.agency_id, e.sub_account_id, e.user_id, e.payload, e.actor, e.created_at, e.processed_at, e.attempts, e.last_error,
              (SELECT count(*)::int FROM platform_messages m WHERE m.event_id = e.id) AS messages
         FROM platform_events e ${eventInfo(type) ? "WHERE e.topic = $2" : ""} ORDER BY e.id DESC LIMIT $1`,
      eventInfo(type) ? [limit, type] : [limit],
    );
    return { events: rows.map((r) => ({ ...r, id: Number(r.id), created_at: iso(r.created_at), processed_at: iso(r.processed_at), label: eventInfo(r.topic)?.label || r.topic })) };
  });

  /* ---- system workflows -------------------------------------------------------------------------------------- */

  api.get("/platform/system-workflows", async (req) => {
    await admin(req);
    await defaults();
    const rules = await listRules(pool);
    const { rows } = await pool.query(
      `SELECT rule_id, count(*)::int AS total, count(*) FILTER (WHERE status = 'failed')::int AS failed, max(created_at) AS last_at
         FROM platform_messages WHERE rule_id IS NOT NULL AND created_at > now() - interval '30 days' GROUP BY rule_id`,
    );
    const stats = new Map(rows.map((r) => [r.rule_id, { sent_30d: r.total, failed_30d: r.failed, last_at: iso(r.last_at) }]));
    return { rules: rules.map((r) => ({ ...r, stats: stats.get(r.id) || { sent_30d: 0, failed_30d: 0, last_at: null } })) };
  });

  api.post("/platform/system-workflows", async (req) => {
    const c = await admin(req);
    const { rule, errors } = validateRule(req.body || {});
    if (errors.length) bad(errors);
    return tx(c, async (db) => {
      const saved = await saveRule(db, newId("swr"), rule, c.uid);
      await audit(db, c, "platform.system_workflow_created", saved.id, `Created the system workflow "${saved.name}"`, { event_type: saved.event_type });
      return { rule: saved };
    });
  });

  api.put("/platform/system-workflows/:id", async (req) => {
    const c = await admin(req);
    const id = idOf(req);
    const { rule, errors } = validateRule(req.body || {});
    if (errors.length) bad(errors);
    return tx(c, async (db) => {
      const cur = await getRule(db, id);
      if (!cur) throw new HttpError(404, "not-found", "That workflow no longer exists.");
      const saved = await saveRule(db, id, rule, c.uid);
      await audit(db, c, "platform.system_workflow_updated", id, `Edited the system workflow "${saved.name}"`, { event_type: saved.event_type, enabled: saved.enabled });
      return { rule: saved };
    });
  });

  api.post("/platform/system-workflows/:id/enabled", async (req) => {
    const c = await admin(req);
    const id = idOf(req);
    const enabled = req.body?.enabled === true;
    return tx(c, async (db) => {
      const { rows } = await db.query("UPDATE system_workflow_rules SET enabled = $2, updated_by = $3, updated_at = now() WHERE id = $1 RETURNING *", [id, enabled, c.uid]);
      if (!rows[0]) throw new HttpError(404, "not-found", "That workflow no longer exists.");
      await audit(db, c, enabled ? "platform.system_workflow_enabled" : "platform.system_workflow_disabled", id, `${enabled ? "Turned on" : "Turned off"} the system workflow "${rows[0].name}"`);
      return { rule: ruleDoc(rows[0]) };
    });
  });

  api.post("/platform/system-workflows/:id/restore", async (req) => {
    const c = await admin(req);
    const id = idOf(req);
    return tx(c, async (db) => {
      const cur = await getRule(db, id);
      const shipped = cur?.default_key ? DEFAULT_RULES.find((d) => d.default_key === cur.default_key) : null;
      if (!shipped) throw new HttpError(400, "failed-precondition", "Only a workflow that shipped with the platform can be restored.");
      const { rule } = validateRule(shipped);
      const saved = await saveRule(db, id, { ...rule, enabled: true }, c.uid);
      await audit(db, c, "platform.system_workflow_restored", id, `Restored the system workflow "${saved.name}"`);
      return { rule: saved };
    });
  });

  api.delete("/platform/system-workflows/:id", async (req) => {
    const c = await admin(req);
    const id = idOf(req);
    return tx(c, async (db) => {
      const cur = await getRule(db, id);
      if (!cur) return { deleted: false };
      if (cur.default_key) throw new HttpError(400, "failed-precondition", "Workflows that ship with the platform can be turned off, not deleted.");
      await db.query("DELETE FROM system_workflow_rules WHERE id = $1", [id]);
      await audit(db, c, "platform.system_workflow_deleted", id, `Deleted the system workflow "${cur.name}"`);
      return { deleted: true };
    });
  });

  api.post("/platform/system-workflows/:id/test", async (req) => {
    const c = await admin(req);
    const id = idOf(req);
    const rule = await getRule(pool, id);
    if (!rule) throw new HttpError(404, "not-found", "That workflow no longer exists.");
    const me = await userById(pool, c.uid);
    const group = eventInfo(rule.event_type)?.group || "account";
    const ev = { id: 0, topic: rule.event_type, payload: SAMPLE[group] || {}, actor: { type: "user", id: c.uid, name: me?.name || "" } };
    const ids = [];
    const stamp = Date.now();
    for (const a of rule.actions) {
      const r = renderAction(a, varsFor(ev, me, { agencyName: "Sample Agency", subName: "Sample Sub-Account", appUrl: cfg.appUrl }));
      const mid = await insertMessage(pool, {
        dedupe_key: `test:${rule.id}:${a.id}:${c.uid}:${stamp}`, source: "test", rule_id: rule.id, category: categoryOfEvent(rule.event_type), channel: a.channel,
        user_id: c.uid, email: me?.email || c.email, ...r, title: `[Test] ${r.title}`,
        options: { ...(a.channel === "email" ? { subject: `[Test] ${r.subject || r.title}` } : {}), ...(a.channel === "popup" ? { popup_mode: a.popup_mode || "once" } : {}), ...(a.channel === "highlight" ? { style: a.highlight_style || "banner", menu_path: a.menu_path || undefined } : {}), test: true },
        expires_at: new Date(stamp + 86400000).toISOString(),
      });
      if (mid) ids.push(mid);
    }
    await dispatchDue(pool, { email: await mailerOf(), ...cfg, ids, batch: ids.length || 1 });
    const { rows } = await pool.query("SELECT channel, status, error FROM platform_messages WHERE id = ANY($1::text[])", [ids]);
    return { sent: rows.map((r) => ({ channel: r.channel, status: r.status, error: r.error })) };
  });

  /* ---- broadcasts -------------------------------------------------------------------------------------------- */

  api.get("/platform/broadcasts", async (req) => {
    await admin(req);
    const { rows } = await pool.query(
      `SELECT b.*, s.total, s.sent, s.failed, s.read FROM platform_broadcasts b
         LEFT JOIN LATERAL (SELECT count(*)::int AS total, count(*) FILTER (WHERE m.status IN ('sent', 'read'))::int AS sent,
                                   count(*) FILTER (WHERE m.status = 'failed')::int AS failed,
                                   count(*) FILTER (WHERE m.status = 'read' OR n.read)::int AS read
                              FROM platform_messages m LEFT JOIN staff_notifications n ON m.channel = 'in_app' AND n.id = 'pm_' || m.id
                             WHERE m.broadcast_id = b.id AND m.source = 'broadcast') s ON true
        ORDER BY coalesce(b.sent_at, b.send_at, b.updated_at) DESC, b.id DESC LIMIT 200`,
    );
    return { broadcasts: rows.map((r) => ({ ...broadcastDoc(r), stats: { total: r.total || 0, sent: r.sent || 0, failed: r.failed || 0, read: r.read || 0 } })) };
  });

  const saveBroadcast = async (req, id) => {
    const c = await admin(req);
    const { broadcast: b, errors } = validateBroadcast(req.body || {});
    if (errors.length) bad(errors);
    return tx(c, async (db) => {
      if (id) {
        const cur = await getBroadcast(db, id, { forUpdate: true });
        if (!cur) throw new HttpError(404, "not-found", "That broadcast no longer exists.");
        if (!["draft", "scheduled"].includes(cur.status)) throw new HttpError(400, "failed-precondition", "A broadcast that was sent can't be edited.");
      }
      const bid = id || newId("bc");
      const { rows } = await db.query(
        `INSERT INTO platform_broadcasts (id, type, title, body, cta_label, cta_url, channels, audience, options, send_at, starts_at, ends_at, created_by, created_by_name)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         ON CONFLICT (id) DO UPDATE SET type = $2, title = $3, body = $4, cta_label = $5, cta_url = $6, channels = $7, audience = $8, options = $9,
           send_at = $10, starts_at = $11, ends_at = $12, updated_at = now()
         RETURNING *`,
        [bid, b.type, b.title, b.body, b.cta_label, b.cta_url, b.channels, JSON.stringify(b.audience), JSON.stringify(b.options), b.send_at, b.starts_at, b.ends_at,
          c.uid, c.profile?.full_name || c.profile?.display_name || c.email || null],
      );
      await audit(db, c, id ? "platform.broadcast_updated" : "platform.broadcast_created", bid, `${id ? "Edited" : "Drafted"} the ${broadcastType(b.type)?.label.toLowerCase()} "${b.title}"`);
      return { broadcast: broadcastDoc(rows[0]) };
    });
  };
  api.post("/platform/broadcasts", (req) => saveBroadcast(req, null));
  api.put("/platform/broadcasts/:id", (req) => saveBroadcast(req, idOf(req)));

  api.post("/platform/broadcasts/audience", async (req) => {
    await admin(req);
    const audience = cleanAudience(req.body?.audience || {});
    const [count, sample] = await Promise.all([audienceCount(pool, audience), audienceSample(pool, audience)]);
    return { count, sample, audience };
  });

  api.post("/platform/broadcasts/:id/test", async (req) => {
    const c = await admin(req);
    const b = await getBroadcast(pool, idOf(req));
    if (!b) throw new HttpError(404, "not-found", "That broadcast no longer exists.");
    const me = await userById(pool, c.uid);
    const ids = await queueTest(pool, b, me || { id: c.uid, email: c.email });
    await dispatchDue(pool, { email: await mailerOf(), ...cfg, ids, batch: ids.length || 1 });
    const { rows } = await pool.query("SELECT channel, status, error FROM platform_messages WHERE id = ANY($1::text[])", [ids]);
    return { sent: rows.map((r) => ({ channel: r.channel, status: r.status, error: r.error })) };
  });

  api.post("/platform/broadcasts/:id/send", async (req) => {
    const c = await admin(req);
    const id = idOf(req);
    return tx(c, async (db) => {
      const b = await getBroadcast(db, id, { forUpdate: true });
      if (!b) throw new HttpError(404, "not-found", "That broadcast no longer exists.");
      if (!["draft", "scheduled"].includes(b.status)) throw new HttpError(400, "failed-precondition", "This broadcast was already sent.");
      const { errors } = validateBroadcast(b);
      if (errors.length) bad(errors);
      const later = b.send_at && Date.parse(b.send_at) > Date.now() + 30000;
      if (later) {
        const { rows } = await db.query("UPDATE platform_broadcasts SET status = 'scheduled', updated_at = now() WHERE id = $1 RETURNING *", [id]);
        await audit(db, c, "platform.broadcast_scheduled", id, `Scheduled "${b.title}" for ${b.send_at}`);
        return { broadcast: broadcastDoc(rows[0]), scheduled: true };
      }
      const people = await expandBroadcast(db, b);
      const { rows } = await db.query("UPDATE platform_broadcasts SET status = 'sent', sent_at = now(), send_at = coalesce(send_at, now()), recipients = $2, updated_at = now() WHERE id = $1 RETURNING *", [id, people]);
      await audit(db, c, "platform.broadcast_sent", id, `Sent "${b.title}" to ${people} people`, { recipients: people });
      return { broadcast: broadcastDoc(rows[0]), scheduled: false, recipients: people };
    });
  });

  api.post("/platform/broadcasts/:id/cancel", async (req) => {
    const c = await admin(req);
    const id = idOf(req);
    return tx(c, async (db) => {
      const b = await getBroadcast(db, id, { forUpdate: true });
      if (!b) throw new HttpError(404, "not-found", "That broadcast no longer exists.");
      const maintenanceLive = b.type === "maintenance" && b.status === "sent" && b.ends_at && Date.parse(b.ends_at) > Date.now();
      if (b.status !== "scheduled" && !maintenanceLive) throw new HttpError(400, "failed-precondition", "Only a scheduled broadcast (or a maintenance notice that hasn't ended) can be cancelled.");
      const { rows } = await db.query("UPDATE platform_broadcasts SET status = 'cancelled', cancelled_at = now(), updated_at = now() WHERE id = $1 RETURNING *", [id]);
      const skipped = await db.query("UPDATE platform_messages SET status = 'skipped', error = 'The broadcast was cancelled.', updated_at = now() WHERE broadcast_id = $1 AND status = 'queued'", [id]);
      await db.query("UPDATE platform_messages SET dismissed_at = coalesce(dismissed_at, now()), updated_at = now() WHERE broadcast_id = $1 AND channel IN ('popup', 'highlight') AND dismissed_at IS NULL", [id]);
      await audit(db, c, "platform.broadcast_cancelled", id, `Cancelled "${b.title}"`);
      return { broadcast: broadcastDoc(rows[0]), skipped: skipped.rowCount };
    });
  });

  api.get("/platform/broadcasts/:id/stats", async (req) => {
    await admin(req);
    const id = idOf(req);
    const b = await getBroadcast(pool, id);
    if (!b) throw new HttpError(404, "not-found", "That broadcast no longer exists.");
    return { broadcast: b, ...(await broadcastStats(pool, id)) };
  });

  api.delete("/platform/broadcasts/:id", async (req) => {
    const c = await admin(req);
    const id = idOf(req);
    return tx(c, async (db) => {
      const b = await getBroadcast(db, id, { forUpdate: true });
      if (!b) return { deleted: false };
      if (b.status !== "draft") throw new HttpError(400, "failed-precondition", "Only drafts can be deleted. Cancel a scheduled broadcast instead.");
      await db.query("DELETE FROM platform_broadcasts WHERE id = $1", [id]);
      await audit(db, c, "platform.broadcast_deleted", id, `Deleted the draft "${b.title}"`);
      return { deleted: true };
    });
  });

  api.get("/platform/delivery-log", async (req) => {
    await admin(req);
    const q = req.query || {};
    return deliveryLog(pool, { status: q.status, channel: q.channel, source: q.source, q: q.q, ruleId: q.rule, broadcastId: q.broadcast, cursor: q.cursor, limit: q.limit });
  });

  /* ---- the signed-in person ---------------------------------------------------------------------------------- */

  api.get("/me/platform-messages", async (req) => {
    const c = await callerOf(req);
    const { rows } = await pool.query(
      `SELECT id, category, channel, title, body, link, cta_label, options, status, sent_at, read_at, expires_at, broadcast_id
         FROM platform_messages
        WHERE user_id = $1 AND channel IN ('popup', 'highlight') AND status IN ('sent', 'read') AND dismissed_at IS NULL
          AND (expires_at IS NULL OR expires_at > now())
          AND NOT (channel = 'popup' AND coalesce(options->>'popup_mode', 'once') = 'once' AND status = 'read')
        ORDER BY sent_at ASC NULLS LAST, id LIMIT 30`,
      [c.uid],
    );
    const out = rows.map((r) => ({ ...r, sent_at: iso(r.sent_at), read_at: iso(r.read_at), expires_at: iso(r.expires_at) }));
    return { popups: out.filter((m) => m.channel === "popup"), highlights: out.filter((m) => m.channel === "highlight") };
  });

  const mark = (what) => async (req) => {
    const c = await callerOf(req);
    const id = idOf(req);
    const sets = {
      seen: "status = CASE WHEN status = 'sent' THEN 'read' ELSE status END, read_at = coalesce(read_at, now())",
      dismiss: "status = CASE WHEN status = 'sent' THEN 'read' ELSE status END, read_at = coalesce(read_at, now()), dismissed_at = coalesce(dismissed_at, now())",
      // a highlight clears after its click; a pop-up's button counts as read + closed
      click: "status = CASE WHEN status = 'sent' THEN 'read' ELSE status END, read_at = coalesce(read_at, now()), clicked_at = coalesce(clicked_at, now()), dismissed_at = coalesce(dismissed_at, now())",
    }[what];
    const r = await pool.query(`UPDATE platform_messages SET ${sets}, updated_at = now() WHERE id = $1 AND user_id = $2 AND status IN ('sent', 'read')`, [id, c.uid]);
    return { ok: r.rowCount > 0 };
  };
  api.post("/me/platform-messages/:id/seen", mark("seen"));
  api.post("/me/platform-messages/:id/dismiss", mark("dismiss"));
  api.post("/me/platform-messages/:id/click", mark("click"));

  api.get("/me/notification-preferences", async (req) => {
    const c = await callerOf(req);
    const prefs = await getPrefs(pool, c.uid);
    return {
      categories: PREF_CATEGORIES.map((x) => ({ ...x, email: x.locked ? true : prefs[x.id]?.email !== false, in_app: x.locked ? true : prefs[x.id]?.in_app !== false })),
      prefs,
    };
  });

  api.put("/me/notification-preferences", async (req) => {
    const c = await callerOf(req);
    const prefs = cleanPrefs(req.body?.prefs || {});
    await setPrefs(pool, c.uid, prefs);
    return { prefs };
  });
}

/* ---- public ------------------------------------------------------------------------------------------------- */

const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f3f4f6;color:#111827;margin:0;padding:48px 16px}main{max-width:460px;margin:0 auto;background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:28px}h1{font-size:20px;margin:0 0 12px}p{line-height:1.6;color:#374151}button{background:#4338ca;color:#fff;border:0;border-radius:8px;padding:10px 18px;font-size:15px;cursor:pointer}</style></head><body><main>${body}</main></body></html>`;
const LABEL = { newsletter: "the newsletter", offer: "offers", feature: "new feature announcements", support: "support emails", trial: "trial reminders" };
const PIXEL = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

export function registerPlatformEventsPublic(app, { pool, config = {}, env = process.env }) {
  const { signer } = platformEventsConfig(env, config);

  app.get("/v1/platform-notices", async (_req, reply) => {
    const { rows } = await pool.query(
      `SELECT id, type, title, body, status, send_at, starts_at, ends_at FROM platform_broadcasts
        WHERE type = 'maintenance' AND status IN ('scheduled', 'sending', 'sent') AND ends_at > now() ORDER BY starts_at LIMIT 5`,
    );
    const now = Date.now();
    const maintenance = rows.map((r) => ({ ...r, send_at: iso(r.send_at), starts_at: iso(r.starts_at), ends_at: iso(r.ends_at) }))
      .map((r) => ({ id: r.id, title: r.title, body: r.body, starts_at: r.starts_at, ends_at: r.ends_at, state: maintenanceState(r, now) }))
      .filter((r) => r.state);
    reply.header("cache-control", "public, max-age=30");
    return { maintenance };
  });

  const unsubData = (req) => {
    const d = signer.verify(req.query?.t);
    return d && typeof d.u === "string" && typeof d.c === "string" && LABEL[d.c] ? d : null;
  };
  // A form post or the RFC 8058 one-click post (body "List-Unsubscribe=One-Click"): the token is in the query either way.
  app.register(async (s) => {
    s.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 4096 }, (_req, body, done) => done(null, body));
    s.addContentTypeParser("multipart/form-data", { parseAs: "string", bodyLimit: 4096 }, (_req, body, done) => done(null, body));
    s.get("/v1/unsubscribe/platform", async (req, reply) => {
      const d = unsubData(req);
      reply.type("text/html; charset=utf-8");
      if (!d) return page("Link not valid", "<h1>This link isn't valid</h1><p>Open Notifications in the app to choose which emails you get.</p>");
      const t = String(req.query.t).replace(/[^A-Za-z0-9_.-]/g, "");
      // GET never unsubscribes (mail scanners open links): the button posts.
      return page("Unsubscribe", `<h1>Unsubscribe from ${LABEL[d.c]}?</h1><p>You'll still get messages about your account, billing and scheduled maintenance.</p><form method="post" action="?t=${t}"><button type="submit">Unsubscribe</button></form>`);
    });
    s.post("/v1/unsubscribe/platform", async (req, reply) => {
      const d = unsubData(req);
      reply.type("text/html; charset=utf-8");
      if (!d) return reply.code(400).send(page("Link not valid", "<h1>This link isn't valid</h1><p>Open Notifications in the app to choose which emails you get.</p>"));
      await unsubscribe(pool, d.u, d.c);
      return page("Unsubscribed", `<h1>You're unsubscribed</h1><p>You won't get ${LABEL[d.c]} by email any more. You can turn it back on under Notifications in the app.</p>`);
    });
  });

  app.get("/v1/pm/open", async (req, reply) => {
    const d = signer.verify(req.query?.t);
    if (d && typeof d.m === "string" && ID.test(d.m)) {
      await pool.query("UPDATE platform_messages SET status = 'read', read_at = coalesce(read_at, now()), updated_at = now() WHERE id = $1 AND status = 'sent'", [d.m]).catch(() => {});
    }
    reply.header("cache-control", "no-store").type("image/gif");
    return reply.send(PIXEL);
  });
}
