const { onCall, HttpsError } = require("firebase-functions/v2/https");
const sgMail = require("./lib/sendgrid"); // lazy @sendgrid/mail
const { resolveEmailProvider, determineProvider } = require("./lib/emailProvider");
const twilio = require("twilio");
const { requireActiveUser, requireAccountAccess, requirePermission, requireString } = require("./lib/guard");
const { getEmailSettingsDoc, getTwilioCredDoc } = require("./lib/credentialsStore");
const { enforceRateLimit } = require("./lib/rateLimit");
const { db } = require("./lib/admin");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { FieldValue } = require("firebase-admin/firestore");
const { sendFromMailbox, resolveSendingMailbox, MAILBOX_SECRETS } = require("./mailbox");
const { renderTemplate, loadMergeContext, loadAccountMergeData } = require("./lib/templateRender");
const { deliverSms } = require("./twilioMessaging");
const { instrumentEmail, newToken } = require("./tracking");
const { normalizeAbTest, assignVariants, pickWinner } = require("./growth/abTest");
const { isAdminOf, canReachSubAccount } = require("./lib/guard");
const crypto = require("node:crypto");
const { emailAccountOf } = require("./billing/whoPays");

// ─── constants ───────────────────────────────────────────────────────────────
const EMAIL_RATE_LIMIT = 60;
const SMS_RATE_LIMIT = 60;
const MAX_RECIPIENTS = 2000;
const SEND_CONCURRENCY = 10;
const SENDING_LOCK_MS = 30 * 60 * 1000;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ─── helpers ─────────────────────────────────────────────────────────────────

function isValidEmail(v) {
  return typeof v === "string" && EMAIL_REGEX.test(v.trim());
}

async function getContactsForCampaign(accountId, target) {
  if (!target || target.mode === "all") {
    const snap = await db.collection("Contact").where("sub_account_id", "==", accountId).get();
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  }

  if (target.mode === "tagged") {
    const tag = (target.tag || "").trim().toLowerCase();
    if (!tag) return [];
    const snap = await db.collection("Contact")
      .where("sub_account_id", "==", accountId)
      .get();
    return snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(c => (c.tags || []).some(t => String(t).toLowerCase() === tag));
  }

  if (target.mode === "ids" && Array.isArray(target.contactIds)) {
    const out = [];
    for (const cid of target.contactIds) {
      const snap = await db.collection("Contact").doc(cid).get();
      if (snap.exists && snap.data().sub_account_id === accountId) {
        out.push({ id: snap.id, ...snap.data() });
      }
    }
    return out;
  }

  return [];
}

const escHtml = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/**
 * Email Templates are plain text (typed in a text box), campaigns accept HTML. Plain text dropped into an HTML
 * email loses every line break and shows links as dead text, so plain text is converted: escaped, line breaks
 * kept, bare http(s) links made clickable. Anything that already looks like HTML is left alone.
 */
function toEmailHtml(content) {
  const text = String(content || "");
  if (/<\/?(?:p|div|br|a|b|i|u|strong|em|ul|ol|li|table|thead|tbody|tr|td|th|span|h[1-6]|img|html|body|head|style|font|center|hr|blockquote)\b[^>]*>/i.test(text)) return text;
  const withLinks = escHtml(text).replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g, '<a href="$1">$1</a>');
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;white-space:pre-wrap">${withLinks}</div>`;
}

/**
 * Merge tags in HTML are escaped, so a contact named "<b>x" cannot inject markup into the email.
 * `contactOrContext` is a contact doc or a full merge context (see lib/templateRender loadMergeContext).
 */
function renderHtml(content, contactOrContext) {
  return renderTemplate(content || "", contactOrContext, { escape: escHtml });
}

// One merge-data cache per campaign object (sub-account, custom values, custom fields, trigger links, default
// sender), so a 2000-recipient send loads them once.
const campaignMergeCache = new WeakMap();

function campaignTexts(campaign) {
  return [campaign.content, campaign.subject, campaign.name, campaign.preview_text, campaign.ab_test?.subject_b];
}

function mergeCacheFor(campaign, accountId) {
  let c = campaignMergeCache.get(campaign);
  if (!c) {
    c = { account: {}, users: new Map(), ready: null, sender: null };
    c.ready = loadAccountMergeData(accountId, { texts: campaignTexts(campaign), cache: c.account }).catch(() => null);
    campaignMergeCache.set(campaign, c);
  }
  return c;
}

/** Merge context for one campaign recipient ({{user.*}} = the contact's assigned user, else the sender). */
async function recipientContext(campaign, accountId, contact, sender) {
  const c = mergeCacheFor(campaign, accountId);
  await c.ready;
  return loadMergeContext({
    subAccountId: accountId, contact, texts: campaignTexts(campaign), account: c.account, userCache: c.users,
    fallbackUser: sender && (sender.name || sender.email) ? { name: sender.name || "", email: sender.email || "" } : null,
  });
}

/** Sub-account sender, then agency default sender (cached per campaign). */
async function defaultSenderFor(campaign, accountId) {
  const c = mergeCacheFor(campaign, accountId);
  if (!c.sender) c.sender = require("./email").resolveDefaultSender(accountId).catch(() => ({ name: "", email: "" }));
  return c.sender;
}

/** Rough text alternative for an HTML email (block builder output). */
function htmlToText(html) {
  return String(html || "")
    .replace(/<(style|head)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|h[1-6]|tr|div)>/gi, "\n")
    .replace(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, "$2 ($1)")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function renderPlain(content, contact) {
  return renderTemplate(content || "", contact);
}

const isDnd = (contact, channel) => Boolean(contact?.dnd_settings?.all || contact?.dnd_settings?.[channel]);

async function sendEmailToContact({ campaign, contact, senderEmail, senderName, accountId, senderId, recipientId, unsubToken, settings, subjectOverride }) {
  const to = String(contact.email || "").trim();
  if (!isValidEmail(to)) return { ok: false, reason: "no_valid_email", contactId: contact.id };

  // No sender on the campaign: the sub-account's configured sender, then the agency default.
  const defaults = (!campaign.from_email || !campaign.from_name) ? await defaultSenderFor(campaign, accountId) : {};
  const fromEmail = campaign.from_email || settings?.from_email || defaults.email || "";
  const fromName = campaign.from_name || settings?.sender_name || defaults.name || senderName || "Nirantar CRM";

  const ctx = await recipientContext(campaign, accountId, contact, { name: senderName, email: senderEmail });
  let baseHtml = renderHtml(toEmailHtml(campaign.content || ""), ctx);
  if (campaign.preview_text) baseHtml = `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${escHtml(renderPlain(campaign.preview_text, ctx))}</div>${baseHtml}`;
  const baseText = renderPlain(htmlToText(campaign.content || ""), ctx).trim();
  const subject = renderPlain(subjectOverride || campaign.subject || campaign.name || "", ctx).replace(/[\r\n]+/g, " ").trim() || "(no subject)";
  const { html, text, links } = instrumentEmail({ html: baseHtml, text: baseText, recipientId, unsubToken });

  let result;
  let ticket = null;
  const hooks = require("./billing/hooks");
  // Whose SendGrid account carries it (billing/whoPays.js): only the platform's own key is charged to the wallet.
  const providerAccount = emailAccountOf(settings);
  try {
    // A locked account sends nothing; the wallet only pays for email that goes through the platform's SendGrid,
    // prepaid per message (refused when the wallet cannot cover it, given back when provider refuses it).
    const mailbox = await resolveSendingMailbox(senderId, campaign.mailbox_provider || null);
    if (mailbox) {
      if (hooks.checkNotLocked) await hooks.checkNotLocked(accountId);
      result = await sendFromMailbox(mailbox, { to, subject, html, text, fromName });
    } else {
      const providerType = determineProvider(settings);
      if (providerType === "sendgrid" && !settings?.api_key) {
        throw new Error("No sending mailbox: connect Gmail/Outlook in Settings → Email Synchronization, or configure SendGrid in Settings → Email Services.");
      }
      if (!fromEmail) {
        throw new Error("No verified 'From' email address configured. Set one in Settings → Email Services.");
      }
      if (hooks.checkCanSend) ticket = await hooks.checkCanSend(accountId, { service: "email", account: providerAccount, units: 1, originKey: `cmp:${campaign.id || "x"}:${recipientId || contact.id}:${crypto.randomUUID()}` });

      const provider = resolveEmailProvider(settings);
      const customTags = recipientId
        ? {
            recipient_id: String(recipientId),
            campaign_id: String(campaign.id || ""),
            sub_account_id: String(accountId || ""),
          }
        : undefined;

      const sendRes = await provider.send({
        to,
        from: { email: fromEmail, name: fromName },
        subject,
        html,
        text,
        tags: customTags,
      });
      result = { provider: sendRes.provider, id: sendRes.id };
    }
  } catch (err) {
    if (ticket && hooks.releaseUsage) await hooks.releaseUsage(ticket, "provider_rejected");
    return { ok: false, reason: err.message, contactId: contact.id };
  }

  await db.collection("Activity").add({
    type: "email", title: subject, description: baseText, contact_id: contact.id,
    contact_name: contact.first_name && contact.last_name ? `${contact.first_name} ${contact.last_name}` : to,
    sub_account_id: accountId, owner_email: senderEmail, owner_name: senderName, sender_id: senderId, sender_name: senderName,
    sender_email: senderEmail, from_email: result.from || fromEmail, email_provider: result.provider || "ses",
    status: "sent", direction: "outbound", campaign_id: campaign.id, created_date: new Date().toISOString(),
  });
  // Only email sent through the platform's email service is metered; a connected Gmail / Outlook mailbox
  // sends through the customer's own account (same as one-to-one emails in Conversations).
  if (result.provider === "sendgrid" || result.provider === "ses") {
    await hooks.recordEmail(accountId, 1, result.id || null, { account: providerAccount, ticket });
  }
  return { ok: true, contactId: contact.id, messageId: result.id, links, provider: result.provider || "ses", subject };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SMS_CAMPAIGN_MAX = 400; // 60 texts / minute and a 9 minute function limit

async function sendSmsToContact({ campaign, contact, accountId, sender }) {
  const to = contact.phone;
  if (!to) return { ok: false, reason: "no_phone", contactId: contact.id };
  const ctx = await recipientContext(campaign, accountId, contact, sender);
  const body = renderPlain(campaign.content || "", ctx).trim();
  if (!body) return { ok: false, reason: "Message is empty after merge tags.", contactId: contact.id };

  // deliverSms formats the number (E.164), only accepts a sender number assigned to this sub-account and
  // registers the delivery-status webhook. When the 60/min limit is hit we wait for the next minute.
  let result;
  for (let attempt = 0; ; attempt++) {
    try {
      result = await deliverSms(accountId, { to, message: body.length > 1600 ? `${body.slice(0, 1597)}...` : body });
      break;
    } catch (err) {
      if (err?.code === "resource-exhausted" && attempt < 25) { await sleep(attempt === 0 ? 1000 : 3000); continue; }
      return { ok: false, reason: err?.message || "Send failed", contactId: contact.id };
    }
  }

  const name = sender?.name || "";
  await db.collection("Activity").add({
    type: result.isWhatsApp ? "whatsapp" : "sms",
    title: `SMS sent to ${String(result.formattedTo).replace("whatsapp:", "")}`,
    description: body,
    contact_id: contact.id,
    contact_name: `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || to,
    sub_account_id: accountId,
    owner_email: sender?.email || "", owner_name: name, sender_id: sender?.uid || null, sender_name: name, sender_email: sender?.email || "",
    status: "sent",
    provider_sid: result.sid,
    direction: "outbound",
    campaign_id: campaign.id,
    created_date: new Date().toISOString(),
  });

  return { ok: true, contactId: contact.id, messageId: result.sid };
}


// ─── sending ─────────────────────────────────────────────────────────────────

/** Move a campaign to "sending" exactly once, so a double click / retry / scheduler race cannot send it twice. */
async function claimCampaign(campaignId, accountId) {
  const ref = db.collection("Campaign").doc(campaignId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "Campaign not found.");
    const c = { id: snap.id, ...snap.data() };
    if (c.sub_account_id !== accountId) throw new HttpsError("permission-denied", "Campaign does not belong to this account.");
    // The Campaign collection also holds social-planner posts; only email / SMS campaigns can be sent.
    if (c.type !== "email" && c.type !== "sms") throw new HttpsError("failed-precondition", "Only email and SMS campaigns can be sent.");
    const now = Date.now();
    if (c.status === "sending" && now - Date.parse(c.sending_started_at || 0) < SENDING_LOCK_MS) {
      throw new HttpsError("failed-precondition", "This campaign is already being sent.");
    }
    if (c.status === "completed" || c.status === "active") {
      throw new HttpsError("failed-precondition", "This campaign has already been sent. Duplicate it to send again.");
    }
    tx.update(ref, { status: "sending", sending_started_at: new Date(now).toISOString() });
    return c;
  });
}

/**
 * guard.requirePermission(..., "marketing", "dispatch") for the stored profile of whoever scheduled a campaign: they
 * must still reach the sub-account; its admins pass; anyone else must not be a viewer there and needs
 * marketing.dispatch === true (the sub-account's permissions win over the account-wide ones).
 * `uid` is the Users document id, never a uid field stored on the profile.
 */
function canDispatch(profile, subAccount, uid = null) {
  if (!canReachSubAccount(profile, subAccount, uid)) return false;
  if (isAdminOf({ ...profile, uid }, subAccount.id, subAccount)) return true;
  const scoped = profile.subaccount_access?.[subAccount.id];
  if ((scoped?.role || profile.role) === "viewer") return false;
  const perms = scoped?.permissions?.marketing || profile.permissions?.marketing;
  return perms?.dispatch === true;
}

/**
 * Send one recipient. `ref` is a new CampaignRecipient doc (or a held A/B recipient being released).
 * delivered: SendGrid sends start undelivered - the sendgridEvents webhook flips it on the real "delivered"
 * event. Gmail / Outlook mailbox sends have no delivery webhook, so an accepted send counts as delivered.
 */
async function sendRecipient({ ref, campaign, contact, channel, accountId, sender, settings, variant = null, subjectOverride, existing = false }) {
  const now = new Date().toISOString();
  const unsubToken = newToken();
  const base = {
    campaign_id: campaign.id, sub_account_id: accountId, contact_id: contact.id, channel,
    email: contact.email || null, unsub_token: unsubToken, variant,
    opened: false, clicked: false, delivered: false, bounced: false, unsubscribed: false, spam_reported: false, open_count: 0, click_count: 0,
  };
  if (existing) await ref.update({ ...base, status: "pending" });
  else await ref.set({ ...base, status: "pending", created_at: now });
  let result;
  try {
    result = channel === "sms"
      ? await sendSmsToContact({ campaign, contact, accountId, sender })
      : await sendEmailToContact({ campaign, contact, senderEmail: sender.email, senderName: sender.name, accountId, senderId: sender.uid, recipientId: ref.id, unsubToken, settings, subjectOverride });
  } catch (err) {
    result = { ok: false, reason: err.message, contactId: contact.id };
  }
  const deliveredNow = Boolean(result.ok) && (channel === "sms" || result.provider !== "sendgrid");
  await ref.update({
    status: result.ok ? "sent" : "failed", delivered: deliveredNow, provider: result.provider || (channel === "sms" ? "twilio" : null),
    provider_message_id: result.messageId || null, subject: result.subject || null,
    error: result.reason || null, sent_at: new Date().toISOString(), links: result.links || [],
  });
  return { ok: Boolean(result.ok), delivered: deliveredNow };
}

function eligibleContacts(all, channel) {
  // Who must NOT get it: no address, Do Not Disturb / unsubscribed, duplicates.
  const seen = new Set();
  const eligible = [];
  const skipped = [];
  for (const c of all) {
    const addr = channel === "sms" ? String(c.phone || "").trim() : String(c.email || "").trim().toLowerCase();
    if (!addr) { skipped.push({ contact: c, reason: channel === "sms" ? "no_phone" : "no_valid_email" }); continue; }
    if (isDnd(c, channel)) { skipped.push({ contact: c, reason: channel === "sms" ? "dnd_sms" : "unsubscribed_or_dnd_email" }); continue; }
    if (seen.has(addr)) { skipped.push({ contact: c, reason: "duplicate_address" }); continue; }
    seen.add(addr);
    eligible.push(c);
  }
  return { eligible, skipped };
}

async function runCampaign({ campaign, accountId, sender }) {
  const channel = campaign.type === "sms" ? "sms" : "email";
  const all = await getContactsForCampaign(accountId, campaign.target || { mode: "all" });
  const { eligible, skipped } = eligibleContacts(all, channel);
  if (all.length === 0) throw new HttpsError("failed-precondition", "No contacts to send to.");
  if (eligible.length === 0) throw new HttpsError("failed-precondition", `None of the ${all.length} contacts can be messaged (no address, Do Not Disturb, or duplicates).`);
  if (eligible.length > MAX_RECIPIENTS) throw new HttpsError("failed-precondition", `Campaign exceeds the ${MAX_RECIPIENTS} recipient dispatch limit.`);

  if (channel === "sms" && eligible.length > SMS_CAMPAIGN_MAX) {
    throw new HttpsError("failed-precondition", `SMS campaigns are limited to ${SMS_CAMPAIGN_MAX} contacts per send (texts go out at 60 per minute). Use Contacts → Bulk SMS in drip mode for larger lists.`);
  }
  const settings = channel === "email" ? await getEmailSettingsDoc(accountId) : null;
  const ab = channel === "email" ? normalizeAbTest(campaign.ab_test) : null;
  const groups = ab ? assignVariants(eligible, ab.split_percent) : { A: eligible, B: [], hold: [] };
  const abActive = Boolean(ab && groups.B.length);

  const now = () => new Date().toISOString();
  let sent = 0;
  let failed = 0;
  let delivered = 0;

  const jobs = [
    ...groups.A.map((contact) => ({ contact, variant: abActive ? "A" : null, subjectOverride: null })),
    ...groups.B.map((contact) => ({ contact, variant: "B", subjectOverride: ab?.subject_b })),
  ];
  for (let i = 0; i < jobs.length; i += SEND_CONCURRENCY) {
    await Promise.all(jobs.slice(i, i + SEND_CONCURRENCY).map(async (job) => {
      const r = await sendRecipient({ ref: db.collection("CampaignRecipient").doc(), campaign, channel, accountId, sender, settings, ...job });
      if (r.ok) sent++; else failed++;
      if (r.delivered) delivered++;
    }));

    // Deliverability circuit breaker: auto-pause if campaign bounce rate exceeds 4% after 50 sends
    if (channel === "email" && sent >= 50 && campaign.id) {
      const snap = await db.collection("Campaign").doc(campaign.id).get();
      const bounceCount = snap.data()?.bounce_count || 0;
      if (bounceCount / sent >= 0.04) {
        const ratePercent = ((bounceCount / sent) * 100).toFixed(1);
        require("firebase-functions/logger").warn(`[marketing] Campaign ${campaign.id} paused by circuit breaker: bounce rate ${ratePercent}%`);
        await db.collection("Campaign").doc(campaign.id).update({
          status: "paused",
          paused_reason: "high_bounce_rate_protection",
          last_error: `Bounce rate exceeded safety threshold (${ratePercent}% >= 4.0%). Paused automatically to protect sender reputation.`,
          updated_at: now(),
        });
        break;
      }
    }
  }
  // A/B remainder waits for the winner (campaignAbWinnerScheduler sends it).
  const held = abActive ? groups.hold : [];
  for (const contact of held) {
    await db.collection("CampaignRecipient").add({
      campaign_id: campaign.id, sub_account_id: accountId, contact_id: contact.id, channel, email: contact.email || null,
      status: "held_for_winner", variant: null, created_at: now(),
      opened: false, clicked: false, delivered: false, bounced: false, unsubscribed: false, spam_reported: false, open_count: 0, click_count: 0,
    });
  }
  for (const { contact, reason } of skipped) {
    await db.collection("CampaignRecipient").add({ campaign_id: campaign.id, sub_account_id: accountId, contact_id: contact.id, channel, status: "skipped", error: reason, created_at: now(), opened: false, clicked: false, delivered: false, bounced: false });
  }

  const update = {
    status: sent > 0 ? "completed" : "failed",
    sent_count: FieldValue.increment(sent),
    delivered_count: FieldValue.increment(delivered),
    failed_count: FieldValue.increment(failed),
    skipped_count: skipped.length,
    total_recipients: all.length,
    updated_at: now(),
    last_dispatched_at: now(),
    ...(sent === 0 ? { last_error: "Nothing could be sent - see the recipient errors." } : { last_error: null }),
  };
  if (abActive) {
    const decideAt = new Date(Date.now() + ab.winner_after_hours * 3600000).toISOString();
    update.ab_test = { ...ab, status: sent > 0 ? "testing" : "failed", started_at: now(), decide_at: decideAt, held_count: held.length, sent_a: groups.A.length, sent_b: groups.B.length, winner: null, sender };
    // top-level copies so the scheduler can query them
    update.ab_status = sent > 0 ? "testing" : "failed";
    update.ab_decide_at = decideAt;
  }
  await db.collection("Campaign").doc(campaign.id).update(update);
  return { success: true, total: all.length, sent, failed, skipped: skipped.length, held: held.length, abTest: abActive };
}

/**
 * Finish an A/B subject test: count unique opens per variant, pick the winner and send the held-back
 * recipients with the winning subject. Claims the campaign first so two scheduler runs never both send.
 */
async function sendAbWinner(campaignId, { force = false } = {}) {
  const ref = db.collection("Campaign").doc(campaignId);
  const campaign = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const c = { id: snap.id, ...snap.data() };
    if (c.ab_status !== "testing") return null;
    if (!force && Date.parse(c.ab_decide_at || "") > Date.now()) return null;
    tx.update(ref, { ab_status: "sending_winner", "ab_test.status": "sending_winner" });
    return c;
  });
  if (!campaign) return null;
  const accountId = campaign.sub_account_id;
  const recs = (await db.collection("CampaignRecipient").where("campaign_id", "==", campaignId).get()).docs.map((d) => ({ id: d.id, ref: d.ref, ...d.data() }));
  const stats = { A: { sent: 0, opened: 0 }, B: { sent: 0, opened: 0 } };
  for (const r of recs) {
    if ((r.variant === "A" || r.variant === "B") && r.status === "sent") {
      stats[r.variant].sent++;
      if (r.opened) stats[r.variant].opened++;
    }
  }
  const winner = pickWinner(stats);
  const sender = campaign.ab_test?.sender || {};
  const settings = await getEmailSettingsDoc(accountId);
  let sent = 0;
  let failed = 0;
  let delivered = 0;
  let skipped = 0;
  const held = recs.filter((r) => r.status === "held_for_winner");
  for (let i = 0; i < held.length; i += SEND_CONCURRENCY) {
    await Promise.all(held.slice(i, i + SEND_CONCURRENCY).map(async (r) => {
      // fresh contact: they may have unsubscribed or been deleted while the test ran
      const cs = await db.collection("Contact").doc(r.contact_id).get();
      const contact = cs.exists && cs.data().sub_account_id === accountId ? { id: cs.id, ...cs.data() } : null;
      const reason = !contact ? "contact_deleted" : isDnd(contact, "email") ? "unsubscribed_or_dnd_email" : !isValidEmail(contact.email) ? "no_valid_email" : null;
      if (reason) {
        skipped++;
        await r.ref.update({ status: "skipped", error: reason });
        return;
      }
      const out = await sendRecipient({ ref: r.ref, existing: true, campaign, contact, channel: "email", accountId, sender, settings, variant: winner, subjectOverride: winner === "B" ? campaign.ab_test?.subject_b : null });
      if (out.ok) sent++; else failed++;
      if (out.delivered) delivered++;
    }));
  }
  const now = new Date().toISOString();
  await ref.update({
    ab_status: "done",
    "ab_test.status": "done", "ab_test.winner": winner, "ab_test.stats": stats, "ab_test.decided_at": now,
    sent_count: FieldValue.increment(sent), delivered_count: FieldValue.increment(delivered), failed_count: FieldValue.increment(failed),
    skipped_count: FieldValue.increment(skipped), updated_at: now,
  });
  return { winner, stats, sent, failed, skipped };
}

// ─── callable functions ──────────────────────────────────────────────────────

const dispatchCampaign = onCall({ secrets: MAILBOX_SECRETS, timeoutSeconds: 540, memory: "512MiB" }, async (request) => {
  const campaignId = requireString(request.data?.campaignId, "campaignId");
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  const caller = await requirePermission(request, accountId, "marketing", "dispatch");

  const campaign = await claimCampaign(campaignId, accountId);
  const sender = {
    uid: caller.uid,
    email: caller.profile?.email || request.auth?.token?.email || "",
    name: caller.profile?.display_name || caller.profile?.name || caller.profile?.full_name || request.auth?.token?.name || "",
  };
  try {
    return await runCampaign({ campaign, accountId, sender });
  } catch (err) {
    // nothing was sent: hand the campaign back so it can be fixed and sent again
    await db.collection("Campaign").doc(campaignId).update({ status: campaign.status === "scheduled" ? "scheduled" : "draft", last_error: err.message || "Dispatch failed" }).catch(() => null);
    throw err;
  }
});

async function deliverTestEmail({ accountId, caller, request, subject, html, text, fromName, fromEmail }) {
  const to = caller.profile?.email || request.auth?.token?.email;
  if (!isValidEmail(to)) throw new HttpsError("failed-precondition", "Your account has no email address.");
  await enforceRateLimit("email", accountId, EMAIL_RATE_LIMIT);
  const settings = await getEmailSettingsDoc(accountId);
  const mailbox = await resolveSendingMailbox(caller.uid, null);
  const hooks = require("./billing/hooks");
  const providerAccount = emailAccountOf(settings);
  let ticket = null;
  try {
    if (mailbox) await sendFromMailbox(mailbox, { to, subject, html, text, fromName: fromName || "Nirantar CRM" });
    else {
      const providerType = determineProvider(settings);
      if (providerType === "sendgrid" && !settings?.api_key) throw new Error("No sending mailbox: connect Gmail or Outlook in Settings → Email Synchronization, or configure SendGrid.");
      const resolvedFrom = fromEmail || settings?.from_email;
      if (!resolvedFrom) throw new Error("No verified 'From' email configured. Set one in Settings → Email Services.");

      // A test through the platform's email service is a billable email like any other (prepaid, given back on failure).
      if (hooks.checkCanSend) ticket = await hooks.checkCanSend(accountId, { service: "email", account: providerAccount, units: 1, originKey: `email:test:${crypto.randomUUID()}` });

      const provider = resolveEmailProvider(settings);
      const res = await provider.send({
        to,
        from: { email: resolvedFrom, name: fromName || "Nirantar CRM" },
        subject,
        html,
        text,
      });
      if (hooks.recordEmail) await hooks.recordEmail(accountId, 1, res?.id || null, { account: providerAccount, ticket });
    }
  } catch (err) {
    if (ticket && hooks.releaseUsage) await hooks.releaseUsage(ticket, "provider_rejected");
    throw new HttpsError("failed-precondition", err.message || "Could not send the test.");
  }
  return { success: true, to };
}

const TEST_CONTACT = (email) => ({ id: "", first_name: "Alex", last_name: "Sample", full_name: "Alex Sample", email, phone: "+15551234567", company: "Sample Co", job_title: "Manager" });

/** Test sends: a sample contact, but the real sub-account / custom values / trigger links, and the caller as {{user.*}}. */
async function sampleContext(accountId, caller, request, texts) {
  const email = caller.profile?.email || request.auth?.token?.email || "";
  const p = caller.profile || {};
  return loadMergeContext({
    subAccountId: accountId, contact: TEST_CONTACT(email), texts,
    user: { ...p, email, name: p.display_name || p.name || p.full_name || request.auth?.token?.name || "" },
  });
}

/** Sends the caller a preview of an email campaign (sample contact, no tracking, no stats). */
const sendCampaignTest = onCall({ secrets: MAILBOX_SECRETS }, async (request) => {
  const campaignId = requireString(request.data?.campaignId, "campaignId");
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  const caller = await requirePermission(request, accountId, "marketing", "edit");
  const snap = await db.collection("Campaign").doc(campaignId).get();
  if (!snap.exists || snap.data().sub_account_id !== accountId) throw new HttpsError("not-found", "Campaign not found.");
  const campaign = { id: snap.id, ...snap.data() };
  if (campaign.type !== "email") throw new HttpsError("failed-precondition", "Test sends are for email campaigns.");
  const sample = await sampleContext(accountId, caller, request, campaignTexts(campaign));
  return deliverTestEmail({
    accountId, caller, request,
    subject: `[Test] ${renderPlain(campaign.subject || campaign.name, sample)}`,
    html: renderHtml(toEmailHtml(campaign.content || ""), sample),
    text: renderPlain(htmlToText(campaign.content || ""), sample),
    fromName: campaign.from_name, fromEmail: campaign.from_email,
  });
});

/** Sends the caller a preview of an Email Template, exactly as a workflow would send it (plain text, sample contact). */
const sendTemplateTest = onCall({ secrets: MAILBOX_SECRETS }, async (request) => {
  const templateId = requireString(request.data?.templateId, "templateId");
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  const caller = await requirePermission(request, accountId, "marketing", "edit");
  const snap = await db.collection("EmailTemplate").doc(templateId).get();
  if (!snap.exists || snap.data().sub_account_id !== accountId) throw new HttpsError("not-found", "Template not found.");
  const t = snap.data();
  const sample = await sampleContext(accountId, caller, request, [t.subject, t.name, t.body]);
  // Block-builder templates (body_format "html") are sent as HTML; plain-text ones exactly as a workflow sends them.
  const isHtml = t.body_format === "html";
  const body = renderPlain(t.body || "", sample);
  return deliverTestEmail({
    accountId, caller, request,
    subject: `[Test] ${renderPlain(t.subject || t.name || "", sample).trim() || "(no subject)"}`,
    html: isHtml ? renderHtml(t.body || "", sample) : toEmailHtml(body),
    text: isHtml ? htmlToText(body) : body,
  });
});

/** Sends campaigns whose scheduled time has arrived (checked every minute). */
async function campaignSchedulerHandler() {
  const snap = await db.collection("Campaign").where("status", "==", "scheduled").get();
  const due = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((c) => {
    const t = Date.parse(c.scheduled_at || "");
    return (c.type === "email" || c.type === "sms") && Number.isFinite(t) && t <= Date.now();
  });
  for (const c of due.slice(0, 5)) {
    const fail = (message) => db.collection("Campaign").doc(c.id).update({ status: "failed", last_error: message, updated_at: new Date().toISOString() }).catch(() => null);
    try {
      const ownerSnap = c.owner_uid ? await db.collection("Users").doc(c.owner_uid).get() : null;
      const owner = ownerSnap?.exists ? { id: ownerSnap.id, ...ownerSnap.data() } : null;
      const subSnap = await db.collection("SubAccount").doc(c.sub_account_id).get();
      const subAccount = subSnap.exists ? { id: subSnap.id, ...subSnap.data() } : null;
      if (!owner) { await fail("Scheduled send skipped: the campaign has no sender on record. Open it and send it manually."); continue; }
      if (!canDispatch(owner, subAccount, ownerSnap.id)) { await fail("Scheduled send skipped: the user who scheduled it no longer has permission to send campaigns."); continue; }
      const claimed = await claimCampaign(c.id, c.sub_account_id).catch(() => null);
      if (!claimed) continue; // someone else is already sending it
      try {
        await runCampaign({ campaign: claimed, accountId: c.sub_account_id, sender: { uid: owner.id, email: owner.email || "", name: owner.display_name || owner.name || owner.full_name || "" } });
      } catch (err) {
        await fail(`Scheduled send failed: ${err.message || "unknown error"}`);
      }
    } catch (err) {
      console.error(`[campaignScheduler] ${c.id} crashed:`, err);
      await fail("Scheduled send failed unexpectedly.");
    }
  }
}
const campaignScheduler = onSchedule({ schedule: "every 1 minutes", timeoutSeconds: 540, memory: "512MiB", secrets: MAILBOX_SECRETS, retryCount: 0 }, campaignSchedulerHandler);

const getCampaignStats = onCall(async (request) => {
  const caller = await requireActiveUser(request);
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  const campaignId = request.data?.campaignId;

  if (campaignId) {
    const snap = await db.collection("Campaign").doc(campaignId).get();
    if (!snap.exists) throw new HttpsError("not-found", "Campaign not found.");
    const c = snap.data();
    if (c.sub_account_id !== accountId) throw new HttpsError("permission-denied", "Access denied.");

    const recSnap = await db.collection("CampaignRecipient")
      .where("campaign_id", "==", campaignId)
      .get();

    const recs = recSnap.docs.map(d => d.data());
    return {
      campaign: { id: campaignId, name: c.name, type: c.type, status: c.status },
      total: recs.length,
      sent: recs.filter(r => r.status === "sent" || r.status === "delivered").length,
      delivered: recs.filter(r => r.delivered).length,
      opened: recs.filter(r => r.opened).length,
      clicked: recs.filter(r => r.clicked).length,
      bounced: recs.filter(r => r.bounced).length,
      unsubscribed: recs.filter(r => r.unsubscribed).length,
      failed: recs.filter(r => r.status === "failed").length,
      skipped: recs.filter(r => r.status === "skipped").length,
      spam: recs.filter(r => r.spam_reported).length,
      held: recs.filter(r => r.status === "held_for_winner").length,
      ab_test: c.ab_test ? Object.fromEntries(Object.entries(c.ab_test).filter(([k]) => k !== "sender")) : null,
    };
  }

  // Aggregate across all campaigns
  const campSnap = await db.collection("Campaign").where("sub_account_id", "==", accountId).get();
  const campaigns = campSnap.docs.map(d => ({ id: d.id, ...d.data() }));

  const recSnap = await db.collection("CampaignRecipient")
    .where("sub_account_id", "==", accountId)
    .get();
  const recs = recSnap.docs.map(d => d.data());

  return {
    campaigns: campaigns.length,
    totalSent: recs.filter(r => r.status === "sent" || r.status === "delivered").length,
    totalOpened: recs.filter(r => r.opened).length,
    totalClicked: recs.filter(r => r.clicked).length,
    totalBounced: recs.filter(r => r.bounced).length,
    totalUnsubscribed: recs.filter(r => r.unsubscribed).length,
    totalFailed: recs.filter(r => r.status === "failed").length,
  };
});

module.exports = { handlers: { campaignScheduler: campaignSchedulerHandler }, toEmailHtml, htmlToText, deliverTestEmail, TEST_CONTACT, renderHtml, renderPlain, sendEmailToContact, sendSmsToContact, sendRecipient, eligibleContacts, dispatchCampaign, sendCampaignTest, sendTemplateTest, campaignScheduler, getCampaignStats, runCampaign, sendAbWinner, claimCampaign, canDispatch };
