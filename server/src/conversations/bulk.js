/**
 * Bulk SMS / WhatsApp on the VPS (functions/src/bulkMessaging.js parity for channels sms / whatsapp; bulk email is
 * src/email). A job is a `jobs` row (type send_sms | send_whatsapp) worked by src/jobs/runner.js; one job_items row
 * per eligible recipient (in send order); one campaign_recipients row per selected contact (pending / skipped).
 *
 *   POST /accounts/:a/messaging/bulk              startBulkMessage { accountId, channel, action_name, contactIds, consent,
 *                                                  schedule, message, from_number?, attachments?, wa_template? }
 *   POST /accounts/:a/messaging/bulk/:id/control  { op: pause | resume | run_now | cancel }
 *   GET  /accounts/:a/messaging/bulk/:id/batches  BulkActionBatch rows (drip)
 *   GET  /accounts/:a/messaging/bulk/:id/recipients?status   up to 500 CampaignRecipient rows
 *
 * Sending (BULK_JOB_HANDLERS): a recipient is claimed pending -> sending and COMMITTED before the provider is called
 * (at most once: a row found in "sending" later was interrupted and is never sent again), 45 texts a minute per
 * sub-account (rate_limits bucket bulk_sms), the schedule's days / hours window and the India DLT promotional window
 * (10:00-21:00 IST) respected, drip batches at their slot times. An empty wallet pauses the job (paused_reason
 * wallet). Counters: stats.sent / failed / skipped / processed / succeeded here; delivered / undelivered / replied
 * from the status webhooks (bulkStats.js). AUTOMATED_SENDS=off (staging) refuses to start a bulk send.
 */
import { withTx } from "../db/tx.js";
import { newId } from "../lib/ids.js";
import { hit } from "../lib/rateLimit.js";
import { getContact } from "../repo/contacts.js";
import { jobDoc } from "../repo/jobs.js";
import { getSubAccountDoc } from "../repo/tenancy.js";
import { checkStaffBox } from "../auth/permissions.js";
import { automatedSendsOff } from "../workflows/services.js";
import { schedule } from "../email/sending.js";
import { BillingError } from "../billing/core.js";
import * as repo from "./repo.js";
import * as M from "./model.js";
import { sendRefusal } from "./access.js";
import { deliverSms, renderMessage, SendError } from "./send.js";

export const MAX_RECIPIENTS = 5000;
export const MAX_ACTION_NAME = 256;
export const SMS_PER_MINUTE = 45;
const CHUNK = 10;
const INTERRUPTED = "Interrupted (server restart) - not retried to avoid a duplicate message.";
const CONSENT_STATEMENT = "I confirm everyone in this list has agreed to receive these messages from us.";
export const SKIP_LABELS = Object.freeze({
  no_phone: "No phone number", invalid_phone: "Invalid phone number", dnd_sms: "Do Not Disturb (SMS)", dnd_whatsapp: "Do Not Disturb (WhatsApp)", opted_out_sms: "Replied STOP (SMS opt-out)",
  duplicate_address: "Same phone number as another contact in the list", contact_not_found: "Contact no longer exists",
});

const contactName = (c) => (c ? `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.name || c.phone || "" : "");
const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);

/** bulkMessaging.classify for one channel. -> { ok, phone, tail } | { ok: false, reason } */
export function classifyPhone(contact, channel, seen = null) {
  if (!contact) return { ok: false, reason: "contact_not_found" };
  const phone = String(contact.phone || "").trim();
  if (!phone) return { ok: false, reason: "no_phone" };
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return { ok: false, reason: "invalid_phone" };
  if (M.isChannelDnd(contact, channel)) return { ok: false, reason: channel === "whatsapp" ? "dnd_whatsapp" : "dnd_sms" };
  const tail = digits.slice(-10);
  if (seen?.has(tail)) return { ok: false, reason: "duplicate_address" };
  seen?.add(tail);
  return { ok: true, phone, tail };
}

async function metaApi(pool, config) {
  const meta = await import("../meta/index.js");
  meta.configureMeta(pool, config || {});
  const { createRequire } = await import("node:module");
  const require = createRequire(import.meta.url);
  return require("../meta/vendor/whatsapp/send.cjs");
}

/* ---- the job handler ------------------------------------------------------------------------------------------- */

export function bulkJobHandlers(cx, { config = {}, log = () => {}, now = () => Date.now() } = {}) {
  async function markRow(id, fields) {
    const sets = [];
    const vals = [id];
    for (const [k, v] of Object.entries(fields)) { vals.push(v); sets.push(`${k} = $${vals.length}`); }
    await cx.pool.query(`UPDATE campaign_recipients SET ${sets.join(", ")}, updated_at = now() WHERE id = $1`, vals);
  }
  const batchBump = async (job, row, field) => {
    if (Number(row.batch) > 0) await cx.pool.query(`UPDATE bulk_action_batches SET ${field} = ${field} + 1, started_at = coalesce(started_at, now()), updated_at = now() WHERE id = $1`, [`${job.id}_b${row.batch}`]);
  };

  async function sendOne(job, row, contact, creator, mergeCache) {
    const content = job.params?.content || {};
    const channel = job.params?.channel;
    if (channel === "whatsapp" && content.wa_template) {
      const waSend = await metaApi(cx.pool, config);
      const action = { id: job.id, sub_account_id: job.sub_account_id, content, created_by_uid: job.created_by_uid };
      const res = await waSend.sendBulkTemplate({ action, contact, recipientId: row.id, creator });
      return { sid: res.messageId, provider: "meta" };
    }
    if (!mergeCache.has("sub")) mergeCache.set("sub", getSubAccountDoc(cx.pool, job.sub_account_id).catch(() => null));
    const sub = await mergeCache.get("sub");
    const message = await renderMessage(cx, job.sub_account_id, content.message || "", { contact, subAccount: sub ? { id: job.sub_account_id, ...sub } : null, sender: { name: creator?.name || "", email: creator?.email || "" }, cache: mergeCache });
    const to = channel === "whatsapp" ? `whatsapp:${contact.phone}` : contact.phone;
    const sent = await deliverSms(cx, job.sub_account_id, {
      to, from: channel === "whatsapp" ? null : content.from_number || null, message, mediaUrls: (content.attachments || []).map((a) => a.url), contact,
      originKey: `bulk:${job.id}:${row.id}`, skipRateLimit: true,
    });
    const isWa = sent.isWhatsApp;
    const shownTo = sent.formattedTo.replace("whatsapp:", "");
    const label = isWa ? "WhatsApp" : (content.attachments || []).length ? "MMS" : "SMS";
    await withTx(cx.pool, { type: "user", id: job.created_by_uid || "system", name: creator?.name || "Bulk action", source: "bulk", ref: job.id }, (db) => repo.insertActivity(db, {
      id: newId(), sub_account_id: job.sub_account_id, agency_id: job.agency_id || null, contact_id: contact.id, type: isWa ? "whatsapp" : "sms", direction: "outbound",
      status: sent.queued ? "queued" : "sent", title: `${label} Sent to ${shownTo}`, body: message, from_number: sent.formattedFrom || null, to_number: sent.formattedTo,
      provider_sid: sent.sid, sender_id: job.created_by_uid || null,
      data: {
        contact_name: contactName(contact) || shownTo, owner_email: creator?.email || "", owner_name: creator?.name || "Bulk action", sender_name: creator?.name || "Bulk action",
        sender_email: creator?.email || "", provider: sent.provider || "twilio", sent_via: "vps", automated: true, bulk_action_id: job.id, bulk_recipient_id: row.id,
        ...(content.attachments?.length ? { attachments: content.attachments } : {}),
        ...(sent.provider === "msg91" ? { dlt_template_id: sent.dlt?.template_id || null, ...(sent.queued ? { queued_until: sent.send_after } : {}) } : {}),
      },
    }));
    return { sid: sent.sid, provider: sent.provider || "twilio" };
  }

  async function run(tx, job, items) {
    const counts = { sent: 0, failed: 0, skipped: 0, processed: 0, succeeded: 0 };
    const problems = [];
    const sched = job.params?.schedule_raw || { mode: "now" };
    const t = now();
    // the schedule's window (days / hours) and the DLT promotional window
    if (!schedule.isAllowed(sched, t)) {
      const at = schedule.nextAllowedAt(sched, t, { keepTime: sched.mode === "drip" });
      return { counts, consumed: 0, deferMs: Math.max(at - t, 30000) };
    }
    const creator = job.created_by || null;
    const mergeCache = new Map();
    const channel = job.params?.channel === "whatsapp" ? "whatsapp" : "sms";
    let consumed = 0;
    for (const item of items) {
      const { rows } = await cx.pool.query("SELECT * FROM campaign_recipients WHERE id = $1 AND campaign_id = $2", [item.rid, job.id]);
      const row = rows[0];
      if (!row || !["pending", "sending"].includes(row.status)) { consumed += 1; continue; }
      if (row.status === "sending") {
        await markRow(row.id, { status: "failed", interrupted: true, error: INTERRUPTED });
        counts.failed += 1; counts.processed += 1;
        consumed += 1;
        continue;
      }
      const due = new Date(row.send_after).getTime();
      if (due > t + 1000) return { counts, problems, consumed, deferMs: due - t };
      const limit = await hit(cx.pool, "bulk_sms", job.sub_account_id, SMS_PER_MINUTE, { now: t });
      if (!limit.ok) return { counts, problems, consumed, deferMs: (limit.retryAfter || 60) * 1000 };
      const c = await getContact(cx.pool, job.sub_account_id, row.contact_id);
      const contact = c ? { ...(c.extra || {}), ...c, company: c.company_name, name: contactName(c) } : null;
      const check = classifyPhone(contact, channel);
      if (!check.ok) {
        await markRow(row.id, { status: "skipped", error: check.reason });
        await batchBump(job, row, "skipped");
        counts.skipped += 1; counts.processed += 1;
        consumed += 1;
        continue;
      }
      const claimed = await cx.pool.query("UPDATE campaign_recipients SET status = 'sending', claimed_at = now(), attempts = attempts + 1, updated_at = now() WHERE id = $1 AND status = 'pending'", [row.id]);
      if (!claimed.rowCount) { consumed += 1; continue; }
      try {
        const r = await sendOne(job, row, contact, creator, mergeCache);
        await markRow(row.id, { status: "sent", sent_at: new Date(t).toISOString(), provider: r.provider, provider_message_id: r.sid, error: null });
        await batchBump(job, row, "sent");
        counts.sent += 1; counts.succeeded += 1; counts.processed += 1;
      } catch (err) {
        const billing = err instanceof BillingError || (err instanceof SendError && ["resource-exhausted", "failed-precondition"].includes(err.code) && /wallet|balance|paused|inactive/i.test(err.message));
        if (billing) {
          // the wallet ran out / the account is paused: this row waits, the job pauses (Resume carries on)
          await markRow(row.id, { status: "pending", attempts: Math.max((row.attempts || 0), 0) });
          await tx.query("UPDATE jobs SET status = 'paused', params = params || jsonb_build_object('paused_from', 'in_progress', 'paused_reason', $2::text), last_error = $3, updated_at = now() WHERE id = $1",
            [job.id, /wallet|balance/i.test(err.message) ? "wallet" : "account", String(err.message).slice(0, 300)]);
          return { counts, problems, consumed };
        }
        if (err?.details?.opted_out) {
          // replied STOP (or Twilio answered 21610): skipped like a DND contact, never retried
          await markRow(row.id, { status: "skipped", error: "opted_out_sms" });
          await batchBump(job, row, "skipped");
          counts.skipped += 1; counts.processed += 1;
          consumed += 1;
          continue;
        }
        const message = String(err?.message || err).slice(0, 300);
        await markRow(row.id, { status: "failed", error: message });
        await batchBump(job, row, "failed");
        counts.failed += 1; counts.processed += 1;
        problems.push({ contact_id: row.contact_id, label: row.contact_name || row.phone || "", reason: message, outcome: "failed" });
      }
      consumed += 1;
    }
    return { counts, problems, consumed };
  }

  /** The counters again from the recipient rows (a chunk whose transaction failed after sending loses nothing). */
  async function finish(tx, job) {
    const { rows } = await tx.query(
      `SELECT count(*) FILTER (WHERE status = 'sent')::int AS sent, count(*) FILTER (WHERE status = 'failed')::int AS failed,
              count(*) FILTER (WHERE status = 'skipped')::int AS skipped, count(*)::int AS total
         FROM campaign_recipients WHERE campaign_id = $1`,
      [job.id],
    );
    const r = rows[0];
    const stats = { ...(job.stats || {}), sent: r.sent, failed: r.failed, skipped: r.skipped, succeeded: r.sent, processed: r.sent + r.failed + r.skipped };
    job.stats = stats;
    await tx.query("UPDATE jobs SET stats = $2 WHERE id = $1", [job.id, stats]);
    await tx.query("UPDATE bulk_action_batches SET finished_at = coalesce(finished_at, now()), updated_at = now() WHERE job_id = $1", [job.id]);
    log(`[bulk] ${job.id} finished: ${r.sent} sent, ${r.failed} failed, ${r.skipped} skipped`);
  }

  const def = { chunk: CHUNK, run, finish };
  return { send_sms: def, send_whatsapp: def };
}

/* ---- routes ---------------------------------------------------------------------------------------------------- */

export function bulkRoutes(api, { pool, HttpError, guard, cx, config = {}, env = process.env }) {
  const need = (cond, status, code, message) => { if (!cond) throw new HttpError(status, code, message); };
  const bulkNeed = { module: "contacts", action: "edit", boxes: [["contacts", "bulk_actions", "run bulk actions"]] };

  api.post("/accounts/:accountId/messaging/bulk", { bodyLimit: 1024 * 1024 }, async (req, reply) => {
    const d = req.body || {};
    const channel = d.channel === "whatsapp" ? "whatsapp" : d.channel === "sms" ? "sms" : null;
    need(channel, 400, "invalid-argument", "channel must be sms or whatsapp (bulk email is POST /email/bulk).");
    const ctx = await guard(req, req.params.accountId, bulkNeed);
    const refusal = sendRefusal(ctx.profile, ctx.uid, ctx.accountId, channel, ctx.subAccount);
    need(!refusal, 403, "permission-denied", refusal);
    if (channel === "whatsapp") {
      const r = checkStaffBox(ctx, "conversations", "send_sms", "send messages");
      need(r.ok, 403, "permission-denied", r.message);
    }
    need(!automatedSendsOff(env), 412, "failed-precondition", "Bulk messages are turned off in this environment (AUTOMATED_SENDS=off, staging) - nothing was sent.");
    const name = String(d.action_name ?? "").replace(/\s+/g, " ").trim();
    need(name, 400, "invalid-argument", "Give the action a name (it is shown in Bulk Actions and the tracking report).");
    need(name.length <= MAX_ACTION_NAME, 400, "invalid-argument", `The action name is too long (max ${MAX_ACTION_NAME} characters).`);
    need(d.consent === true, 412, "failed-precondition", "Confirm that everyone in this list has consented to hear from you before sending.");
    const ids = [...new Set((Array.isArray(d.contactIds) ? d.contactIds : []).map(String).filter(Boolean))];
    need(ids.length, 400, "invalid-argument", "Select at least one contact.");
    need(ids.length <= MAX_RECIPIENTS, 400, "invalid-argument", `A bulk action can include at most ${MAX_RECIPIENTS} contacts. Split the list.`);

    // content: Meta WhatsApp template, or a text (+ MMS files) through Twilio / MSG91
    let content = null;
    if (channel === "whatsapp") {
      const waSend = await metaApi(pool, config);
      try {
        content = await waSend.bulkTemplateContent(ctx.accountId, d);
      } catch (err) {
        throw new HttpError(err?.code === "not-found" ? 404 : err?.code === "invalid-argument" ? 400 : 412, err?.code || "failed-precondition", err?.message || "The WhatsApp template can't be used.");
      }
    }
    if (!content) {
      const message = String(d.message || "");
      const attachments = M.cleanAttachments(d.attachments, ctx.accountId, { fileOrigins: cx.fileOrigins }).slice(0, 5);
      need(message.trim() || attachments.length, 400, "invalid-argument", "Write the message.");
      need(message.length <= 1600, 400, "invalid-argument", "Message is too long (max 1600 characters).");
      need((Array.isArray(d.attachments) ? d.attachments.length : 0) <= 5, 400, "invalid-argument", "Attach at most 5 files.");
      content = { message, ...(attachments.length ? { attachments } : {}) };
      const msg91 = channel === "sms" && cx.smsProvider ? await cx.smsProvider.checkSms(ctx.accountId, message, { draft: true }) : null;
      if (msg91) {
        need(msg91.ok, 412, "failed-precondition", `Not started: ${msg91.reason}`);
        need(!attachments.length, 400, "invalid-argument", "This sub-account sends SMS through MSG91, which carries text only. Remove the files.");
        if (d.sender_header) need(!msg91.template.header || String(d.sender_header) === msg91.template.header, 400, "invalid-argument", `The matched DLT template is sent with header ${msg91.template.header}.`);
        content.sender_header = msg91.template.header || null;
        content.dlt = { template_id: msg91.template.template_id, category: msg91.category };
      } else {
        const cred = await repo.getCredFor(pool, cx.box, ctx.accountId, ctx.subAccount?.agency_id ?? undefined);
        need(cred?.account_sid, 412, "failed-precondition", "Twilio is not configured. Add your Account SID and Auth Token in Settings.");
        if (channel === "whatsapp") need(cred.whatsapp_number, 412, "failed-precondition", "No WhatsApp sender configured. Set a WhatsApp-enabled Twilio number in Settings → Phone Integration.");
        else need(M.defaultSender(cred) || (cred.assigned_numbers || []).length, 412, "failed-precondition", "No Twilio phone number assigned to this sub-account. Assign one in Settings → Phone Numbers.");
        if (d.from_number && channel === "sms") {
          need(M.isOwnNumber(cred, d.from_number), 403, "permission-denied", "That number is not assigned to this sub-account.");
          content.from_number = String(d.from_number);
        }
      }
    }

    let sched;
    try {
      const input = d.schedule || d.delivery || { mode: "now" };
      sched = schedule.normalizeSchedule(input, { tz: schedule.resolveTimeZone(ctx.subAccount?.timezone, ctx.subAccount?.time_zone, input.tz, input.timezone) });
    } catch (err) {
      if (err instanceof schedule.ScheduleError) throw new HttpError(400, "invalid-argument", err.message);
      throw err;
    }
    if (content.dlt && content.dlt.category === "promotional") sched = { ...sched, dlt_window: { ...schedule.DLT_WINDOW } };

    const job = await withTx(pool, ctx.actor, async (db) => {
      const { rows: cs } = await db.query("SELECT id, phone, dnd, dnd_settings, first_name, last_name FROM contacts WHERE sub_account_id = $1 AND id = ANY ($2::text[]) AND deleted_at IS NULL", [ctx.accountId, ids]);
      const byId = new Map(cs.map((c) => [c.id, c]));
      const seen = new Set();
      const picked = ids.map((id) => { const c = byId.get(id) || null; return { contactId: id, contact: c, check: classifyPhone(c, channel, seen) }; });
      const eligible = picked.filter((p) => p.check.ok);
      const skipCounts = {};
      for (const p of picked) if (!p.check.ok) skipCounts[p.check.reason] = (skipCounts[p.check.reason] || 0) + 1;
      need(eligible.length, 412, "failed-precondition", `None of the selected contacts can receive this message (${Object.entries(skipCounts).map(([k, v]) => `${v} × ${SKIP_LABELS[k] || k}`).join(", ")}).`);
      const plan = schedule.planBatches(sched, eligible.length, { max: 100000 });
      const firstAt = plan.runs[0] || Date.now();
      const waiting = sched.mode !== "now" && firstAt > Date.now() + 5000;
      const skipped = ids.length - eligible.length;
      const actor = { uid: ctx.uid, name: ctx.profile?.display_name || ctx.profile?.full_name || ctx.profile?.name || null, email: ctx.token?.email || ctx.profile?.email || null };
      const id = `job_${newId()}`;
      const params = {
        channel, mode: sched.mode, schedule: schedule.describeSchedule(sched), schedule_raw: sched, content, action_name: name,
        consent: { confirmed: true, statement: CONSENT_STATEMENT, by: actor, at: new Date().toISOString() }, skip_reasons: skipCounts,
        batch_progress: { current: 0, total: plan.batches, size: sched.batch_size || null },
      };
      const stats = { total: ids.length, eligible: eligible.length, processed: skipped, succeeded: 0, sent: 0, delivered: 0, failed: 0, skipped, undelivered: 0, opened: 0, clicked: 0, replied: 0, unsubscribed: 0 };
      const errors = picked.filter((p) => !p.check.ok).slice(0, 200).map((p) => ({ contact_id: p.contactId, label: contactName(p.contact), reason: SKIP_LABELS[p.check.reason] || p.check.reason, outcome: "skipped" }));
      const { rows } = await db.query(
        `INSERT INTO jobs (id, sub_account_id, agency_id, type, title, status, params, total, stats, errors, error_count, created_by, created_by_uid, run_after, started_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, CASE WHEN $6 = 'in_progress' THEN now() END) RETURNING *`,
        [id, ctx.accountId, ctx.subAccount?.agency_id || null, channel === "whatsapp" ? "send_whatsapp" : "send_sms", name.slice(0, 200), waiting ? "scheduled" : "queued", params,
          ids.length, stats, JSON.stringify(errors), skipped, actor, ctx.uid, new Date(firstAt).toISOString()],
      );
      // recipients (pending with their batch / time, or skipped) and the job items in send order
      let k = 0;
      const rowsOut = picked.map((p) => {
        const base = { id: `r${newId(24)}`, contact_id: p.contactId, contact_name: contactName(p.contact), phone: p.contact?.phone || null };
        if (!p.check.ok) return { ...base, status: "skipped", error: p.check.reason, batch: 0, send_after: null };
        const b = sched.mode === "drip" && sched.batch_size ? Math.floor(k / sched.batch_size) : 0;
        k += 1;
        return { ...base, status: "pending", error: null, batch: sched.mode === "drip" ? b + 1 : 0, send_after: new Date(plan.runs[Math.min(b, plan.runs.length - 1)] || Date.now()).toISOString() };
      });
      for (let i = 0; i < rowsOut.length; i += 1000) {
        await db.query(
          `INSERT INTO campaign_recipients (id, campaign_id, parent_collection, sub_account_id, contact_id, channel, phone, contact_name, status, error, batch, send_after)
           SELECT x.id, $2, 'BulkAction', $1, x.contact_id, $3, x.phone, x.contact_name, x.status, x.error, x.batch, coalesce(x.send_after, now())
             FROM jsonb_to_recordset($4::jsonb) AS x(id text, contact_id text, phone text, contact_name text, status text, error text, batch int, send_after timestamptz)`,
          [ctx.accountId, id, channel, JSON.stringify(rowsOut.slice(i, i + 1000))],
        );
      }
      const pending = rowsOut.filter((r) => r.status === "pending");
      for (let i = 0; i < pending.length; i += 1000) {
        await db.query("INSERT INTO job_items (job_id, seq, data) SELECT $1, (x.ord - 1 + $2)::int, jsonb_build_object('rid', x.id) FROM jsonb_array_elements_text($3::jsonb) WITH ORDINALITY AS x(id, ord)",
          [id, i, JSON.stringify(pending.slice(i, i + 1000).map((r) => r.id))]);
      }
      if (sched.mode === "drip") {
        const sizes = {};
        for (const r of pending) sizes[r.batch] = (sizes[r.batch] || 0) + 1;
        for (const [n, size] of Object.entries(sizes)) {
          await db.query("INSERT INTO bulk_action_batches (id, job_id, sub_account_id, n, slot_at, size) VALUES ($1, $2, $3, $4, $5, $6)",
            [`${id}_b${n}`, id, ctx.accountId, Number(n), new Date(plan.runs[Number(n) - 1] || Date.now()).toISOString(), size]);
        }
      }
      await db.query("SELECT pg_notify('crm_jobs', $1)", [id]);
      return { row: rows[0], eligible: eligible.length, skipCounts, plan };
    });
    return reply.code(201).send({
      success: true, actionId: job.row.id, total: ids.length, eligible: job.eligible, skipped: ids.length - job.eligible, skippedBy: job.skipCounts, status: job.row.status,
      next_run_at: iso(job.row.run_after), batches: job.plan.batches, timezone: sched.tz, job: jobDoc(job.row),
    });
  });

  api.post("/accounts/:accountId/messaging/bulk/:id/control", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "edit" });
    const op = String(req.body?.op || "");
    const row = await withTx(pool, ctx.actor, async (db) => {
      const j = (await db.query("SELECT * FROM jobs WHERE sub_account_id = $1 AND id = $2 AND type IN ('send_sms', 'send_whatsapp') FOR UPDATE", [ctx.accountId, req.params.id])).rows[0];
      need(j, 404, "not-found", "Bulk action not found.");
      if (op === "pause") {
        need(["queued", "scheduled", "in_progress"].includes(j.status), 409, "failed-precondition", `A ${j.status} action cannot be paused.`);
        return (await db.query("UPDATE jobs SET status = 'paused', params = params || jsonb_build_object('paused_from', status, 'paused_reason', 'user'), updated_at = now() WHERE id = $1 RETURNING *", [j.id])).rows[0];
      }
      if (op === "resume") {
        need(j.status === "paused", 409, "failed-precondition", "Only paused actions can be resumed.");
        await db.query("SELECT pg_notify('crm_jobs', $1)", [j.id]);
        return (await db.query("UPDATE jobs SET status = 'queued', lease_owner = NULL, lease_until = NULL, params = params - 'paused_reason', last_error = NULL, updated_at = now() WHERE id = $1 RETURNING *", [j.id])).rows[0];
      }
      if (op === "run_now") {
        need(["queued", "scheduled", "in_progress"].includes(j.status) && j.params?.mode !== "now", 409, "failed-precondition", "Only scheduled or drip actions can be run early.");
        await db.query(`UPDATE campaign_recipients SET send_after = now() WHERE campaign_id = $1 AND status = 'pending'
                          AND batch = (SELECT min(batch) FROM campaign_recipients WHERE campaign_id = $1 AND status = 'pending')`, [j.id]);
        await db.query("SELECT pg_notify('crm_jobs', $1)", [j.id]);
        return (await db.query("UPDATE jobs SET status = CASE WHEN status = 'scheduled' THEN 'queued' ELSE status END, run_after = now(), updated_at = now() WHERE id = $1 RETURNING *", [j.id])).rows[0];
      }
      if (op === "cancel") {
        need(["queued", "scheduled", "in_progress", "paused"].includes(j.status), 409, "failed-precondition", `A ${j.status} action cannot be cancelled.`);
        await db.query("UPDATE campaign_recipients SET status = 'cancelled', updated_at = now() WHERE campaign_id = $1 AND status = 'pending'", [j.id]);
        if (j.status === "in_progress") return (await db.query("UPDATE jobs SET cancel_requested_at = now(), updated_at = now() WHERE id = $1 RETURNING *", [j.id])).rows[0];
        return (await db.query("UPDATE jobs SET status = 'cancelled', cancel_requested_at = now(), completed_at = now(), updated_at = now() WHERE id = $1 RETURNING *", [j.id])).rows[0];
      }
      throw new HttpError(400, "invalid-argument", "op must be pause, resume, run_now or cancel.");
    });
    return { success: true, job: jobDoc(row) };
  });

  api.get("/accounts/:accountId/messaging/bulk/:id/batches", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "view" });
    const { rows } = await pool.query("SELECT * FROM bulk_action_batches WHERE sub_account_id = $1 AND job_id = $2 ORDER BY n", [ctx.accountId, req.params.id]);
    return { batches: rows.map((r) => ({ id: r.id, bulk_action_id: r.job_id, sub_account_id: r.sub_account_id, n: r.n, slot_at: iso(r.slot_at), started_at: iso(r.started_at), finished_at: iso(r.finished_at), size: r.size, sent: r.sent, failed: r.failed, skipped: r.skipped, delivered: r.delivered, undelivered: r.undelivered, replied: r.replied })) };
  });

  api.get("/accounts/:accountId/messaging/bulk/:id/recipients", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "view" });
    const status = req.query?.status ? String(req.query.status) : null;
    const { rows } = await pool.query(
      `SELECT * FROM campaign_recipients WHERE sub_account_id = $1 AND campaign_id = $2 AND parent_collection = 'BulkAction'
          ${status === "failed" ? "AND (status = 'failed' OR delivery_status = 'undelivered')" : status ? "AND status = $3" : ""} ORDER BY created_at, id LIMIT 500`,
      status && status !== "failed" ? [ctx.accountId, req.params.id, status] : [ctx.accountId, req.params.id],
    );
    return { recipients: rows.map((r) => ({ id: r.id, campaign_id: r.campaign_id, contact_id: r.contact_id, contact_name: r.contact_name, phone: r.phone, channel: r.channel, status: r.status, delivery_status: r.delivery_status, delivered: r.delivered, replied: r.replied, replied_at: iso(r.replied_at), sent_at: iso(r.sent_at), error: r.error, provider_message_id: r.provider_message_id, batch: r.batch })) };
  });
}
