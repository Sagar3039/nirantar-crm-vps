/**
 * Bulk SMS / WhatsApp on the VPS (functions/src/bulkMessaging.js parity for channels sms / whatsapp; bulk email is
 * src/email). A job is a `jobs` row (type send_sms | send_whatsapp) worked by src/jobs/runner.js; one job_items row
 * per eligible recipient (in send order); one campaign_recipients row per selected contact (pending / skipped).
 *
 *   POST /accounts/:a/messaging/bulk              startBulkMessage { accountId, channel, action_name, contactIds | filters,
 *                                                  consent, schedule, message, from_number?, attachments?, wa_template? }
 *   POST /accounts/:a/messaging/bulk/preview      { channel, contactIds | filters } -> who would get it, and what is
 *                                                  missing in the sub-account's setup (nothing is written)
 *   POST /accounts/:a/messaging/bulk/test         { channel, to, message, from_number?, attachments?, contactId? }
 *                                                  one test text (merge tags filled in for contactId) to `to`
 *   POST /accounts/:a/messaging/bulk/:id/control  { op: pause | resume | run_now | cancel | retry_failed }
 *   GET  /accounts/:a/messaging/bulk/:id/batches  BulkActionBatch rows (drip)
 *   GET  /accounts/:a/messaging/bulk/:id/recipients?status&after   500 CampaignRecipient rows a page, + counts
 *   GET  /accounts/:a/messaging/bulk/:id/error-codes[...]           undelivered / failed by error code (bulkErrorCodes.js)
 *
 * "Select all N" of a filtered Contacts list sends `filters` (the list's query) instead of ids: the recipients are
 * worked out inside PostgreSQL (bulkAudience.js), at most MAX_BULK_RECIPIENTS, never loaded into memory.
 *
 * Sending (BULK_JOB_HANDLERS): a recipient is claimed pending -> sending and COMMITTED before the provider is called
 * (at most once: a row found in "sending" later was interrupted and is never sent again), 45 texts a minute per
 * sub-account (rate_limits bucket bulk_sms) and 60 a minute per sending number (bulk_sms_number: one Twilio long code
 * takes ~1 message a second; a number shared by several sub-accounts is shared here too), the schedule's days / hours
 * window and the India DLT promotional window (10:00-21:00 IST) respected, drip batches at their slot times.
 * Provider answers: 429 / 5xx (Twilio 20429, 20500, 20503, MSG91 unavailable) are transient -> the row goes back in line
 * with backoff, up to MAX_SEND_ATTEMPTS; anything else is permanent (21610 STOP -> skipped opted_out_sms, 21211 /
 * 21614 / 21408 ... -> failed with the reason) and never retried. A timeout is uncertain (Twilio may have sent it):
 * failed, not retried. An empty wallet pauses the job (paused_reason wallet). Counters: stats.sent / failed / skipped /
 * processed / succeeded here; delivered / undelivered / replied from the status webhooks (bulkStats.js).
 * AUTOMATED_SENDS=off (staging) refuses to start a bulk send.
 * List hygiene and opt-outs (smsHygiene.js): a number known to be a landline / not a working mobile is skipped
 * ("landline" / "invalid_number"); SMS bulk texts carry "Reply STOP to opt out." per content.opt_out_footer (first
 * text to the number by default, always, or off); the preview gives the sub-account's 30-day STOP rate.
 */
import { withTx } from "../db/tx.js";
import { newId } from "../lib/ids.js";
import { hit } from "../lib/rateLimit.js";
import { getContact } from "../repo/contacts.js";
import { stableUrl } from "../files/store.js";
import { assertJobQuota, jobDoc } from "../repo/jobs.js";
import { getSubAccountDoc } from "../repo/tenancy.js";
import { checkStaffBox } from "../auth/permissions.js";
import { automatedSendsOff } from "../workflows/services.js";
import { schedule } from "../email/sending.js";
import { BillingError } from "../billing/core.js";
import * as repo from "./repo.js";
import * as M from "./model.js";
import { sendRefusal } from "./access.js";
import { deliverSms, renderMessage, SendError } from "./send.js";
import { OPT_OUT_FOOTER, SKIP_LINE_TYPES, STOP_RATE_WARN, footerMode, lineTypeFor, lineTypeFromError, recordLineType, stopRate30d, withOptOutFooter } from "./smsHygiene.js";
import { campaignGate } from "../aiCampaigns/gate.js";
import { MAX_BULK_RECIPIENTS, SelectionError, audienceCounts, describeSkips, insertSmsAudience, readSelection, replanPending, skippedSample } from "./bulkAudience.js";

export const MAX_RECIPIENTS = MAX_BULK_RECIPIENTS;
export const MAX_ACTION_NAME = 256;
export const SMS_PER_MINUTE = 45;
export const NUMBER_PER_MINUTE = 60;
export const MAX_SEND_ATTEMPTS = 3;
const CHUNK = 10;
const INTERRUPTED = "Interrupted (server restart) - not retried to avoid a duplicate message.";
const CONSENT_STATEMENT = "I confirm everyone in this list has agreed to receive these messages from us.";
export const NO_SMS_NUMBER = "No SMS number assigned to this sub-account — add one in Settings → Phone System.";
export const NO_TWILIO = "SMS is not set up for this sub-account: no Twilio account is connected to it or to its agency. Connect Twilio and add a number in Settings → Phone System.";
export const NO_WHATSAPP = "No WhatsApp sender for this sub-account — connect WhatsApp in Settings → WhatsApp, or set a WhatsApp-enabled Twilio number in Settings → Phone System.";
export const SKIP_LABELS = Object.freeze({
  no_phone: "No phone number", invalid_phone: "Invalid phone number", dnd_sms: "Do Not Disturb (SMS)", dnd_whatsapp: "Do Not Disturb (WhatsApp)", opted_out_sms: "Replied STOP (SMS opt-out)",
  duplicate_address: "Same phone number as another contact in the list", contact_not_found: "Contact no longer exists",
  landline: "Landline (can't receive texts)", invalid_number: "Not a working mobile number (carrier lookup)",
  opted_out_whatsapp: "Replied STOP on WhatsApp (WhatsApp opt-out)",
  // AI campaigns (src/aiCampaigns)
  in_other_campaign: "Already in another AI campaign", already_talking: "Already in a conversation", replied: "Replied before this message", campaign_ended: "The AI campaign ended for this contact", ai_failed: "The AI could not write this message",
});

const contactName = (c) => (c ? `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.name || c.phone || "" : "");
const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);

/** bulkMessaging.classify for one channel. -> { ok, phone, tail } | { ok: false, reason } */
/** A send refused because the number replied STOP -> the recipient row's skip reason: a WhatsApp STOP (details.channel
 *  'whatsapp', optOut.js assertWhatsappNotOptedOut) is opted_out_whatsapp with no Twilio code; SMS is opted_out_sms / 21610. */
export function optedOutSkip(err) {
  return err?.details?.channel === "whatsapp"
    ? { error: "opted_out_whatsapp", delivery_error_code: null }
    : { error: "opted_out_sms", delivery_error_code: "21610" };
}

export function classifyPhone(contact, channel, seen = null) {
  if (!contact) return { ok: false, reason: "contact_not_found" };
  const phone = String(contact.phone || "").trim();
  if (!phone) return { ok: false, reason: "no_phone" };
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return { ok: false, reason: "invalid_phone" };
  // a bare `dnd: true` (older contacts) means every channel, as on the Contacts list
  if (contact.dnd === true || M.isChannelDnd(contact, channel)) return { ok: false, reason: channel === "whatsapp" ? "dnd_whatsapp" : "dnd_sms" };
  const tail = digits.slice(-10);
  if (seen?.has(tail)) return { ok: false, reason: "duplicate_address" };
  seen?.add(tail);
  return { ok: true, phone, tail };
}

/**
 * Twilio / MSG91 answer -> "transient" (429, 5xx: nothing was sent, try again later), "uncertain" (timeout: it may
 * have been sent, never repeated) or "permanent" (bad number, opted out, region off, trial restriction ...).
 */
export function sendErrorKind(err) {
  const d = err?.details || {};
  const code = String(d.code ?? err?.code ?? "");
  const status = Number(d.status ?? err?.statusCode ?? 0) || 0;
  if (d.opted_out || code === "21610") return "permanent";
  if (code === "ETIMEDOUT" || /timed out/i.test(String(err?.message || ""))) return "uncertain";
  if (["20429", "20500", "20503", "unavailable", "resource-exhausted"].includes(code)) return "transient";
  if (status === 429 || status >= 500) return "transient";
  return "permanent";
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

  /** The number this job sends from, as a rate-limit key (null: MSG91 / Meta, which pace themselves). */
  async function senderKey(job, cache) {
    if (cache.has("sender")) return cache.get("sender");
    const content = job.params?.content || {};
    let key = null;
    if (!content.dlt && !content.wa_template) {
      if (content.from_number) key = M.formatE164(content.from_number, "1");
      else {
        const cred = await repo.getCredFor(cx.pool, cx.box, job.sub_account_id).catch(() => null);
        const n = job.params?.channel === "whatsapp" ? cred?.whatsapp_number : M.defaultSender(cred || {});
        key = n ? `${cred?.account_sid || ""}:${String(n).replace(/\D/g, "")}` : null;
      }
    }
    cache.set("sender", key);
    return key;
  }

  async function sendOne(job, row, contact, creator, mergeCache, text = null) {
    const content = { ...(job.params?.content || {}), ...(text ? { message: text } : {}) };
    const channel = job.params?.channel;
    if (channel === "whatsapp" && content.wa_template) {
      const waSend = await metaApi(cx.pool, config);
      const action = { id: job.id, sub_account_id: job.sub_account_id, content, created_by_uid: job.created_by_uid };
      const res = await waSend.sendBulkTemplate({ action, contact, recipientId: row.id, creator });
      return { sid: res.messageId, provider: "meta" };
    }
    if (!mergeCache.has("sub")) mergeCache.set("sub", getSubAccountDoc(cx.pool, job.sub_account_id).catch(() => null));
    const sub = await mergeCache.get("sub");
    const rendered = await renderMessage(cx, job.sub_account_id, content.message || "", { contact, subAccount: sub ? { id: job.sub_account_id, ...sub } : null, sender: { name: creator?.name || "", email: creator?.email || "" }, cache: mergeCache });
    // "Reply STOP to opt out." (smsHygiene.js): jobs started before the option existed have no opt_out_footer: none added
    const message = channel === "whatsapp" || content.dlt ? rendered : await withOptOutFooter(cx.pool, job.sub_account_id, content.opt_out_footer || "off", contact.phone, rendered);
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

  /**
   * A transient failure: the row waits (backoff) and goes to the end of the job's line once more. The job item goes in
   * through the chunk's own transaction (job_items references the job row it holds FOR UPDATE); if that transaction
   * rolls back, the chunk runs again from the old cursor and meets this pending row there.
   */
  async function requeue(tx, job, row, attempts, message) {
    const wait = Math.min(30 * 60000, 30000 * 2 ** Math.max(0, attempts - 1));
    await markRow(row.id, { status: "pending", send_after: new Date(now() + wait).toISOString(), error: `Retrying (attempt ${attempts} of ${MAX_SEND_ATTEMPTS} failed): ${message}`.slice(0, 300) });
    await tx.query(
      "INSERT INTO job_items (job_id, seq, data) SELECT $1, greatest(coalesce(max(seq), -1), $3) + 1, jsonb_build_object('rid', $2::text) FROM job_items WHERE job_id = $1",
      [job.id, row.id, Number(job.cursor) || 0],
    );
  }

  /** One chunk, then the drip batch reached so far (the tab's "Batch 2 of 5 done"), through the chunk's transaction. */
  async function run(tx, job, items) {
    const out = await runChunk(tx, job, items);
    if (job.params?.mode === "drip" && (out.counts.sent || out.counts.failed)) {
      await tx.query(
        `UPDATE jobs SET params = jsonb_set(params, '{batch_progress,current}', to_jsonb(greatest(coalesce((params #>> '{batch_progress,current}')::int, 0),
                (SELECT coalesce(max(batch), 0) FROM campaign_recipients WHERE campaign_id = $1 AND status IN ('sent', 'failed')))))
          WHERE id = $1 AND params ? 'batch_progress'`,
        [job.id],
      );
    }
    return out;
  }

  async function runChunk(tx, job, items) {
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
        await batchBump(job, row, "failed");
        counts.failed += 1; counts.processed += 1;
        consumed += 1;
        continue;
      }
      const due = new Date(row.send_after).getTime();
      if (due > t + 1000) return { counts, problems, consumed, deferMs: due - t };
      // an AI campaign's text: only while the campaign runs and this contact still waits for it (src/aiCampaigns/gate.js)
      const gate = job.params?.ai_campaign ? await campaignGate(cx.pool, job, row) : null;
      if (gate?.deferMs) return { counts, problems, consumed, deferMs: gate.deferMs };
      if (gate?.skip) {
        await markRow(row.id, { status: "skipped", error: gate.skip });
        await batchBump(job, row, "skipped");
        counts.skipped += 1; counts.processed += 1;
        consumed += 1;
        continue;
      }
      const limit = await hit(cx.pool, "bulk_sms", job.sub_account_id, SMS_PER_MINUTE, { now: t });
      if (!limit.ok) return { counts, problems, consumed, deferMs: (limit.retryAfter || 60) * 1000 };
      const from = await senderKey(job, mergeCache);
      if (from) {
        const perNumber = await hit(cx.pool, "bulk_sms_number", from, NUMBER_PER_MINUTE, { now: t });
        if (!perNumber.ok) return { counts, problems, consumed, deferMs: (perNumber.retryAfter || 60) * 1000 };
      }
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
      // landlines and dead numbers (known from earlier Twilio answers, or a lookup the sub-account allowed) are skipped
      if (channel === "sms" && !job.params?.content?.dlt) {
        const lineType = await lineTypeFor(cx, job.sub_account_id, check.phone, { cache: mergeCache }).catch(() => null);
        if (SKIP_LINE_TYPES.includes(lineType)) {
          await markRow(row.id, { status: "skipped", error: lineType === "landline" ? "landline" : "invalid_number" });
          await batchBump(job, row, "skipped");
          counts.skipped += 1; counts.processed += 1;
          consumed += 1;
          continue;
        }
      }
      const claimed = await cx.pool.query("UPDATE campaign_recipients SET status = 'sending', claimed_at = now(), attempts = attempts + 1, updated_at = now() WHERE id = $1 AND status = 'pending' RETURNING attempts", [row.id]);
      if (!claimed.rowCount) { consumed += 1; continue; }
      const attempts = claimed.rows[0].attempts;
      try {
        const r = await sendOne(job, row, contact, creator, mergeCache, gate?.text || null);
        await markRow(row.id, { status: "sent", sent_at: new Date(t).toISOString(), provider: r.provider, provider_message_id: r.sid, error: null });
        await batchBump(job, row, "sent");
        counts.sent += 1; counts.succeeded += 1; counts.processed += 1;
      } catch (err) {
        const billing = err instanceof BillingError || (err instanceof SendError && ["resource-exhausted", "failed-precondition"].includes(err.code) && /wallet|balance|paused|inactive/i.test(err.message));
        if (billing) {
          // the wallet ran out / the account is paused: this row waits, the job pauses (Resume carries on)
          await markRow(row.id, { status: "pending", attempts: Math.max(attempts - 1, 0) });
          await tx.query("UPDATE jobs SET status = 'paused', params = params || jsonb_build_object('paused_from', 'in_progress', 'paused_reason', $2::text), last_error = $3, updated_at = now() WHERE id = $1",
            [job.id, /wallet|balance/i.test(err.message) ? "wallet" : "account", String(err.message).slice(0, 300)]);
          return { counts, problems, consumed };
        }
        if (err?.details?.opted_out) {
          // replied STOP (or Twilio answered 21610): skipped like a DND contact, never retried
          await markRow(row.id, { status: "skipped", ...optedOutSkip(err) });
          await batchBump(job, row, "skipped");
          counts.skipped += 1; counts.processed += 1;
          consumed += 1;
          continue;
        }
        const message = String(err?.message || err).slice(0, 300);
        const kind = sendErrorKind(err);
        if (kind === "transient" && attempts < MAX_SEND_ATTEMPTS) {
          await requeue(tx, job, row, attempts, message);
          consumed += 1;
          continue;
        }
        const code = err?.details?.code ?? null;
        const learned = channel === "sms" ? lineTypeFromError(code) : null; // 21614 / 21635 landline: the next bulk send skips it
        if (learned) await recordLineType(cx.pool, job.sub_account_id, check.phone, learned, "twilio_error").catch(() => {});
        await markRow(row.id, { status: "failed", error: kind === "uncertain" ? `${message} (not retried: it may have been sent)` : message, delivery_error_code: code === null ? null : String(code).slice(0, 40), interrupted: kind === "uncertain" });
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

/**
 * "Edit Schedule" of a paused bulk SMS / WhatsApp / email job: the new mode / start / drip settings (in the sub-account's
 * time zone) re-plan the recipients still waiting. The job stays paused until Resume. -> the job row.
 */
export async function rescheduleJob(db, { ctx, job, raw, HttpError }) {
  let sched;
  try {
    const input = raw && typeof raw === "object" ? raw : {};
    sched = schedule.normalizeSchedule(input, { tz: schedule.resolveTimeZone(ctx.subAccount?.timezone, ctx.subAccount?.time_zone, input.tz, input.timezone, job.params?.schedule_raw?.tz), editing: true });
  } catch (err) {
    if (err instanceof schedule.ScheduleError) throw new HttpError(400, "invalid-argument", err.message);
    throw err;
  }
  if (job.params?.schedule_raw?.dlt_window) sched = { ...sched, dlt_window: job.params.schedule_raw.dlt_window };
  const channel = job.type === "send_email" ? "email" : job.type === "send_whatsapp" ? "whatsapp" : "sms";
  const { rows } = await db.query("SELECT count(*)::int AS n FROM campaign_recipients WHERE campaign_id = $1 AND status = 'pending'", [job.id]);
  const plan = schedule.planBatches(sched, rows[0].n, { max: MAX_BULK_RECIPIENTS });
  await replanPending(db, { jobId: job.id, accountId: job.sub_account_id, plan, sched, channel });
  const firstAt = plan.runs[0] || Date.now();
  const done = Number(job.params?.batch_progress?.current) || 0;
  return (await db.query(
    `UPDATE jobs SET params = params || jsonb_build_object('mode', $2::text, 'schedule', $3::jsonb, 'schedule_raw', $4::jsonb, 'batch_progress', $5::jsonb, 'paused_from', CASE WHEN $6 THEN 'scheduled' ELSE coalesce(params ->> 'paused_from', 'queued') END),
            run_after = $7, updated_at = now()
      WHERE id = $1 RETURNING *`,
    [job.id, sched.mode, JSON.stringify(schedule.describeSchedule(sched)), JSON.stringify(sched), JSON.stringify({ current: done, total: done + plan.batches, size: sched.batch_size || null }),
      firstAt > Date.now() + 5000, new Date(firstAt).toISOString()],
  )).rows[0];
}

/* ---- starting and controlling a job (the routes below, and AI campaigns: src/aiCampaigns) ------------------------- */

/** A bulk job with its recipients and job items, in the caller's transaction. -> { row, counted, plan } */
export async function createBulkJob(db, { ctx, channel, name, content, sched, selection, selectionDoc, HttpError, id = `job_${newId()}`, extraParams = {} }) {
  const need = (cond, status, code, message) => { if (!cond) throw new HttpError(status, code, message); };
  const counted = await audienceCounts(db, ctx.accountId, selection, channel, { onlyAssignedUid: ctx.onlyAssignedUid });
  need(counted.total, 400, "invalid-argument", "No contacts match this list.");
  need(counted.total <= MAX_RECIPIENTS, 400, "invalid-argument", `A bulk action can include at most ${MAX_RECIPIENTS.toLocaleString("en-US")} contacts (this list has ${counted.total.toLocaleString("en-US")}). Filter the list.`);
  need(counted.eligible, 412, "failed-precondition", `None of the selected contacts can receive this message (${describeSkips(counted.skippedBy, SKIP_LABELS)}).`);
  const plan = schedule.planBatches(sched, counted.eligible, { max: MAX_RECIPIENTS });
  const firstAt = plan.runs[0] || Date.now();
  const waiting = sched.mode !== "now" && firstAt > Date.now() + 5000;
  const skipped = counted.total - counted.eligible;
  const actor = { uid: ctx.uid, name: ctx.profile?.display_name || ctx.profile?.full_name || ctx.profile?.name || null, email: ctx.token?.email || ctx.profile?.email || null };
  const params = {
    channel, mode: sched.mode, schedule: schedule.describeSchedule(sched), schedule_raw: sched, content, action_name: name,
    consent: { confirmed: true, statement: CONSENT_STATEMENT, by: actor, at: new Date().toISOString() }, skip_reasons: counted.skippedBy,
    batch_progress: { current: 0, total: plan.batches, size: sched.batch_size || null },
    selection: selectionDoc, ...extraParams,
  };
  const stats = { total: counted.total, eligible: counted.eligible, processed: skipped, succeeded: 0, sent: 0, delivered: 0, failed: 0, skipped, undelivered: 0, opened: 0, clicked: 0, replied: 0, unsubscribed: 0 };
  await assertJobQuota(db, { accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id || null, type: channel === "whatsapp" ? "send_whatsapp" : "send_sms" });
  const { rows } = await db.query(
    `INSERT INTO jobs (id, sub_account_id, agency_id, type, title, status, params, total, stats, errors, error_count, created_by, created_by_uid, run_after, started_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, '[]', $10, $11, $12, $13, CASE WHEN $6 = 'in_progress' THEN now() END) RETURNING *`,
    [id, ctx.accountId, ctx.subAccount?.agency_id || null, channel === "whatsapp" ? "send_whatsapp" : "send_sms", name.slice(0, 200), waiting ? "scheduled" : "queued", params,
      counted.total, stats, skipped, actor, ctx.uid, new Date(firstAt).toISOString()],
  );
  // recipients (pending with their batch / time, or skipped) and the job items in send order, all in SQL
  await insertSmsAudience(db, { jobId: id, accountId: ctx.accountId, selection, channel, plan, sched, onlyAssignedUid: ctx.onlyAssignedUid });
  if (skipped) await db.query("UPDATE jobs SET errors = $2 WHERE id = $1", [id, JSON.stringify(await skippedSample(db, id, SKIP_LABELS))]);
  await db.query("SELECT pg_notify('crm_jobs', $1)", [id]);
  return { row: rows[0], counted, plan };
}

/** Cancels job row `j` (locked by the caller): its waiting recipients are never sent. -> the job row */
export async function cancelBulkJob(db, j) {
  await db.query("UPDATE campaign_recipients SET status = 'cancelled', updated_at = now() WHERE campaign_id = $1 AND status = 'pending'", [j.id]);
  // a worker is sending a chunk right now (it holds the lease): it stops after it; a drip waiting for its next
  // batch holds no lease and is cancelled at once (not hours later at its next slot)
  const working = j.status === "in_progress" && j.lease_owner && new Date(j.lease_until).getTime() > Date.now();
  if (working) return (await db.query("UPDATE jobs SET cancel_requested_at = now(), updated_at = now() WHERE id = $1 RETURNING *", [j.id])).rows[0];
  await db.query("DELETE FROM job_items WHERE job_id = $1", [j.id]);
  return (await db.query("UPDATE jobs SET status = 'cancelled', cancel_requested_at = now(), completed_at = now(), updated_at = now() WHERE id = $1 RETURNING *", [j.id])).rows[0];
}

/* ---- routes ---------------------------------------------------------------------------------------------------- */

/** What the bulk routes (and the AI campaign routes) check before anything is sent: access, audience, content, schedule. */
export function bulkTools({ pool, HttpError, guard, cx, config = {} }) {
  const need = (cond, status, code, message) => { if (!cond) throw new HttpError(status, code, message); };
  const bulkNeed = { module: "contacts", action: "edit", boxes: [["contacts", "bulk_actions", "run bulk actions"]] };
  const channelOf = (d) => (d.channel === "whatsapp" ? "whatsapp" : d.channel === "sms" ? "sms" : null);

  async function selectionOf(d, ctx) {
    try {
      return await readSelection(d, { db: pool, accountId: ctx.accountId });
    } catch (err) {
      if (err instanceof SelectionError) throw new HttpError(400, "invalid-argument", err.message);
      throw err;
    }
  }

  /** Can this person send this channel here? (403 otherwise) */
  async function senderGuard(req, channel) {
    const ctx = await guard(req, req.params.accountId, bulkNeed);
    const refusal = sendRefusal(ctx.profile, ctx.uid, ctx.accountId, channel, ctx.subAccount);
    need(!refusal, 403, "permission-denied", refusal);
    if (channel === "whatsapp") {
      const r = checkStaffBox(ctx, "conversations", "send_sms", "send messages");
      need(r.ok, 403, "permission-denied", r.message);
    }
    return ctx;
  }

  /**
   * MMS files picked from Media Storage arrive as { media_id } (the dialog's media picker): their path and this
   * server's link to them are filled in here, so they pass the same checks as an uploaded conversation file.
   */
  async function withMediaPaths(accountId, raw) {
    if (!Array.isArray(raw) || !raw.some((a) => a?.media_id && !a?.path)) return raw;
    const ids = raw.filter((a) => a?.media_id && !a?.path).map((a) => String(a.media_id)).slice(0, 10);
    const { rows } = await pool.query("SELECT id, name, storage_path, content_type, size FROM media_files WHERE sub_account_id = $1 AND id = ANY ($2::text[])", [accountId, ids]);
    const byId = new Map(rows.map((r) => [r.id, r]));
    return raw.map((a) => {
      if (!a?.media_id || a.path) return a;
      const f = byId.get(String(a.media_id));
      if (!f) throw new HttpError(400, "invalid-argument", "An attached file is not in this sub-account's Media Storage (it may have been deleted).");
      return { path: f.storage_path, url: stableUrl(cx.files || {}, f.storage_path, { absolute: true }), name: f.name, content_type: f.content_type, size: Number(f.size) || 0 };
    });
  }

  /**
   * What the message is and who sends it: a Meta WhatsApp template, or a text (+ MMS files) through Twilio / MSG91.
   * Throws a 4xx naming exactly what the sub-account is missing (a brand-new sub-account: no number assigned ...).
   */
  async function contentFor(ctx, channel, d, { forTest = false } = {}) {
    let content = null;
    if (channel === "whatsapp") {
      const waSend = await metaApi(pool, config);
      try {
        content = await waSend.bulkTemplateContent(ctx.accountId, d);
      } catch (err) {
        throw new HttpError(err?.code === "not-found" ? 404 : err?.code === "invalid-argument" ? 400 : 412, err?.code || "failed-precondition", err?.message || "The WhatsApp template can't be used.");
      }
    }
    if (content) return content;
    const message = String(d.message || "");
    const attachments = M.cleanAttachments(await withMediaPaths(ctx.accountId, d.attachments), ctx.accountId, { fileOrigins: cx.fileOrigins }).slice(0, 5);
    need(message.trim() || attachments.length || forTest === "setup", 400, "invalid-argument", "Write the message.");
    need(message.length <= 1600, 400, "invalid-argument", "Message is too long (max 1600 characters).");
    need((Array.isArray(d.attachments) ? d.attachments.length : 0) <= 5, 400, "invalid-argument", "Attach at most 5 files.");
    content = { message, ...(attachments.length ? { attachments } : {}) };
    const msg91 = channel === "sms" && cx.smsProvider && message.trim() ? await cx.smsProvider.checkSms(ctx.accountId, message, { draft: true }) : null;
    if (msg91) {
      need(msg91.ok, 412, "failed-precondition", `Not started: ${msg91.reason}`);
      need(!attachments.length, 400, "invalid-argument", "This sub-account sends SMS through MSG91, which carries text only. Remove the files.");
      if (d.sender_header) need(!msg91.template.header || String(d.sender_header) === msg91.template.header, 400, "invalid-argument", `The matched DLT template is sent with header ${msg91.template.header}.`);
      content.sender_header = msg91.template.header || null;
      content.dlt = { template_id: msg91.template.template_id, category: msg91.category };
      return content;
    }
    const cred = await repo.getCredFor(pool, cx.box, ctx.accountId, ctx.subAccount?.agency_id ?? undefined);
    if (channel === "whatsapp") need(cred?.account_sid && cred.whatsapp_number, 412, "failed-precondition", NO_WHATSAPP);
    else {
      need(cred?.account_sid, 412, "failed-precondition", NO_TWILIO);
      need(M.defaultSender(cred) || (cred.assigned_numbers || []).length, 412, "failed-precondition", NO_SMS_NUMBER);
    }
    if (d.from_number && channel === "sms") {
      need(M.isOwnNumber(cred, d.from_number), 403, "permission-denied", "That number is not assigned to this sub-account.");
      content.from_number = String(d.from_number);
    }
    if (channel === "sms") content.opt_out_footer = footerMode(d.opt_out_footer);
    return content;
  }

  function scheduleOf(ctx, d) {
    try {
      const input = d.schedule || d.delivery || { mode: "now" };
      return schedule.normalizeSchedule(input, { tz: schedule.resolveTimeZone(ctx.subAccount?.timezone, ctx.subAccount?.time_zone, input.tz, input.timezone) });
    } catch (err) {
      if (err instanceof schedule.ScheduleError) throw new HttpError(400, "invalid-argument", err.message);
      throw err;
    }
  }

  return { need, channelOf, selectionOf, senderGuard, contentFor, scheduleOf };
}

export function bulkRoutes(api, { pool, HttpError, guard, cx, config = {}, env = process.env }) {
  const { need, channelOf, selectionOf, senderGuard, contentFor, scheduleOf } = bulkTools({ pool, HttpError, guard, cx, config });

  api.post("/accounts/:accountId/messaging/bulk", { bodyLimit: 16 * 1024 * 1024 }, async (req, reply) => {
    const d = req.body || {};
    const channel = channelOf(d);
    need(channel, 400, "invalid-argument", "channel must be sms or whatsapp (bulk email is POST /email/bulk).");
    const ctx = await senderGuard(req, channel);
    need(!automatedSendsOff(env), 412, "failed-precondition", "Bulk messages are turned off in this environment (AUTOMATED_SENDS=off, staging) - nothing was sent.");
    const name = String(d.action_name ?? "").replace(/\s+/g, " ").trim();
    need(name, 400, "invalid-argument", "Give the action a name (it is shown in Bulk Actions and the tracking report).");
    need(name.length <= MAX_ACTION_NAME, 400, "invalid-argument", `The action name is too long (max ${MAX_ACTION_NAME} characters).`);
    need(d.consent === true, 412, "failed-precondition", "Confirm that everyone in this list has consented to hear from you before sending.");
    const selection = await selectionOf(d, ctx);
    const content = await contentFor(ctx, channel, d);
    let sched = scheduleOf(ctx, d);
    if (content.dlt && content.dlt.category === "promotional") sched = { ...sched, dlt_window: { ...schedule.DLT_WINDOW } };

    const selectionDoc = selection.kind === "filters" ? { kind: "filters", ...(d.spec ? { spec: d.spec } : { filters: d.filters }) } : { kind: "ids", count: selection.ids.length };
    const job = await withTx(pool, ctx.actor, (db) => createBulkJob(db, { ctx, channel, name, content, sched, selection, selectionDoc, HttpError }));
    return reply.code(201).send({
      success: true, actionId: job.row.id, total: job.counted.total, eligible: job.counted.eligible, skipped: job.counted.total - job.counted.eligible, skippedBy: job.counted.skippedBy,
      status: job.row.status, next_run_at: iso(job.row.run_after), batches: job.plan.batches, timezone: sched.tz, job: jobDoc(job.row),
    });
  });

  /** Who would get it (skip reasons) and what the sub-account is missing, without writing anything. */
  api.post("/accounts/:accountId/messaging/bulk/preview", { bodyLimit: 16 * 1024 * 1024 }, async (req) => {
    const d = req.body || {};
    const channel = channelOf(d);
    need(channel, 400, "invalid-argument", "channel must be sms or whatsapp.");
    const ctx = await senderGuard(req, channel);
    const selection = await selectionOf(d, ctx);
    let problem = null;
    try {
      await contentFor(ctx, channel, { ...d, message: d.message || "", attachments: undefined }, { forTest: "setup" });
    } catch (err) {
      if (err instanceof HttpError && err.statusCode === 412) problem = err.message;
      else if (!(err instanceof HttpError)) throw err;
    }
    const counted = await audienceCounts(pool, ctx.accountId, selection, channel, { onlyAssignedUid: ctx.onlyAssignedUid });
    // the sub-account's 30-day STOP rate: the composer warns above STOP_RATE_WARN (carriers filter senders with many opt-outs)
    const stopRate = channel === "sms" ? await stopRate30d(pool, ctx.accountId) : null;
    return {
      ...counted, skipped: counted.total - counted.eligible, max: MAX_RECIPIENTS, too_many: counted.total > MAX_RECIPIENTS, problem, labels: SKIP_LABELS,
      ...(stopRate ? { stop_rate: { ...stopRate, warn_at: STOP_RATE_WARN, high: stopRate.rate !== null && stopRate.rate > STOP_RATE_WARN }, opt_out_footer_text: OPT_OUT_FOOTER } : {}),
    };
  });

  /** One test text to the person's own phone (GoHighLevel "Test SMS"): merge tags filled in, nothing recorded. */
  api.post("/accounts/:accountId/messaging/bulk/test", { bodyLimit: 1024 * 1024 }, async (req) => {
    const d = req.body || {};
    const channel = channelOf(d) || "sms";
    need(channel === "sms", 400, "invalid-argument", "Test messages are available for SMS. Send a WhatsApp template test from the inbox.");
    const ctx = await senderGuard(req, channel);
    const to = String(d.to || "").trim();
    need(M.isLikelyPhone(to), 400, "invalid-argument", "Enter the phone number to send the test to, with its country code.");
    const content = await contentFor(ctx, channel, d);
    let contact = null;
    if (d.contactId) {
      const c = await getContact(pool, ctx.accountId, String(d.contactId));
      if (c && (!ctx.onlyAssignedUid || c.assigned_to === ctx.onlyAssignedUid)) contact = { ...(c.extra || {}), ...c, company: c.company_name, name: contactName(c) };
    }
    const sub = await getSubAccountDoc(pool, ctx.accountId).catch(() => null);
    const senderName = ctx.profile?.display_name || ctx.profile?.full_name || ctx.profile?.name || "";
    const rendered = await renderMessage(cx, ctx.accountId, content.message || "", { contact, subAccount: sub ? { id: ctx.accountId, ...sub } : null, sender: { name: senderName, email: ctx.token?.email || "" } });
    // the test shows the footer as a first-time recipient would get it
    const message = content.dlt || content.opt_out_footer === "off" ? rendered : await withOptOutFooter(pool, ctx.accountId, "always", to, rendered);
    const sent = await deliverSms(cx, ctx.accountId, { to, from: content.from_number || null, message, mediaUrls: (content.attachments || []).map((a) => a.url), originKey: `bulktest:${newId()}` });
    return { success: true, sid: sent.sid, to: sent.formattedTo, from: sent.formattedFrom || null, message };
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
        return cancelBulkJob(db, j);
      }
      if (op === "retry_failed") {
        // GoHighLevel "Retry failed": the recipients that failed go in line again. A send that was interrupted or timed
        // out may have reached the phone, so those are never repeated.
        need(["completed", "completed_with_errors", "failed", "paused"].includes(j.status), 409, "failed-precondition", `A ${j.status} action cannot be retried. Wait until it finishes.`);
        const { rows: again } = await db.query(
          `UPDATE campaign_recipients SET status = 'pending', error = NULL, attempts = 0, send_after = now(), delivery_error_code = NULL, updated_at = now()
            WHERE campaign_id = $1 AND status = 'failed' AND NOT interrupted RETURNING id, batch`,
          [j.id],
        );
        need(again.length, 409, "failed-precondition", "Nothing to retry: no message failed (messages whose send was interrupted are not sent twice).");
        const base = (await db.query("SELECT greatest(coalesce(max(seq), -1), $2::int) AS s FROM job_items WHERE job_id = $1", [j.id, Number(j.cursor) || 0])).rows[0].s;
        await db.query(
          "INSERT INTO job_items (job_id, seq, data) SELECT $1, ($2::int + o)::int, jsonb_build_object('rid', i) FROM unnest($3::text[]) WITH ORDINALITY AS u(i, o)",
          [j.id, base, again.map((r) => r.id)],
        );
        const byBatch = {};
        for (const r of again) if (Number(r.batch) > 0) byBatch[r.batch] = (byBatch[r.batch] || 0) + 1;
        for (const [b, n] of Object.entries(byBatch)) await db.query("UPDATE bulk_action_batches SET failed = greatest(0, failed - $2), finished_at = NULL, updated_at = now() WHERE id = $1", [`${j.id}_b${b}`, n]);
        const s = j.stats || {};
        const stats = { ...s, failed: Math.max(0, (Number(s.failed) || 0) - again.length), processed: Math.max(0, (Number(s.processed) || 0) - again.length) };
        const errors = (Array.isArray(j.errors) ? j.errors : []).filter((e) => e?.outcome !== "failed");
        await db.query("SELECT pg_notify('crm_jobs', $1)", [j.id]);
        return (await db.query(
          `UPDATE jobs SET status = 'queued', stats = $2, errors = $3, error_count = $4, completed_at = NULL, cancel_requested_at = NULL, run_after = now(), lease_owner = NULL, lease_until = NULL,
                  last_error = NULL, params = (params - 'paused_reason') || jsonb_build_object('retries', coalesce((params ->> 'retries')::int, 0) + 1, 'last_retry', jsonb_build_object('at', now(), 'count', $5::int, 'by', $6::text)),
                  updated_at = now()
            WHERE id = $1 RETURNING *`,
          [j.id, stats, JSON.stringify(errors), errors.length, again.length, ctx.uid],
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

  api.get("/accounts/:accountId/messaging/bulk/:id/batches", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "view" });
    const { rows } = await pool.query("SELECT * FROM bulk_action_batches WHERE sub_account_id = $1 AND job_id = $2 ORDER BY n", [ctx.accountId, req.params.id]);
    return { batches: rows.map((r) => ({ id: r.id, bulk_action_id: r.job_id, sub_account_id: r.sub_account_id, n: r.n, slot_at: iso(r.slot_at), started_at: iso(r.started_at), finished_at: iso(r.finished_at), size: r.size, sent: r.sent, failed: r.failed, skipped: r.skipped, delivered: r.delivered, undelivered: r.undelivered, replied: r.replied })) };
  });

  const RECIPIENT_FILTERS = {
    sent: "AND status = 'sent'",
    failed: "AND (status = 'failed' OR delivery_status = 'undelivered')",
    skipped: "AND status = 'skipped'",
    delivered: "AND delivery_status = 'delivered'",
    pending: "AND status IN ('pending', 'sending')",
    cancelled: "AND status = 'cancelled'",
    delivered: "AND delivery_status = 'delivered'",
    replied: "AND replied",
  };
  api.get("/accounts/:accountId/messaging/bulk/:id/recipients", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "view" });
    const status = req.query?.status ? String(req.query.status) : "";
    need(!status || RECIPIENT_FILTERS[status], 400, "invalid-argument", `status must be one of ${Object.keys(RECIPIENT_FILTERS).join(", ")}.`);
    const after = req.query?.after ? String(req.query.after).slice(0, 100) : null;
    const values = [ctx.accountId, req.params.id];
    const { rows } = await pool.query(
      `SELECT * FROM campaign_recipients WHERE sub_account_id = $1 AND campaign_id = $2 AND parent_collection = 'BulkAction'
          ${status ? RECIPIENT_FILTERS[status] : ""} ${after ? `AND id > $${values.push(after)}` : ""} ORDER BY id LIMIT 501`,
      values,
    );
    const { rows: counts } = await pool.query(
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE status = 'sent')::int AS sent, count(*) FILTER (WHERE status = 'failed' OR delivery_status = 'undelivered')::int AS failed,
              count(*) FILTER (WHERE status = 'skipped')::int AS skipped, count(*) FILTER (WHERE status IN ('pending', 'sending'))::int AS pending,
              count(*) FILTER (WHERE status = 'cancelled')::int AS cancelled, count(*) FILTER (WHERE delivery_status = 'delivered')::int AS delivered,
              count(*) FILTER (WHERE replied)::int AS replied
         FROM campaign_recipients WHERE sub_account_id = $1 AND campaign_id = $2 AND parent_collection = 'BulkAction'`,
      [ctx.accountId, req.params.id],
    );
    const page = rows.slice(0, 500);
    return {
      recipients: page.map((r) => ({
        id: r.id, campaign_id: r.campaign_id, contact_id: r.contact_id, contact_name: r.contact_name, phone: r.phone, channel: r.channel, status: r.status, delivery_status: r.delivery_status,
        delivery_error_code: r.delivery_error_code, delivered: r.delivered, replied: r.replied, replied_at: iso(r.replied_at), sent_at: iso(r.sent_at), send_after: iso(r.send_after),
        error: r.error, reason: SKIP_LABELS[r.error] || r.error || null, attempts: r.attempts, provider_message_id: r.provider_message_id, batch: r.batch,
      })),
      has_more: rows.length > 500,
      next: rows.length > 500 ? page[page.length - 1].id : null,
      counts: counts[0],
    };
  });
}
