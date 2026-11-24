const { onCall, HttpsError } = require("firebase-functions/v2/https");
const sgMail = require("./lib/sendgrid"); // lazy @sendgrid/mail
const { resolveEmailProvider, determineProvider } = require("./lib/emailProvider");
const https = require("https");
const { requireActiveUser, requireAccountAccess, requireString } = require("./lib/guard");
const { getEmailSettingsDoc, upsertEmailSettingsDoc, agencyIdForKey } = require("./lib/credentialsStore");
const { enforceRateLimit } = require("./lib/rateLimit");
const { MAILBOX_SECRETS, resolveSendingMailbox, sendFromMailbox } = require("./mailbox");
const { db } = require("./lib/admin");
const crypto = require("node:crypto");
const { emailAccountOf } = require("./billing/whoPays");
const { isChannelDnd, dndRefusalMessage, cleanAttachments, replyRouteToken, buildReplyToAddress, normalizeDomain } = require("./conversations/helpers");

// Fallback key, optionally used when configured via environment or Settings.
const DEFAULT_FROM_EMAIL = "no-reply@example.com";
const DEFAULT_SENDER_NAME = "Nirantar CRM";
const EMAIL_RATE_LIMIT_PER_MINUTE = 60;

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isValidEmail(value) {
  return typeof value === "string" && EMAIL_REGEX.test(value.trim());
}

const escHtml = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const firstText = (...values) => values.map((v) => String(v ?? "").trim()).find(Boolean) || "";

/**
 * Default sender for a sub-account when the message itself names none (workflow email step, campaign, membership
 * welcome, ...): the sub-account's own Email Settings, then the agency default Email Settings, then the
 * sub-account's business name. Returns { name, email, hasSendGrid } - email is "" when nothing is configured.
 */
async function resolveDefaultSender(subAccountId, { subAccount = null } = {}) {
  const { agencyDefaultKey, isAgencyDefaultKey } = require("./lib/guard");
  let own = null;
  let agency = null;
  let sub = subAccount;
  if (subAccountId) {
    const doc = await getEmailSettingsDoc(subAccountId).catch(() => null);
    if (doc && doc.sub_account_id === subAccountId) own = doc;
    else agency = doc; // getEmailSettingsDoc already fell back to the agency (or legacy) default
    if (!isAgencyDefaultKey(subAccountId)) {
      if (!sub) {
        const snap = await db.collection("SubAccount").doc(subAccountId).get().catch(() => null);
        sub = snap?.exists ? snap.data() : null;
      }
      const agencyKey = sub?.agency_id ? agencyDefaultKey(sub.agency_id) : null;
      if (agencyKey && agency?.sub_account_id !== agencyKey) {
        agency = (await getEmailSettingsDoc(agencyKey).catch(() => null)) || agency;
      }
    }
  } else {
    agency = await getEmailSettingsDoc(null).catch(() => null);
  }
  const address = firstText(own?.from_email, agency?.from_email);
  const hasProvider = Boolean(
    own?.api_key || agency?.api_key || process.env.SENDGRID_API_KEY ||
    own?.provider === "ses" || agency?.provider === "ses" ||
    process.env.AWS_ACCESS_KEY_ID || process.env.AWS_SES_REGION
  );
  return {
    name: firstText(own?.sender_name, agency?.sender_name, sub?.name, sub?.friendly_business_name, sub?.business_name) || DEFAULT_SENDER_NAME,
    email: isValidEmail(address) ? address.toLowerCase() : "",
    hasSendGrid: hasProvider,
    hasEmailProvider: hasProvider,
  };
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
 * The PLATFORM's own sending settings: the platform-level "agency_default" EmailSettings record (platform admins only)
 * when no agency has ever owned it, else the environment key (AWS SES or SENDGRID_API_KEY). Never a sub-account's or an agency's
 * own account: whoever controls that account can read what goes through it (activity / click-tracking
 * events, BCC settings), so one-time credential links never travel through it. Returns { provider, api_key, from_email,
 * sender_name, ses } or null when the platform has no sender at all.
 */
async function platformEmailSettings() {
  const doc = await getEmailSettingsDoc(null).catch(() => null);
  const own = doc && !doc.agency_id ? doc : null;
  const provider = own?.provider || determineProvider(own || {});
  const from = firstText(own?.from_email, process.env.PLATFORM_FROM_EMAIL);

  if (provider === "ses") {
    return {
      provider: "ses",
      from_email: isValidEmail(from) ? from.toLowerCase() : "",
      sender_name: firstText(own?.sender_name),
      ses: own?.ses || null,
    };
  }

  const apiKey = own?.api_key || process.env.SENDGRID_API_KEY || null;
  if (!apiKey) return null;
  return {
    provider: "sendgrid",
    api_key: apiKey,
    from_email: isValidEmail(from) ? from.toLowerCase() : "",
    sender_name: firstText(own?.sender_name),
  };
}

/**
 * Internal email sender used by Cloud Functions (e.g. team member invites,
 * system notifications). `headers`: extra message headers (see cleanMailHeaders), e.g. List-Unsubscribe.
 * `disableTracking`: no SendGrid click / open / Google Analytics tracking for this message, so links are sent exactly
 * as given (membership sign-in links must never pass through the account's click-tracking redirect).
 * `platformSender`: send with the platform's own SendGrid account (see platformEmailSettings) instead of the
 * sub-account's / agency's - REQUIRED for anything carrying a one-time credential (password set / reset link,
 * sign-in link, temporary password). `subAccountId` and `from` are then ignored (no tenant settings, no tenant
 * billing); `senderName` is still used as the display name.
 */
async function sendEmailInternal({ to, cc, bcc, subject, text, html, subAccountId: requestedAccountId, from: requestedFrom, replyTo, senderName: customSenderName, attachments, headers, disableTracking = false, platformSender = false }) {
  const recipientList = Array.isArray(to) ? to : [to];
  const invalidRecipients = recipientList.filter((addr) => !isValidEmail(addr));
  if (invalidRecipients.length > 0) {
    throw new Error(`Invalid recipient email address: ${invalidRecipients.join(", ")}`);
  }
  const cleanCc = Array.isArray(cc) ? cc.filter(isValidEmail) : typeof cc === "string" && isValidEmail(cc.trim()) ? [cc.trim()] : [];
  const cleanBcc = Array.isArray(bcc) ? bcc.filter(isValidEmail) : typeof bcc === "string" && isValidEmail(bcc.trim()) ? [bcc.trim()] : [];
  if (replyTo && !isValidEmail(replyTo)) {
    throw new Error(`Invalid reply-to address: ${replyTo}`);
  }
  const subAccountId = platformSender ? null : requestedAccountId;
  const from = platformSender ? null : requestedFrom;

  const settings = platformSender ? await platformEmailSettings() : await getEmailSettingsDoc(subAccountId);
  const providerType = determineProvider(settings);
  let apiKey = platformSender ? settings?.api_key || null : settings?.api_key || process.env.SENDGRID_API_KEY || null;

  if (providerType === "sendgrid" && !apiKey) {
    throw new Error(platformSender
      ? "The platform has no email sender configured (platform Email Settings or SENDGRID_API_KEY)."
      : "No SendGrid API key configured. Add one in Email Settings.");
  }

  // Whose account carries this email (billing/whoPays.js): only the platform's key is charged to the wallet.
  const providerAccount = emailAccountOf(settings, { usedEnvKey: !platformSender && providerType === "sendgrid" && !settings?.api_key && Boolean(apiKey) });

  // A sub-account key without its own from address / sender name falls back to the agency default sender.
  const fallback = subAccountId && (!settings?.from_email || (!settings?.sender_name && !customSenderName))
    ? await resolveDefaultSender(subAccountId).catch(() => null)
    : null;
  const defaultFrom = settings?.from_email || fallback?.email || DEFAULT_FROM_EMAIL;
  if (!isValidEmail(defaultFrom)) {
    throw new Error(`The configured "from" address (${defaultFrom}) isn't a valid email. Fix it in Email Settings.`);
  }

  // Prevent arbitrary sender email spoofing: if custom 'from' is provided, ensure its
  // domain matches the verified from_email domain configured for this workspace.
  let fromEmail = defaultFrom;
  if (from) {
    const cleanFrom = from.trim().toLowerCase();
    if (!isValidEmail(cleanFrom)) {
      throw new Error(`The provided "from" address (${from}) is not a valid email.`);
    }
    const fromDomain = cleanFrom.split("@")[1];
    const allowedDomain = defaultFrom.split("@")[1];
    if (fromDomain !== allowedDomain) {
      throw new Error(`Sending from "${from}" is not permitted. Senders must use verified domain @${allowedDomain}.`);
    }
    fromEmail = cleanFrom;
  }
  const senderName = customSenderName || settings?.sender_name || fallback?.name || DEFAULT_SENDER_NAME;
  const emailHtml =
    html || `<div style="font-family: sans-serif; line-height: 1.6; color: #333;">${String(text || "").replace(/\n/g, "<br/>")}</div>`;

  const extraHeaders = cleanMailHeaders(headers);
  // Locked / paused accounts send nothing; on the platform's key the email is prepaid here (refused when the wallet
  // cannot cover it) and given back if provider refuses it.
  const ticket = subAccountId
    ? await require("./billing/hooks").checkCanSend(subAccountId, { service: "email", account: providerAccount, units: recipientList.length, originKey: `email:${crypto.randomUUID()}` })
    : null;

  try {
    const provider = resolveEmailProvider(settings);
    const sendResult = await provider.send({
      to: recipientList,
      cc: cleanCc,
      bcc: cleanBcc,
      from: { email: fromEmail, name: senderName },
      replyTo,
      subject: subject.trim(),
      html: emailHtml,
      text: text || undefined,
      headers: extraHeaders,
      disableTracking,
      attachments,
      tags: {
        sub_account_id: subAccountId || "platform",
        ...(requestedAccountId ? { requested_account_id: requestedAccountId } : {}),
      },
    });

    if (subAccountId) await require("./billing/hooks").recordEmail(subAccountId, recipientList.length, sendResult.id || null, { account: providerAccount, ticket });
    return {
      success: true,
      id: sendResult.id || null,
      provider: sendResult.provider,
      from: fromEmail,
      to: recipientList,
    };
  } catch (err) {
    if (ticket) await require("./billing/hooks").releaseUsage(ticket, "provider_rejected");
    const body = err?.response?.body;
    const providerMsg = body?.errors?.map((e) => e.message).join("; ") || err.message || "Failed to send email";
    const status = Number(err?.code) || Number(err?.response?.statusCode) || Number(err?.$metadata?.httpStatusCode) || null;
    // The account itself can't send (credits used up, key revoked or suspended): every email on it fails until someone
    // fixes the account, so log it at ERROR severity (the error-log alert pages the platform owner), not as a warning.
    const providerUnavailable = providerAccountUnavailable(providerMsg, status);
    const keyOwner = platformSender || providerAccount === "platform" ? "platform" : "workspace";
    // firebase-functions logger: plain console.error lands without a severity, so it would never trip the alert.
    if (providerUnavailable) require("firebase-functions/logger").error(`[email] Email service unavailable (${providerType}, ${keyOwner} key): ${providerMsg}`, { status, keyOwner, providerType });
    const providerLabel = providerType === "ses" ? "AWS SES" : "SendGrid";
    const out = new Error(`${providerLabel}: ${providerMsg}`);
    out.status = status;
    out.provider = providerType;
    out.providerUnavailable = providerUnavailable;
    out.keyOwner = keyOwner;
    out.userMessage = providerUnavailable
      ? (keyOwner === "platform"
        ? "This email couldn't be sent because the email service isn't available right now. The platform team has been alerted."
        : `Your ${providerLabel} account refused this email (${providerMsg}). Check the account in Settings > Email Services.`)
      : null;
    throw out;
  }
}

/** SendGrid/SES answers that mean the account can't send at all (not a problem with this one message). */
function providerAccountUnavailable(message, status) {
  if (status === 401 || status === 403) return true;
  return /maximum credits exceeded|credits? (have been )?exceeded|account (is |has been )?(disabled|suspended|deactivated)|unauthori[sz]ed|forbidden|does not have permission/i.test(String(message || ""));
}

/** Domain that receives replies through SendGrid Inbound Parse (wave/conversations.js emailInbound). Optional. */
function inboundEmailDomain() {
  return normalizeDomain(process.env.INBOUND_EMAIL_DOMAIN || "");
}

/**
 * Reply-To address that routes a contact's reply back into this sub-account's inbox:
 * reply+<token>@INBOUND_EMAIL_DOMAIN, where EmailReplyRoute/<token> = { sub_account_id, contact_id }. Returns null
 * (no Reply-To added) when INBOUND_EMAIL_DOMAIN is not configured.
 */
async function replyToForContact(accountId, contactId) {
  const domain = inboundEmailDomain();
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
 *   - Otherwise (or with `transport: "sendgrid"`) it goes through the sub-account's SendGrid key, with a
 *     reply+<token>@INBOUND_EMAIL_DOMAIN Reply-To when inbound email is configured.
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
  const mailbox = transport === "sendgrid" ? null : await resolveSendingMailbox(senderId, mailboxProvider || null);

  // When sending via SendGrid/workspace provider, require subAccountId so that
  // tenant scope, sender domain, and billing are enforced.
  if (!mailbox && !scopedAccountId) {
    throw new HttpsError("invalid-argument", "subAccountId is required when sending via workspace SendGrid.");
  }

  await enforceRateLimit("email", scopedAccountId || senderId, EMAIL_RATE_LIMIT_PER_MINUTE);

  const { senderEmail, senderName, senderPhoto } = senderIdentity(sender, data);
  const files = attachments.length ? await require("./conversations/storage").loadAttachmentFiles(attachments) : [];

  // Replies to SendGrid mail come back through Inbound Parse; replies to Gmail/Outlook mail land in that mailbox and
  // are picked up by the mailbox poll, so only SendGrid gets the routing Reply-To.
  if (!mailbox && !replyTo && contact) {
    try {
      replyTo = (await replyToForContact(scopedAccountId, contact.id)) || undefined;
    } catch (err) {
      console.warn("[sendEmail] could not create reply route:", err.message);
    }
  }

  try {
    const result = mailbox
      ? await sendFromMailbox(mailbox, { to: recipientList, subject, text, html, replyTo, fromName: senderName, attachments: files })
      : {
          ...(await sendEmailInternal({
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
          })),
          provider: "sendgrid",
        };

    const activityRef = await db.collection("Activity").add({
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
      email_provider: result.provider, // "google" | "microsoft" | "sendgrid"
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
    const msg = err.message || "Failed to send email";
    if (/verified/i.test(msg)) {
      throw new HttpsError("failed-precondition", msg);
    }
    if (/authoriz|unauthorized|401/i.test(msg)) {
      throw new HttpsError("failed-precondition", "SendGrid API key is invalid or lacks Mail Send permission.");
    }
    throw new HttpsError("invalid-argument", msg);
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

/**
 * Saves email settings. Fields left blank keep their previously saved
 * value - re-saving the sender name never wipes a saved API key, and the
 * key is never sent back to the client. Supports both AWS SES and SendGrid.
 */
const saveEmailSettings = onCall(async (request) => {
  await requireActiveUser(request);
  const { subAccountId, provider, api_key, from_email, sender_name, ses } = request.data || {};
  const requestedId = requireString(subAccountId, "subAccountId");
  const accountId = await requireAccountAccess(request, requestedId);
  // The sending API key and address are account settings: admins only (agency-level keys: the agency owner,
  // which requireAccountAccess already enforces for those).
  const guard = require("./lib/guard");
  if (!guard.isAgencyDefaultKey(accountId) && accountId !== "validate") await guard.requireSubAccountAdmin(request, accountId);

  if (from_email?.trim() && !isValidEmail(from_email.trim())) {
    throw new HttpsError("invalid-argument", `"${from_email}" isn't a valid email address.`);
  }

  const patch = {
    from_email: from_email?.trim(),
    sender_name: sender_name?.trim(),
  };
  if (provider?.trim()) patch.provider = provider.trim().toLowerCase();
  if (api_key?.trim()) patch.api_key = api_key.trim();
  if (ses && typeof ses === "object") {
    patch.ses = {
      ...(ses.access_key_id ? { access_key_id: ses.access_key_id.trim() } : {}),
      ...(ses.secret_access_key ? { secret_access_key: ses.secret_access_key.trim() } : {}),
      ...(ses.region ? { region: ses.region.trim() } : {}),
      ...(ses.configuration_set ? { configuration_set: ses.configuration_set.trim() } : {}),
      ...(ses.auth_mode ? { auth_mode: ses.auth_mode.trim() } : {}),
      ...(ses.identity_domain ? { identity_domain: ses.identity_domain.trim().toLowerCase() } : {}),
    };
  }

  const saved = await upsertEmailSettingsDoc(
    accountId,
    patch,
    await agencyIdForKey(accountId)
  );

  const activeProvider = saved.provider || "sendgrid";
  const isConnected = activeProvider === "ses"
    ? Boolean(saved.ses?.access_key_id || process.env.AWS_ACCESS_KEY_ID || process.env.AWS_SES_REGION || true)
    : Boolean(saved.api_key);

  return {
    success: true,
    provider: activeProvider,
    from_email: saved.from_email || DEFAULT_FROM_EMAIL,
    sender_name: saved.sender_name || DEFAULT_SENDER_NAME,
    connected: isConnected,
    // true while the sub-account sends with the agency's (inherited) key rather than its own
    inherited: Boolean(saved?.api_key_inherited || (saved && saved.sub_account_id !== accountId)),
    ses: saved.ses ? {
      auth_mode: saved.ses.auth_mode || (saved.ses.access_key_id ? "byo_keys" : "platform_managed"),
      region: saved.ses.region || process.env.AWS_SES_REGION || process.env.AWS_REGION || "ap-southeast-2",
      identity_domain: saved.ses.identity_domain || "",
      has_custom_keys: Boolean(saved.ses.access_key_id),
    } : null,
  };
});

/** Status only - never returns the API key or secret key itself. */
const getEmailStatus = onCall(async (request) => {
  await requireActiveUser(request);
  const { subAccountId } = request.data || {};
  let accountKey = subAccountId;
  if (subAccountId) {
    accountKey = await requireAccountAccess(request, subAccountId);
  } else {
    // No account named = the platform's own sender settings: platform admins only.
    await require("./lib/guard").requirePlatformAdmin(request);
  }
  const settings = await getEmailSettingsDoc(accountKey);
  const activeProvider = settings?.provider || determineProvider(settings);
  const isConnected = activeProvider === "ses"
    ? Boolean(settings?.ses?.access_key_id || process.env.AWS_ACCESS_KEY_ID || process.env.AWS_SES_REGION || true)
    : Boolean(settings?.api_key);

  return {
    provider: activeProvider,
    connected: isConnected,
    inherited: Boolean(settings?.api_key_inherited || (settings && accountKey && settings.sub_account_id !== accountKey)),
    from_email: settings?.from_email || DEFAULT_FROM_EMAIL,
    sender_name: settings?.sender_name || DEFAULT_SENDER_NAME,
    ses: settings?.ses ? {
      auth_mode: settings.ses.auth_mode || (settings.ses.access_key_id ? "byo_keys" : "platform_managed"),
      region: settings.ses.region || process.env.AWS_SES_REGION || process.env.AWS_REGION || "ap-southeast-2",
      identity_domain: settings.ses.identity_domain || "",
      has_custom_keys: Boolean(settings.ses.access_key_id),
    } : null,
  };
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
    apiKey = settings?.api_key || process.env.SENDGRID_API_KEY || null;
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
 * Validates AWS SES connection & retrieves account sending quota and sandbox status.
 */
const validateSesCredentials = onCall(async (request) => {
  await requireActiveUser(request);
  const { subAccountId, access_key_id, secret_access_key, region } = request.data || {};
  if (subAccountId) {
    await requireAccountAccess(request, subAccountId);
  } else {
    await require("./lib/guard").requirePlatformAdmin(request);
  }

  const { SesV2EmailProvider } = require("./lib/emailProvider");
  const creds = (access_key_id && secret_access_key)
    ? { accessKeyId: access_key_id, secretAccessKey: secret_access_key, region }
    : {};
  const provider = new SesV2EmailProvider(creds);
  const result = await provider.validateCredentials();
  if (!result.valid) {
    throw new HttpsError("failed-precondition", `AWS SES validation failed: ${result.error}`);
  }
  return result;
});

/**
 * Initiates Easy DKIM verification for a domain in AWS SES.
 * Returns CNAME tokens required for DNS configuration.
 */
const createEmailIdentity = onCall(async (request) => {
  await requireActiveUser(request);
  const { subAccountId, domainOrEmail } = request.data || {};
  const requestedId = requireString(subAccountId, "subAccountId");
  const accountId = await requireAccountAccess(request, requestedId);
  const guard = require("./lib/guard");
  if (!guard.isAgencyDefaultKey(accountId) && accountId !== "validate") await guard.requireSubAccountAdmin(request, accountId);

  if (!domainOrEmail || typeof domainOrEmail !== "string") {
    throw new HttpsError("invalid-argument", "Domain or email identity is required.");
  }

  const settings = await getEmailSettingsDoc(accountId);
  const provider = resolveEmailProvider(settings);
  if (typeof provider.createEmailIdentity !== "function") {
    throw new HttpsError("failed-precondition", "Current email provider does not support identity creation.");
  }

  try {
    const result = await provider.createEmailIdentity(domainOrEmail);
    await upsertEmailSettingsDoc(accountId, {
      ses: {
        ...(settings?.ses || {}),
        identity_domain: domainOrEmail.trim().toLowerCase(),
      },
    }, await agencyIdForKey(accountId));
    return result;
  } catch (err) {
    throw new HttpsError("internal", err.message || "Failed to create email identity in AWS SES.");
  }
});

/**
 * Checks verification and DKIM status for an identity in AWS SES.
 */
const getEmailIdentityStatus = onCall(async (request) => {
  await requireActiveUser(request);
  const { subAccountId, domainOrEmail } = request.data || {};
  const requestedId = requireString(subAccountId, "subAccountId");
  const accountId = await requireAccountAccess(request, requestedId);

  const settings = await getEmailSettingsDoc(accountId);
  const target = domainOrEmail || settings?.ses?.identity_domain || settings?.from_email?.split("@")[1];
  if (!target) {
    throw new HttpsError("invalid-argument", "No domain or email identity to inspect.");
  }

  const provider = resolveEmailProvider(settings);
  if (typeof provider.getEmailIdentity !== "function") {
    throw new HttpsError("failed-precondition", "Current email provider is not AWS SES.");
  }

  try {
    return await provider.getEmailIdentity(target);
  } catch (err) {
    throw new HttpsError("internal", err.message || "Failed to retrieve identity status from AWS SES.");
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
  validateSendGridKey,
  validateSesCredentials,
  createEmailIdentity,
  getEmailIdentityStatus,
  providerAccountUnavailable,
};
