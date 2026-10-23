const { onCall, HttpsError } = require("firebase-functions/v2/https");
const sgMail = require("@sendgrid/mail");
const twilio = require("twilio");
const { requireActiveUser, requireAccountAccess, requirePermission, requireString } = require("./lib/guard");
const { getEmailSettingsDoc, getTwilioCredDoc } = require("./lib/credentialsStore");
const { enforceRateLimit } = require("./lib/rateLimit");
const { db } = require("./lib/admin");
const { sendFromMailbox, resolveSendingMailbox, MAILBOX_SECRETS } = require("./mailbox");

// ─── constants ───────────────────────────────────────────────────────────────
const EMAIL_RATE_LIMIT = 60;
const SMS_RATE_LIMIT = 60;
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

function resolveMergeTags(content, contact) {
  if (!content) return content;
  const fn = contact.first_name || "";
  const ln = contact.last_name || "";
  const full = `${fn} ${ln}`.trim();
  const email = contact.email || "";
  const phone = contact.phone || "";
  return content
    .replace(/\{\{first_name\}\}/gi, fn)
    .replace(/\{\{last_name\}\}/gi, ln)
    .replace(/\{\{full_name\}\}/gi, full)
    .replace(/\{\{contact\.email\}\}/gi, email)
    .replace(/\{\{contact\.phone\}\}/gi, phone);
}

async function sendEmailToContact({ campaign, contact, senderEmail, senderName, accountId, senderId }) {
  const to = contact.email;
  if (!to || !isValidEmail(to)) {
    return { ok: false, reason: "no_valid_email", contactId: contact.id };
  }

  const settings = await getEmailSettingsDoc(accountId);
  const fromEmail = campaign.from_email || settings?.from_email || "no-reply@example.com";
  const fromName = campaign.from_name || settings?.sender_name || "Nirantar CRM";

  let html = campaign.content || "";
  let text = html.replace(/<[^>]+>/g, "").trim();
  html = resolveMergeTags(html, contact);
  text = resolveMergeTags(text, contact);

  let result;
  try {
    const mailbox = await resolveSendingMailbox(senderId, null);
    if (mailbox) {
      result = await sendFromMailbox(mailbox, {
        to,
        subject: campaign.subject || campaign.name,
        html,
        text,
        fromName: fromName,
      });
    } else {
      const apiKey = settings?.api_key;
      if (!apiKey) throw new Error("No SendGrid API key configured.");
      sgMail.setApiKey(apiKey);
      const [res] = await sgMail.send({
        to,
        from: { email: fromEmail, name: fromName },
        subject: (campaign.subject || campaign.name).trim(),
        html,
        text,
      });
      result = { provider: "sendgrid", id: res?.headers?.["x-message-id"] };
    }
  } catch (err) {
    return { ok: false, reason: err.message, contactId: contact.id };
  }

  await db.collection("Activity").add({
    type: "email",
    title: campaign.subject || campaign.name,
    description: text,
    contact_id: contact.id,
    contact_name: contact.first_name && contact.last_name ? `${contact.first_name} ${contact.last_name}` : to,
    sub_account_id: accountId,
    owner_email: senderEmail,
    owner_name: senderName,
    sender_id: senderId,
    sender_name: senderName,
    sender_email: senderEmail,
    from_email: fromEmail,
    email_provider: result.provider || "sendgrid",
    status: "sent",
    direction: "outbound",
    created_date: new Date().toISOString(),
  });

  return { ok: true, contactId: contact.id, messageId: result.id };
}

async function sendSmsToContact({ campaign, contact, accountId }) {
  const to = contact.phone;
  if (!to) {
    return { ok: false, reason: "no_phone", contactId: contact.id };
  }

  const cred = await getTwilioCredDoc(accountId);
  if (!cred?.account_sid) throw new HttpsError("failed-precondition", "Twilio not configured.");

  const client = twilio(cred.account_sid.trim(), (cred.auth_token || "").trim(), { timeout: 15000 });
  // Only send from a number assigned to this sub-account; never fall back to
  // the shared account's cached phone_numbers list.
  const senderNumber = cred.default_number || (cred.assigned_numbers || [])[0];
  if (!senderNumber) throw new HttpsError("failed-precondition", "No Twilio phone number assigned to this sub-account.");

  let body = resolveMergeTags(campaign.content || "", contact);
  if (body.length > 1600) body = body.slice(0, 1597) + "...";

  let result;
  try {
    result = await client.messages.create({
      to,
      from: senderNumber,
      body,
    });
  } catch (err) {
    return { ok: false, reason: err.message, contactId: contact.id };
  }

  await db.collection("Activity").add({
    type: "sms",
    title: `SMS sent to ${to}`,
    description: body,
    contact_id: contact.id,
    contact_name: `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || to,
    sub_account_id: accountId,
    owner_email: "",
    sender_id: null,
    sender_name: "",
    sender_email: "",
    from_email: senderNumber,
    status: "sent",
    provider_sid: result.sid,
    direction: "outbound",
    created_date: new Date().toISOString(),
  });

  return { ok: true, contactId: contact.id, messageId: result.sid };
}

// ─── callable functions ──────────────────────────────────────────────────────

const dispatchCampaign = onCall({ secrets: MAILBOX_SECRETS }, async (request) => {
  const campaignId = requireString(request.data?.campaignId, "campaignId");
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  const caller = await requirePermission(request, accountId, "marketing", "dispatch");

  const campaignSnap = await db.collection("Campaign").doc(campaignId).get();
  if (!campaignSnap.exists) {
    throw new HttpsError("not-found", "Campaign not found.");
  }
  const campaign = { id: campaignSnap.id, ...campaignSnap.data() };
  if (campaign.sub_account_id !== accountId) {
    throw new HttpsError("permission-denied", "Campaign does not belong to this account.");
  }

  const contacts = await getContactsForCampaign(accountId, campaign.target || { mode: "all" });
  if (contacts.length === 0) {
    throw new HttpsError("failed-precondition", "No contacts to send to.");
  }
  if (contacts.length > 500) {
    throw new HttpsError("failed-precondition", "Campaign exceeds the 500 recipient dispatch limit.");
  }

  await enforceRateLimit(campaign.type === "sms" ? "sms" : "email", accountId, 60, contacts.length);

  const senderEmail = caller.profile?.email || request.auth?.token?.email || "";
  const senderName = caller.profile?.display_name ||
    caller.profile?.name ||
    caller.profile?.full_name ||
    request.auth?.token?.name ||
    request.auth?.token?.displayName ||
    "";

  let sent = 0, failed = 0;
  const recipients = [];

  for (const contact of contacts) {
    let result;
    if (campaign.type === "sms") {
      result = await sendSmsToContact({ campaign, contact, accountId });
    } else {
      result = await sendEmailToContact({ campaign, contact, senderEmail, senderName, accountId, senderId: caller.uid });
    }

    recipients.push({
      contact_id: result.contactId,
      status: result.ok ? "sent" : "failed",
      provider_message_id: result.messageId || null,
      error: result.reason || null,
      sent_at: new Date().toISOString(),
      opened: false,
      clicked: false,
      delivered: result.ok,
      bounced: false,
    });

    if (result.ok) sent++;
    else failed++;
  }

  // Batch-write recipients
  const batch = db.batch();
  recipients.forEach((r) => {
    const ref = db.collection("CampaignRecipient").doc();
    batch.set(ref, { campaign_id: campaign.id, sub_account_id: accountId, ...r });
  });
  await batch.commit();

  // Update campaign document
  await db.collection("Campaign").doc(campaign.id).update({
    status: "active",
    sent_count: (campaign.sent_count || 0) + sent,
    delivered_count: (campaign.delivered_count || 0) + sent,
    failed_count: (campaign.failed_count || 0) + failed,
    total_recipients: contacts.length,
    updated_at: new Date().toISOString(),
    last_dispatched_at: new Date().toISOString(),
  });

  return {
    success: true,
    total: contacts.length,
    sent,
    failed,
  };
});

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
      failed: recs.filter(r => r.status === "failed").length,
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
    totalFailed: recs.filter(r => r.status === "failed").length,
  };
});

module.exports = { dispatchCampaign, getCampaignStats };
