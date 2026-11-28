/**
 * Bulk SMS / WhatsApp / email from the Contacts page (and Conversations), run on the server - the GoHighLevel "Bulk
 * SMS" dialog: action name, from number, template, message with merge tags / media, a mode (all at once, at a
 * scheduled time, or drip) and the consent confirmation.
 *
 * Why on the server: closing the tab must not stop a send, and scheduled / drip sends must run with nobody watching.
 *
 * Data
 *   BulkAction          one job (the shared record of every bulk operation, lib/bulkActionRecord.js; runner "messaging"):
 *                       title = action name, channel, content, schedule (lib/bulkSchedule.js), consent { by, at },
 *                       stats, batch_progress { current, total, open, stamped, size, slot_at, started_at }, next_run_at
 *   CampaignRecipient   one row per selected contact (bulk: true; batch: 0 until a drip batch takes it, then its number)
 *                       - the collection the open / click / unsubscribe / delivery / reply hooks update
 *   BulkActionBatch     "<actionId>_b<n>": one drip batch - slot, start / finish, sent / failed / skipped and the
 *                       delivered / undelivered / replied / opened / clicked counts the webhooks add later
 *
 * Status:  preparing -> scheduled | in_progress -> completed | completed_with_errors | failed   (paused / cancelled at
 *          any time; an empty wallet pauses it with paused_reason "wallet", an email account that cannot send with
 *          "account", a workspace whose email bounces too often with "deliverability" - always with one plain last_error
 *          and the rest still pending). stats.processed = sent + failed + skipped.
 * Running: the minute scheduler (and bulkActionOnReady for "now" jobs) calls processBulkAction, which takes a lease
 *          (one worker per job), sends what is due - everything for now / scheduled, ONE batch for drip - and sets
 *          next_run_at. A recipient goes pending -> sending -> sent | failed | skipped; a row left in "sending" by a
 *          worker that died is failed (or sent, when its own reports say so), never resent; an email refused for going too
 *          fast goes back to pending and waits; the wallet prepay key is per recipient, so a retry is not charged twice.
 *          A drip batch is stamped on its rows before they are sent, so a crash continues the same batch.
 * Skipped (counted, with reasons): Do Not Disturb / unsubscribed, no or invalid number / email, duplicate address.
 */

const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { onDocumentUpdated } = require("firebase-functions/v2/firestore");
const { FieldValue } = require("firebase-admin/firestore");
const { db } = require("./lib/admin");
const { requireAccountAccess, requirePermission, requireString, assertCanSendMessages, loadSubAccount } = require("./lib/guard");
const { enforceRateLimit } = require("./lib/rateLimit");
const { getTwilioCredDoc } = require("./lib/credentialsStore");
const { resolveSendingMailbox, MAILBOX_SECRETS } = require("./mailbox");
const { deliverSms } = require("./twilioMessaging");
const { newToken } = require("./tracking");
const { renderTemplate, loadMergeContext } = require("./lib/templateRender");
const marketing = require("./marketing");
const emailGuard = require("./growth/emailGuard");
const volume = require("./lib/volumeEmail");
const rec = require("./lib/bulkActionRecord");
const schedule = require("./lib/bulkSchedule");
const emailFiles = require("./lib/emailAttachments");

const MAX_RECIPIENTS = 5000;
const MAX_ACTION_NAME = 256;
const RUN_BUDGET_MS = 6.5 * 60 * 1000; // one worker run; the scheduler continues what is left
const LEASE_MS = 9 * 60 * 1000;
const CONCURRENCY = 5;
const SMS_PER_MINUTE = 45; // keeps headroom under the 60/min chat limit so agents can still text
const EMAIL_PER_MINUTE = 100;
const GUARD_EVERY = 20; // email chunks between two looks at the workspace's bounce / spam rate
const BREAKER_MIN_SENT = 50; // one job pauses at this bounce rate even before the workspace's own limit
const BREAKER_RATE = 0.04;
const STAMP_CHUNK = 400; // recipient rows stamped with their batch number per write batch
const MAX_ATTACHMENTS = 5;
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024; // "Attach files (max 5 MB each)"
const CONSENT_STATEMENT = "Everyone in this list has consented to hear from us, we have contacted them within the past year, and the list is not from a third party.";

const TYPES = { sms: "send_sms", email: "send_email", whatsapp: "send_whatsapp" };
/** Channels that go through the SMS / WhatsApp senders (phone number + text). */
const isPhoneChannel = (channel) => channel === "sms" || channel === "whatsapp";
const CHANNEL_LABEL = { sms: "SMS", email: "Email", whatsapp: "WhatsApp" };
const iso = (ms) => new Date(ms).toISOString();

// ---- eligibility ------------------------------------------------------------

const isDnd = (contact, channel) => Boolean(contact?.dnd_settings?.all || contact?.dnd_settings?.[channel]);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Can this contact receive the message on this channel right now? (src/lib/bulkMessagingModel.js mirrors it) */
function classify(channel, contact) {
  if (!contact) return { ok: false, reason: "contact_not_found" };
  if (isPhoneChannel(channel)) {
    const digits = String(contact.phone || "").replace(/\D/g, "");
    if (digits.length < 7) return { ok: false, reason: "no_phone" };
    if (digits.length > 15) return { ok: false, reason: "invalid_phone" }; // longer than any E.164 number
    if (isDnd(contact, channel)) return { ok: false, reason: channel === "whatsapp" ? "dnd_whatsapp" : "dnd_sms" };
    // "+1 555 000 1001" and "(555) 000-1001" are one number: duplicates are found by the last 10 digits
    return { ok: true, address: digits, key: digits.slice(-10) };
  }
  const email = String(contact.email || "").trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return { ok: false, reason: "no_valid_email" };
  if (isDnd(contact, "email")) return { ok: false, reason: "unsubscribed_or_dnd_email" };
  return { ok: true, address: email, key: email };
}

const SKIP_LABELS = {
  no_phone: "No valid phone number",
  invalid_phone: "Invalid phone number",
  dnd_sms: "SMS Do Not Disturb",
  dnd_whatsapp: "WhatsApp Do Not Disturb",
  no_valid_email: "No valid email",
  unsubscribed_or_dnd_email: "Unsubscribed / email DND",
  duplicate_address: "Duplicate address",
  contact_not_found: "Contact no longer exists",
};

// ---- schedule ---------------------------------------------------------------------------------------------------

/** The schedule asked for, checked, in the sub-account's time zone. HttpsError on a problem. */
function scheduleFromRequest(d, subAccount, { now = Date.now(), editing = false } = {}) {
  const input = d?.schedule || d?.delivery || { mode: "now" };
  const tz = schedule.resolveTimeZone(subAccount?.timezone, subAccount?.time_zone, input.tz, input.timezone);
  try {
    return schedule.normalizeSchedule(input, { tz, now, editing });
  } catch (err) {
    if (err instanceof schedule.ScheduleError) throw new HttpsError("invalid-argument", err.message);
    throw err;
  }
}

/** Fields older screens read (mode / scheduled_at / drip / window), written next to `schedule`. */
function legacyDeliveryFields(s, firstAt) {
  return {
    mode: s.mode,
    scheduled_at: s.mode === "now" ? null : iso(firstAt),
    send_on_days: s.mode === "drip" && s.days.length < 7 ? s.days : [],
    window: { start: s.mode === "drip" && s.window ? s.window.start : "00:00", end: s.mode === "drip" && s.window ? s.window.end : "24:00", timezone: s.tz },
    drip: s.mode === "drip" ? { batchQuantity: s.batch_size, repeatAfter: s.interval.value, repeatUnit: s.interval.unit } : null,
    drip_config: s.mode === "drip" ? { batchQuantity: s.batch_size, repeatAfter: s.interval.value, repeatUnit: s.interval.unit } : null,
  };
}

// ---- processing ---------------------------------------------------------------------------------------------------

/**
 * Jobs made by the old browser-driven version keep their contacts inside the document (target_contacts).
 * Convert them once into recipient rows so the server can run them - otherwise a scheduled job would
 * silently "complete" with nothing sent.
 */
async function adoptLegacyAction(ref, a) {
  if (a.channel || !Array.isArray(a.target_contacts)) return a;
  const stats = a.stats || {};
  const doneFromBefore = (stats.sent || 0) + (stats.failed || 0);
  const rows = a.target_contacts.slice(doneFromBefore).filter((c) => c && c.id);
  const createdAt = new Date().toISOString();
  for (let i = 0; i < rows.length; i += 25) {
    await Promise.all(rows.slice(i, i + 25).map((c) => db.collection("CampaignRecipient").doc().set({
      campaign_id: a.id, parent_collection: "BulkAction", bulk: true, sub_account_id: a.sub_account_id, contact_id: c.id, channel: "sms",
      contact_name: `${c.first_name || ""} ${c.last_name || ""}`.trim(), phone: c.phone || null, status: "pending",
      opened: false, clicked: false, delivered: false, bounced: false, unsubscribed: false, open_count: 0, click_count: 0, created_at: createdAt,
    })));
  }
  const patch = {
    channel: "sms", type: "send_sms", content: { message: a.message_body || "", ...(a.sender_number ? { from_number: a.sender_number } : {}) },
    drip: a.drip_config ? { batchQuantity: Number(a.drip_config.batchQuantity) || 10, repeatAfter: Number(a.drip_config.repeatAfter) || 5, repeatUnit: a.drip_config.repeatUnit || "minutes" } : null,
    send_on_days: [], window: { start: "00:00", end: "24:00", timezone: "UTC" },
    stats: { total: a.target_contacts.length, eligible: a.target_contacts.length, sent: stats.sent || 0, failed: stats.failed || 0, skipped: 0, delivered: 0, undelivered: 0, opened: 0, clicked: 0, unsubscribed: 0 },
    target_contacts: FieldValue.delete(), migrated_from_browser_runner: true,
  };
  await ref.update(patch);
  return { ...a, ...patch, target_contacts: undefined };
}

/** Takes the job's lease when it is due and nobody holds it. Returns the record, or null. */
async function claim(actionId) {
  const ref = db.collection("BulkAction").doc(actionId);
  const now = Date.now();
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const a = { id: snap.id, ...snap.data() };
    if (a.status !== "scheduled" && a.status !== "in_progress") return null;
    if (a.lease_until && Date.parse(a.lease_until) > now) return null; // someone is processing it
    if (a.status === "scheduled" && !(Date.parse(a.next_run_at || a.scheduled_at) <= now)) return null;
    if (a.status === "in_progress" && a.next_run_at && Date.parse(a.next_run_at) > now) return null;
    tx.update(ref, { status: "in_progress", lease_until: iso(now + LEASE_MS), started_at: a.started_at || iso(now) });
    return a;
  });
}

async function claimAndAdopt(actionId) {
  const a = await claim(actionId);
  if (!a) return null;
  if (!a.channel && Array.isArray(a.target_contacts)) {
    try {
      return await adoptLegacyAction(db.collection("BulkAction").doc(actionId), a);
    } catch (err) {
      await db.collection("BulkAction").doc(actionId).update({ lease_until: null, next_run_at: iso(Date.now() + 120000), last_error: err?.message || "Could not convert the action" }).catch(() => null);
      return null;
    }
  }
  if (!a.channel) { // some other kind of bulk action that this engine does not run
    await db.collection("BulkAction").doc(actionId).update({ lease_until: null }).catch(() => null);
    return null;
  }
  return a;
}

async function readStatus(actionId) {
  const s = await db.collection("BulkAction").doc(actionId).get();
  return s.exists ? s.data().status : null;
}

// Merge data (sub-account, custom values, custom fields, trigger links, assigned users) loaded once per bulk action.
const actionMergeCache = new WeakMap();
function mergeCacheFor(action) {
  let c = actionMergeCache.get(action);
  if (!c) { c = { account: {}, users: new Map() }; actionMergeCache.set(action, c); }
  return c;
}

/**
 * The email "campaign" for a bulk action: one object per action, so marketing caches its merge data once. A body
 * written as plain text stays plain text (escaped, line breaks kept) even when it happens to contain something that
 * looks like a tag.
 */
const actionCampaigns = new WeakMap();
function campaignFor(action) {
  let camp = actionCampaigns.get(action);
  if (!camp) {
    const c = action.content || {};
    const content = c.format === "plain" ? marketing.plainTextEmailHtml(c.body) : c.body;
    camp = { id: action.id, subject: c.subject, content, preview_text: c.preview_text, from_name: c.from_name, from_email: c.from_email, mailbox_provider: c.mailbox_provider, name: action.action_name };
    actionCampaigns.set(action, camp);
  }
  return camp;
}

/** The job's attached files, read from storage once per run (not once per recipient). Rejects when one is gone. */
const actionFiles = new WeakMap();
function attachmentsFor(action) {
  const list = action.channel === "email" ? action.content?.attachments || [] : [];
  if (!list.length) return Promise.resolve([]);
  let p = actionFiles.get(action);
  if (!p) {
    p = emailFiles.loadAttachments(list, action.sub_account_id);
    p.catch(() => actionFiles.delete(action)); // a passing storage error is tried again next run
    actionFiles.set(action, p);
  }
  return p;
}

async function sendSmsOne({ action, contact, recipientId, creator }) {
  // WhatsApp Business Platform: an approved template, filled in for this contact (conversations/whatsapp/send.js).
  if (action.channel === "whatsapp" && action.content?.wa_template) {
    return require("./conversations/whatsapp/send").sendBulkTemplate({ action, contact, recipientId, creator });
  }
  const raw = String(action.content?.message || "");
  const cache = mergeCacheFor(action);
  const ctx = raw.includes("{{")
    ? await loadMergeContext({
      subAccountId: action.sub_account_id, contact, texts: [raw], account: cache.account, userCache: cache.users,
      fallbackUser: creator ? { ...creator, name: creator.display_name || creator.name || creator.full_name || "" } : null,
    })
    : contact;
  const message = renderTemplate(raw, ctx).trim();
  const media = (action.content?.attachments || []).map((a) => a.url).filter(Boolean);
  if (!message && !media.length) return { ok: false, reason: "Message is empty after merge tags." };
  // WhatsApp goes through the same helper with a whatsapp: address (it picks the configured WhatsApp sender).
  const to = action.channel === "whatsapp" ? `whatsapp:${String(contact.phone).replace(/^whatsapp:/, "")}` : contact.phone;
  const sent = await deliverSms(action.sub_account_id, {
    to, from: action.content?.from_number || undefined, message, contactId: contact.id,
    ...(media.length ? { mediaUrls: media } : {}),
    originKey: `bulk:${action.id}:${recipientId}`, // one wallet prepay per recipient, however often it is retried
  });
  const { sid, status, formattedTo, isWhatsApp } = sent;
  const creatorName = creator?.display_name || creator?.name || creator?.full_name || (creator?.email ? creator.email.split("@")[0] : "Bulk action");
  await db.collection("Activity").add({
    type: isWhatsApp ? "whatsapp" : "sms",
    title: `${isWhatsApp ? "WhatsApp" : media.length ? "MMS" : "SMS"} Sent to ${String(formattedTo).replace("whatsapp:", "")}`,
    description: message,
    ...(media.length ? { attachments: action.content.attachments.map((a) => ({ url: a.url, name: a.name || "", content_type: a.content_type || "", size: a.size || 0 })) } : {}),
    contact_id: contact.id,
    contact_name: `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || contact.phone,
    sub_account_id: action.sub_account_id,
    owner_email: creator?.email || "", owner_name: creatorName, sender_id: action.created_by_uid || null, sender_name: creatorName, sender_email: creator?.email || "",
    status: sent.queued ? "queued" : "sent", provider_sid: sid, direction: "outbound", // queued: promotional MSG91 SMS waiting for 10:00 IST
    to_number: formattedTo, ...(sent.formattedFrom ? { from_number: sent.formattedFrom } : {}), // Message info: To / From
    ...(sent.provider === "msg91" ? { provider: "msg91", dlt_template_id: sent.dlt?.template_id || null } : {}),
    ...(sent.queued ? { queued_until: sent.send_after || null } : {}),
    automated: true, // a bulk send, not a person replying: it must not mark the customer's message as read
    bulk_action_id: action.id, bulk_recipient_id: recipientId, // lets the delivery webhook update this recipient
    created_date: new Date().toISOString(),
  });
  return { ok: true, messageId: sid, providerStatus: status };
}

/** An empty wallet (billing prepay) - the job pauses instead of failing everyone. */
const isWalletError = (err) => err?.code === "resource-exhausted" && /wallet|balance/i.test(String(err?.message || ""));

/** Takes a pending row for sending; false when it is not pending any more. */
async function claimRow(ref, extra = {}) {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.data().status !== "pending") return false;
    tx.update(ref, { status: "sending", ...extra, updated_at: new Date().toISOString() });
    return true;
  });
}

/** Sends to one recipient. Returns { outcome: sent | failed | skipped | deferred | throttled | stop | wallet | duplicate, reason? }. */
async function sendToRecipient({ action, recipient, creator }) {
  const ref = db.collection("CampaignRecipient").doc(recipient.id);
  const cs = await db.collection("Contact").doc(recipient.contact_id).get();
  const contact = cs.exists && cs.data().sub_account_id === action.sub_account_id ? { id: cs.id, ...cs.data() } : null;
  const check = classify(action.channel, contact);
  if (!check.ok) {
    await ref.update({ status: "skipped", error: check.reason, updated_at: new Date().toISOString() });
    return { outcome: "skipped", reason: check.reason };
  }

  try {
    await enforceRateLimit(isPhoneChannel(action.channel) ? "bulk_sms" : "bulk_email", action.sub_account_id, isPhoneChannel(action.channel) ? SMS_PER_MINUTE : EMAIL_PER_MINUTE);
  } catch (err) {
    if (err?.code === "resource-exhausted") return { outcome: "deferred" };
    throw err;
  }

  // The row is "sending" before anything leaves: if a worker dies now, it is never sent again.
  let result;
  try {
    if (isPhoneChannel(action.channel)) {
      if (!(await claimRow(ref))) return { outcome: "duplicate" };
      result = await sendSmsOne({ action, contact, recipientId: recipient.id, creator });
    } else {
      result = await marketing.sendEmailToContact({
        campaign: campaignFor(action), category: "bulk", attachments: await attachmentsFor(action),
        contact, senderEmail: creator?.email || "", senderName: creator?.display_name || creator?.name || creator?.full_name || "",
        accountId: action.sub_account_id, senderId: action.created_by_uid, recipientId: recipient.id, unsubToken: recipient.unsub_token,
        onReady: (extra) => claimRow(ref, extra),
      });
      if (result.duplicate) return { outcome: "duplicate" };
      if (!result.ok && (result.throttled || result.stop)) {
        await ref.update({ status: "pending", updated_at: new Date().toISOString() });
        return { outcome: result.stop === "wallet" ? "wallet" : result.stop ? "stop" : "throttled", reason: result.reason };
      }
    }
  } catch (err) {
    if (err?.code === "resource-exhausted") {
      await ref.update({ status: "pending", updated_at: new Date().toISOString() });
      return isWalletError(err) ? { outcome: "wallet", reason: err.message } : { outcome: "deferred" };
    }
    result = { ok: false, reason: err?.message || "Send failed" };
  }

  if (result.ok) {
    // Email through a mailbox (Gmail / Outlook) has no delivery webhook: accepted counts as delivered. SendGrid and AWS SES email
    // and every SMS / WhatsApp are counted delivered by their delivery webhooks instead.
    const deliveredNow = action.channel === "email" && !volume.isServiceProvider(result.provider);
    await ref.update({
      status: "sent", sent_at: new Date().toISOString(), provider_message_id: result.messageId || null, error: null, updated_at: new Date().toISOString(),
      ...(action.channel === "email" ? { provider: result.provider || null, email_account: result.account || null } : {}),
      ...(deliveredNow ? { delivered: true } : {}), // never false: the delivery report may be here already
    });
    return { outcome: "sent", delivered: deliveredNow, account: result.account || null };
  }
  await ref.update({ status: "failed", interrupted: Boolean(result.uncertain), error: result.reason || "Send failed", sent_at: new Date().toISOString(), updated_at: new Date().toISOString() });
  return { outcome: "failed", reason: result.reason };
}

const batchRef = (actionId, n) => db.collection("BulkActionBatch").doc(`${actionId}_b${n}`);
const pendingRows = (actionId) => db.collection("CampaignRecipient").where("campaign_id", "==", actionId).where("status", "==", "pending");

/**
 * Drip: the batch this run works on. Opens the next one (number, slot, a BulkActionBatch record) when none is open,
 * then stamps up to batch_size unassigned pending rows with its number - each write batch stamps rows and counts them
 * together, so a crash at any point leaves rows and counter in step and the next run continues the same batch.
 * Returns the batch progress, or null when no unassigned rows are left.
 */
async function openBatch(ref, action, sched) {
  const nowIso = new Date().toISOString();
  let p = { current: 0, open: false, stamped: 0, ...(action.batch_progress || {}) };
  if (!p.open) {
    const any = await pendingRows(action.id).where("batch", "==", 0).limit(1).get();
    if (any.empty) return null;
    const n = (Number(p.current) || 0) + 1;
    const due = Date.parse(action.next_run_at);
    const slotAt = Number.isFinite(due) && due <= Date.now() ? action.next_run_at : nowIso;
    p = { ...p, current: n, open: true, stamped: 0, size: sched.batch_size, slot_at: slotAt, started_at: nowIso, finished_at: null };
    const b = db.batch();
    b.update(ref, { batch_progress: p, updated_at: nowIso });
    b.set(batchRef(action.id, n), {
      bulk_action_id: action.id, sub_account_id: action.sub_account_id, n, slot_at: slotAt, started_at: nowIso, finished_at: null,
      size: 0, sent: 0, failed: 0, skipped: 0, delivered: 0, undelivered: 0, replied: 0, opened: 0, clicked: 0, unsubscribed: 0,
    });
    await b.commit();
  }
  const size = Number(p.size) || sched.batch_size;
  while (p.stamped < size) {
    const want = Math.min(STAMP_CHUNK, size - p.stamped);
    const snap = await pendingRows(action.id).where("batch", "==", 0).limit(want).get();
    if (snap.empty) break;
    const b = db.batch();
    snap.docs.forEach((d) => b.update(d.ref, { batch: p.current }));
    b.update(ref, { "batch_progress.stamped": FieldValue.increment(snap.size) });
    b.update(batchRef(action.id, p.current), { size: FieldValue.increment(snap.size) });
    await b.commit();
    p.stamped += snap.size;
    if (snap.size < want) break;
  }
  return p;
}

/** Counter updates for the job (and its open drip batch) in one write. */
async function writeCounts(ref, actionId, batchNo, inc, extra = {}) {
  const entries = Object.entries(inc).filter(([, v]) => v);
  if (!entries.length && !Object.keys(extra).length) return;
  const b = db.batch();
  b.update(ref, { ...Object.fromEntries(entries.map(([k, v]) => [`stats.${k}`, FieldValue.increment(v)])), ...extra, updated_at: new Date().toISOString() });
  const forBatch = entries.filter(([k]) => ["sent", "failed", "skipped", "delivered"].includes(k));
  if (batchNo && forBatch.length) b.update(batchRef(actionId, batchNo), Object.fromEntries(forBatch.map(([k, v]) => [k, FieldValue.increment(v)])));
  await b.commit();
}

/**
 * Work on one BulkAction: send what is due (everything for now / scheduled jobs, one batch for drip jobs), honouring
 * pause / cancel, the weekday + hour window, the DLT promotional hours, the rate limit, the wallet and the time budget.
 * Returns a small summary (used by tests and logs).
 */
async function processBulkAction(actionId, { budgetMs = RUN_BUDGET_MS } = {}) {
  const action = await claimAndAdopt(actionId);
  if (!action) return { processed: false };
  const ref = db.collection("BulkAction").doc(actionId);
  const started = Date.now();
  const release = (patch) => ref.update({ lease_until: null, ...patch });
  const sched = schedule.scheduleOf(action);

  try {
    // Outside the allowed weekdays / hours (or DLT hours): wait for the next opening.
    if (!schedule.isAllowed(sched, Date.now())) {
      const when = iso(schedule.nextAllowedAt(sched, Date.now()));
      await release({ next_run_at: when });
      return { processed: true, deferredUntil: when };
    }

    const creatorSnap = action.created_by_uid ? await db.collection("Users").doc(action.created_by_uid).get() : null;
    const creator = creatorSnap?.exists ? { id: creatorSnap.id, ...creatorSnap.data() } : null;

    // rows left in "sending" by a worker that died: never sent again (it could be a duplicate)
    const stale = await db.collection("CampaignRecipient").where("campaign_id", "==", actionId).where("status", "==", "sending").get();
    const errors = Array.isArray(action.errors) ? [...action.errors] : [];
    for (const d of stale.docs) {
      const patch = marketing.interruptedPatch(d.data());
      await d.ref.update(patch);
      if (patch.status === "sent") { // its own delivery reports say it went out
        await writeCounts(ref, actionId, Number(d.data().batch) || 0, { sent: 1, succeeded: 1, processed: 1 });
        continue;
      }
      const reason = patch.error;
      errors.splice(0, errors.length, ...rec.capErrors(errors, [{ contact_id: d.data().contact_id, label: d.data().contact_name, reason, outcome: "failed" }]));
      await writeCounts(ref, actionId, Number(d.data().batch) || 0, { failed: 1, processed: 1 }, { errors, error_count: FieldValue.increment(1) });
    }

    const pauseEmail = async ({ kind, message }) => {
      const nowIso = new Date().toISOString();
      await release({ status: "paused", paused_from: "in_progress", paused_reason: kind, paused_at: nowIso, last_error: message, updated_at: nowIso });
      return { processed: true, stopped: "paused", reason: message };
    };
    const emailBlock = () => marketing.emailBlock({ campaign: campaignFor(action), accountId: action.sub_account_id, sender: { uid: action.created_by_uid || null } });
    if (action.channel === "email") {
      const block = await emailBlock();
      if (block.kind) return await pauseEmail(block);
      // The attached files, read once for the whole run. One deleted from Media Storage since: pause with the reason
      // (nobody gets the email without it); a storage hiccup: the catch below tries again in two minutes.
      try {
        await attachmentsFor(action);
      } catch (err) {
        if (err?.missing) return await pauseEmail({ kind: "attachment", message: err.message });
        throw err;
      }
    }

    // Drip (new records): this run's batch, stamped on its rows. Older drip records batch by counting (legacy).
    let batched = sched.mode === "drip" && !sched.legacy;
    let progress = null;
    if (batched) {
      progress = await openBatch(ref, action, sched);
      if (!progress) batched = false; // nothing unassigned is left: send whatever is still pending
    }
    const batchNo = batched ? progress.current : 0;
    const rowsQuery = batched ? pendingRows(actionId).where("batch", "==", batchNo) : pendingRows(actionId);
    const limit = sched.mode === "drip" && sched.legacy ? Math.max(1, Number(sched.batch_size) || 10) : Infinity;

    let done = 0;
    let deferred = false;
    let windowClosed = false;
    let walletStop = null;
    let emailStop = null; // { kind, message }: the email account (or this workspace) cannot send any more
    let throttled = 0; // rounds in a row the email service refused for going too fast
    let crashed = 0; // chunks in a row in which nothing could even be tried
    let chunks = 0;
    let stopped = null; // "paused" | "cancelled"
    const totals = { sent: 0, failed: 0, skipped: 0 };

    while (done < limit && Date.now() - started < budgetMs && !deferred && !stopped && !walletStop && !emailStop && !windowClosed) {
      const want = Math.min(limit - done, 40);
      const doneBefore = done;
      const snap = await rowsQuery.limit(want).get();
      if (snap.empty) break;
      const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));

      for (let i = 0; i < rows.length && !deferred && !stopped && !walletStop && !emailStop; i += CONCURRENCY) {
        const status = await readStatus(actionId);
        if (status === "paused" || status === "cancelled") { stopped = status; break; }
        if (!schedule.isAllowed(sched, Date.now())) { windowClosed = true; break; } // the window closed mid-batch
        if (action.channel === "email" && chunks > 0 && chunks % GUARD_EVERY === 0) {
          const block = await emailBlock();
          if (block.kind) { emailStop = block; break; }
        }
        chunks += 1;
        const chunk = rows.slice(i, i + CONCURRENCY);
        const results = await Promise.all(chunk.map((r) => sendToRecipient({ action, recipient: r, creator }).catch((err) => {
          // Not counted: its row is still pending (it goes again) or "sending" (settled by the next run).
          console.error(`[bulk] ${actionId} recipient ${r.id} crashed:`, err);
          return { outcome: "crashed", reason: err?.message || "Unexpected error" };
        })));
        crashed = results.every((r) => r.outcome === "crashed") ? crashed + 1 : 0;
        if (crashed >= 3) throw new Error(results[0].reason);
        const inc = {};
        const bump = (k) => { inc[k] = (inc[k] || 0) + 1; };
        const problems = [];
        results.forEach((r, k) => {
          if (r.outcome === "deferred") { deferred = true; return; }
          if (r.outcome === "wallet") { walletStop = r.reason; return; }
          if (r.outcome === "stop") { emailStop = { kind: "account", message: r.reason }; return; }
          if (["throttled", "duplicate", "crashed"].includes(r.outcome)) return;
          done++;
          totals[r.outcome] += 1;
          bump(r.outcome);
          bump("processed");
          if (r.outcome === "sent") bump("succeeded");
          if (r.delivered) bump("delivered"); // mailbox sends: accepted = delivered (no delivery webhook)
          if (r.outcome !== "sent") {
            const row = chunk[k];
            problems.push({ contact_id: row.contact_id, label: row.contact_name || row.phone || row.email, reason: SKIP_LABELS[r.reason] || r.reason || "Send failed", outcome: r.outcome });
          }
        });
        if (problems.length) errors.splice(0, errors.length, ...rec.capErrors(errors, problems));
        await writeCounts(ref, actionId, batchNo, inc, problems.length ? { errors, error_count: FieldValue.increment(problems.length) } : {});
        if (action.channel !== "email") continue;

        const onPlatform = results.filter((r) => r.outcome === "sent" && r.account === "platform").length;
        if (onPlatform) await emailGuard.count(action.sub_account_id, { sent: onPlatform });
        // Too fast for the account: the pacer already slowed down; wait, then the same rows again.
        const slowed = results.some((r) => r.outcome === "throttled");
        throttled = slowed && !inc.sent ? throttled + 1 : 0;
        if (throttled >= volume.MAX_THROTTLED_ROUNDS) deferred = true;
        else if (slowed) await volume.deps.sleep(volume.backoffMs(throttled + 1));
        // This job's own bounces: pause long before the workspace's limit.
        if (done >= BREAKER_MIN_SENT) {
          const stats = (await ref.get()).data()?.stats || {};
          const rate = (stats.hard_bounced || 0) / Math.max(1, stats.sent || 0);
          if ((stats.sent || 0) >= BREAKER_MIN_SENT && rate >= BREAKER_RATE) {
            emailStop = { kind: "deliverability", message: `${(rate * 100).toFixed(1)}% of these emails bounced (the limit is ${(BREAKER_RATE * 100).toFixed(0)}%), so the rest was paused to protect your sender reputation. Remove the bad addresses before you resume.` };
            require("firebase-functions/logger").warn(`[bulk] ${actionId} paused: ${emailStop.message}`);
          }
        }
      }
      if (done === doneBefore && !throttled) deferred = true; // a whole pass without one result: try again in a minute
    }

    // wrap up
    const cur = (await ref.get()).data();
    if (cur.status === "paused" || cur.status === "cancelled") {
      await release({});
      return { processed: true, stopped: cur.status, ...totals };
    }
    if (emailStop) return { ...(await pauseEmail(emailStop)), ...totals }; // Resume continues with the rest
    if (walletStop) {
      // Top up, then Resume: the rest is sent from where it stopped (nothing was charged for the unsent ones).
      const nowIso = new Date().toISOString();
      await release({ status: "paused", paused_from: "in_progress", paused_reason: "wallet", paused_at: nowIso, last_error: walletStop, updated_at: nowIso });
      return { processed: true, stopped: "paused", wallet: true, ...totals };
    }
    if (batched) {
      const leftInBatch = await rowsQuery.limit(1).get();
      if (!leftInBatch.empty) {
        // the same batch continues: after the rate-limit minute, at the next opening, or right after this run
        const next = windowClosed ? schedule.nextAllowedAt(sched, Date.now()) : Date.now() + (deferred ? 60000 : 5000);
        await release({ next_run_at: iso(next), updated_at: new Date().toISOString() });
        return { processed: true, completed: false, batch: batchNo, nextRunAt: iso(next), ...totals };
      }
      const finishedAt = new Date().toISOString();
      const b = db.batch();
      b.update(ref, { "batch_progress.open": false, "batch_progress.finished_at": finishedAt, "batch_progress.last_finished_at": finishedAt });
      b.update(batchRef(actionId, batchNo), { finished_at: finishedAt });
      await b.commit();
    }
    const left = await pendingRows(actionId).limit(1).get();
    if (left.empty) {
      const completedAt = new Date().toISOString();
      await release({
        status: rec.finalStatus(cur.stats || {}), completed_at: completedAt, next_run_at: null, cancellable: false, updated_at: completedAt,
        duration_ms: rec.durationMs(cur.started_at || cur.created_at, completedAt),
      });
      await rec.recordAudit(actionId);
      return { processed: true, completed: true, ...(batched ? { batch: batchNo } : {}), ...totals };
    }
    // more to do: the next drip batch at its slot (inside the allowed days / hours), otherwise continue shortly
    let next;
    if (batched) next = schedule.nextBatchAt(sched, Date.parse(progress.slot_at), Date.now());
    else if (windowClosed) next = schedule.nextAllowedAt(sched, Date.now());
    else if (sched.mode === "drip" && !deferred) next = schedule.nextAllowedAt(sched, Date.now() + sched.interval.value * schedule.UNIT_MS[sched.interval.unit]);
    else next = Date.now() + (deferred ? 60000 : 5000);
    await release({ next_run_at: iso(next), updated_at: new Date().toISOString() });
    return { processed: true, completed: false, ...(batched ? { batch: batchNo } : {}), nextRunAt: iso(next), ...totals };
  } catch (err) {
    console.error(`[bulk] ${actionId} failed:`, err);
    await release({ next_run_at: iso(Date.now() + 120000), last_error: err?.message || "Unexpected error" }).catch(() => null);
    return { processed: true, error: err?.message };
  }
}

// ---- starting a job -----------------------------------------------------------

/**
 * Files to send with an SMS (MMS) / Twilio WhatsApp: a Media Storage file ({ media_id }) of this sub-account, or a
 * file the dialog uploaded to this sub-account's conversation files ({ path, url, ... }). At most 5, 5 MB each.
 */
async function resolveAttachments(raw, accountId) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new HttpsError("invalid-argument", "attachments must be a list.");
  if (raw.length > MAX_ATTACHMENTS) throw new HttpsError("invalid-argument", `Attach at most ${MAX_ATTACHMENTS} files.`);
  const out = [];
  for (const a of raw) {
    let file;
    if (a?.media_id) {
      const snap = await db.collection("MediaFile").doc(String(a.media_id)).get();
      const m = snap.exists ? snap.data() : null;
      if (!m || m.sub_account_id !== accountId || !/^https:\/\//.test(String(m.url || ""))) throw new HttpsError("invalid-argument", "That file is not in this sub-account's Media Storage.");
      file = { url: m.url, name: String(m.name || "file").slice(0, 200), content_type: String(m.content_type || "").slice(0, 100), size: Number(m.size ?? m.size_bytes) || 0, media_id: snap.id };
    } else {
      try {
        const [c] = require("./conversations/helpers").cleanAttachments([a], accountId);
        file = { url: c.url, path: c.path, name: c.name, content_type: c.content_type, size: c.size };
      } catch (err) {
        throw new HttpsError("invalid-argument", err.message);
      }
    }
    if (file.size > MAX_ATTACHMENT_BYTES) throw new HttpsError("invalid-argument", `"${file.name}" is larger than 5 MB.`);
    out.push(file);
  }
  return out;
}

/**
 * Files to attach to a bulk email: Media Storage files ({ media_id }) or conversation files ({ path, url, ... }) of
 * this sub-account, with their storage path (the email carries the file itself, not a link). The email services'
 * rules (lib/emailAttachments.js): at most 5, no program / script types AWS SES refuses, 10 MB in total (3 MB through
 * an Outlook mailbox).
 */
async function resolveEmailAttachments(raw, accountId, mailboxProvider) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new HttpsError("invalid-argument", "attachments must be a list.");
  if (raw.length > emailFiles.MAX_EMAIL_ATTACHMENTS) throw new HttpsError("invalid-argument", `Attach at most ${emailFiles.MAX_EMAIL_ATTACHMENTS} files.`);
  const out = [];
  for (const a of raw) {
    if (a?.media_id) {
      const snap = await db.collection("MediaFile").doc(String(a.media_id)).get();
      const m = snap.exists ? snap.data() : null;
      if (!m || m.sub_account_id !== accountId) throw new HttpsError("invalid-argument", "That file is not in this sub-account's Media Storage.");
      const path = String(m.storage_path || "");
      if (!path.startsWith(`accounts/${accountId}/media/`) || !emailFiles.ownPath(accountId, path)) {
        throw new HttpsError("invalid-argument", `"${m.name || "That file"}" has no stored copy in Media Storage (it may be a link). Upload the file itself to attach it.`);
      }
      out.push({ media_id: snap.id, path, url: String(m.url || ""), name: String(m.name || "file").slice(0, 200), content_type: String(m.content_type || "application/octet-stream").slice(0, 100), size: Number(m.size ?? m.size_bytes) || 0 });
    } else {
      try {
        const [c] = require("./conversations/helpers").cleanAttachments([a], accountId);
        out.push({ path: c.path, url: c.url, name: c.name, content_type: c.content_type, size: c.size });
      } catch (err) {
        throw new HttpsError("invalid-argument", err.message);
      }
    }
  }
  const problems = emailFiles.attachmentProblems(out, mailboxProvider);
  if (problems.length) throw new HttpsError("invalid-argument", problems[0]);
  return out;
}

function cleanActionName(raw) {
  const name = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!name) throw new HttpsError("invalid-argument", "Give the action a name (it is shown in Bulk Actions and the tracking report).");
  if (name.length > MAX_ACTION_NAME) throw new HttpsError("invalid-argument", `The action name is too long (max ${MAX_ACTION_NAME} characters).`);
  return name;
}

async function createBulkAction({ accountId, caller, data, tokenEmail }) {
  const d = data || {};
  const channel = ["sms", "email", "whatsapp"].includes(d.channel) ? d.channel : null;
  if (!channel) throw new HttpsError("invalid-argument", "channel must be sms, whatsapp or email.");
  // A bulk send is many sends: the same check as one message of this channel (admins here first, then the legacy
  // account-wide switch, viewers, and "Send SMS messages" / "Send emails to contacts").
  const subAccount = await loadSubAccount(accountId);
  assertCanSendMessages({ ...caller.profile, uid: caller.uid }, accountId, channel, subAccount);
  const name = cleanActionName(d.action_name);
  // "I confirm all in this list have consented to hear from us..." - required to send, recorded with who and when.
  if (d.consent !== true) throw new HttpsError("failed-precondition", "Confirm that everyone in this list has consented to hear from you before sending.");
  const ids = Array.from(new Set((Array.isArray(d.contactIds) ? d.contactIds : []).map(String).filter(Boolean)));
  if (!ids.length) throw new HttpsError("invalid-argument", "Select at least one contact.");
  if (ids.length > MAX_RECIPIENTS) throw new HttpsError("invalid-argument", `A bulk action can include at most ${MAX_RECIPIENTS} contacts. Split the list.`);
  const sched = scheduleFromRequest(d, subAccount);

  const content = {};
  if (channel === "whatsapp") {
    // Bulk WhatsApp also needs the person's own permission to send messages (My Staff > Conversations > "Send SMS messages").
    const guard = require("./lib/guard");
    guard.assertStaffCan({ ...caller.profile, uid: caller.uid }, accountId, "conversations", "send_sms", "send WhatsApp messages", subAccount);
  }
  // WhatsApp on the WhatsApp Business Platform (Settings → WhatsApp): a template with its variables, not free text.
  const waTemplate = channel === "whatsapp" ? await require("./conversations/whatsapp/send").bulkTemplateContent(accountId, d) : null;
  if (waTemplate) {
    Object.assign(content, waTemplate);
  } else if (isPhoneChannel(channel)) {
    content.message = requireString(d.message, "message").trim();
    if (content.message.length > 1600) throw new HttpsError("invalid-argument", "Message is too long (max 1600 characters).");
    const attachments = await resolveAttachments(d.attachments, accountId);
    if (attachments.length) content.attachments = attachments;
    if (d.template_id) content.template_id = String(d.template_id).slice(0, 128);
    // MSG91 sub-accounts (India DLT): no Twilio needed, but the text must fit an approved DLT template before the job
    // starts (merge tags fill its variables; each message is checked again when it is sent).
    const dltCheck = channel === "sms" ? await require("./sms/routing").checkSms(accountId, content.message, { draft: true }) : null;
    if (dltCheck && !dltCheck.ok) throw new HttpsError("failed-precondition", `Not started: ${dltCheck.reason}`);
    if (dltCheck) {
      if (attachments.length) throw new HttpsError("invalid-argument", "This sub-account sends SMS through MSG91, which carries text only. Remove the attached files.");
      const header = dltCheck.template?.header || null;
      if (d.sender_header && header && String(d.sender_header).toUpperCase() !== header) {
        throw new HttpsError("failed-precondition", `The message matches DLT template "${dltCheck.template.template_name || dltCheck.template.template_id}", which is sent from header ${header}, not ${String(d.sender_header).toUpperCase()}.`);
      }
      content.sender_header = header; // MSG91 sends from the template's DLT sender header
      content.dlt = { template_id: dltCheck.template?.template_id || null, category: dltCheck.category || null };
      // Promotional DLT SMS may only go out 10:00-21:00 IST: batches wait for those hours instead of failing.
      if (dltCheck.category === "promotional") {
        sched.dlt_window = { ...schedule.DLT_WINDOW };
        if (!schedule.windowsOverlap(sched)) throw new HttpsError("invalid-argument", "Promotional DLT SMS can only go out between 10:00 and 21:00 IST, and this time window never overlaps those hours.");
      }
    } else {
      const cred = await getTwilioCredDoc(accountId);
      if (!cred?.account_sid) throw new HttpsError("failed-precondition", "Twilio is not configured. Add it in Settings → Phone Integration.");
      const assigned = [...(Array.isArray(cred.assigned_numbers) ? cred.assigned_numbers : []), cred.default_number].filter(Boolean).map((n) => String(n).replace(/\D/g, ""));
      if (channel === "whatsapp") {
        if (!cred.whatsapp_number) throw new HttpsError("failed-precondition", "No WhatsApp sender configured. Set a WhatsApp-enabled Twilio number in Settings → WhatsApp.");
      } else if (!assigned.length) {
        throw new HttpsError("failed-precondition", "No phone number is assigned to this sub-account.");
      }
      if (d.from_number && channel === "sms") {
        if (!assigned.includes(String(d.from_number).replace(/\D/g, ""))) throw new HttpsError("permission-denied", "That number is not assigned to this sub-account. Pick one of its numbers.");
        content.from_number = String(d.from_number);
      }
    }
  } else {
    content.subject = requireString(d.subject, "subject").trim().slice(0, 300);
    content.body = requireString(d.body, "body");
    if (content.body.length > 200000) throw new HttpsError("invalid-argument", "Email body is too large.");
    content.format = d.format === "plain" ? "plain" : "html";
    content.preview_text = String(d.preview_text || "").trim().slice(0, 200);
    content.from_name = String(d.from_name || "").trim().slice(0, 100);
    if (d.template_id) content.template_id = String(d.template_id).slice(0, 128);
    const provider = ["google", "microsoft"].includes(d.mailbox_provider) ? d.mailbox_provider : null;
    if (provider) content.mailbox_provider = provider;
    const mailbox = await resolveSendingMailbox(caller.uid, provider);
    if (provider && !mailbox) throw new HttpsError("failed-precondition", "The selected mailbox is not connected for your account.");
    if (!mailbox) {
      const block = await marketing.emailBlock({ campaign: { from_name: content.from_name }, accountId, sender: { uid: caller.uid } });
      if (block.kind) throw new HttpsError("failed-precondition", block.message);
    }
    const attachments = await resolveEmailAttachments(d.attachments, accountId, mailbox?.provider || null);
    if (attachments.length) content.attachments = attachments;
  }

  // who can and cannot receive it
  const seen = new Set();
  const rows = [];
  const skipCounts = {};
  for (let i = 0; i < ids.length; i += 25) {
    const snaps = await Promise.all(ids.slice(i, i + 25).map((id) => db.collection("Contact").doc(id).get()));
    snaps.forEach((s, k) => {
      const contact = s.exists && s.data().sub_account_id === accountId ? { id: s.id, ...s.data() } : null;
      let check = classify(channel, contact);
      if (check.ok && seen.has(check.key)) check = { ok: false, reason: "duplicate_address" };
      if (check.ok) seen.add(check.key);
      if (!check.ok) skipCounts[check.reason] = (skipCounts[check.reason] || 0) + 1;
      rows.push({ contactId: contact?.id || ids[i + k], contact, check });
    });
  }
  const eligible = rows.filter((r) => r.check.ok).length;
  if (eligible === 0) {
    const why = Object.entries(skipCounts).map(([k, v]) => `${v} × ${SKIP_LABELS[k] || k}`).join(", ");
    throw new HttpsError("failed-precondition", `None of the selected contacts can receive this ${channel === "email" ? "email" : CHANNEL_LABEL[channel]} (${why}).`);
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const actor = rec.actorOf(caller, tokenEmail);
  const actionRef = db.collection("BulkAction").doc();
  const skipped = ids.length - eligible;
  const firstAt = schedule.firstRunAt(sched, now.getTime());
  // Contacts that cannot receive it are already "processed" (skipped, with the reason) when the job is created.
  const skipSamples = rows.filter((r) => !r.check.ok).map((r) => ({
    contact_id: r.contactId, label: r.contact ? `${r.contact.first_name || ""} ${r.contact.last_name || ""}`.trim() || r.contact.email || r.contact.phone || "" : "",
    reason: SKIP_LABELS[r.check.reason] || r.check.reason, outcome: "skipped",
  }));
  const base = {
    ...rec.newRecord({
      accountId, agencyId: subAccount?.agency_id || null, type: TYPES[channel], title: name, runner: "messaging", total: ids.length,
      actor, status: "preparing", now: nowIso, params: { channel, mode: sched.mode, schedule: schedule.describeSchedule(sched) },
    }),
    channel, action_name: name, name,
    schedule: sched,
    ...legacyDeliveryFields(sched, firstAt),
    consent: { confirmed: true, statement: CONSENT_STATEMENT, by: actor, at: nowIso },
    content,
    stats: {
      total: ids.length, eligible, processed: skipped, succeeded: 0, sent: 0, delivered: 0, failed: 0, skipped, undelivered: 0,
      opened: 0, clicked: 0, replied: 0, unsubscribed: 0,
    },
    batch_progress: { current: 0, total: sched.mode === "drip" ? schedule.batchCount(eligible, sched.batch_size) : 1, open: false, stamped: 0 },
    skip_reasons: skipCounts,
    errors: rec.capErrors([], skipSamples), error_count: skipped,
    next_run_at: null, lease_until: null,
  };
  await actionRef.set(base);

  for (let i = 0; i < rows.length; i += 25) {
    await Promise.all(rows.slice(i, i + 25).map((r) => {
      const ref = db.collection("CampaignRecipient").doc();
      const common = {
        campaign_id: actionRef.id, parent_collection: "BulkAction", bulk: true, sub_account_id: accountId, contact_id: r.contactId, channel,
        contact_name: r.contact ? `${r.contact.first_name || ""} ${r.contact.last_name || ""}`.trim() || r.contact.email || r.contact.phone || "" : "",
        email: channel === "email" ? r.contact?.email || null : null, phone: isPhoneChannel(channel) ? r.contact?.phone || null : null,
        opened: false, clicked: false, delivered: false, bounced: false, unsubscribed: false, open_count: 0, click_count: 0, created_at: nowIso, batch: 0,
      };
      return ref.set(r.check.ok ? { ...common, status: "pending", unsub_token: newToken() } : { ...common, status: "skipped", error: r.check.reason });
    }));
  }

  // go live: "scheduled" until the first send (or batch) is due; "now" jobs start at once (bulkActionOnReady)
  const waiting = sched.mode !== "now" && firstAt > Date.now() + 5000;
  const live = { status: waiting ? "scheduled" : "in_progress", next_run_at: iso(firstAt) };
  await actionRef.update({ ...live, updated_at: new Date().toISOString() });
  await rec.recordAudit(actionRef.id, { actor: { uid: caller.uid, email: caller.profile?.email || tokenEmail || null } });
  return {
    success: true, actionId: actionRef.id, total: ids.length, eligible, skipped: ids.length - eligible, skippedBy: skipCounts, status: live.status,
    next_run_at: live.next_run_at, batches: base.batch_progress.total, timezone: sched.tz,
  };
}

const startBulkMessage = onCall({ timeoutSeconds: 300, memory: "512MiB", secrets: MAILBOX_SECRETS }, async (request) => {
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  const caller = await requirePermission(request, accountId, "contacts", "edit");
  // My Staff > Contacts > "Perform bulk contact operations".
  const guard = require("./lib/guard");
  guard.assertStaffCan({ ...caller.profile, uid: caller.uid }, accountId, "contacts", "bulk_actions", "run bulk actions", await guard.loadSubAccount(accountId));
  return createBulkAction({ accountId, caller, data: request.data, tokenEmail: request.auth?.token?.email });
});

/**
 * "Send test to me" from the bulk email dialog: a sample contact with the sub-account's real custom values / business /
 * trigger links and the caller as {{user.*}}, the chosen editor (HTML / plain text), the attached files and the chosen
 * mailbox - so the test looks like what contacts get. No tracking, nothing is recorded.
 */
const sendBulkTestEmail = onCall({ secrets: MAILBOX_SECRETS }, async (request) => {
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  const caller = await requirePermission(request, accountId, "contacts", "edit");
  const d = request.data || {};
  const subject = requireString(d.subject, "subject").trim().slice(0, 300);
  const body = requireString(d.body, "body");
  if (body.length > 200000) throw new HttpsError("invalid-argument", "Email body is too large.");
  const preview = String(d.preview_text || "").trim().slice(0, 200);
  const provider = ["google", "microsoft"].includes(d.mailbox_provider) ? d.mailbox_provider : null;
  const mailbox = await resolveSendingMailbox(caller.uid, provider);
  const files = await resolveEmailAttachments(d.attachments, accountId, mailbox?.provider || null);
  const sample = await marketing.sampleContext(accountId, caller, request, [subject, body, preview]);
  const content = d.format === "plain" ? marketing.plainTextEmailHtml(body) : marketing.toEmailHtml(body);
  let html = marketing.renderHtml(content, sample);
  if (preview) html = `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${marketing.escHtml(marketing.renderPlain(preview, sample))}</div>${html}`;
  let attachments = [];
  try {
    attachments = await emailFiles.loadAttachments(files, accountId);
  } catch (err) {
    throw new HttpsError("failed-precondition", err.message);
  }
  return marketing.deliverTestEmail({
    accountId, caller, request, subject: `[Test] ${marketing.renderPlain(subject, sample)}`, html,
    text: marketing.renderPlain(d.format === "plain" ? body : marketing.htmlToText(body), sample), fromName: String(d.from_name || "").slice(0, 100),
    attachments, mailboxProvider: provider,
  });
});

// ---- pause / resume / cancel / edit schedule ---------------------------------------------------------------------

/** Where a job picks up after Resume (or after its schedule was edited): status + next_run_at. */
function resumePlan(a, sched, now = Date.now()) {
  const first = schedule.firstRunAt(sched, now);
  const notStarted = !a.started_at || ((a.stats?.sent || 0) + (a.stats?.failed || 0) === 0 && !(a.batch_progress?.current > 0));
  if (sched.mode !== "now" && notStarted && first > now + 5000) return { status: "scheduled", next_run_at: iso(first) };
  // A drip job between batches keeps its rhythm: the next slot after the last batch (never in the past).
  if (sched.mode === "drip" && !sched.legacy && a.batch_progress?.current > 0 && !a.batch_progress.open && a.batch_progress.slot_at) {
    return { status: "in_progress", next_run_at: iso(schedule.nextBatchAt(sched, Date.parse(a.batch_progress.slot_at), now)) };
  }
  return { status: "in_progress", next_run_at: iso(schedule.nextAllowedAt(sched, Math.max(first, now))) };
}

async function auditControl(actionId, a, op, actor, extra = {}) {
  const words = { pause: "paused", resume: "resumed", update_schedule: "changed the schedule of", run_now: "ran the next batch of" };
  if (!words[op]) return;
  const at = Date.now();
  await require("./lib/audit").writeAudit({
    agencyId: a.agency_id || null, subAccountId: a.sub_account_id, actor, action: `bulk_action.${op === "update_schedule" ? "schedule_updated" : op === "run_now" ? "run_now" : `${op}d`}`,
    targetType: "bulk_action", targetId: actionId,
    summary: `${actor?.email || "Someone"} ${words[op]} "${a.title || a.action_name || "Bulk action"}"${extra.schedule ? `: ${extra.schedule}` : ""}`,
    metadata: { bulk_action_id: actionId, type: a.type || null, ...extra },
  }, { id: `${actionId}_${op}_${at}` });
}

async function applyControl(actionId, accountId, op, { data = {}, actor = null } = {}) {
  const ref = db.collection("BulkAction").doc(actionId);
  const snap = await ref.get();
  if (!snap.exists || snap.data().sub_account_id !== accountId) throw new HttpsError("not-found", "Bulk action not found.");
  const a = snap.data();
  const now = new Date().toISOString();
  // Contacts jobs run by bulkJobs.js: cancel, and pause / resume / edit for the ones that run on a schedule.
  if (a.runner === "server") {
    const jobs = require("./bulkJobs");
    if (op === "cancel") return jobs.cancelJob(actionId);
    const res = await jobs.controlScheduledJob(actionId, op, { data, subAccount: await loadSubAccount(accountId) });
    await auditControl(actionId, a, op, actor, res.audit || {});
    return { success: true, ...(res.result || {}) };
  }
  // Run by a browser tab: only that tab can stop it while it works. Once it has gone quiet (the tab was closed or lost
  // its connection) it can be closed from here.
  if (a.runner === "browser") {
    if (op !== "cancel") throw new HttpsError("failed-precondition", "This bulk action can only be cancelled.");
    if (!rec.isRunning(a.status)) throw new HttpsError("failed-precondition", `A ${String(a.status).replace(/_/g, " ")} action cannot be cancelled.`);
    const jobs = require("./bulkJobs");
    if (!(await jobs.closeBrowserJob(actionId, { cancelled: true, staleMs: jobs.BROWSER_CANCEL_AFTER_MS }))) {
      throw new HttpsError("failed-precondition", "This runs in the browser tab that started it. Cancel it from that tab (closing the tab stops it too).");
    }
    return { success: true };
  }
  const sched = schedule.scheduleOf(a);
  if (op === "pause") {
    if (!["scheduled", "in_progress"].includes(a.status)) throw new HttpsError("failed-precondition", `A ${a.status} action cannot be paused.`);
    await ref.update({ status: "paused", paused_from: a.status, paused_reason: "user", paused_at: now, updated_at: now });
  } else if (op === "resume") {
    if (a.status !== "paused") throw new HttpsError("failed-precondition", "Only paused actions can be resumed.");
    const plan = resumePlan(a, sched);
    await ref.update({ ...plan, scheduled_at: plan.status === "scheduled" ? plan.next_run_at : a.scheduled_at || null, paused_reason: null, last_error: null, updated_at: now });
  } else if (op === "update_schedule") {
    // Editing the schedule of a paused job: it stays paused; Resume follows the new schedule.
    if (a.status !== "paused") throw new HttpsError("failed-precondition", "Pause the action before changing its schedule.");
    const next = scheduleFromRequest(data, await loadSubAccount(accountId), { editing: true });
    if (sched.dlt_window) next.dlt_window = sched.dlt_window;
    if (sched.legacy) next.legacy = true; // its rows were never given batch numbers: it keeps counting batches the old way
    // Batches so far (an open one finishes with the rows it already took) + the rest at the new batch size.
    const unassigned = sched.legacy ? (await pendingRows(actionId).count().get()).data().count
      : (await pendingRows(actionId).where("batch", "==", 0).count().get()).data().count;
    const doneBatches = Number(a.batch_progress?.current) || 0;
    const total = doneBatches + (next.mode === "drip" ? schedule.batchCount(unassigned, next.batch_size) : unassigned ? 1 : 0);
    await ref.update({
      schedule: next, ...legacyDeliveryFields(next, schedule.firstRunAt(next)), "batch_progress.total": total,
      "params.mode": next.mode, "params.schedule": schedule.describeSchedule(next), schedule_updated_at: now, updated_at: now,
    });
    await auditControl(actionId, { ...a, sub_account_id: accountId }, op, actor, { schedule: schedule.describeSchedule(next) });
    return { success: true, schedule: next };
  } else if (op === "run_now") {
    // Do the next scheduled / drip run as soon as the scheduler looks (within a minute) instead of waiting.
    if (!["scheduled", "in_progress"].includes(a.status) || sched.mode === "now") throw new HttpsError("failed-precondition", "Only scheduled or drip actions can be run early.");
    const due = new Date(Date.now() - 1000).toISOString();
    await ref.update(a.status === "scheduled" ? { scheduled_at: due, next_run_at: due, updated_at: now } : { next_run_at: due, updated_at: now });
  } else if (op === "cancel") {
    if (!["scheduled", "in_progress", "paused", "preparing"].includes(a.status)) throw new HttpsError("failed-precondition", `A ${a.status} action cannot be cancelled.`);
    await ref.update({
      status: "cancelled", completed_at: now, next_run_at: null, updated_at: now, cancel_requested_at: now, cancellable: false,
      duration_ms: rec.durationMs(a.started_at || a.created_at, now),
    });
    const pending = await pendingRows(actionId).get();
    for (let i = 0; i < pending.docs.length; i += 25) {
      await Promise.all(pending.docs.slice(i, i + 25).map((p) => p.ref.update({ status: "cancelled" })));
    }
    await rec.recordAudit(actionId);
    return { success: true };
  } else {
    throw new HttpsError("invalid-argument", "op must be pause, resume, update_schedule, run_now or cancel.");
  }
  await auditControl(actionId, a, op, actor);
  return { success: true };
}

/** Who may control an action: "edit" in its module (an opportunity job needs Opportunities, not Contacts). */
async function handleControlBulkAction(request) {
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  const actionId = requireString(request.data?.actionId, "actionId");
  const snap = await db.collection("BulkAction").doc(actionId).get();
  const a = snap.exists ? snap.data() : null;
  const moduleName = a && a.sub_account_id === accountId && a.module === "opportunities" ? "opportunities" : "contacts";
  const caller = await requirePermission(request, accountId, moduleName, "edit");
  return applyControl(actionId, accountId, String(request.data?.op || ""), {
    data: request.data || {}, actor: { uid: caller.uid, email: caller.profile?.email || request.auth?.token?.email || null },
  });
}
const controlBulkAction = onCall(handleControlBulkAction);

// ---- schedulers / triggers ---------------------------------------------------

/** Records this engine runs: bulk messages, and jobs left by the old browser-driven version (target_contacts). */
const isMessagingRecord = (a) => a.runner === "messaging"
  || (!a.runner && (["sms", "email", "whatsapp"].includes(a.channel) || (!a.channel && Array.isArray(a.target_contacts))));

/**
 * Every minute: start scheduled message jobs that are due and continue drip / long ones whose next run has arrived
 * (one drip batch per job per run); then the contacts jobs (bulkJobs.js: continue / resume / scheduled batches, close
 * browser-run jobs whose tab is gone, missing audit entries).
 */
async function bulkSchedulerHandler() {
  const deadline = Date.now() + 8 * 60 * 1000;
  const nowIso = new Date().toISOString();
  const [scheduled, running, queued] = await Promise.all(["scheduled", "in_progress", "queued"].map((st) => db.collection("BulkAction").where("status", "==", st).get()));
  const records = [...scheduled.docs, ...running.docs, ...queued.docs].map((d) => ({ id: d.id, ...d.data() }));
  const due = records
    .filter((a) => isMessagingRecord(a) && a.status !== "queued")
    .filter((a) => (a.status === "scheduled" ? (a.next_run_at || a.scheduled_at) <= nowIso : !a.next_run_at || a.next_run_at <= nowIso))
    .filter((a) => !a.lease_until || a.lease_until <= nowIso)
    .sort((x, y) => String(x.next_run_at || x.scheduled_at || "").localeCompare(String(y.next_run_at || y.scheduled_at || "")))
    .slice(0, 10);
  let ran = 0;
  for (const a of due) {
    const left = deadline - Date.now() - 60000;
    if (left < 30000) break;
    const r = await processBulkAction(a.id, { budgetMs: Math.min(RUN_BUDGET_MS, left) });
    if (r.processed) ran++;
  }
  await require("./bulkJobs").schedulerTick({ records, deadline }).catch((err) => console.error("[bulk] jobs tick failed:", err));
  return ran;
}
const bulkActionScheduler = onSchedule({ schedule: "every 1 minutes", timeoutSeconds: 540, memory: "512MiB", secrets: MAILBOX_SECRETS, retryCount: 0 }, bulkSchedulerHandler);

/**
 * Jobs start immediately when they go live (the scheduler would only pick them up within a minute): "send now"
 * message jobs and drip jobs whose first batch is due, and contacts jobs (bulkJobs.js: preparing -> queued).
 */
async function onReadyHandler(event) {
  const before = event.data?.before?.data();
  const after = event.data?.after?.data();
  if (before?.status !== "preparing") return;
  if (after?.runner === "server" && after.status === "queued") {
    await require("./bulkJobs").processJob(event.params.docId);
    return;
  }
  if (after?.status === "in_progress" && isMessagingRecord(after)) await processBulkAction(event.params.docId);
}
const bulkActionOnReady = onDocumentUpdated({ document: "BulkAction/{docId}", timeoutSeconds: 540, memory: "512MiB", secrets: MAILBOX_SECRETS }, onReadyHandler);

module.exports = {
  startBulkMessage, sendBulkTestEmail, controlBulkAction, bulkActionScheduler, bulkActionOnReady,
  handlers: { scheduler: bulkSchedulerHandler, onReady: onReadyHandler, control: handleControlBulkAction },
  createBulkAction, processBulkAction, applyControl, resumePlan, classify, isMessagingRecord, resolveAttachments, cleanActionName,
  SKIP_LABELS, MAX_RECIPIENTS, MAX_ACTION_NAME, CONSENT_STATEMENT,
};
