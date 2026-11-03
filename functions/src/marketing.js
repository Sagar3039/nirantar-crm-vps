const { onCall, HttpsError } = require("firebase-functions/v2/https");
const sgMail = require("@sendgrid/mail");
const twilio = require("twilio");
const { requireActiveUser, requireAccountAccess, requirePermission, requireString } = require("./lib/guard");
const { getEmailSettingsDoc, getTwilioCredDoc } = require("./lib/credentialsStore");
const { enforceRateLimit } = require("./lib/rateLimit");
const { db } = require("./lib/admin");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { FieldValue } = require("firebase-admin/firestore");
const { sendFromMailbox, resolveSendingMailbox, MAILBOX_SECRETS } = require("./mailbox");
const { renderTemplate } = require("./lib/templateRender");
const { deliverSms } = require("./twilioMessaging");
const { instrumentEmail, newToken } = require("./tracking");
const { isPlatformAdmin, isAgencyOwner, assignedSubaccountsOf } = require("./lib/guard");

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

/** Merge tags in HTML are escaped, so a contact named "<b>x" cannot inject markup into the email. */
function renderHtml(content, contact) {
  const safe = { ...contact };
  for (const k of Object.keys(safe)) if (typeof safe[k] === "string" && k !== "id") safe[k] = escHtml(safe[k]);
  return renderTemplate(content || "", safe);
}

function renderPlain(content, contact) {
  return renderTemplate(content || "", contact);
}

const isDnd = (contact, channel) => Boolean(contact?.dnd_settings?.all || contact?.dnd_settings?.[channel]);

async function sendEmailToContact({ campaign, contact, senderEmail, senderName, accountId, senderId, recipientId, unsubToken, settings }) {
  const to = String(contact.email || "").trim();
  if (!isValidEmail(to)) return { ok: false, reason: "no_valid_email", contactId: contact.id };

  const fromEmail = campaign.from_email || settings?.from_email || "";
  const fromName = campaign.from_name || settings?.sender_name || senderName || "Nirantar CRM";

  let baseHtml = renderHtml(toEmailHtml(campaign.content || ""), contact);
  if (campaign.preview_text) baseHtml = `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${escHtml(renderPlain(campaign.preview_text, contact))}</div>${baseHtml}`;
  const baseText = renderPlain(String(campaign.content || "").replace(/<[^>]+>/g, ""), contact).trim();
  const subject = renderPlain(campaign.subject || campaign.name || "", contact).trim() || "(no subject)";
  const { html, text, links } = instrumentEmail({ html: baseHtml, text: baseText, recipientId, unsubToken });

  let result;
  try {
    const mailbox = await resolveSendingMailbox(senderId, campaign.mailbox_provider || null);
    if (mailbox) {
      result = await sendFromMailbox(mailbox, { to, subject, html, text, fromName });
    } else {
      const apiKey = settings?.api_key;
      if (!apiKey || !fromEmail) throw new Error("No sending mailbox: connect Gmail/Outlook in Settings → Email Synchronization, or configure SendGrid with a from address.");
      sgMail.setApiKey(apiKey);
      const [res] = await sgMail.send({ to, from: { email: fromEmail, name: fromName }, subject, html, text });
      result = { provider: "sendgrid", id: res?.headers?.["x-message-id"] };
    }
  } catch (err) {
    return { ok: false, reason: err.message, contactId: contact.id };
  }

  await db.collection("Activity").add({
    type: "email", title: subject, description: baseText, contact_id: contact.id,
    contact_name: contact.first_name && contact.last_name ? `${contact.first_name} ${contact.last_name}` : to,
    sub_account_id: accountId, owner_email: senderEmail, owner_name: senderName, sender_id: senderId, sender_name: senderName,
    sender_email: senderEmail, from_email: result.from || fromEmail, email_provider: result.provider || "sendgrid",
    status: "sent", direction: "outbound", campaign_id: campaign.id, created_date: new Date().toISOString(),
  });
  await require("./billing/hooks").recordEmail(accountId, 1, result.id || null);
  return { ok: true, contactId: contact.id, messageId: result.id, links };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SMS_CAMPAIGN_MAX = 400; // 60 texts / minute and a 9 minute function limit

async function sendSmsToContact({ campaign, contact, accountId, sender }) {
  const to = contact.phone;
  if (!to) return { ok: false, reason: "no_phone", contactId: contact.id };
  const body = renderPlain(campaign.content || "", contact).trim();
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

function canDispatch(profile, subAccount) {
  if (!profile || (profile.status || "active") !== "active" || !subAccount) return false;
  if (isPlatformAdmin(profile)) return true;
  if (!subAccount.agency_id || profile.agency_id !== subAccount.agency_id) return false;
  if (isAgencyOwner(profile)) return true;
  if (profile.role === "viewer") return false;
  if (!assignedSubaccountsOf(profile).includes(subAccount.id)) return false;
  return profile.role === "sub_account_admin" || profile.permissions?.marketing?.dispatch === true;
}

async function runCampaign({ campaign, accountId, sender }) {
  const channel = campaign.type === "sms" ? "sms" : "email";
  const all = await getContactsForCampaign(accountId, campaign.target || { mode: "all" });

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
  if (all.length === 0) throw new HttpsError("failed-precondition", "No contacts to send to.");
  if (eligible.length === 0) throw new HttpsError("failed-precondition", `None of the ${all.length} contacts can be messaged (no address, Do Not Disturb, or duplicates).`);
  if (eligible.length > MAX_RECIPIENTS) throw new HttpsError("failed-precondition", `Campaign exceeds the ${MAX_RECIPIENTS} recipient dispatch limit.`);

  if (channel === "sms" && eligible.length > SMS_CAMPAIGN_MAX) {
    throw new HttpsError("failed-precondition", `SMS campaigns are limited to ${SMS_CAMPAIGN_MAX} contacts per send (texts go out at 60 per minute). Use Contacts → Bulk SMS in drip mode for larger lists.`);
  }
  const settings = channel === "email" ? await getEmailSettingsDoc(accountId) : null;

  const now = () => new Date().toISOString();
  let sent = 0;
  let failed = 0;

  const sendOne = async (contact) => {
    const ref = db.collection("CampaignRecipient").doc();
    const unsubToken = newToken();
    const base = {
      campaign_id: campaign.id, sub_account_id: accountId, contact_id: contact.id, channel,
      email: contact.email || null, unsub_token: unsubToken,
      opened: false, clicked: false, delivered: false, bounced: false, unsubscribed: false, open_count: 0, click_count: 0,
    };
    await ref.set({ ...base, status: "pending", created_at: now() });
    let result;
    try {
      result = channel === "sms"
        ? await sendSmsToContact({ campaign, contact, accountId, sender })
        : await sendEmailToContact({ campaign, contact, senderEmail: sender.email, senderName: sender.name, accountId, senderId: sender.uid, recipientId: ref.id, unsubToken, settings });
    } catch (err) {
      result = { ok: false, reason: err.message, contactId: contact.id };
    }
    await ref.update({
      status: result.ok ? "sent" : "failed", delivered: Boolean(result.ok), provider_message_id: result.messageId || null,
      error: result.reason || null, sent_at: now(), links: result.links || [],
    });
    if (result.ok) sent++; else failed++;
  };

  for (let i = 0; i < eligible.length; i += SEND_CONCURRENCY) {
    await Promise.all(eligible.slice(i, i + SEND_CONCURRENCY).map(sendOne));
  }
  for (const { contact, reason } of skipped) {
    await db.collection("CampaignRecipient").add({ campaign_id: campaign.id, sub_account_id: accountId, contact_id: contact.id, channel, status: "skipped", error: reason, created_at: now(), opened: false, clicked: false, delivered: false, bounced: false });
  }

  await db.collection("Campaign").doc(campaign.id).update({
    status: sent > 0 ? "completed" : "failed",
    sent_count: FieldValue.increment(sent),
    delivered_count: FieldValue.increment(sent),
    failed_count: FieldValue.increment(failed),
    skipped_count: skipped.length,
    total_recipients: all.length,
    updated_at: now(),
    last_dispatched_at: now(),
    ...(sent === 0 ? { last_error: "Nothing could be sent - see the recipient errors." } : { last_error: null }),
  });
  return { success: true, total: all.length, sent, failed, skipped: skipped.length };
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
  try {
    if (mailbox) await sendFromMailbox(mailbox, { to, subject, html, text, fromName: fromName || "Nirantar CRM" });
    else {
      if (!settings?.api_key || !(fromEmail || settings?.from_email)) throw new Error("No sending mailbox: connect Gmail or Outlook in Settings → Email Synchronization.");
      sgMail.setApiKey(settings.api_key);
      await sgMail.send({ to, from: { email: fromEmail || settings.from_email, name: fromName || "Nirantar CRM" }, subject, html, text });
    }
  } catch (err) {
    throw new HttpsError("failed-precondition", err.message || "Could not send the test.");
  }
  return { success: true, to };
}

const TEST_CONTACT = (email) => ({ id: "", first_name: "Alex", last_name: "Sample", full_name: "Alex Sample", email, phone: "+15551234567", company: "Sample Co", job_title: "Manager" });

/** Sends the caller a preview of an email campaign (sample contact, no tracking, no stats). */
const sendCampaignTest = onCall({ secrets: MAILBOX_SECRETS }, async (request) => {
  const campaignId = requireString(request.data?.campaignId, "campaignId");
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  const caller = await requirePermission(request, accountId, "marketing", "edit");
  const snap = await db.collection("Campaign").doc(campaignId).get();
  if (!snap.exists || snap.data().sub_account_id !== accountId) throw new HttpsError("not-found", "Campaign not found.");
  const campaign = { id: snap.id, ...snap.data() };
  if (campaign.type !== "email") throw new HttpsError("failed-precondition", "Test sends are for email campaigns.");
  const sample = TEST_CONTACT(caller.profile?.email || request.auth?.token?.email || "");
  return deliverTestEmail({
    accountId, caller, request,
    subject: `[Test] ${renderPlain(campaign.subject || campaign.name, sample)}`,
    html: renderHtml(toEmailHtml(campaign.content || ""), sample),
    text: renderPlain(String(campaign.content || "").replace(/<[^>]+>/g, ""), sample),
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
  const sample = TEST_CONTACT(caller.profile?.email || request.auth?.token?.email || "");
  const body = renderPlain(t.body || "", sample);
  return deliverTestEmail({
    accountId, caller, request,
    subject: `[Test] ${renderPlain(t.subject || t.name || "", sample).trim() || "(no subject)"}`,
    html: toEmailHtml(body), text: body,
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
      if (!canDispatch(owner, subAccount)) { await fail("Scheduled send skipped: the user who scheduled it no longer has permission to send campaigns."); continue; }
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

module.exports = { handlers: { campaignScheduler: campaignSchedulerHandler }, toEmailHtml, deliverTestEmail, TEST_CONTACT, renderHtml, renderPlain, sendEmailToContact, sendSmsToContact, dispatchCampaign, sendCampaignTest, sendTemplateTest, campaignScheduler, getCampaignStats, runCampaign, claimCampaign, canDispatch };
