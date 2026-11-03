const { onCall, HttpsError } = require("firebase-functions/v2/https");
const sgMail = require("@sendgrid/mail");
const https = require("https");
const { requireActiveUser, requireAccountAccess, requireString } = require("./lib/guard");
const { getEmailSettingsDoc, upsertEmailSettingsDoc, agencyIdForKey } = require("./lib/credentialsStore");
const { enforceRateLimit } = require("./lib/rateLimit");
const { MAILBOX_SECRETS, resolveSendingMailbox, sendFromMailbox } = require("./mailbox");

// Fallback key, optionally used when configured via environment or Settings.
const DEFAULT_FROM_EMAIL = "no-reply@example.com";
const DEFAULT_SENDER_NAME = "Nirantar CRM";
const EMAIL_RATE_LIMIT_PER_MINUTE = 60;

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isValidEmail(value) {
  return typeof value === "string" && EMAIL_REGEX.test(value.trim());
}

/**
 * Internal email sender used by Cloud Functions (e.g. team member invites,
 * system notifications).
 */
async function sendEmailInternal({ to, subject, text, html, subAccountId, from, replyTo, senderName: customSenderName }) {
  const recipientList = Array.isArray(to) ? to : [to];
  const invalidRecipients = recipientList.filter((addr) => !isValidEmail(addr));
  if (invalidRecipients.length > 0) {
    throw new Error(`Invalid recipient email address: ${invalidRecipients.join(", ")}`);
  }
  if (replyTo && !isValidEmail(replyTo)) {
    throw new Error(`Invalid reply-to address: ${replyTo}`);
  }

  const settings = await getEmailSettingsDoc(subAccountId);
  let apiKey = settings?.api_key || process.env.SENDGRID_API_KEY || null;
  if (!apiKey) {
    throw new Error("No SendGrid API key configured. Add one in Email Settings.");
  }

  const defaultFrom = settings?.from_email || DEFAULT_FROM_EMAIL;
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
  const senderName = customSenderName || settings?.sender_name || DEFAULT_SENDER_NAME;
  const emailHtml =
    html || `<div style="font-family: sans-serif; line-height: 1.6; color: #333;">${String(text || "").replace(/\n/g, "<br/>")}</div>`;

  sgMail.setApiKey(apiKey);
  if (subAccountId) await require("./billing/hooks").checkCanSend(subAccountId);

  try {
    const [response] = await sgMail.send({
      to: recipientList,
      from: { email: fromEmail, name: senderName },
      subject: subject.trim(),
      html: emailHtml,
      text: text || undefined,
      ...(replyTo ? { replyTo } : {}),
    });

    if (subAccountId) await require("./billing/hooks").recordEmail(subAccountId, recipientList.length, response?.headers?.["x-message-id"] || null);
    return {
      success: true,
      id: response?.headers?.["x-message-id"] || null,
      from: fromEmail,
      to: recipientList,
    };
  } catch (err) {
    const body = err?.response?.body;
    const sgMessage = body?.errors?.map((e) => e.message).join("; ") || err.message || "Failed to send email";
    throw new Error(`SendGrid: ${sgMessage}`);
  }
}

/**
 * Sends a user-composed email. Callable so no credential ever reaches the
 * browser.
 *
 * Routing:
 *   - If the user has synchronized a Gmail / Outlook mailbox (see
 *     mailbox.js), the email is sent through that provider's API and the
 *     From address is the synchronized mailbox - NOT the Nirantar login
 *     email. `mailboxProvider` ("google" | "microsoft") selects which one
 *     when both are connected; omitted -> the user's default mailbox.
 *   - Otherwise (or when `transport: "sendgrid"` is passed, e.g. the
 *     SendGrid test in Email Settings) it goes through Twilio SendGrid
 *     exactly as before.
 */
const sendEmail = onCall({ secrets: MAILBOX_SECRETS }, async (request) => {
  const { profile } = await requireActiveUser(request);
  const { to, subject, text, html, subAccountId, from, replyTo, mailboxProvider, transport } = request.data || {};

  requireString(to, "to");
  requireString(subject, "subject");
  if (!text && !html) {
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

  const senderId = request.auth?.uid || null;
  // User's own synchronized mailbox (Gmail API / Microsoft Graph) unless the
  // caller explicitly asked for the workspace SendGrid transport.
  const mailbox = transport === "sendgrid" ? null : await resolveSendingMailbox(senderId, mailboxProvider || null);

  // When sending via SendGrid/workspace provider, require subAccountId so that
  // tenant scope, sender domain, and billing are enforced.
  if (!mailbox && !subAccountId) {
    throw new HttpsError("invalid-argument", "subAccountId is required when sending via workspace SendGrid.");
  }

  // Use the id the guard returns: for an agency owner "agency_default" is
  // remapped to their own agency's record (never the platform-level one).
  let scopedAccountId = subAccountId;
  if (subAccountId) {
    scopedAccountId = await requireAccountAccess(request, subAccountId);
  }

  await enforceRateLimit("email", scopedAccountId || request.auth.uid, EMAIL_RATE_LIMIT_PER_MINUTE);

  const senderEmail = profile?.email || request.auth?.token?.email || "";
  const senderName = request.data?.senderName ||
    profile?.display_name ||
    profile?.name ||
    profile?.full_name ||
    request.auth?.token?.name ||
    request.auth?.token?.displayName ||
    (senderEmail ? senderEmail.split("@")[0] : "Agent");
  const senderPhoto = request.data?.senderPhoto || profile?.photo_url || request.auth?.token?.picture || "";

  try {
    const result = mailbox
      ? await sendFromMailbox(mailbox, { to: recipientList, subject, text, html, replyTo, fromName: senderName })
      : {
          ...(await sendEmailInternal({
            to,
            subject,
            text,
            html,
            subAccountId: scopedAccountId,
            from,
            replyTo,
          })),
          provider: "sendgrid",
        };

    await require("./lib/admin").db.collection("Activity").add({
      type: "email",
      title: subject.trim(),
      description: text || html,
      contact_id: request.data?.contactId || null,
      contact_name: recipientList.join(", "),
      sub_account_id: subAccountId || null,
      owner_email: senderEmail,
      owner_name: senderName,
      sender_id: senderId,
      sender_name: senderName,
      sender_email: senderEmail,
      sender_photo: senderPhoto,
      from_email: result.from || null, // actual From address the recipient saw
      email_provider: result.provider, // "google" | "microsoft" | "sendgrid"
      status: "sent",
      direction: "outbound",
      created_date: new Date().toISOString(),
    });

    return result;
  } catch (err) {
    // Mailbox (Gmail/Outlook) errors are already user-facing HttpsErrors.
    if (err instanceof HttpsError) throw err;
    const msg = err.message || "Failed to send email";
    if (/verified/i.test(msg)) {
      throw new HttpsError("failed-precondition", msg);
    }
    if (/authoriz|unauthorized|401/i.test(msg)) {
      throw new HttpsError("failed-precondition", "SendGrid API key is invalid or lacks Mail Send permission.");
    }
    throw new HttpsError("invalid-argument", msg);
  }
});

/**
 * Saves email settings. Fields left blank keep their previously saved
 * value - re-saving the sender name never wipes a saved API key, and the
 * key is never sent back to the client.
 */
const saveEmailSettings = onCall(async (request) => {
  await requireActiveUser(request);
  const { subAccountId, api_key, from_email, sender_name } = request.data || {};
  const requestedId = requireString(subAccountId, "subAccountId");
  const accountId = await requireAccountAccess(request, requestedId);

  if (from_email?.trim() && !isValidEmail(from_email.trim())) {
    throw new HttpsError("invalid-argument", `"${from_email}" isn't a valid email address.`);
  }

  const saved = await upsertEmailSettingsDoc(
    accountId,
    {
      api_key: api_key?.trim(),
      from_email: from_email?.trim(),
      sender_name: sender_name?.trim(),
    },
    await agencyIdForKey(accountId)
  );

  return {
    success: true,
    from_email: saved.from_email || DEFAULT_FROM_EMAIL,
    sender_name: saved.sender_name || DEFAULT_SENDER_NAME,
    connected: Boolean(saved.api_key),
  };
});

/** Status only - never returns the API key itself. */
const getEmailStatus = onCall(async (request) => {
  await requireActiveUser(request);
  const { subAccountId } = request.data || {};
  let accountKey = subAccountId;
  if (subAccountId) {
    accountKey = await requireAccountAccess(request, subAccountId);
  }
  const settings = await getEmailSettingsDoc(accountKey);

  return {
    connected: Boolean(settings?.api_key),
    from_email: settings?.from_email || DEFAULT_FROM_EMAIL,
    sender_name: settings?.sender_name || DEFAULT_SENDER_NAME,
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

module.exports = { sendEmail, sendEmailInternal, saveEmailSettings, getEmailStatus, validateSendGridKey };
