const { onCall, HttpsError } = require("firebase-functions/v2/https");
const https = require("https");
const { resolveSender, clearSenderCache, providerAccountUnavailable, loadContext, platformInTestMode, DEFAULT_SENDER_NAME, NOT_READY } = require("./lib/emailSender");
const { SesV2EmailProvider } = require("./lib/emailProvider");
const { requireActiveUser, requireAccountAccess, requireString } = require("./lib/guard");
const { getEmailSettingsDoc, upsertEmailSettingsDoc, agencyIdForKey } = require("./lib/credentialsStore");
const { enforceRateLimit } = require("./lib/rateLimit");
const { MAILBOX_SECRETS, resolveSendingMailbox, sendFromMailbox } = require("./mailbox");
const { db } = require("./lib/admin");
const crypto = require("node:crypto");
const { isChannelDnd, dndRefusalMessage, cleanAttachments, replyRouteToken, buildReplyToAddress } = require("./conversations/helpers");

const EMAIL_RATE_LIMIT_PER_MINUTE = 60;

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isValidEmail(value) {
  return typeof value === "string" && EMAIL_REGEX.test(value.trim());
}

const escHtml = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/**
 * Who a sub-account's email comes from when the message itself names nobody (workflow email step, campaign, membership
 * welcome, ...): { name, email, replyTo, hasSendGrid, hasEmailProvider, problem }. email is "" when nothing can send.
 */
async function resolveDefaultSender(subAccountId, { subAccount = null } = {}) {
  const sender = await resolveSender(subAccountId, { subAccount });
  return { name: sender.fromName, email: sender.fromEmail, replyTo: sender.replyTo, hasSendGrid: sender.ready, hasEmailProvider: sender.ready, problem: sender.problem };
}

/**
 * Extra message headers a caller may add (e.g. List-Unsubscribe from workflow emails): names of letters, digits and
 * dashes, no From / To / Subject-style headers, values without CR / LF.
 */
const RESERVED_HEADER = /^(from|to|cc|bcc|subject|reply-to|sender|date|message-id|mime-version|content-.*|return-path|received|dkim-signature)$/i;
function cleanMailHeaders(headers) {
  const out = {};
  if (!headers || typeof headers !== "object") return out;
  for (const [k, v] of Object.entries(headers).slice(0, 20)) {
    const key = String(k || "").trim();
    if (!/^[A-Za-z0-9-]{1,76}$/.test(key) || RESERVED_HEADER.test(key)) continue;
    const value = String(v ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 2000);
    if (value) out[key] = value;
  }
  return out;
}

/**
 * The PLATFORM's own sender (AWS SES set up in Platform Settings > Email): { provider, from_email, sender_name, reply_to }
 * or null when the platform cannot send. `test_mode`: AWS delivers only to verified addresses so far. One-time credential links only ever travel through it: whoever controls a
 * sub-account's or agency's own account can read what goes through that account.
 */
async function platformEmailSettings() {
  const sender = await resolveSender(null, { platform: true });
  if (!sender.ready) return null;
  return { provider: sender.provider, from_email: sender.fromEmail, sender_name: sender.fromName, reply_to: sender.replyTo, test_mode: await platformInTestMode() };
}

/**
 * Sends one email (the default way for every Cloud Function; lib/emailSender.js decides the account and the From address).
 * `headers`: extra message headers (see cleanMailHeaders), e.g. List-Unsubscribe.
 * `disableTracking`: no click / open tracking for this message, so links are sent exactly as given (sign-in links must
 * never pass through a click-tracking redirect).
 * `platformSender`: send with the platform's own account instead of the sub-account's / agency's - REQUIRED for anything
 * carrying a one-time credential (password link, sign-in link, login code) and for mail from the platform itself.
 * `subAccountId` and `from` are then ignored (no tenant settings, no tenant billing); `senderName` still shows.
 * `tags` / `category`: come back with delivery events ("password_reset", "booking", "campaign", ...).
 */
async function sendEmailInternal({ to, cc, bcc, subject, text, html, subAccountId: requestedAccountId, from: requestedFrom, replyTo, senderName, attachments, headers, disableTracking = false, platformSender = false, tags = null, category = "" }) {
  const recipientList = Array.isArray(to) ? to : [to];
  const invalidRecipients = recipientList.filter((addr) => !isValidEmail(addr));
  if (invalidRecipients.length > 0) {
    throw new Error(`Invalid recipient email address: ${invalidRecipients.join(", ")}`);
  }
  const cleanList = (v) => (Array.isArray(v) ? v : typeof v === "string" ? [v.trim()] : []).filter(isValidEmail);
  const cleanCc = cleanList(cc);
  const cleanBcc = cleanList(bcc);
  if (replyTo && !isValidEmail(replyTo)) {
    throw new Error(`Invalid reply-to address: ${replyTo}`);
  }
  const subAccountId = platformSender ? null : requestedAccountId || null;
  if (requestedFrom && !platformSender && !isValidEmail(requestedFrom)) {
    throw new Error(`The provided "from" address (${requestedFrom}) is not a valid email.`);
  }

  const sender = await resolveSender(subAccountId, { platform: platformSender, from: platformSender ? null : requestedFrom, senderName });
  if (!sender.ready) throw Object.assign(new Error(sender.problem), { code: "not_ready", userMessage: sender.problem, keyOwner: "workspace" });

  // Locked / paused accounts send nothing; on the platform's account the email is prepaid here (refused when the wallet
  // cannot cover it) and given back if the provider refuses it.
  const billed = recipientList.length;
  const hooks = subAccountId ? require("./billing/hooks") : null;
  const ticket = hooks ? await hooks.checkCanSend(subAccountId, { service: "email", account: sender.account, units: billed, originKey: `email:${crypto.randomUUID()}` }) : null;

  let result;
  try {
    result = await sender.send({
      to: recipientList,
      cc: cleanCc,
      bcc: cleanBcc,
      replyTo,
      subject: subject.trim(),
      html: html || `<div style="font-family: sans-serif; line-height: 1.6; color: #333;">${escHtml(text || "").replace(/\n/g, "<br/>")}</div>`,
      text: text || undefined,
      headers: cleanMailHeaders(headers),
      disableTracking,
      attachments,
      category,
      tags: { ...(requestedAccountId && requestedAccountId !== subAccountId ? { requested_account_id: requestedAccountId } : {}), ...(tags || {}) },
    });
  } catch (err) {
    if (ticket) await hooks.releaseUsage(ticket, "provider_rejected");
    throw err;
  }
  if (hooks) await hooks.recordEmail(subAccountId, billed, result.id, { account: sender.account, ticket });
  return { success: true, id: result.id, provider: result.provider, from: result.from, to: recipientList };
}

/** Domain that receives contacts' replies ("" when replies can't come back). */
function inboundEmailDomain() {
  return require("./conversations/inboundDomain").getInboundDomain();
}

/**
 * Reply-To address that routes a contact's reply back into this sub-account's inbox:
 * reply+<token>@<inbound domain>, where EmailReplyRoute/<token> = { sub_account_id, contact_id }. Returns null
 * (no Reply-To added) when inbound email is not configured.
 */
async function replyToForContact(accountId, contactId) {
  const domain = await inboundEmailDomain();
  if (!domain || !accountId || !contactId) return null;
  const token = replyRouteToken(accountId, contactId, process.env.INBOUND_EMAIL_WEBHOOK_KEY || "");
  await db.collection("EmailReplyRoute").doc(token).set(
    { sub_account_id: accountId, contact_id: contactId, updated_at: new Date().toISOString() },
    { merge: true }
  );
  return buildReplyToAddress(token, domain);
}

function senderIdentity(sender, data) {
  const senderEmail = sender?.profile?.email || sender?.token?.email || "";
  const senderName = data.senderName ||
    sender?.profile?.display_name ||
    sender?.profile?.name ||
    sender?.profile?.full_name ||
    sender?.token?.name ||
    sender?.token?.displayName ||
    (senderEmail ? senderEmail.split("@")[0] : "Agent");
  const senderPhoto = data.senderPhoto || sender?.profile?.photo_url || sender?.token?.picture || "";
  return { senderEmail, senderName, senderPhoto };
}

/**
 * Sends one user-composed email and writes its outbound Activity (the ONLY place that records it - the browser
 * does not write a second copy). Shared by the sendEmail callable and the scheduled-send job.
 *
 * `sender` = { uid, profile, token } of the sender. `scopedAccountId` must already be access-checked (or null when a
 * personal mailbox send has no sub-account). Refuses when the contact has email DND (or global DND) on.
 *
 * Routing:
 *   - If the sender has synchronized a Gmail / Outlook mailbox (see mailbox.js), the email goes through that
 *     provider's API and the From address is that mailbox. `mailboxProvider` ("google" | "microsoft") picks one.
 *   - Otherwise (or with `transport: "workspace"`; "sendgrid" is its old name) it goes through the workspace's email
 *     account, with a reply+<token>@<inbound domain> Reply-To when inbound email is configured.
 */
async function performEmailSend(scopedAccountId, sender, data = {}) {
  const { to, from, cc, bcc, mailboxProvider, transport } = data;
  let { subject, text, html } = data;
  let { replyTo } = data;

  requireString(to, "to");
  requireString(subject, "subject");
  let attachments = [];
  if (data.attachments !== undefined && data.attachments !== null) {
    if (!scopedAccountId) throw new HttpsError("invalid-argument", "subAccountId is required to send attachments.");
    try {
      attachments = cleanAttachments(data.attachments, scopedAccountId);
    } catch (err) {
      throw new HttpsError("invalid-argument", err.message);
    }
  }
  if (!text && !html && !attachments.length) {
    throw new HttpsError("invalid-argument", "Provide text or html content.");
  }

  const recipientList = Array.isArray(to) ? to : [to];
  const invalidRecipients = recipientList.filter((addr) => !isValidEmail(addr));
  if (invalidRecipients.length > 0) {
    throw new HttpsError("invalid-argument", `Invalid recipient email address: ${invalidRecipients.join(", ")}`);
  }
  if (replyTo && !isValidEmail(replyTo)) {
    throw new HttpsError("invalid-argument", `Invalid reply-to address: ${replyTo}`);
  }
  if (subject.trim().length > 200) {
    throw new HttpsError("invalid-argument", "Subject is too long (max 200 characters).");
  }

  // The contact (for DND + linking): the given contactId if it belongs to this sub-account, else by email address.
  let contact = null;
  if (scopedAccountId) {
    if (data.contactId) {
      const snap = await db.collection("Contact").doc(String(data.contactId)).get();
      if (snap.exists && snap.data().sub_account_id === scopedAccountId) contact = { id: snap.id, ...snap.data() };
    }
    if (!contact && recipientList.length === 1) {
      const snap = await db.collection("Contact")
        .where("sub_account_id", "==", scopedAccountId)
        .where("email", "==", String(recipientList[0]).trim())
        .limit(1)
        .get();
      if (!snap.empty) contact = { id: snap.docs[0].id, ...snap.docs[0].data() };
    }
  }
  if (contact && isChannelDnd(contact, "email")) {
    throw new HttpsError("failed-precondition", dndRefusalMessage(contact, "email"));
  }

  // Merge tags ({{contact.*}}, {{custom_values.*}}, {{location.*}}, {{user.*}}, {{trigger_link.*}}, ...) are rendered here,
  // with the same shared renderer as workflows and campaigns. {{user.*}} = the contact's assigned user, else the sender.
  if ([subject, text, html].some((v) => typeof v === "string" && v.includes("{{"))) {
    const { loadMergeContext, renderTemplate } = require("./lib/templateRender");
    const { isAgencyDefaultKey } = require("./lib/guard");
    const profile = sender?.profile || {};
    const ctx = await loadMergeContext({
      subAccountId: scopedAccountId && !isAgencyDefaultKey(scopedAccountId) ? scopedAccountId : null,
      contact,
      fallbackUser: { ...profile, email: profile.email || sender?.token?.email || "", name: profile.display_name || profile.name || profile.full_name || sender?.token?.name || "" },
      texts: [subject, text, html],
    });
    subject = renderTemplate(subject, ctx).replace(/[\r\n]+/g, " ").trim() || subject;
    if (text) text = renderTemplate(text, ctx);
    if (html) html = renderTemplate(html, ctx, { escape: escHtml });
  }

  const senderId = sender?.uid || null;
  const mailbox = transport === "sendgrid" || transport === "workspace" ? null : await resolveSendingMailbox(senderId, mailboxProvider || null);

  // The workspace's email account needs the workspace: tenant scope, sender domain and billing come from it.
  if (!mailbox && !scopedAccountId) {
    throw new HttpsError("invalid-argument", "subAccountId is required when sending from the workspace's email account.");
  }

  await enforceRateLimit("email", scopedAccountId || senderId, EMAIL_RATE_LIMIT_PER_MINUTE);

  const { senderEmail, senderName, senderPhoto } = senderIdentity(sender, data);
  const files = attachments.length ? await require("./conversations/storage").loadAttachmentFiles(attachments) : [];

  // Replies to workspace mail come back through inbound email; replies to Gmail/Outlook mail land in that mailbox and
  // are picked up by the mailbox poll, so only workspace mail gets the routing Reply-To.
  if (!mailbox && !replyTo && contact) {
    try {
      replyTo = (await replyToForContact(scopedAccountId, contact.id)) || undefined;
    } catch (err) {
      console.warn("[sendEmail] could not create reply route:", err.message);
    }
  }

  // Our answer lands in the contact's thread. The Activity's id travels with the email, so delivery events find it.
  const headers = contact && scopedAccountId ? await require("./conversations/emailThread").threadHeadersFor(scopedAccountId, contact.id, subject) : {};
  const activityRef = db.collection("Activity").doc();
  try {
    const result = mailbox
      ? await sendFromMailbox(mailbox, { to: recipientList, subject, text, html, replyTo, fromName: senderName, attachments: files, headers })
      : await sendEmailInternal({
          to,
          cc,
          bcc,
          subject,
          text,
          html,
          subAccountId: scopedAccountId,
          from,
          replyTo,
          attachments: files,
          headers,
          category: "conversation",
          tags: { message_ref: activityRef.id },
        });

    await activityRef.set({
      type: "email",
      title: subject.trim(),
      description: text || require("./mailbox").htmlToText(html) || "",
      contact_id: contact?.id || data.contactId || null,
      contact_name: contact ? (`${contact.first_name || ""} ${contact.last_name || ""}`.trim() || contact.name || recipientList.join(", ")) : recipientList.join(", "),
      contact_email: recipientList.join(", "),
      sub_account_id: scopedAccountId || null,
      owner_email: senderEmail,
      owner_name: senderName,
      sender_id: senderId,
      sender_name: senderName,
      sender_email: senderEmail,
      sender_photo: senderPhoto,
      from_email: result.from || null, // actual From address the recipient saw
      email_provider: result.provider, // "google" | "microsoft" | "ses" | "sendgrid"
      ...(result.id ? { provider_message_id: String(result.id) } : {}),
      ...(replyTo ? { reply_to: replyTo } : {}),
      ...(attachments.length ? { attachments: attachments.map(({ path, url, name, content_type, size }) => ({ path, url, name, content_type, size })) } : {}),
      ...(data.scheduledMessageId ? { scheduled_message_id: String(data.scheduledMessageId) } : {}),
      status: "sent",
      direction: "outbound",
      created_date: new Date().toISOString(),
    });

    // Audit log (Settings > Audit Logs): "Message Sent" by the person who sent it.
    if (scopedAccountId) await require("./audit/events").messageSent({ accountId: scopedAccountId, caller: sender, channel: "email", to: recipientList.join(", "), contact, activityId: activityRef.id });
    return { ...result, activityId: activityRef.id };
  } catch (err) {
    // Mailbox (Gmail/Outlook) errors are already user-facing HttpsErrors.
    if (err instanceof HttpsError) throw err;
    if (err.userMessage) throw new HttpsError(err.keyOwner === "platform" ? "unavailable" : "failed-precondition", err.userMessage);
    throw new HttpsError("invalid-argument", err.message || "Failed to send email");
  }
}

/** Callable: sends a user-composed email (see performEmailSend). Returns { success, id, from, to, provider, activityId }. */
const sendEmail = onCall({ secrets: MAILBOX_SECRETS }, async (request) => {
  const { profile } = await requireActiveUser(request);
  const { scheduledMessageId, ...data } = request.data || {}; // only the scheduler may stamp a schedule id

  // Use the id the guard returns: for an agency owner "agency_default" is
  // remapped to their own agency's record (never the platform-level one).
  let scopedAccountId = data.subAccountId || null;
  if (scopedAccountId) {
    scopedAccountId = await requireAccountAccess(request, scopedAccountId);
    const guard = require("./lib/guard");
    if (!guard.isAgencyDefaultKey(scopedAccountId)) {
      // Viewers are read-only; staff need Conversations > "Send emails to contacts".
      guard.assertStaffCan({ ...profile, uid: request.auth.uid }, scopedAccountId, "conversations", "send_email", "send emails", await guard.loadSubAccount(scopedAccountId));
    }
  }
  return performEmailSend(scopedAccountId, { uid: request.auth?.uid || null, profile, token: request.auth?.token }, data);
});

/** Which account a workspace sends with today, for the settings screens. Never returns a key. */
async function emailStatus(accountKey) {
  const ctx = await loadContext(accountKey || null, null);
  const sender = await resolveSender(accountKey || null);
  const guard = require("./lib/guard");
  const own = !accountKey || accountKey === "agency_default" ? ctx.platform : guard.isAgencyDefaultKey(accountKey) ? ctx.agency : ctx.own;
  const ownLevel = sender.level === "own" || (ctx.agencyKey === accountKey && sender.level === "agency") || (!accountKey && sender.level === "platform");
  const mode = !sender.provider ? "none" : ownLevel && accountKey ? (sender.provider === "ses" ? "own_ses" : "own_sendgrid") : "platform";
  let domain = null;
  const domains = require("./lib/emailDomains");
  const name = own?.ses?.identity_domain || own?.domain || domains.normalizeDomain(own?.from_email || "");
  if (accountKey && name) {
    const claim = await domains.getClaim(name).catch(() => null);
    if (claim && claim.owner_key === accountKey) domain = { name, verified: Boolean(claim.verified), dkim_status: claim.dkim_status || null, records: [] };
  }
  return {
    provider: sender.provider || "ses",
    mode,
    level: sender.level, // whose account carries the mail: "own" | "agency" | "platform"
    connected: sender.ready,
    inherited: Boolean(accountKey) && mode === "platform",
    platform_available: Boolean(require("./lib/emailProvider").platformProvider(ctx.platform) && ctx.platform?.from_email),
    from_email: own?.from_email || "",
    sender_name: own?.sender_name || sender.fromName,
    reply_to: own?.reply_to || "",
    effective_from: sender.fromEmail,
    effective_name: sender.fromName,
    effective_reply_to: sender.replyTo,
    problem: sender.problem,
    has_sendgrid_key: Boolean(own?.api_key),
    domain,
    ses: own?.ses ? {
      auth_mode: own.ses.access_key_id ? "byo_keys" : own.ses.auth_mode || "platform_managed",
      region: own.ses.region || SesV2EmailProvider.DEFAULT_REGION,
      identity_domain: own.ses.identity_domain || "",
      has_custom_keys: Boolean(own.ses.access_key_id),
    } : null,
  };
}

const REGION = /^[a-z]{2}(-gov)?-[a-z]+-\d$/;

/** SES fields a person may save, checked; blank ones are left out (keep what is saved). */
function cleanSesFields(ses = {}) {
  const text = (v) => (typeof v === "string" ? v.trim() : "");
  const out = {};
  const key = text(ses.access_key_id);
  const secret = text(ses.secret_access_key);
  const region = text(ses.region);
  if (key && !/^[A-Z0-9]{16,128}$/.test(key)) throw new HttpsError("invalid-argument", "That does not look like an AWS access key ID.");
  if (secret && !/^[A-Za-z0-9/+=]{30,128}$/.test(secret)) throw new HttpsError("invalid-argument", "That does not look like an AWS secret access key.");
  if (Boolean(key) !== Boolean(secret) && key) throw new HttpsError("invalid-argument", "Enter the secret access key that belongs to this access key ID.");
  if (region && !REGION.test(region)) throw new HttpsError("invalid-argument", "Choose an AWS region.");
  if (key) out.access_key_id = key;
  if (secret) out.secret_access_key = secret;
  if (region) out.region = region;
  if (text(ses.configuration_set)) out.configuration_set = text(ses.configuration_set).slice(0, 64);
  if (text(ses.auth_mode)) out.auth_mode = text(ses.auth_mode).slice(0, 40);
  if (text(ses.identity_domain)) out.identity_domain = text(ses.identity_domain).toLowerCase().slice(0, 253);
  return out;
}

/**
 * Saves a workspace's or agency's email settings. Fields left blank keep their saved value, and keys are never sent back.
 * `mode`: "platform" (the default account, saved keys stay but are not used) | "own_ses" | "own_sendgrid".
 */
const saveEmailSettings = onCall(async (request) => {
  await requireActiveUser(request);
  const { subAccountId, provider, mode, api_key, from_email, sender_name, reply_to, ses } = request.data || {};
  const requestedId = requireString(subAccountId, "subAccountId");
  const accountId = await requireAccountAccess(request, requestedId);
  // The sending key and address are account settings: admins only (agency-level keys: the agency owner,
  // which requireAccountAccess already enforces for those).
  const guard = require("./lib/guard");
  if (!guard.isAgencyDefaultKey(accountId) && accountId !== "validate") await guard.requireSubAccountAdmin(request, accountId);

  for (const [label, value] of [["From address", from_email], ["Reply-to address", reply_to]]) {
    if (value?.trim() && !isValidEmail(value.trim())) throw new HttpsError("invalid-argument", `${label}: "${value}" isn't a valid email address.`);
  }

  const patch = { from_email: from_email?.trim().toLowerCase(), sender_name: sender_name?.trim().slice(0, 100) };
  if (typeof reply_to === "string") patch.reply_to = reply_to.trim().toLowerCase();
  if (ses && typeof ses === "object") patch.ses = cleanSesFields(ses);
  if (api_key?.trim()) patch.api_key = api_key.trim();
  const wanted = ["platform", "own_ses", "own_sendgrid"].includes(mode) ? mode
    : provider === "sendgrid" ? "own_sendgrid"
      : provider === "ses" ? (patch.ses?.access_key_id || patch.ses?.auth_mode === "byo_keys" ? "own_ses" : patch.ses?.auth_mode === "platform_managed" ? "platform" : null)
        : null;
  if (wanted === "platform") patch.mode = "platform";
  else if (wanted) {
    patch.mode = "own";
    patch.provider = wanted === "own_ses" ? "ses" : "sendgrid";
  }

  await upsertEmailSettingsDoc(accountId, patch, await agencyIdForKey(accountId));
  clearSenderCache();
  return { success: true, ...(await emailStatus(accountId)) };
});

/** Status only - never returns the API key or secret key itself. */
const getEmailStatus = onCall(async (request) => {
  await requireActiveUser(request);
  const { subAccountId } = request.data || {};
  let accountKey = null;
  if (subAccountId) {
    accountKey = await requireAccountAccess(request, subAccountId);
  } else {
    // No account named = the platform's own sender settings: platform admins only.
    await require("./lib/guard").requirePlatformAdmin(request);
  }
  return emailStatus(accountKey);
});

/** Callable: one test email from this workspace's sender. Admins only, a few per minute. */
const sendTestEmail = onCall(async (request) => {
  const caller = await requireActiveUser(request);
  const accountId = await requireAccountAccess(request, requireString(request.data?.subAccountId, "subAccountId"));
  const guard = require("./lib/guard");
  if (!guard.isAgencyDefaultKey(accountId)) await guard.requireSubAccountAdmin(request, accountId);
  const to = String(request.data?.to || caller.profile?.email || request.auth?.token?.email || "").trim();
  if (!isValidEmail(to)) throw new HttpsError("invalid-argument", "Enter the email address the test should go to.");
  await enforceRateLimit("email_test", accountId, 5);
  try {
    const r = await sendEmailInternal({
      to, subAccountId: accountId, category: "test", subject: "Test email",
      text: "This is a test email. If you can read it, email sending works for this workspace.",
    });
    return { sent: true, id: r.id, to, provider: r.provider, from: r.from };
  } catch (err) {
    throw new HttpsError("failed-precondition", err.userMessage || err.message || "Could not send the test email.");
  }
});

/**
 * Verifies a saved (or just-typed) SendGrid API key actually works,
 * without sending a real email - used by Settings' "Test Connection"
 * button. Hits SendGrid's own account-info endpoint.
 */
const validateSendGridKey = onCall(async (request) => {
  await requireActiveUser(request);
  const { subAccountId, api_key } = request.data || {};
  let accountKey = subAccountId;
  if (subAccountId) {
    accountKey = await requireAccountAccess(request, subAccountId);
  } else {
    // No account named = the platform's own SendGrid key (and a free key checker otherwise): platform admins only.
    await require("./lib/guard").requirePlatformAdmin(request);
  }

  let apiKey = api_key?.trim();
  if (!apiKey) {
    const settings = await getEmailSettingsDoc(accountKey);
    apiKey = settings?.api_key || null;
  }
  if (!apiKey) {
    throw new HttpsError("invalid-argument", "No SendGrid API key to test - enter one first.");
  }

  const result = await new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: "api.sendgrid.com",
        path: "/v3/user/account",
        method: "GET",
        headers: { Authorization: `Bearer ${apiKey}` },
        timeout: 10000,
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => resolve({ statusCode: res.statusCode, body: data }));
      }
    );
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("Request to SendGrid timed out")));
    req.end();
  });

  if (result.statusCode === 200) {
    return { valid: true };
  }
  if (result.statusCode === 401 || result.statusCode === 403) {
    throw new HttpsError("failed-precondition", "SendGrid rejected this API key - check it's correct and has at least 'Read' account access.");
  }
  throw new HttpsError("unavailable", `Could not verify SendGrid key (HTTP ${result.statusCode}).`);
});

/**
 * Checks AWS keys (typed, or the workspace's saved ones) and reads that account's sending limits and sandbox status.
 * Only ever the workspace's own keys: the platform's account is checked by platform admins (platformEmail).
 */
const validateSesCredentials = onCall(async (request) => {
  await requireActiveUser(request);
  const { subAccountId, access_key_id, secret_access_key, region } = request.data || {};
  const accountId = await requireAccountAccess(request, requireString(subAccountId, "subAccountId"));
  const guard = require("./lib/guard");
  if (!guard.isAgencyDefaultKey(accountId) && accountId !== "validate") await guard.requireSubAccountAdmin(request, accountId);
  const typed = cleanSesFields({ access_key_id, secret_access_key, region });
  const saved = typed.access_key_id || accountId === "validate" ? null : (await require("./lib/credentialsStore").getEmailSettingsExact(accountId))?.ses;
  const keys = typed.access_key_id ? typed : saved;
  if (!keys?.access_key_id || !keys?.secret_access_key) throw new HttpsError("invalid-argument", "Enter the AWS keys to test first.");
  const provider = new SesV2EmailProvider({ accessKeyId: keys.access_key_id, secretAccessKey: keys.secret_access_key, region: typed.region || keys.region });
  const result = await provider.validateCredentials();
  if (!result.valid) throw new HttpsError("failed-precondition", `AWS did not accept these keys: ${result.error}`);
  return result;
});

/** The account a workspace's domain is verified on: its own AWS account, else the platform's. */
async function domainAccount(request, subAccountId) {
  await requireActiveUser(request);
  const accountId = await requireAccountAccess(request, requireString(subAccountId, "subAccountId"));
  const guard = require("./lib/guard");
  if (!guard.isAgencyDefaultKey(accountId) && accountId !== "validate") await guard.requireSubAccountAdmin(request, accountId);
  const sender = await resolveSender(accountId);
  if (sender.provider !== "ses") throw new HttpsError("failed-precondition", sender.account === "customer" ? "This workspace sends with its own SendGrid account: verify the domain there." : NOT_READY);
  return { accountId, sender, client: sender.client() };
}

const awsProblem = (err) => {
  if (err instanceof HttpsError) return err;
  const info = require("./lib/sesProvider").explainSesError(err);
  if (info.code === "credentials") return new HttpsError("failed-precondition", "The connected AWS account does not allow adding domains. Ask its owner to add the domain in AWS SES.");
  return new HttpsError("internal", "AWS did not answer as expected. Try again in a moment.");
};

/** Callable: starts verifying a workspace's domain and returns the DNS records to add. */
const createEmailIdentity = onCall(async (request) => {
  const { accountId, sender, client } = await domainAccount(request, request.data?.subAccountId);
  const domains = require("./lib/emailDomains");
  const domain = domains.requireDomain(request.data?.domainOrEmail);
  try {
    if (sender.account === "customer") {
      const identity = await client.createEmailIdentity(domain);
      await upsertEmailSettingsDoc(accountId, { ses: { identity_domain: domain } }, await agencyIdForKey(accountId));
      clearSenderCache();
      return { identity: domain, name: domain, verified: identity.verified, verifiedForSendingStatus: identity.verified, dkim_status: identity.dkimStatus, dkimAttributes: identity.dkimAttributes, records: [...identity.records, domains.dmarcRecord(domain)] };
    }
    const { platform } = await loadContext(null, null);
    const reserved = String(platform?.from_email || "").split("@")[1] || "";
    if (reserved && (domain === reserved || domain.endsWith(`.${reserved}`))) throw new HttpsError("permission-denied", `${domain} is the platform's own domain.`);
    await enforceRateLimit("email_domain", accountId, 6);
    const claim = await domains.claimDomain(domain, { ownerKey: accountId, agencyId: await agencyIdForKey(accountId), uid: request.auth.uid });
    await client.createEmailIdentity(domain);
    await upsertEmailSettingsDoc(accountId, { domain }, await agencyIdForKey(accountId));
    const status = await domains.checkDomain(claim, client);
    clearSenderCache();
    return { identity: domain, ...status, verifiedForSendingStatus: status.verified };
  } catch (err) {
    throw awsProblem(err);
  }
});

/** Callable: where a workspace's domain stands now, with its DNS records. Only a domain this workspace added. */
const getEmailIdentityStatus = onCall(async (request) => {
  const { accountId, sender, client } = await domainAccount(request, request.data?.subAccountId);
  const domains = require("./lib/emailDomains");
  const own = await require("./lib/credentialsStore").getEmailSettingsExact(accountId);
  const domain = domains.normalizeDomain(request.data?.domainOrEmail || own?.domain || own?.ses?.identity_domain || own?.from_email || "");
  if (!domain) throw new HttpsError("invalid-argument", "Add a domain first.");
  try {
    if (sender.account === "customer") {
      const identity = await client.getEmailIdentity(domain);
      if (!identity) throw new HttpsError("not-found", `${domain} is not in this AWS account yet.`);
      return { identity: domain, name: domain, verified: identity.verified, verifiedForSendingStatus: identity.verified, dkim_status: identity.dkimStatus, dkimAttributes: identity.dkimAttributes, records: [...identity.records, domains.dmarcRecord(domain)] };
    }
    const claim = await domains.getClaim(domain);
    if (!claim || claim.owner_key !== accountId) throw new HttpsError("not-found", "This workspace has not added that domain.");
    const status = await domains.checkDomain(claim, client);
    clearSenderCache();
    return { identity: domain, ...status, verifiedForSendingStatus: status.verified };
  } catch (err) {
    throw awsProblem(err);
  }
});

module.exports = {
  sendEmail,
  sendEmailInternal,
  performEmailSend,
  resolveDefaultSender,
  platformEmailSettings,
  DEFAULT_SENDER_NAME,
  inboundEmailDomain,
  saveEmailSettings,
  getEmailStatus,
  sendTestEmail,
  cleanSesFields,
  validateSendGridKey,
  validateSesCredentials,
  createEmailIdentity,
  getEmailIdentityStatus,
  providerAccountUnavailable,
};
