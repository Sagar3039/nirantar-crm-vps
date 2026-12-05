/**
 * The worker side of platform events (started from src/worker.js by startPlatformEventsWorker):
 *
 *   consumer     the outbox worker (src/events/worker.js createWorker) on platform_events: each event runs the
 *                System workflows (store.runRulesForEvent) exactly once per handler (platform_event_deliveries); the
 *                messages it queues carry a dedupe key, so a redelivered event queues nothing twice (idempotent).
 *   dispatcher   every few seconds, queued platform_messages whose send_at came: email (the one send path,
 *                src/email/service.js, idempotency key pm:<id>), in-app notification (a staff_notifications row: the
 *                bell, and Web Push through src/push), pop-up and highlight (visible from then on). The person's
 *                preferences are checked here (skipped, with the reason).
 *   sweeps       time-based events (dedupe keys: once per occurrence): invitations expiring within 2 days / expired,
 *                trials ending in 7 / 3 / 1 days / ended; scheduled broadcasts that are due.
 */
import { createHmac } from "node:crypto";
import { createRequire } from "node:module";
import { createWorker } from "../events/worker.js";
import { emitPlatformEvent } from "./emit.js";
import { allowedByPrefs, broadcastType, ROLE_LABELS } from "./model.js";
import { ensureDefaultRules, runRulesForEvent, getPrefs, expandBroadcast, broadcastDoc } from "./store.js";

const require = createRequire(import.meta.url);
const { renderEmail, platformBrand, subjectLine } = require("../calendars/vendor/emailLayout.cjs");

const DAY = 86400000;

/* ---- signed links (unsubscribe, open pixel) ----------------------------------------------------------------------- */

export function signerFor(secret) {
  const key = String(secret || "");
  return {
    enabled: Boolean(key),
    sign(data) {
      const body = Buffer.from(JSON.stringify(data)).toString("base64url");
      return `${body}.${createHmac("sha256", key).update(`pm:${body}`).digest("base64url").slice(0, 32)}`;
    },
    verify(token) {
      if (!key) return null;
      const [body, sig] = String(token || "").split(".");
      if (!body || !sig) return null;
      const want = createHmac("sha256", key).update(`pm:${body}`).digest("base64url").slice(0, 32);
      if (want.length !== sig.length || want !== sig) return null;
      try { return JSON.parse(Buffer.from(body, "base64url").toString("utf8")); } catch { return null; }
    },
  };
}

/* ---- consumer ----------------------------------------------------------------------------------------------- */

export function systemWorkflowsHandler({ appUrl = "", brand = () => platformBrand().name, now = () => Date.now() } = {}) {
  return {
    name: "system_workflows",
    topics: ["*"],
    async handle(ev, tx) {
      await runRulesForEvent(tx, { ...ev, id: Number(ev.id) }, { brand: brand(), appUrl, now: now() });
    },
  };
}

export function createPlatformEventConsumer({ pool, appUrl = "", log = () => {}, now } = {}) {
  return createWorker({
    pool, handlers: [systemWorkflowsHandler({ appUrl, now })], log, batchSize: 50, maxAttempts: 8,
    table: "platform_events", deliveries: "platform_event_deliveries", channel: "crm_platform_events",
  });
}

/* ---- dispatcher --------------------------------------------------------------------------------------------- */

const absolute = (link, appUrl) => {
  const s = String(link || "").trim();
  if (!s) return "";
  if (/^https:\/\//i.test(s)) return s;
  if (/^\/(?![/\\])/.test(s) && appUrl) return `${appUrl.replace(/\/+$/, "")}${s}`;
  return "";
};

/** The email of one message: platform layout, the CTA, an unsubscribe line for newsletters / offers / features. */
export function emailFor(m, { appUrl = "", apiUrl = "", signer = null } = {}) {
  const brand = platformBrand();
  const footer = [];
  const unsubscribable = m.options?.unsubscribable || ["newsletter", "offer", "feature"].includes(m.category);
  if (unsubscribable && m.user_id) {
    const url = signer?.enabled && apiUrl ? `${apiUrl.replace(/\/+$/, "")}/v1/unsubscribe/platform?t=${encodeURIComponent(signer.sign({ u: m.user_id, c: m.category }))}` : absolute("/notifications", appUrl);
    if (url) footer.push({ label: `Unsubscribe from ${m.category === "newsletter" ? "the newsletter" : `${m.category === "offer" ? "offers" : "new feature news"}`}`, url });
  }
  footer.push(`You get this email because you have an account on ${brand.name}.`);
  const url = absolute(m.link, appUrl);
  const out = renderEmail({
    title: m.title, intro: String(m.body || "").split(/\n{2,}/).map((p) => p.trim()).filter(Boolean),
    button: url ? { label: m.cta_label || "Open", url } : null, footer, brand,
  });
  let html = out.html;
  if (signer?.enabled && apiUrl) {
    const pixel = `<img src="${apiUrl.replace(/\/+$/, "")}/v1/pm/open?t=${encodeURIComponent(signer.sign({ m: m.id }))}" width="1" height="1" alt="" style="display:block;border:0;width:1px;height:1px;">`;
    html = html.replace("</body>", `${pixel}</body>`);
  }
  return { subject: subjectLine(m.options?.subject || m.title), html, text: out.text, unsubscribable };
}

async function finish(db, id, status, { error = null, sent = false } = {}) {
  await db.query(
    `UPDATE platform_messages SET status = $2, error = $3, sent_at = CASE WHEN $4 THEN now() ELSE sent_at END, attempts = attempts + 1, updated_at = now() WHERE id = $1`,
    [id, status, error ? String(error).slice(0, 500) : null, sent],
  );
}

/** Sends one message (row locked by the caller). */
async function deliver(db, m, { email, appUrl, apiUrl, signer, log }) {
  const prefs = await getPrefs(db, m.user_id);
  if (m.user_id && !allowedByPrefs(prefs, m.category, m.channel) && m.source !== "test") {
    return finish(db, m.id, "skipped", { error: m.channel === "email" ? "Turned off in the person's notification preferences (or unsubscribed)." : "Turned off in the person's notification preferences." });
  }
  if (m.expires_at && Date.parse(m.expires_at) <= Date.now()) return finish(db, m.id, "skipped", { error: "Expired before it was sent." });
  if (m.channel === "email") {
    if (!m.email) return finish(db, m.id, "skipped", { error: "No email address." });
    if (!email) return finish(db, m.id, "failed", { error: "Email is not set up on this server." });
    const mail = emailFor(m, { appUrl, apiUrl, signer });
    try {
      await email.send({
        accountId: null, to: m.email, subject: mail.subject, html: mail.html, text: mail.text, category: m.source === "broadcast" ? `platform_${m.category}` : "notification",
        skipSuppression: true, disableTracking: true, fromName: platformBrand().name || undefined, idempotencyKey: `pm:${m.id}`,
        ...(mail.unsubscribable && signer?.enabled && apiUrl ? { headers: { "List-Unsubscribe": `<${apiUrl.replace(/\/+$/, "")}/v1/unsubscribe/platform?t=${encodeURIComponent(signer.sign({ u: m.user_id, c: m.category }))}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } } : {}),
      });
      return finish(db, m.id, "sent", { sent: true });
    } catch (err) {
      if (err?.retryable && m.attempts < 5) {
        await db.query("UPDATE platform_messages SET attempts = attempts + 1, error = $2, send_at = now() + make_interval(secs => $3), updated_at = now() WHERE id = $1",
          [m.id, String(err.message || err).slice(0, 500), Math.min(60 * 2 ** m.attempts, 3600)]);
        return null;
      }
      log(`[platform-events] email ${m.id} failed: ${err?.message || err}`);
      return finish(db, m.id, "failed", { error: err?.message || String(err) });
    }
  }
  if (!m.user_id) return finish(db, m.id, "skipped", { error: "In-app messages need a profile." });
  if (m.channel === "in_app") {
    const { rows } = await db.query("SELECT name FROM sub_accounts WHERE id = $1", [m.sub_account_id || ""]);
    await db.query(
      `INSERT INTO staff_notifications (id, user_id, sub_account_id, sub_account_name, agency_id, type, title, body, link, data)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (id) DO NOTHING`,
      [`pm_${m.id}`, m.user_id, m.sub_account_id || null, rows[0]?.name || "", m.agency_id || null, `platform_${m.category}`, m.title.slice(0, 300),
        String(m.body || "").slice(0, 1000), /^\/(?![/\\])/.test(m.link || "") ? m.link : null, JSON.stringify({ platform_message_id: m.id, source: m.source })],
    );
  }
  return finish(db, m.id, "sent", { sent: true });
}

/** One batch of due messages. ids: only these (a test send). -> how many were handled. */
export async function dispatchDue(pool, { email = null, appUrl = "", apiUrl = "", signer = null, ids = null, batch = 25, log = () => {} } = {}) {
  const client = await pool.connect();
  let n = 0;
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `SELECT * FROM platform_messages WHERE status = 'queued' AND send_at <= now() ${ids ? "AND id = ANY($2::text[])" : ""}
        ORDER BY send_at, id LIMIT $1 FOR UPDATE SKIP LOCKED`,
      ids ? [batch, ids] : [batch],
    );
    for (const m of rows) {
      await client.query("SAVEPOINT msg");
      try {
        await deliver(client, { ...m, expires_at: m.expires_at instanceof Date ? m.expires_at.toISOString() : m.expires_at }, { email, appUrl, apiUrl, signer, log });
        await client.query("RELEASE SAVEPOINT msg");
      } catch (err) {
        await client.query("ROLLBACK TO SAVEPOINT msg");
        await finish(client, m.id, "failed", { error: err?.message || String(err) });
      }
      n += 1;
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  return n;
}

/* ---- sweeps ------------------------------------------------------------------------------------------------- */

const dateText = (ms) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** Invitations expiring within 2 days / expired in the last 7 days (links with an invited address, unused). */
export async function sweepInvitations(pool, { now = Date.now(), appUrl = "" } = {}) {
  const { rows } = await pool.query(
    `SELECT i.id, i.token, i.sub_account_id, i.agency_id, i.role, i.restrict_email, i.expires_at, i.data, s.name AS sub_name
       FROM sub_account_invitations i LEFT JOIN sub_accounts s ON s.id = i.sub_account_id
      WHERE i.status = 'active' AND i.restrict_email IS NOT NULL AND i.expires_at IS NOT NULL
        AND i.expires_at > $1::timestamptz - interval '7 days' AND i.expires_at <= $1::timestamptz + interval '2 days'
        AND (i.max_uses = 0 OR i.used_count < i.max_uses)
      ORDER BY i.expires_at LIMIT 500`,
    [new Date(now).toISOString()],
  );
  let emitted = 0;
  for (const r of rows) {
    const exp = Date.parse(r.expires_at instanceof Date ? r.expires_at.toISOString() : r.expires_at);
    const expired = exp <= now;
    const payload = {
      scope: "sub_account", invitee: { email: String(r.restrict_email), name: "", label: String(r.restrict_email) }, role: r.role, role_label: ROLE_LABELS[r.role] || r.role,
      invite: { id: r.id, expires_on: dateText(exp), link: appUrl ? `${appUrl.replace(/\/+$/, "")}/join/${r.token}` : `/join/${r.token}` }, sub_account_name: r.sub_name || r.data?.sub_account_name || "",
    };
    const type = expired ? "account.invitation_expired" : "account.invitation_expiring";
    const id = await emitPlatformEvent(pool, type, payload, { agencyId: r.agency_id, subAccountId: r.sub_account_id, dedupeKey: `${type}:${r.id}` });
    if (id) emitted += 1;
  }
  return emitted;
}

const TRIAL_MARKS = [7, 3, 1];
/** Trials ending in 7 / 3 / 1 days and trials that reached their end (billing_accounts, read only). */
export async function sweepTrials(pool, { now = Date.now() } = {}) {
  const { rows } = await pool.query(
    `SELECT b.id, b.scope, b.owner_id, b.agency_id, b.status, b.plan_id, (b.doc->>'trial_end')::bigint AS trial_end
       FROM billing_accounts b
      WHERE b.status IN ('trialing', 'trial_expired') AND (b.doc->>'trial_end') ~ '^[0-9]+$'
        AND (b.doc->>'trial_end')::bigint BETWEEN $1 AND $2
      ORDER BY b.id LIMIT 2000`,
    [now - 7 * DAY, now + 8 * DAY],
  );
  let emitted = 0;
  for (const b of rows) {
    const end = Number(b.trial_end);
    const agencyId = b.scope === "agency" ? b.owner_id : b.agency_id;
    const subId = b.scope === "agency" ? null : b.owner_id;
    const trial = { end_date: dateText(end), plan: b.plan_id || "" };
    const base = { scope: b.scope === "agency" ? "agency" : "sub_account", plan: { name: b.plan_id || "" } };
    if (end <= now) {
      if (await emitPlatformEvent(pool, "trial.ended", { ...base, trial: { ...trial, days_left: 0 } }, { agencyId, subAccountId: subId, dedupeKey: `trial.ended:${b.id}:${end}` })) emitted += 1;
      continue;
    }
    if (b.status !== "trialing") continue;
    const left = Math.ceil((end - now) / DAY);
    if (!TRIAL_MARKS.includes(left)) continue;
    if (await emitPlatformEvent(pool, "trial.ending", { ...base, trial: { ...trial, days_left: left } }, { agencyId, subAccountId: subId, dedupeKey: `trial.ending:${b.id}:${end}:${left}` })) emitted += 1;
  }
  return emitted;
}

/** Scheduled broadcasts whose time came: queued for their audience (claimed, so two workers never send one twice). */
export async function sendDueBroadcasts(pool, { now = Date.now(), log = () => {} } = {}) {
  let sent = 0;
  for (;;) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query(
        "SELECT * FROM platform_broadcasts WHERE status = 'scheduled' AND send_at <= $1::timestamptz ORDER BY send_at LIMIT 1 FOR UPDATE SKIP LOCKED",
        [new Date(now).toISOString()],
      );
      if (!rows[0]) { await client.query("COMMIT"); return sent; }
      const b = broadcastDoc(rows[0]);
      const people = await expandBroadcast(client, b);
      await client.query("UPDATE platform_broadcasts SET status = 'sent', sent_at = now(), recipients = $2, updated_at = now() WHERE id = $1", [b.id, people]);
      await client.query("COMMIT");
      log(`[platform-events] broadcast ${b.id} (${broadcastType(b.type)?.label}) queued for ${people} people`);
      sent += 1;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
}

/** Housekeeping: processed events after 90 days, delivery log after 180 days. */
export async function pruneOld(pool) {
  const a = await pool.query("DELETE FROM platform_events WHERE processed_at < now() - interval '90 days'");
  const b = await pool.query("DELETE FROM platform_messages WHERE created_at < now() - interval '180 days' AND status <> 'queued'");
  return { events: a.rowCount, messages: b.rowCount };
}

/* ---- the worker process ------------------------------------------------------------------------------------- */

export function platformEventsConfig(env = process.env, config = {}) {
  return {
    appUrl: String(env.APP_ORIGIN || config.publicBaseUrl || "").replace(/\/+$/, ""),
    apiUrl: String(config.publicApiUrl || env.PUBLIC_API_URL || "").replace(/\/+$/, ""),
    signer: signerFor(env.PLATFORM_EVENTS_SECRET || config.streamSecret || env.STREAM_SECRET || ""),
  };
}

export async function startPlatformEventsWorker(pool, { config = {}, env = process.env, connect = null, email = undefined, log = () => {}, dispatchMs = 5000, sweepMs = 5 * 60000 } = {}) {
  const cfg = platformEventsConfig(env, config);
  let mailer = email;
  if (mailer === undefined) {
    try {
      const { createMarketingContext } = await import("../email/register.js");
      mailer = createMarketingContext({ pool, config, env }).email || null;
    } catch { mailer = null; }
  }
  await ensureDefaultRules(pool).catch((e) => log(`[platform-events] default rules: ${e.message}`));
  const consumer = createPlatformEventConsumer({ pool, appUrl: cfg.appUrl, log });
  await consumer.start({ connect });
  let busy = false;
  const dispatch = async () => {
    if (busy) return;
    busy = true;
    try {
      await sendDueBroadcasts(pool, { log });
      while ((await dispatchDue(pool, { email: mailer, ...cfg, log })) > 0);
    } catch (err) {
      log(`[platform-events] dispatch failed: ${err.message}`);
    } finally {
      busy = false;
    }
  };
  const sweep = async () => {
    try {
      const inv = await sweepInvitations(pool, { appUrl: cfg.appUrl });
      const tr = await sweepTrials(pool);
      if (inv || tr) log(`[platform-events] sweeps: ${inv} invitation, ${tr} trial event(s)`);
    } catch (err) {
      log(`[platform-events] sweep failed: ${err.message}`);
    }
  };
  const t1 = setInterval(dispatch, dispatchMs);
  const t2 = setInterval(sweep, sweepMs);
  const t3 = setInterval(() => pruneOld(pool).catch((e) => log(`[platform-events] prune: ${e.message}`)), 6 * 3600000);
  for (const t of [t1, t2, t3]) t.unref?.();
  sweep();
  dispatch();
  return {
    dispatch, sweep,
    async stop() { clearInterval(t1); clearInterval(t2); clearInterval(t3); await consumer.stop(); },
  };
}
