/**
 * Bulk SMS / bulk email from the Contacts page ("Bulk Actions"), run on the server.
 *
 * Why on the server: the old version looped in the browser, so closing the tab stopped a send, and scheduled /
 * drip sends only ran while someone had the Bulk Actions tab open.
 *
 * Data
 *   BulkAction          one job (the shared record of every bulk operation, see lib/bulkActionRecord.js; runner
 *                       "messaging"): type, title, mode (now | scheduled | drip), status, content, drip settings, stats
 *   CampaignRecipient   one row per contact of the job (bulk: true) - the same collection the open / click /
 *                       unsubscribe endpoints use, so bulk emails are tracked exactly like campaigns
 *
 * Status:  preparing -> scheduled | in_progress -> completed | completed_with_errors | failed   (paused / cancelled
 *          at any time). Counters: stats.processed = sent + failed + skipped, stats.succeeded = sent; delivered /
 *          undelivered / opened / clicked / replied / unsubscribed come in later from the delivery and tracking webhooks.
 * Delivery modes (as in HighLevel): "now" = all at once, "scheduled" = all at one future time,
 *   "drip" = N contacts every X minutes / hours / days, optionally only on chosen weekdays / hours.
 * Contacts who are Do-Not-Disturb / unsubscribed, have no usable address or are duplicates are skipped and counted.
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
const engine = require("./automation/engine");
const marketing = require("./marketing");
const rec = require("./lib/bulkActionRecord");

const MAX_RECIPIENTS = 5000;
const RUN_BUDGET_MS = 6.5 * 60 * 1000; // one worker run; the scheduler continues what is left
const LEASE_MS = 9 * 60 * 1000;
const CONCURRENCY = 5;
const SMS_PER_MINUTE = 45; // keeps headroom under the 60/min chat limit so agents can still text
const EMAIL_PER_MINUTE = 100;
const MAX_BATCH = 10000;
const DAY_MS = 86400000;
const UNIT_MS = { minutes: 60000, hours: 3600000, days: DAY_MS };

const TYPES = { sms: "send_sms", email: "send_email", whatsapp: "send_whatsapp" };
/** Channels that go through Twilio messaging (phone number + text). */
const isPhoneChannel = (channel) => channel === "sms" || channel === "whatsapp";
const CHANNEL_LABEL = { sms: "SMS", email: "Email", whatsapp: "WhatsApp" };

// ---- eligibility ------------------------------------------------------------

const isDnd = (contact, channel) => Boolean(contact?.dnd_settings?.all || contact?.dnd_settings?.[channel]);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Can this contact receive the message on this channel right now? */
function classify(channel, contact) {
  if (!contact) return { ok: false, reason: "contact_not_found" };
  if (isPhoneChannel(channel)) {
    const digits = String(contact.phone || "").replace(/\D/g, "");
    if (digits.length < 7) return { ok: false, reason: "no_phone" };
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
  dnd_sms: "SMS Do Not Disturb",
  dnd_whatsapp: "WhatsApp Do Not Disturb",
  no_valid_email: "No valid email",
  unsubscribed_or_dnd_email: "Unsubscribed / email DND",
  duplicate_address: "Duplicate address",
  contact_not_found: "Contact no longer exists",
};

// ---- delivery settings --------------------------------------------------------

function normalizeDelivery(input, now = Date.now()) {
  const mode = ["now", "scheduled", "drip"].includes(input?.mode) ? input.mode : "now";
  const out = { mode };
  if (mode === "scheduled") {
    const t = Date.parse(input.scheduled_at);
    if (!Number.isFinite(t) || t < now + 30000) throw new HttpsError("invalid-argument", "Pick a send time in the future.");
    if (t > now + 366 * DAY_MS) throw new HttpsError("invalid-argument", "Scheduled time is more than a year away.");
    out.scheduled_at = new Date(t).toISOString();
  }
  const sendOnDays = Array.isArray(input?.send_on_days) ? Array.from(new Set(input.send_on_days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))).sort() : [];
  const timezone = input?.timezone && engine.validTimeZone(input.timezone) ? input.timezone : "UTC";
  const windowStart = /^\d{1,2}:\d{2}$/.test(input?.window_start || "") ? input.window_start : "00:00";
  const windowEnd = /^\d{1,2}:\d{2}$/.test(input?.window_end || "") ? input.window_end : "24:00";
  if (windowStart >= windowEnd && windowEnd !== "24:00") throw new HttpsError("invalid-argument", "The sending window must end after it starts.");
  out.send_on_days = sendOnDays;
  out.window = { start: windowStart, end: windowEnd, timezone };
  if (mode === "drip") {
    const batchQuantity = Math.round(Number(input.batch_quantity));
    const repeatAfter = Math.round(Number(input.repeat_after));
    const repeatUnit = input.repeat_unit;
    if (!(batchQuantity >= 1 && batchQuantity <= MAX_BATCH)) throw new HttpsError("invalid-argument", `Batch quantity must be between 1 and ${MAX_BATCH}.`);
    if (!(repeatAfter >= 1 && repeatAfter <= 999)) throw new HttpsError("invalid-argument", "Repeat after must be at least 1.");
    if (!UNIT_MS[repeatUnit]) throw new HttpsError("invalid-argument", "Repeat unit must be minutes, hours or days.");
    out.drip = { batchQuantity, repeatAfter, repeatUnit };
  }
  return out;
}

/** Sending window as an engine time-window (days + hours + time zone). */
function windowOf(action) {
  const days = action.send_on_days?.length ? action.send_on_days : [0, 1, 2, 3, 4, 5, 6];
  const w = action.window || {};
  const restricted = action.send_on_days?.length || (w.start && w.start !== "00:00") || (w.end && w.end !== "24:00");
  return { enabled: Boolean(restricted), days, start: w.start || "00:00", end: w.end || "24:00", timezone: w.timezone || "UTC" };
}

function nextAllowed(action, fromMs) {
  return engine.nextWindowOpen(windowOf(action), fromMs);
}

// ---- processing ---------------------------------------------------------------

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

async function claim(actionId) {
  const ref = db.collection("BulkAction").doc(actionId);
  const now = Date.now();
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const a = { id: snap.id, ...snap.data() };
    if (a.status !== "scheduled" && a.status !== "in_progress") return null;
    if (a.lease_until && Date.parse(a.lease_until) > now) return null; // someone is processing it
    if (a.status === "scheduled" && !(Date.parse(a.scheduled_at) <= now)) return null;
    if (a.status === "in_progress" && a.next_run_at && Date.parse(a.next_run_at) > now) return null;
    tx.update(ref, { status: "in_progress", lease_until: new Date(now + LEASE_MS).toISOString(), started_at: a.started_at || new Date(now).toISOString() });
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
      await db.collection("BulkAction").doc(actionId).update({ lease_until: null, next_run_at: new Date(Date.now() + 120000).toISOString(), last_error: err?.message || "Could not convert the action" }).catch(() => null);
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

/** The email "campaign" for a bulk action: one object per action, so marketing caches its merge data once. */
const actionCampaigns = new WeakMap();
function campaignFor(action) {
  let camp = actionCampaigns.get(action);
  if (!camp) {
    const c = action.content || {};
    camp = { id: action.id, subject: c.subject, content: c.body, preview_text: c.preview_text, from_name: c.from_name, from_email: c.from_email, mailbox_provider: c.mailbox_provider, name: action.action_name };
    actionCampaigns.set(action, camp);
  }
  return camp;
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
  if (!message) return { ok: false, reason: "Message is empty after merge tags." };
  // WhatsApp goes through the same Twilio helper with a whatsapp: address (it picks the configured WhatsApp sender).
  const to = action.channel === "whatsapp" ? `whatsapp:${String(contact.phone).replace(/^whatsapp:/, "")}` : contact.phone;
  const sent = await deliverSms(action.sub_account_id, { to, from: action.content?.from_number || undefined, message });
  const { sid, status, formattedTo, isWhatsApp } = sent;
  const creatorName = creator?.display_name || creator?.name || creator?.full_name || (creator?.email ? creator.email.split("@")[0] : "Bulk action");
  await db.collection("Activity").add({
    type: isWhatsApp ? "whatsapp" : "sms",
    title: `${isWhatsApp ? "WhatsApp" : "SMS"} Sent to ${String(formattedTo).replace("whatsapp:", "")}`,
    description: message,
    contact_id: contact.id,
    contact_name: `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || contact.phone,
    sub_account_id: action.sub_account_id,
    owner_email: creator?.email || "", owner_name: creatorName, sender_id: action.created_by_uid || null, sender_name: creatorName, sender_email: creator?.email || "",
    status: sent.queued ? "queued" : "sent", provider_sid: sid, direction: "outbound", // queued: promotional MSG91 SMS waiting for 10:00 IST
    ...(sent.provider === "msg91" ? { provider: "msg91", dlt_template_id: sent.dlt?.template_id || null } : {}),
    ...(sent.queued ? { queued_until: sent.send_after || null } : {}),
    automated: true, // a bulk send, not a person replying: it must not mark the customer's message as read
    bulk_action_id: action.id, bulk_recipient_id: recipientId, // lets the delivery webhook update this recipient
    created_date: new Date().toISOString(),
  });
  return { ok: true, messageId: sid, providerStatus: status };
}

/** Sends to one recipient. Returns { outcome: sent | failed | skipped | deferred, reason? }. */
async function sendToRecipient({ action, recipient, creator, settings }) {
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

  await ref.update({ status: "sending", updated_at: new Date().toISOString() }); // if a worker dies now, the row is failed, never resent
  let result;
  try {
    if (isPhoneChannel(action.channel)) {
      result = await sendSmsOne({ action, contact, recipientId: recipient.id, creator });
    } else {
      result = await marketing.sendEmailToContact({
        campaign: campaignFor(action),
        contact, senderEmail: creator?.email || "", senderName: creator?.display_name || creator?.name || creator?.full_name || "",
        accountId: action.sub_account_id, senderId: action.created_by_uid, recipientId: recipient.id, unsubToken: recipient.unsub_token, settings,
      });
    }
  } catch (err) {
    if (err?.code === "resource-exhausted") {
      await ref.update({ status: "pending", updated_at: new Date().toISOString() });
      return { outcome: "deferred" };
    }
    result = { ok: false, reason: err?.message || "Send failed" };
  }

  if (result.ok) {
    // Email through a mailbox (Gmail / Outlook) has no delivery webhook: accepted counts as delivered. SendGrid email
    // and every SMS / WhatsApp are counted delivered by their delivery webhooks instead.
    const deliveredNow = action.channel === "email" && result.provider !== "sendgrid";
    await ref.update({
      status: "sent", sent_at: new Date().toISOString(), delivered: deliveredNow, provider_message_id: result.messageId || null, subject: result.subject || null,
      links: result.links || [], error: null, updated_at: new Date().toISOString(),
    });
    return { outcome: "sent", delivered: deliveredNow };
  }
  await ref.update({ status: "failed", error: result.reason || "Send failed", sent_at: new Date().toISOString(), updated_at: new Date().toISOString() });
  return { outcome: "failed", reason: result.reason };
}

/**
 * Work on one BulkAction: send what is due (everything for now / scheduled jobs, one batch for drip jobs),
 * honouring pause / cancel, the weekday + hour window, the rate limit and the time budget.
 * Returns a small summary (used by tests and logs).
 */
async function processBulkAction(actionId, { budgetMs = RUN_BUDGET_MS } = {}) {
  const action = await claimAndAdopt(actionId);
  if (!action) return { processed: false };
  const ref = db.collection("BulkAction").doc(actionId);
  const started = Date.now();
  const release = (patch) => ref.update({ lease_until: null, ...patch });

  try {
    // Outside the allowed weekdays / hours: wait for the next opening.
    if (!engine.inTimeWindow(windowOf(action), Date.now())) {
      const when = nextAllowed(action, Date.now());
      await release({ next_run_at: when });
      return { processed: true, deferredUntil: when };
    }

    const creatorSnap = action.created_by_uid ? await db.collection("Users").doc(action.created_by_uid).get() : null;
    const creator = creatorSnap?.exists ? { id: creatorSnap.id, ...creatorSnap.data() } : null;
    const settings = action.channel === "email" ? await getEmailSettings(action.sub_account_id) : null;

    // rows left in "sending" by a worker that died: failed, not retried (a retry could double-send)
    const stale = await db.collection("CampaignRecipient").where("campaign_id", "==", actionId).where("status", "==", "sending").get();
    const errors = Array.isArray(action.errors) ? [...action.errors] : [];
    for (const d of stale.docs) {
      const reason = "Interrupted (server restart) - not retried to avoid a duplicate message.";
      await d.ref.update({ status: "failed", error: reason });
      const merged = rec.capErrors(errors, [{ contact_id: d.data().contact_id, label: d.data().contact_name, reason, outcome: "failed" }]);
      errors.splice(0, errors.length, ...merged);
      await ref.update({ "stats.failed": FieldValue.increment(1), "stats.processed": FieldValue.increment(1), errors, error_count: FieldValue.increment(1), updated_at: new Date().toISOString() });
    }

    const limit = action.mode === "drip" ? Math.max(1, Number(action.drip?.batchQuantity) || 10) : Infinity;
    let done = 0;
    let deferred = false;
    let stopped = null; // "paused" | "cancelled"
    const totals = { sent: 0, failed: 0, skipped: 0 };

    while (done < limit && Date.now() - started < budgetMs && !deferred && !stopped) {
      const want = Math.min(limit - done, 40);
      const snap = await db.collection("CampaignRecipient").where("campaign_id", "==", actionId).where("status", "==", "pending").limit(want).get();
      if (snap.empty) break;
      const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));

      for (let i = 0; i < rows.length && !deferred && !stopped; i += CONCURRENCY) {
        const status = await readStatus(actionId);
        if (status === "paused" || status === "cancelled") { stopped = status; break; }
        const chunk = rows.slice(i, i + CONCURRENCY);
        const results = await Promise.all(chunk.map((r) => sendToRecipient({ action, recipient: r, creator, settings }).catch((err) => {
          console.error(`[bulk] ${actionId} recipient ${r.id} crashed:`, err);
          return { outcome: "failed", reason: err?.message || "Unexpected error" };
        })));
        const inc = {};
        const bump = (k) => { inc[`stats.${k}`] = (inc[`stats.${k}`] || 0) + 1; };
        const problems = [];
        results.forEach((r, k) => {
          if (r.outcome === "deferred") { deferred = true; return; }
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
        if (Object.keys(inc).length) {
          await ref.update({
            ...Object.fromEntries(Object.entries(inc).map(([k, v]) => [k, FieldValue.increment(v)])),
            ...(problems.length ? { errors, error_count: FieldValue.increment(problems.length) } : {}),
            updated_at: new Date().toISOString(),
          });
        }
      }
    }

    // wrap up
    const latest = await ref.get();
    const cur = latest.data();
    if (cur.status === "paused" || cur.status === "cancelled") {
      await release({});
      return { processed: true, stopped: cur.status, ...totals };
    }
    const left = await db.collection("CampaignRecipient").where("campaign_id", "==", actionId).where("status", "==", "pending").limit(1).get();
    if (left.empty) {
      const completedAt = new Date().toISOString();
      await release({
        status: rec.finalStatus(cur.stats || {}), completed_at: completedAt, next_run_at: null, cancellable: false, updated_at: completedAt,
        duration_ms: rec.durationMs(cur.started_at || cur.created_at, completedAt),
      });
      await rec.recordAudit(actionId);
      return { processed: true, completed: true, ...totals };
    }
    // more to do: drip waits one interval (inside the allowed window), otherwise continue next minute
    let next;
    if (action.mode === "drip" && !deferred) {
      const interval = (Number(action.drip.repeatAfter) || 1) * (UNIT_MS[action.drip.repeatUnit] || 60000);
      next = nextAllowed(action, Date.now() + interval);
    } else {
      next = new Date(Date.now() + (deferred ? 60000 : 5000)).toISOString();
    }
    await release({ next_run_at: next, ...(action.mode === "drip" && !deferred ? { "drip_config.currentBatch": FieldValue.increment(1) } : {}) });
    return { processed: true, completed: false, nextRunAt: next, ...totals };
  } catch (err) {
    console.error(`[bulk] ${actionId} failed:`, err);
    await release({ next_run_at: new Date(Date.now() + 120000).toISOString(), last_error: err?.message || "Unexpected error" }).catch(() => null);
    return { processed: true, error: err?.message };
  }
}

async function getEmailSettings(accountId) {
  try {
    return await require("./lib/credentialsStore").getEmailSettingsDoc(accountId);
  } catch {
    return null;
  }
}

// ---- starting a job -----------------------------------------------------------

async function createBulkAction({ accountId, caller, data, tokenEmail }) {
  const d = data || {};
  const channel = ["sms", "email", "whatsapp"].includes(d.channel) ? d.channel : null;
  if (!channel) throw new HttpsError("invalid-argument", "channel must be sms, whatsapp or email.");
  // A bulk send is many sends: the same check as one message of this channel (admins here first, then the legacy
  // account-wide switch, viewers, and "Send SMS messages" / "Send emails to contacts").
  const subAccount = await loadSubAccount(accountId);
  assertCanSendMessages({ ...caller.profile, uid: caller.uid }, accountId, channel, subAccount);
  const ids = Array.from(new Set((Array.isArray(d.contactIds) ? d.contactIds : []).map(String).filter(Boolean)));
  if (!ids.length) throw new HttpsError("invalid-argument", "Select at least one contact.");
  if (ids.length > MAX_RECIPIENTS) throw new HttpsError("invalid-argument", `A bulk action can include at most ${MAX_RECIPIENTS} contacts. Split the list.`);
  const delivery = normalizeDelivery(d.delivery);

  const content = {};
  if (channel === "whatsapp") {
    // Bulk WhatsApp also needs the person's own permission to send messages (My Staff > Conversations > "Send SMS messages").
    const guard = require("./lib/guard");
    guard.assertStaffCan({ ...caller.profile, uid: caller.uid }, accountId, "conversations", "send_sms", "send WhatsApp messages", await guard.loadSubAccount(accountId));
  }
  // WhatsApp on the WhatsApp Business Platform (Settings → WhatsApp): a template with its variables, not free text.
  const waTemplate = channel === "whatsapp" ? await require("./conversations/whatsapp/send").bulkTemplateContent(accountId, d) : null;
  if (waTemplate) {
    Object.assign(content, waTemplate);
  } else if (isPhoneChannel(channel)) {
    content.message = requireString(d.message, "message").trim();
    if (content.message.length > 1600) throw new HttpsError("invalid-argument", "Message is too long (max 1600 characters).");
    if (d.from_number) content.from_number = String(d.from_number);
    // MSG91 sub-accounts (India DLT): no Twilio needed, but the text must fit an approved DLT template before the job
    // starts (merge tags fill its variables; each message is checked again when it is sent).
    const dltCheck = channel === "sms" ? await require("./sms/routing").checkSms(accountId, content.message, { draft: true }) : null;
    if (dltCheck && !dltCheck.ok) throw new HttpsError("failed-precondition", `Not started: ${dltCheck.reason}`);
    const cred = dltCheck ? null : await getTwilioCredDoc(accountId);
    if (dltCheck) {
      delete content.from_number; // MSG91 sends from the template's DLT sender header
    } else if (!cred?.account_sid) {
      throw new HttpsError("failed-precondition", "Twilio is not configured. Add it in Settings → Phone Integration.");
    } else if (channel === "whatsapp") {
      if (!cred.whatsapp_number) throw new HttpsError("failed-precondition", "No WhatsApp sender configured. Set a WhatsApp-enabled Twilio number in Settings → WhatsApp.");
    } else if (!cred.default_number && !(cred.assigned_numbers || []).length) {
      throw new HttpsError("failed-precondition", "No phone number is assigned to this sub-account.");
    }
  } else {
    content.subject = requireString(d.subject, "subject").trim().slice(0, 300);
    content.body = requireString(d.body, "body");
    if (content.body.length > 200000) throw new HttpsError("invalid-argument", "Email body is too large.");
    content.preview_text = String(d.preview_text || "").trim().slice(0, 200);
    content.from_name = String(d.from_name || "").trim().slice(0, 100);
    const provider = ["google", "microsoft"].includes(d.mailbox_provider) ? d.mailbox_provider : null;
    if (provider) content.mailbox_provider = provider;
    const mailbox = await resolveSendingMailbox(caller.uid, provider);
    if (provider && !mailbox) throw new HttpsError("failed-precondition", "The selected mailbox is not connected for your account.");
    const settings = await getEmailSettings(accountId);
    if (!mailbox && !(settings?.api_key && settings?.from_email)) {
      throw new HttpsError("failed-precondition", "No sending mailbox. Connect Gmail or Outlook in Settings → Email Synchronization first.");
    }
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
  const name = String(d.action_name || "").trim().slice(0, 100) || `Bulk ${CHANNEL_LABEL[channel]} - ${now.toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
  const actionRef = db.collection("BulkAction").doc();
  const skipped = ids.length - eligible;
  // Contacts that cannot receive it are already "processed" (skipped, with the reason) when the job is created.
  const skipSamples = rows.filter((r) => !r.check.ok).map((r) => ({
    contact_id: r.contactId, label: r.contact ? `${r.contact.first_name || ""} ${r.contact.last_name || ""}`.trim() || r.contact.email || r.contact.phone || "" : "",
    reason: SKIP_LABELS[r.check.reason] || r.check.reason, outcome: "skipped",
  }));
  const base = {
    ...rec.newRecord({
      accountId, agencyId: subAccount?.agency_id || null, type: TYPES[channel], title: name, runner: "messaging", total: ids.length,
      actor: rec.actorOf(caller, tokenEmail), status: "preparing", now: now.toISOString(), params: { channel, mode: delivery.mode },
    }),
    channel, action_name: name, name,
    mode: delivery.mode, scheduled_at: delivery.scheduled_at || null, send_on_days: delivery.send_on_days, window: delivery.window,
    drip: delivery.drip || null, drip_config: delivery.drip ? { batchQuantity: delivery.drip.batchQuantity, repeatAfter: delivery.drip.repeatAfter, repeatUnit: delivery.drip.repeatUnit, currentBatch: 1 } : null,
    content,
    stats: {
      total: ids.length, eligible, processed: skipped, succeeded: 0, sent: 0, delivered: 0, failed: 0, skipped, undelivered: 0,
      opened: 0, clicked: 0, replied: 0, unsubscribed: 0,
    },
    skip_reasons: skipCounts,
    errors: rec.capErrors([], skipSamples), error_count: skipped,
    next_run_at: null, lease_until: null,
  };
  await actionRef.set(base);

  const createdAt = now.toISOString();
  for (let i = 0; i < rows.length; i += 25) {
    await Promise.all(rows.slice(i, i + 25).map((r) => {
      const ref = db.collection("CampaignRecipient").doc();
      const common = {
        campaign_id: actionRef.id, parent_collection: "BulkAction", bulk: true, sub_account_id: accountId, contact_id: r.contactId, channel,
        contact_name: r.contact ? `${r.contact.first_name || ""} ${r.contact.last_name || ""}`.trim() || r.contact.email || r.contact.phone || "" : "",
        email: channel === "email" ? r.contact?.email || null : null, phone: isPhoneChannel(channel) ? r.contact?.phone || null : null,
        opened: false, clicked: false, delivered: false, bounced: false, unsubscribed: false, open_count: 0, click_count: 0, created_at: createdAt,
      };
      return ref.set(r.check.ok ? { ...common, status: "pending", unsub_token: newToken() } : { ...common, status: "skipped", error: r.check.reason });
    }));
  }

  // go live
  const live = { scheduled: { status: "scheduled", next_run_at: delivery.scheduled_at } }[delivery.mode] || { status: "in_progress", next_run_at: nextAllowed({ send_on_days: delivery.send_on_days, window: delivery.window }, Date.now() - 1) };
  await actionRef.update({ ...live, updated_at: new Date().toISOString() });
  await rec.recordAudit(actionRef.id, { actor: { uid: caller.uid, email: caller.profile?.email || tokenEmail || null } });
  return { success: true, actionId: actionRef.id, total: ids.length, eligible, skipped: ids.length - eligible, skippedBy: skipCounts, status: live.status };
}

const startBulkMessage = onCall({ timeoutSeconds: 300, memory: "512MiB", secrets: MAILBOX_SECRETS }, async (request) => {
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  const caller = await requirePermission(request, accountId, "contacts", "edit");
  // My Staff > Contacts > "Perform bulk contact operations".
  const guard = require("./lib/guard");
  guard.assertStaffCan({ ...caller.profile, uid: caller.uid }, accountId, "contacts", "bulk_actions", "run bulk actions", await guard.loadSubAccount(accountId));
  return createBulkAction({ accountId, caller, data: request.data, tokenEmail: request.auth?.token?.email });
});

/** "Send test to me" from the bulk email dialog: sample contact, no tracking, nothing is recorded. */
const sendBulkTestEmail = onCall({ secrets: MAILBOX_SECRETS }, async (request) => {
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  const caller = await requirePermission(request, accountId, "contacts", "edit");
  const subject = requireString(request.data?.subject, "subject").trim().slice(0, 300);
  const body = requireString(request.data?.body, "body");
  const sample = marketing.TEST_CONTACT(caller.profile?.email || request.auth?.token?.email || "");
  const preview = String(request.data?.preview_text || "").trim().slice(0, 200);
  let html = marketing.renderHtml(marketing.toEmailHtml(body), sample);
  if (preview) html = `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${preview.replace(/[<>&]/g, "")}</div>${html}`;
  return marketing.deliverTestEmail({
    accountId, caller, request, subject: `[Test] ${marketing.renderPlain(subject, sample)}`, html,
    text: marketing.renderPlain(body.replace(/<[^>]+>/g, ""), sample), fromName: String(request.data?.from_name || "").slice(0, 100),
  });
});

// ---- pause / resume / cancel -------------------------------------------------

async function applyControl(actionId, accountId, op) {
  const ref = db.collection("BulkAction").doc(actionId);
  const snap = await ref.get();
  if (!snap.exists || snap.data().sub_account_id !== accountId) throw new HttpsError("not-found", "Bulk action not found.");
  const a = snap.data();
  const now = new Date().toISOString();
  // Contacts jobs run by bulkJobs.js: cancel only (a worker that is on a chunk stops after it).
  if (a.runner === "server") {
    if (op !== "cancel") throw new HttpsError("failed-precondition", "This bulk action can only be cancelled.");
    return require("./bulkJobs").cancelJob(actionId);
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
  if (op === "pause") {
    if (!["scheduled", "in_progress"].includes(a.status)) throw new HttpsError("failed-precondition", `A ${a.status} action cannot be paused.`);
    await ref.update({ status: "paused", paused_from: a.status, updated_at: now });
  } else if (op === "resume") {
    if (a.status !== "paused") throw new HttpsError("failed-precondition", "Only paused actions can be resumed.");
    const backToScheduled = a.paused_from === "scheduled" && Date.parse(a.scheduled_at) > Date.now() && !a.started_at;
    await ref.update(backToScheduled ? { status: "scheduled", next_run_at: a.scheduled_at, updated_at: now } : { status: "in_progress", next_run_at: now, updated_at: now });
  } else if (op === "run_now") {
    // Do the next scheduled / drip run as soon as the scheduler looks (within a minute) instead of waiting.
    if (!["scheduled", "in_progress"].includes(a.status) || a.mode === "now") throw new HttpsError("failed-precondition", "Only scheduled or drip actions can be run early.");
    const due = new Date(Date.now() - 1000).toISOString();
    await ref.update(a.status === "scheduled" ? { scheduled_at: due, next_run_at: due, updated_at: now } : { next_run_at: due, updated_at: now });
  } else if (op === "cancel") {
    if (!["scheduled", "in_progress", "paused", "preparing"].includes(a.status)) throw new HttpsError("failed-precondition", `A ${a.status} action cannot be cancelled.`);
    await ref.update({
      status: "cancelled", completed_at: now, next_run_at: null, updated_at: now, cancel_requested_at: now, cancellable: false,
      duration_ms: rec.durationMs(a.started_at || a.created_at, now),
    });
    const pending = await db.collection("CampaignRecipient").where("campaign_id", "==", actionId).where("status", "==", "pending").get();
    for (let i = 0; i < pending.docs.length; i += 25) {
      await Promise.all(pending.docs.slice(i, i + 25).map((p) => p.ref.update({ status: "cancelled" })));
    }
    await rec.recordAudit(actionId);
  } else {
    throw new HttpsError("invalid-argument", "op must be pause, resume, run_now or cancel.");
  }
  return { success: true };
}

const controlBulkAction = onCall(async (request) => {
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  await requirePermission(request, accountId, "contacts", "edit");
  return applyControl(requireString(request.data?.actionId, "actionId"), accountId, String(request.data?.op || ""));
});

// ---- schedulers / triggers ---------------------------------------------------

/** Records this engine runs: bulk messages, and jobs left by the old browser-driven version (target_contacts). */
const isMessagingRecord = (a) => a.runner === "messaging"
  || (!a.runner && (["sms", "email", "whatsapp"].includes(a.channel) || (!a.channel && Array.isArray(a.target_contacts))));

/**
 * Every minute: start scheduled message jobs that are due and continue drip / long ones whose next run has arrived;
 * then the contacts jobs (bulkJobs.js: continue / resume, close browser-run jobs whose tab is gone, missing audit entries).
 */
async function bulkSchedulerHandler() {
  const deadline = Date.now() + 8 * 60 * 1000;
  const nowIso = new Date().toISOString();
  const [scheduled, running, queued] = await Promise.all(["scheduled", "in_progress", "queued"].map((st) => db.collection("BulkAction").where("status", "==", st).get()));
  const records = [...scheduled.docs, ...running.docs, ...queued.docs].map((d) => ({ id: d.id, ...d.data() }));
  const due = records
    .filter((a) => isMessagingRecord(a) && a.status !== "queued")
    .filter((a) => (a.status === "scheduled" ? a.scheduled_at <= nowIso : !a.next_run_at || a.next_run_at <= nowIso))
    .slice(0, 5);
  for (const a of due) await processBulkAction(a.id);
  await require("./bulkJobs").schedulerTick({ records, deadline }).catch((err) => console.error("[bulk] jobs tick failed:", err));
  return due.length;
}
const bulkActionScheduler = onSchedule({ schedule: "every 1 minutes", timeoutSeconds: 540, memory: "512MiB", secrets: MAILBOX_SECRETS, retryCount: 0 }, bulkSchedulerHandler);

/**
 * Jobs start immediately when they go live (the scheduler would only pick them up within a minute): "send now"
 * message jobs, and contacts jobs (bulkJobs.js: preparing -> queued).
 */
async function onReadyHandler(event) {
  const before = event.data?.before?.data();
  const after = event.data?.after?.data();
  if (before?.status !== "preparing") return;
  if (after?.runner === "server" && after.status === "queued") {
    await require("./bulkJobs").processJob(event.params.docId);
    return;
  }
  if (after?.status === "in_progress" && after.mode !== "scheduled" && isMessagingRecord(after)) await processBulkAction(event.params.docId);
}
const bulkActionOnReady = onDocumentUpdated({ document: "BulkAction/{docId}", timeoutSeconds: 540, memory: "512MiB", secrets: MAILBOX_SECRETS }, onReadyHandler);

module.exports = {
  startBulkMessage, sendBulkTestEmail, controlBulkAction, bulkActionScheduler, bulkActionOnReady,
  handlers: { scheduler: bulkSchedulerHandler, onReady: onReadyHandler },
  createBulkAction, processBulkAction, applyControl, classify, normalizeDelivery, windowOf, nextAllowed, isMessagingRecord, SKIP_LABELS, MAX_RECIPIENTS,
};
