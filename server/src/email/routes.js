/**
 * Email API (signed in, inside /v1). Documents have the Firestore field names (Campaign, EmailTemplate, BulkAction).
 *
 *   GET    /accounts/:a/email/status                      what this server can send (from, quota, rate)
 *   GET    /accounts/:a/campaigns[?type=email]            -> { campaigns }
 *   POST   /accounts/:a/campaigns                         marketing create
 *   GET    /accounts/:a/campaigns/stats                   all campaigns (getCampaignStats without campaignId)
 *   GET    /accounts/:a/campaigns/:id                     -> { campaign }
 *   PATCH  /accounts/:a/campaigns/:id                     marketing edit (not while sending; status draft | scheduled | paused)
 *   DELETE /accounts/:a/campaigns/:id                     marketing delete (explicit), not while sending
 *   POST   /accounts/:a/campaigns/:id/send                marketing dispatch: audience now, sent by the worker
 *   POST   /accounts/:a/campaigns/:id/pause               a sending campaign stops after the current email (Send continues)
 *   POST   /accounts/:a/campaigns/:id/test                marketing edit: a preview to the caller (sample contact, no tracking)
 *   GET    /accounts/:a/campaigns/:id/stats               getCampaignStats
 *   GET    /accounts/:a/email-templates                   -> { templates }
 *   POST / PATCH / DELETE /accounts/:a/email-templates[/:id]   marketing create / edit / delete
 *   POST   /accounts/:a/email-templates/:id/test          sendTemplateTest
 *   POST   /accounts/:a/email/bulk                        startBulkMessage (channel email): consent, name, schedule, contacts
 *   POST   /accounts/:a/email/bulk/test                   sendBulkTestEmail
 *   POST   /accounts/:a/email/bulk/:id/control            { op: pause | resume | cancel | run_now }
 *   GET    /accounts/:a/email/bulk/:id/recipients[?status=sent|failed|skipped|pending|cancelled]
 *                                                          the CampaignRecipient rows of one bulk email (first 500) and
 *                                                          the counts per status (the Bulk Actions drawer)
 *   GET    /accounts/:a/email/suppressions[?q=]           the suppression list; POST { email, reason? } add; DELETE /:email (admin)
 */
import { withTx } from "../db/tx.js";
import { newId, isId } from "../lib/ids.js";
import { checkStaffBox } from "../auth/permissions.js";
import * as R from "./render.js";
import { emailKey, isValidEmail } from "./service.js";
import { AudienceError, BULK_MAX_RECIPIENTS, SKIP_LABELS, buildCampaignAudience, countCampaignAudience, resolveAttachments, schedule } from "./sending.js";
import { SelectionError, audienceCounts, describeSkips, insertEmailAudience, readSelection, skippedSample } from "../conversations/bulkAudience.js";
import { addSuppression } from "./events.js";
import { failureReasons } from "./failureReasons.js";
import { assertJobQuota, jobDoc } from "../repo/jobs.js";
import { rescheduleJob } from "../conversations/bulk.js";

const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);
const COUNTERS = ["total_recipients", "sent_count", "failed_count", "skipped_count", "delivered_count", "open_count", "click_count", "bounce_count", "hard_bounce_count", "spam_count", "unsubscribe_count"];
const CAMPAIGN_TEXT = ["name", "subject", "preview_text", "from_name", "from_email", "content"];
const SMS_CAMPAIGN = "Text messages are not sent from campaigns. To text many people, open Contacts, select them and choose Send SMS.";
const CONSENT_STATEMENT = "Everyone in this list has consented to hear from us, we have contacted them within the past year, and the list is not from a third party.";

export function campaignDoc(r) {
  if (!r) return null;
  const doc = { ...(r.extra || {}) };
  for (const k of ["id", "sub_account_id", "agency_id", "type", "name", "status", "subject", "preview_text", "from_name", "from_email", "content", "target", "ab_test", "ab_status", "owner_uid", "paused_reason", "last_error", ...COUNTERS]) doc[k] = r[k] ?? null;
  for (const k of ["scheduled_at", "sending_started_at", "audience_at", "last_dispatched_at", "created_at", "updated_at"]) doc[k] = iso(r[k]);
  if (!doc.created_date) doc.created_date = doc.created_at;
  doc.backend = "postgres";
  return doc;
}

export function templateDoc(r) {
  if (!r) return null;
  return { ...(r.extra || {}), id: r.id, sub_account_id: r.sub_account_id, agency_id: r.agency_id, name: r.name, subject: r.subject, body: r.body, body_format: r.body_format, from_name: r.from_name, from_email: r.from_email, created_by: r.created_by, created_at: iso(r.created_at), updated_at: iso(r.updated_at), backend: "postgres" };
}

const str = (v, max) => (v === undefined || v === null ? null : String(v).slice(0, max));

/** Campaign fields a browser may write; anything else known stays in extra (content_blocks, design, editor, ...). */
function campaignInput(b = {}) {
  const cols = {};
  const extra = {};
  const SERVER = new Set(["id", "sub_account_id", "agency_id", "sender", "audience_at", "sending_started_at", "last_dispatched_at", "ab_status", "paused_reason", "created_at", "updated_at", "backend", "owner_uid", ...COUNTERS]);
  for (const [k, v] of Object.entries(b)) {
    if (SERVER.has(k) || v === undefined) continue;
    if (CAMPAIGN_TEXT.includes(k)) cols[k] = str(v, k === "content" ? 500000 : 1000);
    else if (k === "type") cols.type = ["email", "sms", "social"].includes(v) ? v : "email";
    else if (k === "target") cols.target = v && typeof v === "object" ? { mode: ["all", "tagged", "ids"].includes(v.mode) ? v.mode : "all", ...(v.tag ? { tag: String(v.tag).slice(0, 100) } : {}), ...(Array.isArray(v.contactIds) ? { contactIds: v.contactIds.map(String).slice(0, 50000) } : {}) } : { mode: "all" };
    else if (k === "ab_test") cols.ab_test = v && typeof v === "object" ? v : null;
    else if (k === "scheduled_at") {
      const t = v ? Date.parse(v) : null;
      if (v && !Number.isFinite(t)) throw Object.assign(new Error("scheduled_at is not a date."), { statusCode: 400 });
      cols.scheduled_at = v ? new Date(t).toISOString() : null;
    }
    else if (k === "status") cols.status = v;
    else if (k === "last_error") cols.last_error = v === null ? null : str(v, 500);
    else extra[k] = v;
  }
  return { cols, extra };
}

export function emailRoutes(api, { pool, guard, HttpError, email, apiUrl = "", files = null }) {
  const tx = (ctx, fn) => withTx(pool, ctx.actor, fn);
  const M = (action) => ({ module: "marketing", action });
  const VIEW = { module: "contacts", action: "view" };
  const need = (ok, status, code, message) => { if (!ok) throw new HttpError(status, code, message); };
  const requireEmail = () => need(Boolean(email), 412, "failed-precondition", "Email isn't set up on this server yet (Amazon SES keys and EMAIL_FROM).");
  const callerEmail = (ctx) => String(ctx.profile?.email || ctx.token?.email || "").trim().toLowerCase();
  const sender = (ctx) => ({ uid: ctx.uid, email: callerEmail(ctx), name: R.displayName(ctx.profile) || ctx.token?.name || "" });

  async function loadCampaign(db, accountId, id, { lock = false } = {}) {
    if (!isId(id)) return null;
    const { rows } = await db.query(`SELECT * FROM campaigns WHERE sub_account_id = $1 AND id = $2${lock ? " FOR UPDATE" : ""}`, [accountId, id]);
    return rows[0] || null;
  }

  async function sendTest(ctx, { subject, html, text, fromName, fromEmail, attachments = [] }) {
    requireEmail();
    const to = callerEmail(ctx);
    need(isValidEmail(to), 412, "failed-precondition", "Your account has no email address.");
    try {
      await email.send({ accountId: ctx.accountId, to, subject, html, text, fromName, from: fromEmail || null, category: "test", skipSuppression: true, attachments });
    } catch (err) {
      throw new HttpError(err.retryable ? 503 : 412, "failed-precondition", err.message || "Could not send the test.");
    }
    return { success: true, to };
  }

  async function sample(ctx, texts) {
    return R.mergeContext(pool, ctx.accountId, R.TEST_CONTACT(callerEmail(ctx)), { texts, user: { ...(ctx.profile || {}), email: callerEmail(ctx), name: R.displayName(ctx.profile) } });
  }

  api.get("/accounts/:accountId/email/status", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    if (!email) return { configured: false, backend: "postgres" };
    const l = await email.limits().catch(() => ({}));
    return { configured: true, backend: "postgres", from: email.defaultFrom, tracking: Boolean(apiUrl), ...l, accountId: ctx.accountId };
  });

  /* ---- campaigns ---- */

  api.get("/accounts/:accountId/campaigns", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const type = req.query?.type ? String(req.query.type) : null;
    const { rows } = await pool.query(`SELECT * FROM campaigns WHERE sub_account_id = $1${type ? " AND type = $2" : ""} ORDER BY created_at DESC LIMIT 1000`, type ? [ctx.accountId, type] : [ctx.accountId]);
    return { campaigns: rows.map(campaignDoc) };
  });

  api.get("/accounts/:accountId/campaigns/stats", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const { rows } = await pool.query(
      `SELECT (SELECT count(*)::int FROM campaigns WHERE sub_account_id = $1) AS campaigns,
              count(*) FILTER (WHERE status = 'sent')::int AS "totalSent", count(*) FILTER (WHERE opened)::int AS "totalOpened",
              count(*) FILTER (WHERE clicked)::int AS "totalClicked", count(*) FILTER (WHERE bounced)::int AS "totalBounced",
              count(*) FILTER (WHERE unsubscribed)::int AS "totalUnsubscribed", count(*) FILTER (WHERE status = 'failed')::int AS "totalFailed"
         FROM campaign_recipients WHERE sub_account_id = $1 AND parent_collection = 'Campaign'`,
      [ctx.accountId],
    );
    return rows[0];
  });

  api.post("/accounts/:accountId/campaigns", async (req, reply) => {
    const ctx = await guard(req, req.params.accountId, M("create"));
    const { cols, extra } = campaignInput(req.body || {});
    const status = cols.scheduled_at && cols.status === "scheduled" && cols.type !== "sms" ? "scheduled" : "draft";
    const row = await tx(ctx, async (db) => (await db.query(
      `INSERT INTO campaigns (id, sub_account_id, agency_id, type, name, status, subject, preview_text, from_name, from_email, content, target, ab_test, scheduled_at, owner_uid, extra)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING *`,
      [newId(), ctx.accountId, ctx.subAccount?.agency_id || null, cols.type || "email", cols.name || "Campaign", status, cols.subject, cols.preview_text, cols.from_name, cols.from_email, cols.content,
        cols.target || { mode: "all" }, cols.ab_test ? JSON.stringify(cols.ab_test) : null, status === "scheduled" ? cols.scheduled_at : null, ctx.uid, extra],
    )).rows[0]);
    return reply.code(201).send({ campaign: campaignDoc(row) });
  });

  api.get("/accounts/:accountId/campaigns/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const c = await loadCampaign(pool, ctx.accountId, req.params.id);
    need(c, 404, "not-found", "Campaign not found.");
    return { campaign: campaignDoc(c) };
  });

  api.patch("/accounts/:accountId/campaigns/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, M("edit"));
    const { cols, extra } = campaignInput(req.body || {});
    const row = await tx(ctx, async (db) => {
      const c = await loadCampaign(db, ctx.accountId, req.params.id, { lock: true });
      need(c, 404, "not-found", "Campaign not found.");
      need(c.status !== "sending", 409, "failed-precondition", "This campaign is being sent. Pause it first.");
      if (cols.status !== undefined) {
        need(["draft", "scheduled", "paused"].includes(cols.status), 400, "invalid-argument", "status can be draft, scheduled or paused.");
        need(cols.status !== "scheduled" || (cols.type || c.type) !== "sms", 412, "failed-precondition", SMS_CAMPAIGN);
        need(cols.status !== "scheduled" || cols.scheduled_at || c.scheduled_at, 400, "invalid-argument", "Pick the date and time to send.");
        need(!["completed", "active"].includes(c.status) || cols.status === c.status, 409, "failed-precondition", "This campaign has already been sent. Duplicate it to send again.");
      }
      const sets = [];
      const values = [c.id];
      for (const [k, v] of Object.entries(cols)) {
        const val = k === "ab_test" || k === "target" ? (v === null ? null : JSON.stringify(v)) : v;
        sets.push(`${k} = $${values.push(val)}${k === "ab_test" || k === "target" ? "::jsonb" : ""}`);
      }
      if (Object.keys(extra).length) sets.push(`extra = extra || $${values.push(JSON.stringify(extra))}::jsonb`);
      if (!c.owner_uid) sets.push(`owner_uid = $${values.push(ctx.uid)}`);
      if (!sets.length) return c;
      return (await db.query(`UPDATE campaigns SET ${sets.join(", ")}, updated_at = now() WHERE id = $1 RETURNING *`, values)).rows[0];
    });
    return { campaign: campaignDoc(row) };
  });

  api.delete("/accounts/:accountId/campaigns/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, M("delete"));
    await tx(ctx, async (db) => {
      const c = await loadCampaign(db, ctx.accountId, req.params.id, { lock: true });
      need(c, 404, "not-found", "Campaign not found.");
      need(c.status !== "sending", 409, "failed-precondition", "This campaign is being sent. Pause it first.");
      await db.query("DELETE FROM campaign_recipients WHERE campaign_id = $1 AND parent_collection = 'Campaign'", [c.id]);
      await db.query("DELETE FROM campaigns WHERE id = $1", [c.id]);
    });
    return { ok: true };
  });

  api.post("/accounts/:accountId/campaigns/:id/send", async (req) => {
    const ctx = await guard(req, req.params.accountId, M("dispatch"));
    requireEmail();
    need(apiUrl, 412, "failed-precondition", "PUBLIC_API_URL is not set on this server: unsubscribe links cannot be built.");
    const out = await tx(ctx, async (db) => {
      const c = await loadCampaign(db, ctx.accountId, req.params.id, { lock: true });
      need(c, 404, "not-found", "Campaign not found.");
      need(c.type === "email", 412, "failed-precondition", c.type === "sms" ? SMS_CAMPAIGN : "Only email campaigns can be sent.");
      need(c.status !== "sending", 409, "failed-precondition", "This campaign is already being sent.");
      need(!["completed", "active"].includes(c.status), 409, "failed-precondition", "This campaign has already been sent. Duplicate it to send again.");
      let a;
      try {
        a = await buildCampaignAudience(db, c);
      } catch (err) {
        if (err instanceof AudienceError) throw new HttpError(412, "failed-precondition", err.message);
        throw err;
      }
      await db.query(
        "UPDATE campaigns SET status = 'sending', sending_started_at = now(), sender = $2, last_error = NULL, paused_reason = NULL, updated_at = now() WHERE id = $1",
        [c.id, JSON.stringify(sender(ctx))],
      );
      await db.query("SELECT pg_notify('crm_email', $1)", [c.id]);
      const cur = (await db.query("SELECT sent_count, failed_count FROM campaigns WHERE id = $1", [c.id])).rows[0];
      return { success: true, continuing: true, total: a.total, queued: a.queued, held: a.held, skipped: a.skipped, sent: cur.sent_count, failed: cur.failed_count, abTest: a.abActive, status: "sending" };
    });
    return out;
  });

  api.post("/accounts/:accountId/campaigns/:id/pause", async (req) => {
    const ctx = await guard(req, req.params.accountId, M("dispatch"));
    const row = await tx(ctx, async (db) => {
      const c = await loadCampaign(db, ctx.accountId, req.params.id, { lock: true });
      need(c, 404, "not-found", "Campaign not found.");
      need(c.status === "sending" || c.status === "scheduled", 409, "failed-precondition", "Only a campaign that is being sent or is scheduled can be paused.");
      return (await db.query("UPDATE campaigns SET status = 'paused', paused_reason = 'user', updated_at = now() WHERE id = $1 RETURNING *", [c.id])).rows[0];
    });
    return { campaign: campaignDoc(row) };
  });

  api.post("/accounts/:accountId/campaigns/:id/test", async (req) => {
    const ctx = await guard(req, req.params.accountId, M("edit"));
    const c = await loadCampaign(pool, ctx.accountId, req.params.id);
    need(c, 404, "not-found", "Campaign not found.");
    need(c.type === "email", 412, "failed-precondition", "Test sends are for email campaigns.");
    const s = await sample(ctx, [c.content, c.subject, c.name, c.preview_text]);
    let html = R.renderHtml(R.toEmailHtml(c.content || ""), s);
    if (c.preview_text) html = `${R.previewHtml(c.preview_text, s)}${html}`;
    return sendTest(ctx, { subject: `[Test] ${R.renderSubject(c.subject || c.name || "", s)}`, html, text: R.renderPlain(R.htmlToText(c.content || ""), s), fromName: c.from_name, fromEmail: c.from_email });
  });

  /** How many people Send now would reach: { total, eligible }. */
  api.get("/accounts/:accountId/campaigns/:id/audience", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const c = await loadCampaign(pool, ctx.accountId, req.params.id);
    need(c, 404, "not-found", "Campaign not found.");
    return countCampaignAudience(pool, c);
  });

  api.get("/accounts/:accountId/campaigns/:id/stats", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const c = await loadCampaign(pool, ctx.accountId, req.params.id);
    need(c, 404, "not-found", "Campaign not found.");
    const { rows } = await pool.query(
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE status = 'sent')::int AS sent, count(*) FILTER (WHERE delivered)::int AS delivered,
              count(*) FILTER (WHERE delivered)::int AS delivered, count(*) FILTER (WHERE opened)::int AS opened, count(*) FILTER (WHERE clicked)::int AS clicked, count(*) FILTER (WHERE bounced)::int AS bounced,
              count(*) FILTER (WHERE unsubscribed)::int AS unsubscribed, count(*) FILTER (WHERE status = 'failed')::int AS failed,
              count(*) FILTER (WHERE status = 'skipped')::int AS skipped, count(*) FILTER (WHERE spam_reported)::int AS spam,
              count(*) FILTER (WHERE status = 'held_for_winner')::int AS held, count(*) FILTER (WHERE status IN ('pending', 'sending'))::int AS queued
         FROM campaign_recipients WHERE campaign_id = $1 AND parent_collection = 'Campaign'`,
      [c.id],
    );
    const abTest = c.ab_test ? Object.fromEntries(Object.entries(c.ab_test).filter(([k]) => k !== "sender")) : null;
    // why some (or all) were not sent, in plain words: { code, text, count, status }, most common first
    const reasons = rows[0].failed || rows[0].skipped ? await failureReasons(pool, c.id) : [];
    return { campaign: { id: c.id, name: c.name, type: c.type, status: c.status }, ...rows[0], ab_test: abTest, reasons };
  });

  /* ---- email templates ---- */

  const templateInput = (b = {}) => {
    const cols = {};
    const extra = {};
    for (const [k, v] of Object.entries(b)) {
      if (["id", "sub_account_id", "agency_id", "created_at", "updated_at", "created_by", "backend"].includes(k) || v === undefined) continue;
      if (["name", "subject", "from_name", "from_email"].includes(k)) cols[k] = str(v, 1000);
      else if (k === "body") cols.body = str(v, 500000);
      else if (k === "body_format") cols.body_format = v === "html" ? "html" : "plain";
      else extra[k] = v;
    }
    return { cols, extra };
  };
  const loadTemplate = async (db, accountId, id) => (isId(id) ? (await db.query("SELECT * FROM email_templates WHERE sub_account_id = $1 AND id = $2", [accountId, id])).rows[0] || null : null);

  api.get("/accounts/:accountId/email-templates", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const { rows } = await pool.query("SELECT * FROM email_templates WHERE sub_account_id = $1 ORDER BY updated_at DESC LIMIT 2000", [ctx.accountId]);
    return { templates: rows.map(templateDoc) };
  });

  api.post("/accounts/:accountId/email-templates", async (req, reply) => {
    const ctx = await guard(req, req.params.accountId, M("create"));
    const { cols, extra } = templateInput(req.body);
    const row = await tx(ctx, async (db) => (await db.query(
      `INSERT INTO email_templates (id, sub_account_id, agency_id, name, subject, body, body_format, from_name, from_email, extra, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
      [newId(), ctx.accountId, ctx.subAccount?.agency_id || null, cols.name || "Template", cols.subject || "", cols.body || "", cols.body_format || "plain", cols.from_name || null, cols.from_email || null, extra, ctx.uid],
    )).rows[0]);
    return reply.code(201).send({ template: templateDoc(row) });
  });

  api.patch("/accounts/:accountId/email-templates/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, M("edit"));
    const { cols, extra } = templateInput(req.body);
    const row = await tx(ctx, async (db) => {
      const t = await loadTemplate(db, ctx.accountId, req.params.id);
      need(t, 404, "not-found", "Template not found.");
      const sets = [];
      const values = [t.id];
      for (const [k, v] of Object.entries(cols)) sets.push(`${k} = $${values.push(v)}`);
      if (Object.keys(extra).length) sets.push(`extra = extra || $${values.push(JSON.stringify(extra))}::jsonb`);
      if (!sets.length) return t;
      return (await db.query(`UPDATE email_templates SET ${sets.join(", ")}, updated_at = now() WHERE id = $1 RETURNING *`, values)).rows[0];
    });
    return { template: templateDoc(row) };
  });

  api.delete("/accounts/:accountId/email-templates/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, M("delete"));
    const { rowCount } = await tx(ctx, (db) => db.query("DELETE FROM email_templates WHERE sub_account_id = $1 AND id = $2", [ctx.accountId, req.params.id]));
    need(rowCount, 404, "not-found", "Template not found.");
    return { ok: true };
  });

  api.post("/accounts/:accountId/email-templates/:id/test", async (req) => {
    const ctx = await guard(req, req.params.accountId, M("edit"));
    const t = await loadTemplate(pool, ctx.accountId, req.params.id);
    need(t, 404, "not-found", "Template not found.");
    const s = await sample(ctx, [t.subject, t.name, t.body]);
    const isHtml = t.body_format === "html";
    const body = R.renderPlain(t.body || "", s);
    return sendTest(ctx, {
      subject: `[Test] ${R.renderSubject(t.subject || t.name || "", s) || "(no subject)"}`,
      html: isHtml ? R.renderHtml(t.body || "", s) : R.toEmailHtml(body), text: isHtml ? R.htmlToText(body) : body, fromName: t.from_name, fromEmail: t.from_email,
    });
  });

  /* ---- bulk email (bulkMessaging.js, channel "email") ---- */

  const bulkNeed = { module: "contacts", action: "edit", boxes: [["contacts", "bulk_actions", "run bulk actions"]] };
  const canSendEmail = (ctx) => {
    const r = checkStaffBox(ctx, "conversations", "send_email", "send emails");
    if (!r.ok || ctx.profile?.permissions?.conversations?.send === false) throw new HttpError(403, "permission-denied", r.message || "Outbound messaging is disabled for your user account. Contact your administrator.");
  };

  function bulkContent(b, ctx) {
    const subject = String(b.subject || "").trim().slice(0, 300);
    need(subject, 400, "invalid-argument", "subject is required.");
    const body = String(b.body || "");
    need(body.trim(), 400, "invalid-argument", "body is required.");
    need(body.length <= 200000, 400, "invalid-argument", "Email body is too large.");
    need(!["google", "microsoft"].includes(b.mailbox_provider), 412, "failed-precondition", "Sending through a connected Gmail / Outlook mailbox is not available on the VPS yet. Send through the workspace's email instead.");
    return { subject, body, format: b.format === "plain" ? "plain" : "html", preview_text: String(b.preview_text || "").trim().slice(0, 200), from_name: String(b.from_name || "").trim().slice(0, 100) || R.displayName(ctx.profile) || "", ...(b.template_id ? { template_id: String(b.template_id).slice(0, 128) } : {}) };
  }

  async function selectionOf(d, ctx) {
    try {
      return await readSelection(d, { db: pool, accountId: ctx.accountId });
    } catch (err) {
      if (err instanceof SelectionError) throw new HttpError(400, "invalid-argument", err.message);
      throw err;
    }
  }

  api.post("/accounts/:accountId/email/bulk", { bodyLimit: 16 * 1024 * 1024 }, async (req, reply) => {
    const d = req.body || {};
    need(!d.channel || d.channel === "email", 400, "invalid-argument", "Bulk SMS / WhatsApp is sent by the conversations module.");
    const ctx = await guard(req, req.params.accountId, bulkNeed);
    canSendEmail(ctx);
    requireEmail();
    need(apiUrl, 412, "failed-precondition", "PUBLIC_API_URL is not set on this server: unsubscribe links cannot be built.");
    const name = String(d.action_name ?? "").replace(/\s+/g, " ").trim();
    need(name, 400, "invalid-argument", "Give the action a name (it is shown in Bulk Actions and the tracking report).");
    need(name.length <= 256, 400, "invalid-argument", "The action name is too long (max 256 characters).");
    need(d.consent === true, 412, "failed-precondition", "Confirm that everyone in this list has consented to hear from you before sending.");
    const selection = await selectionOf(d, ctx);
    const content = bulkContent(d, ctx);
    let sched;
    try {
      const input = d.schedule || d.delivery || { mode: "now" };
      sched = schedule.normalizeSchedule(input, { tz: schedule.resolveTimeZone(ctx.subAccount?.timezone, ctx.subAccount?.time_zone, input.tz, input.timezone) });
    } catch (err) {
      if (err instanceof schedule.ScheduleError) throw new HttpError(400, "invalid-argument", err.message);
      throw err;
    }
    const job = await tx(ctx, async (db) => {
      try {
        const att = await resolveAttachments(db, ctx.accountId, d.attachments);
        if (att.length) content.attachments = att;
      } catch (err) {
        if (err instanceof AudienceError) throw new HttpError(400, "invalid-argument", err.message);
        throw err;
      }
      // who gets it, worked out in PostgreSQL (a "Select all" of 170,000 contacts is never read into memory)
      const counted = await audienceCounts(db, ctx.accountId, selection, "email", { onlyAssignedUid: ctx.onlyAssignedUid });
      need(counted.total, 400, "invalid-argument", "No contacts match this list.");
      need(counted.total <= BULK_MAX_RECIPIENTS, 400, "invalid-argument", `A bulk action can include at most ${BULK_MAX_RECIPIENTS.toLocaleString("en-US")} contacts (this list has ${counted.total.toLocaleString("en-US")}). Filter the list.`);
      const { eligible, skippedBy: skipCounts } = counted;
      if (!eligible) throw new HttpError(412, "failed-precondition", `None of the selected contacts can receive this email (${describeSkips(skipCounts, SKIP_LABELS)}).`);
      const plan = schedule.planBatches(sched, eligible, { max: BULK_MAX_RECIPIENTS });
      const firstAt = plan.runs[0] || Date.now();
      const waiting = sched.mode !== "now" && firstAt > Date.now() + 5000;
      const skipped = counted.total - eligible;
      const actor = { uid: ctx.uid, name: sender(ctx).name || null, email: callerEmail(ctx) || null };
      const id = `job_${newId()}`;
      const params = {
        channel: "email", mode: sched.mode, schedule: schedule.describeSchedule(sched), schedule_raw: sched, content, action_name: name,
        consent: { confirmed: true, statement: CONSENT_STATEMENT, by: actor, at: new Date().toISOString() }, skip_reasons: skipCounts,
        batch_progress: { current: 0, total: plan.batches, size: sched.batch_size || null },
        selection: selection.kind === "filters" ? { kind: "filters", ...(d.spec ? { spec: d.spec } : { filters: d.filters }) } : { kind: "ids", count: selection.ids.length },
      };
      const stats = { total: counted.total, eligible, processed: skipped, succeeded: 0, sent: 0, delivered: 0, failed: 0, skipped, undelivered: 0, opened: 0, clicked: 0, replied: 0, unsubscribed: 0 };
      await assertJobQuota(db, { accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id || null, type: "send_email" });
      const { rows } = await db.query(
        `INSERT INTO jobs (id, sub_account_id, agency_id, type, title, status, params, total, stats, errors, error_count, created_by, created_by_uid, run_after, started_at, lease_owner, lease_until)
         VALUES ($1, $2, $3, 'send_email', $4, $5, $6, $7, $8, '[]', $9, $10, $11, $12, CASE WHEN $5 = 'in_progress' THEN now() END, 'email', 'infinity') RETURNING *`,
        [id, ctx.accountId, ctx.subAccount?.agency_id || null, name.slice(0, 200), waiting ? "scheduled" : "in_progress", params, counted.total, stats, skipped, actor, ctx.uid, new Date(firstAt).toISOString()],
      );
      await insertEmailAudience(db, { jobId: id, accountId: ctx.accountId, selection, plan, sched, onlyAssignedUid: ctx.onlyAssignedUid });
      if (skipped) await db.query("UPDATE jobs SET errors = $2 WHERE id = $1", [id, JSON.stringify(await skippedSample(db, id, SKIP_LABELS))]);
      await db.query("SELECT pg_notify('crm_email', $1)", [id]);
      return { row: rows[0], eligible, skipCounts, plan, total: counted.total };
    });
    return reply.code(201).send({
      success: true, actionId: job.row.id, total: job.total, eligible: job.eligible, skipped: job.total - job.eligible, skippedBy: job.skipCounts, status: job.row.status,
      next_run_at: iso(job.row.run_after), batches: job.plan.batches, timezone: sched.tz, job: jobDoc(job.row),
    });
  });

  /** Who would get a bulk email (skip reasons) and whether this server can send email, without writing anything. */
  api.post("/accounts/:accountId/email/bulk/preview", { bodyLimit: 16 * 1024 * 1024 }, async (req) => {
    const d = req.body || {};
    const ctx = await guard(req, req.params.accountId, bulkNeed);
    canSendEmail(ctx);
    const selection = await selectionOf(d, ctx);
    const counted = await audienceCounts(pool, ctx.accountId, selection, "email", { onlyAssignedUid: ctx.onlyAssignedUid });
    const problem = !email ? "Email isn't set up on this server yet (Amazon SES keys and EMAIL_FROM)." : !apiUrl ? "PUBLIC_API_URL is not set on this server: unsubscribe links cannot be built." : null;
    return { ...counted, skipped: counted.total - counted.eligible, max: BULK_MAX_RECIPIENTS, too_many: counted.total > BULK_MAX_RECIPIENTS, problem, labels: SKIP_LABELS };
  });

  api.post("/accounts/:accountId/email/bulk/test", { bodyLimit: 4 * 1024 * 1024 }, async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "edit" });
    const d = req.body || {};
    const content = bulkContent(d, ctx);
    const s = await sample(ctx, [content.subject, content.body, content.preview_text]);
    let html = R.renderHtml(content.format === "plain" ? R.plainTextEmailHtml(content.body) : R.toEmailHtml(content.body), s);
    if (content.preview_text) html = `${R.previewHtml(content.preview_text, s)}${html}`;
    let attachments = [];
    try {
      const { loadAttachments } = await import("./sending.js");
      attachments = await loadAttachments(files, await resolveAttachments(pool, ctx.accountId, d.attachments));
    } catch (err) {
      if (err instanceof AudienceError || err.missing) throw new HttpError(412, "failed-precondition", err.message);
      throw err;
    }
    return sendTest(ctx, {
      subject: `[Test] ${R.renderSubject(content.subject, s)}`, html, text: R.renderPlain(content.format === "plain" ? content.body : R.htmlToText(content.body), s), fromName: content.from_name, attachments,
    });
  });

  api.post("/accounts/:accountId/email/bulk/:id/control", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "edit" });
    const op = String(req.body?.op || "");
    const row = await tx(ctx, async (db) => {
      const j = (await db.query("SELECT * FROM jobs WHERE sub_account_id = $1 AND id = $2 AND type = 'send_email' FOR UPDATE", [ctx.accountId, req.params.id])).rows[0];
      need(j, 404, "not-found", "Bulk action not found.");
      if (op === "pause") {
        need(["scheduled", "in_progress"].includes(j.status), 409, "failed-precondition", `A ${j.status} action cannot be paused.`);
        return (await db.query("UPDATE jobs SET status = 'paused', params = params || jsonb_build_object('paused_from', status, 'paused_reason', 'user'), updated_at = now() WHERE id = $1 RETURNING *", [j.id])).rows[0];
      }
      if (op === "resume") {
        need(j.status === "paused", 409, "failed-precondition", "Only paused actions can be resumed.");
        const future = new Date(j.run_after).getTime() > Date.now() + 5000 && !j.started_at;
        await db.query("SELECT pg_notify('crm_email', $1)", [j.id]);
        return (await db.query("UPDATE jobs SET status = $2, started_at = CASE WHEN $2 = 'in_progress' THEN coalesce(started_at, now()) ELSE started_at END, params = params - 'paused_reason', last_error = NULL, updated_at = now() WHERE id = $1 RETURNING *", [j.id, future ? "scheduled" : "in_progress"])).rows[0];
      }
      if (op === "run_now") {
        need(["scheduled", "in_progress"].includes(j.status) && j.params?.mode !== "now", 409, "failed-precondition", "Only scheduled or drip actions can be run early.");
        // the next batch (the earliest waiting rows) goes now
        await db.query(
          `UPDATE campaign_recipients SET send_after = now() WHERE campaign_id = $1 AND status = 'pending'
              AND batch = (SELECT min(batch) FROM campaign_recipients WHERE campaign_id = $1 AND status = 'pending')`,
          [j.id],
        );
        await db.query("SELECT pg_notify('crm_email', $1)", [j.id]);
        return (await db.query("UPDATE jobs SET status = 'in_progress', run_after = now(), started_at = coalesce(started_at, now()), updated_at = now() WHERE id = $1 RETURNING *", [j.id])).rows[0];
      }
      if (op === "cancel") {
        need(["scheduled", "in_progress", "paused", "preparing"].includes(j.status), 409, "failed-precondition", `A ${j.status} action cannot be cancelled.`);
        await db.query("UPDATE campaign_recipients SET status = 'cancelled', updated_at = now() WHERE campaign_id = $1 AND status = 'pending'", [j.id]);
        return (await db.query("UPDATE jobs SET status = 'cancelled', cancel_requested_at = now(), completed_at = now(), updated_at = now() WHERE id = $1 RETURNING *", [j.id])).rows[0];
      }
      if (op === "retry_failed") {
        // the emails that failed to send go in line again (an interrupted send may have gone out: never repeated;
        // bounces are final: the address is suppressed)
        need(["completed", "completed_with_errors", "failed", "paused"].includes(j.status), 409, "failed-precondition", `A ${j.status} action cannot be retried. Wait until it finishes.`);
        const { rowCount } = await db.query(
          `UPDATE campaign_recipients SET status = 'pending', error = NULL, attempts = 0, send_after = now(), claimed_at = NULL, claimed_by = NULL, updated_at = now()
            WHERE campaign_id = $1 AND parent_collection = 'BulkAction' AND status = 'failed' AND NOT interrupted`,
          [j.id],
        );
        need(rowCount, 409, "failed-precondition", "Nothing to retry: no email failed (emails whose send was interrupted are not sent twice).");
        const s = j.stats || {};
        const stats = { ...s, failed: Math.max(0, (Number(s.failed) || 0) - rowCount), processed: Math.max(0, (Number(s.processed) || 0) - rowCount) };
        const errors = (Array.isArray(j.errors) ? j.errors : []).filter((e) => e?.outcome !== "failed");
        await db.query("SELECT pg_notify('crm_email', $1)", [j.id]);
        return (await db.query(
          `UPDATE jobs SET status = 'in_progress', stats = $2, errors = $3, error_count = $4, completed_at = NULL, cancel_requested_at = NULL, run_after = now(), started_at = coalesce(started_at, now()),
                  last_error = NULL, params = (params - 'paused_reason') || jsonb_build_object('retries', coalesce((params ->> 'retries')::int, 0) + 1, 'last_retry', jsonb_build_object('at', now(), 'count', $5::int, 'by', $6::text)),
                  updated_at = now()
            WHERE id = $1 RETURNING *`,
          [j.id, stats, JSON.stringify(errors), errors.length, rowCount, ctx.uid],
        )).rows[0];
      }
      if (op === "update_schedule") {
        need(j.status === "paused", 409, "failed-precondition", "Pause the action before changing its schedule.");
        return rescheduleJob(db, { ctx, job: j, raw: req.body?.schedule, HttpError });
      }
      throw new HttpError(400, "invalid-argument", "op must be pause, resume, run_now, cancel, retry_failed or update_schedule.");
    });
    return { success: true, job: jobDoc(row) };
  });

  /** One bulk email's recipients (the Firestore CampaignRecipient query of the Bulk Actions drawer, limit 500). */
  const RECIPIENT_FILTERS = {
    failed: "AND (r.status = 'failed' OR r.bounced OR r.spam_reported)",
    sent: "AND r.status = 'sent'",
    delivered: "AND r.delivered",
    skipped: "AND r.status = 'skipped'",
    pending: "AND r.status IN ('pending', 'sending')",
    cancelled: "AND r.status = 'cancelled'",
  };
  api.get("/accounts/:accountId/email/bulk/:id/recipients", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const job = (await pool.query("SELECT id FROM jobs WHERE sub_account_id = $1 AND id = $2 AND type = 'send_email'", [ctx.accountId, req.params.id])).rows[0];
    need(job, 404, "not-found", "Bulk action not found.");
    const status = String(req.query?.status || "");
    need(!status || RECIPIENT_FILTERS[status], 400, "invalid-argument", "status must be sent, delivered, failed, skipped, pending or cancelled.");
    const only = ctx.onlyAssignedUid ? "AND (r.contact_id IS NULL OR EXISTS (SELECT 1 FROM contacts c WHERE c.id = r.contact_id AND c.sub_account_id = r.sub_account_id AND c.assigned_to = $3))" : "";
    const values = ctx.onlyAssignedUid ? [ctx.accountId, job.id, ctx.onlyAssignedUid] : [ctx.accountId, job.id];
    const after = req.query?.after ? String(req.query.after).slice(0, 100) : null;
    const { rows } = await pool.query(
      `SELECT r.* FROM campaign_recipients r WHERE r.sub_account_id = $1 AND r.campaign_id = $2 AND r.parent_collection = 'BulkAction' AND r.channel = 'email'
          ${status ? RECIPIENT_FILTERS[status] : ""} ${only} ${after ? `AND r.id > $${values.push(after)}` : ""} ORDER BY r.id LIMIT 501`,
      values,
    );
    const { rows: counts } = await pool.query(
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE status = 'sent')::int AS sent, count(*) FILTER (WHERE status = 'failed' OR bounced OR spam_reported)::int AS failed,
              count(*) FILTER (WHERE status = 'skipped')::int AS skipped, count(*) FILTER (WHERE status IN ('pending', 'sending'))::int AS pending,
              count(*) FILTER (WHERE opened)::int AS opened, count(*) FILTER (WHERE clicked)::int AS clicked
         FROM campaign_recipients WHERE sub_account_id = $1 AND campaign_id = $2 AND parent_collection = 'BulkAction' AND channel = 'email'`,
      [ctx.accountId, job.id],
    );
    const list = rows.slice(0, 500).map((r) => ({
      id: r.id, campaign_id: r.campaign_id, contact_id: r.contact_id, contact_name: r.contact_name, email: r.email, channel: "email", status: r.status,
      delivery_status: r.bounced ? "bounced" : r.spam_reported ? "spam" : r.delivered ? "delivered" : null, delivered: r.delivered, opened: r.opened, open_count: r.open_count,
      clicked: r.clicked, click_count: r.click_count, bounced: r.bounced, bounce_type: r.bounce_type, spam_reported: r.spam_reported, unsubscribed: r.unsubscribed,
      sent_at: iso(r.sent_at), delivered_at: iso(r.delivered_at), opened_at: iso(r.opened_at), clicked_at: iso(r.clicked_at), send_after: iso(r.send_after),
      error: r.error || r.bounce_reason || null, batch: r.batch, provider_message_id: r.provider_message_id,
    }));
    return { recipients: list, has_more: rows.length > 500, next: rows.length > 500 ? list[list.length - 1].id : null, counts: counts[0] };
  });

  /* ---- suppression list ---- */

  api.get("/accounts/:accountId/email/suppressions", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const q = String(req.query?.q || "").trim().toLowerCase().slice(0, 200);
    const { rows } = await pool.query(
      `SELECT * FROM email_suppressions WHERE sub_account_id = $1 ${q ? "AND email_key LIKE $2" : ""} ORDER BY created_at DESC LIMIT 500`,
      q ? [ctx.accountId, `%${q.replace(/[%_\\]/g, "\\$&")}%`] : [ctx.accountId],
    );
    return { suppressions: rows.map((r) => ({ email: r.email_key, reason: r.reason, source: r.source, detail: r.detail, contact_id: r.contact_id, created_at: iso(r.created_at) })) };
  });

  api.post("/accounts/:accountId/email/suppressions", async (req, reply) => {
    const ctx = await guard(req, req.params.accountId, M("edit"));
    const addr = emailKey(req.body?.email);
    need(isValidEmail(addr), 400, "invalid-argument", "Enter a valid email address.");
    await tx(ctx, (db) => addSuppression(db, { accountId: ctx.accountId, email: addr, reason: "manual", source: "user", detail: str(req.body?.detail, 300), createdBy: ctx.uid }));
    return reply.code(201).send({ ok: true, email: addr });
  });

  api.delete("/accounts/:accountId/email/suppressions/:email", async (req) => {
    const ctx = await guard(req, req.params.accountId, { ...M("edit"), admin: true });
    const { rowCount } = await tx(ctx, (db) => db.query("DELETE FROM email_suppressions WHERE sub_account_id = $1 AND email_key = $2", [ctx.accountId, emailKey(req.params.email)]));
    need(rowCount, 404, "not-found", "That address is not on the suppression list.");
    return { ok: true };
  });
}
