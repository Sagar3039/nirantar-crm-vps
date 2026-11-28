const { directFunctionUrl } = require("./lib/functionUrl");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const twilio = require("twilio");
const { requireAccountAccess, requireActiveUser, requireString } = require("./lib/guard");
const { getTwilioCredDoc } = require("./lib/credentialsStore");
const { enforceRateLimit } = require("./lib/rateLimit");
const { db } = require("./lib/admin");
const { renderTemplate, loadMergeContext } = require("./lib/templateRender");
const crypto = require("node:crypto");
const billingHooks = require("./billing/hooks");
const { twilioAccountOf } = require("./billing/whoPays");
const { smsSegments } = require("./billing/core");
const { isChannelDnd, dndRefusalMessage, cleanAttachments } = require("./conversations/helpers");
const conversationNumber = require("./conversations/conversationNumber");

const SMS_RATE_LIMIT_PER_MINUTE = 60;

function isLikelyPhone(raw) {
  const stripped = raw.replace("whatsapp:", "").trim();
  return /^\+?[0-9()\-.\s]{7,20}$/.test(stripped);
}

function formatE164(phone, defaultCountryCode = "91") {
  if (!phone) return phone;
  const isWhatsApp = phone.startsWith("whatsapp:");
  let raw = isWhatsApp ? phone.replace("whatsapp:", "") : phone;
  raw = raw.trim();
  let digits = raw.replace(/[^\d+]/g, "");
  if (!digits.startsWith("+")) {
    const code = String(defaultCountryCode || "91").replace(/\D/g, "");
    digits = code && digits.length > 10 && digits.startsWith(code) ? `+${digits}` : `+${code}${digits}`;
  }
  return isWhatsApp ? `whatsapp:${digits}` : digits;
}

function twilioErrorMessage(err, formattedTo) {
  const code = err.code || err.status;
  if (code === 20003 || err.status === 401 || (err.message && /authenticat/i.test(err.message))) {
    return "Twilio authentication failed (Error 20003). Please check your Twilio Account SID and Auth Token in Settings → Phone Integration. Ensure you copied the primary Auth Token from your Twilio Console (not an API Key Secret) and there are no extra spaces.";
  }
  if (code === 21608) {
    return `Twilio Trial Account Restriction: cannot send to unverified number (${formattedTo}). Verify it in Twilio Console → Phone Numbers → Verified Caller IDs, or upgrade the account.`;
  }
  if (code === 21606) {
    return "The 'From' phone number is not a valid SMS-capable Twilio phone number for this account. Check your configured sender number in Settings.";
  }
  if (code === 63015 || code === 63016 || code === 63018) {
    return `WhatsApp messaging error for (${formattedTo}). This usually means the recipient hasn't messaged you in the last 24 hours and this isn't an approved template - or they haven't joined your WhatsApp sandbox yet.`;
  }
  if (code === 21211) {
    return `Invalid phone number format for (${formattedTo}). Include the country code, e.g. +91...`;
  }
  if (code === 21408) {
    return "Twilio Geo-Permissions: sending to this destination country is disabled in Messaging → Settings → Geo-Permissions.";
  }
  if (err.name === "AbortError" || err.code === "ETIMEDOUT" || err.code === "ESOCKETTIMEDOUT" || /timeout/i.test(err.message || "")) {
    return "Twilio request timed out. Check your network connection and Twilio account status.";
  }
  return err.message || "Failed to send message via Twilio.";
}

/** Looks up a matching Contact by phone digits, for attaching the Activity. */
async function findContactByPhone(accountId, phoneDigits) {
  const snap = await db.collection("Contact").where("sub_account_id", "==", accountId).get();
  const match = snap.docs.find((d) => {
    const data = d.data();
    const p = (data.phone || "").replace(/\D/g, "");
    const fn = (data.first_name || "").replace(/\D/g, "");
    const n = (data.name || "").replace(/\D/g, "");
    if (p && phoneDigits && (p.includes(phoneDigits) || phoneDigits.includes(p))) return true;
    if (fn && fn.length >= 7 && phoneDigits && (fn.includes(phoneDigits) || phoneDigits.includes(fn))) return true;
    if (n && n.length >= 7 && phoneDigits && (n.includes(phoneDigits) || phoneDigits.includes(n))) return true;
    return false;
  });
  if (!match) return null;
  const data = match.data();
  return { ...data, id: match.id, name: `${data.first_name || ""} ${data.last_name || ""}`.trim() || data.name || null };
}

/**
 * Validates + sends one SMS / WhatsApp message with the sub-account's own
 * Twilio credentials. Shared by the sendSms callable and the workflow
 * engine (automation/runner.js) so both resolve credentials, sender number
 * and Twilio errors identically. Does NOT write the Activity record.
 *
 * `fallbackFrom: true` (workflows): a saved `from` number that is no longer assigned to the sub-account falls back to
 * the sub-account's default number instead of failing every send (a person sending by hand still gets the error).
 * `originKey` (bulk sends): a stable key for the wallet prepay, so a retried send is never charged twice.
 * `contact` / `contactId`: the contact this text goes to. With no `from` (or a `from` that fell back), the contact's
 * conversation number (the sub-account number it last talked with, conversations/conversationNumber.js) is the
 * sender while it is still assigned; else the sub-account default.
 * Returns { sid, status, formattedTo, formattedFrom, fromSource: "chosen" | "conversation" | "default", isWhatsApp }.
 */
async function deliverSms(accountId, { to, from, message, mediaUrls, fallbackFrom = false, contactId = null, contact = null, originKey = null }) {
  const rawTo = requireString(to, "to");
  const media = Array.isArray(mediaUrls) ? mediaUrls.filter((u) => typeof u === "string" && /^https:\/\//.test(u)).slice(0, 10) : [];
  // A picture message (MMS / WhatsApp media) may have no text.
  const body = media.length ? String(message || "").trim() : requireString(message, "message");

  if (!isLikelyPhone(rawTo)) {
    throw new HttpsError("invalid-argument", `"${rawTo}" doesn't look like a valid phone number.`);
  }
  if (body.length > 1600) {
    throw new HttpsError("invalid-argument", "Message is too long (max 1600 characters).");
  }

  // WhatsApp on the Meta Cloud API (Settings → WhatsApp → provider): sent there, with Meta's 24-hour rule enforced.
  // null = this sub-account's WhatsApp goes through Twilio, exactly as below.
  if (rawTo.startsWith("whatsapp:")) {
    const viaMeta = await require("./conversations/whatsapp/send").routeWhatsApp(accountId, { to: rawTo, message: body, mediaUrls: media, contactId });
    if (viaMeta) return viaMeta;
  }

  await enforceRateLimit("sms", accountId, SMS_RATE_LIMIT_PER_MINUTE);

  // India DLT: a sub-account set to MSG91 (Settings → SMS Provider) sends every SMS there - matched to an approved DLT
  // template, or refused - and never falls back to Twilio. null = Twilio sends, exactly as before. WhatsApp stays here.
  // MSG91 results add { provider: "msg91", queued, send_after, dlt } (queued = a promotional SMS waiting for 10:00 IST).
  if (!rawTo.startsWith("whatsapp:")) {
    const routed = await require("./sms/routing").routeOutboundSms(accountId, { to: rawTo, body, mediaCount: media.length });
    if (routed) return routed;
  }

  const cred = await getTwilioCredDoc(accountId);
  const hasAuthToken = Boolean(cred?.auth_token);
  const hasApiKey = Boolean(cred?.api_key_sid && cred?.api_secret);
  if (!cred?.account_sid || (!hasAuthToken && !hasApiKey)) {
    throw new HttpsError(
      "failed-precondition",
      "Twilio is not configured. Add your Account SID and Auth Token (or API Key) in Settings."
    );
  }

  const isWhatsApp = rawTo.startsWith("whatsapp:");
  const defaultCountryCode = cred.default_country_code || "91";
  const formattedTo = formatE164(rawTo, defaultCountryCode);

  let formattedFrom;
  let fromSource = "default";
  if (isWhatsApp) {
    // The configured WhatsApp sender wins. A client-supplied `from` is only used when none is configured, and then
    // only if it is one of this sub-account's own numbers (never another number on a shared Twilio account).
    let waSender = cred.whatsapp_number || null;
    if (!waSender && from) {
      const cleanFrom = String(from).replace(/\D/g, "");
      const assigned = Array.isArray(cred.assigned_numbers) ? cred.assigned_numbers : [];
      const own = assigned.some((n) => String(n).replace(/\D/g, "") === cleanFrom)
        || (cred.default_number && String(cred.default_number).replace(/\D/g, "") === cleanFrom);
      if (own) waSender = from;
    }
    if (!waSender) {
      throw new HttpsError(
        "failed-precondition",
        "No WhatsApp sender configured. Set a WhatsApp-enabled Twilio number in Settings → Phone Integration."
      );
    }
    formattedFrom = waSender.startsWith("whatsapp:") ? waSender : `whatsapp:${formatE164(waSender, defaultCountryCode)}`;
  } else {
    // Only numbers ASSIGNED to this sub-account are valid senders. `from` is
    // client-supplied, so validate it against assigned_numbers rather than
    // trusting it; the fallback is the sub-account default, never the
    // shared account's full `phone_numbers` list.
    const assigned = Array.isArray(cred.assigned_numbers) ? cred.assigned_numbers : [];
    const senderNumber = cred.default_number || assigned[0] || null;
    let requested = from || null;
    if (requested) {
      const cleanFrom = String(requested).replace(/\D/g, "");
      const allowed = assigned.some((n) => String(n).replace(/\D/g, "") === cleanFrom)
        || (cred.default_number && String(cred.default_number).replace(/\D/g, "") === cleanFrom);
      if (!allowed) {
        if (!fallbackFrom || !senderNumber) {
          throw new HttpsError("permission-denied", "That number is not assigned to this sub-account.");
        }
        console.warn(`[deliverSms] ${accountId}: sender ${requested} is no longer assigned - using the default number.`);
        requested = null;
      }
    }
    // No number chosen for this text: the one this contact last talked with, while it is still this sub-account's.
    let preferred = null;
    if (!requested) {
      const target = contact && contact.sub_account_id === accountId ? contact : await contactOf(accountId, contactId);
      preferred = conversationNumber.conversationSenderFor(cred, target);
    }
    const chosen = requested || preferred || senderNumber;
    fromSource = requested ? "chosen" : preferred ? "conversation" : "default";
    if (!chosen) {
      throw new HttpsError("failed-precondition", "No Twilio phone number assigned to this sub-account. Assign one in Settings → Phone Numbers.");
    }
    formattedFrom = formatE164(chosen, defaultCountryCode);
  }

  // Straight to the function URL: Firebase Hosting rewrites drop the POST body Twilio sends (lib/functionUrl.js),
  // so the hosting route never delivered the queued/sent/delivered/failed status.
  const statusCallback = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT ? directFunctionUrl("smsStatusCallback") : undefined;

  // Blocks when the agency / client is locked or the sub-account paused. The wallet is involved only when the platform
  // pays Twilio for this message (whoPays.js): then it is prepaid here and given back if Twilio refuses it.
  const account = twilioAccountOf(cred);
  const category = isWhatsApp ? "whatsapp" : media.length ? "mms_outbound" : "sms_outbound";
  const ticket = await billingHooks.checkCanSend(accountId, {
    service: category, account, units: category === "sms_outbound" ? smsSegments(body) : 1, originKey: originKey ? `sms:${String(originKey).slice(0, 200)}` : `sms:${crypto.randomUUID()}`,
  });

  let result;
  try {
    const client = hasApiKey
      ? twilio(cred.api_key_sid.trim(), cred.api_secret.trim(), {
          accountSid: cred.account_sid.trim(),
          timeout: 15000,
        })
      : twilio(cred.account_sid.trim(), cred.auth_token.trim(), { timeout: 15000 });

    result = await client.messages.create({
      to: formattedTo,
      from: formattedFrom,
      ...(body ? { body } : {}),
      ...(media.length ? { mediaUrl: media } : {}),
      ...(statusCallback ? { statusCallback } : {}),
    });
  } catch (err) {
    if (ticket) await billingHooks.releaseUsage(ticket, "provider_rejected");
    // details.status / details.code: the provider's HTTP status and error code, so callers (the workflow runner) can
    // tell a rate limit / outage (429 / 5xx, worth retrying) from a permanent refusal.
    const status = Number(err?.status) || null;
    throw new HttpsError("invalid-argument", twilioErrorMessage(err, formattedTo), { status, code: err?.code ?? null });
  }

  // Usage record (charge 0 on the customer's own Twilio; captures the prepaid charge otherwise).
  await billingHooks.recordSms(accountId, { sid: result.sid, body, isWhatsApp, mediaCount: media.length, account, ticket });
  return { sid: result.sid, status: result.status, formattedTo, formattedFrom, fromSource, isWhatsApp };
}

/** The Contact (with id) when it belongs to `accountId`, else null. Never throws. */
async function contactOf(accountId, contactId) {
  if (!contactId) return null;
  try {
    const snap = await db.collection("Contact").doc(String(contactId)).get();
    return snap.exists && snap.data().sub_account_id === accountId ? { ...snap.data(), id: snap.id } : null;
  } catch (err) {
    console.warn(`[deliverSms] contact ${contactId} not read:`, err?.message);
    return null;
  }
}

/** The sender number to store on an outbound Activity (from_number), from a deliverSms result; {} when unknown. */
function fromNumberField(sent) {
  return sent?.formattedFrom ? { from_number: String(sent.formattedFrom) } : {};
}

function displayNameOf(profile, token, fallbackEmail) {
  return profile?.display_name || profile?.name || profile?.full_name || token?.name || token?.displayName ||
    (fallbackEmail ? fallbackEmail.split("@")[0] : "Agent");
}

/**
 * Sends one SMS / WhatsApp message on behalf of a team member and writes its Activity (the single place that writes
 * the outbound "sent" Activity, storing the Twilio MessageSid as provider_sid so the delivery-status webhook can update
 * it). Used by the sendSms callable and by the scheduled-send job (wave/conversations.js).
 *
 * `sender` = { uid, profile, token } of the person sending (already authorised for `accountId` by the caller).
 * Refuses with failed-precondition when the contact has Do Not Disturb on for the channel (or globally).
 */
async function performSmsSend(accountId, sender, data = {}) {
  const attachments = (() => {
    try { return cleanAttachments(data.attachments, accountId); } catch (err) { throw new HttpsError("invalid-argument", err.message); }
  })();
  const rawMessage = attachments.length ? String(data.message || "") : requireString(data.message, "message");
  const contactId = data.contactId || null;

  // Resolve the contact (merge tags, DND, Activity linking). Only a contact of THIS sub-account is used.
  let contact = null;
  if (contactId) {
    try {
      const cSnap = await db.collection("Contact").doc(String(contactId)).get();
      if (cSnap.exists && cSnap.data().sub_account_id === accountId) {
        const cData = cSnap.data();
        contact = {
          ...cData,
          id: cSnap.id,
          name: `${cData.first_name || ""} ${cData.last_name || ""}`.trim() || cData.name || null,
        };
      }
    } catch (e) {
      console.warn("Contact lookup error in sendSms:", e);
    }
  }
  if (!contact && data.to) {
    const cleanDigits = String(data.to).replace("whatsapp:", "").replace(/\D/g, "");
    contact = await findContactByPhone(accountId, cleanDigits);
  }

  const isWhatsAppRequest = String(data.to || "").startsWith("whatsapp:");
  const dndChannel = isWhatsAppRequest ? "whatsapp" : "sms";
  if (contact && isChannelDnd(contact, dndChannel)) {
    throw new HttpsError("failed-precondition", dndRefusalMessage(contact, dndChannel));
  }

  const senderId = sender?.uid || null;
  const senderEmail = sender?.profile?.email || sender?.token?.email || "";
  const senderName = data.senderName || displayNameOf(sender?.profile, sender?.token, senderEmail);
  const senderPhoto = data.senderPhoto || sender?.profile?.photo_url || sender?.token?.picture || "";

  // Render any merge tags ({{contact.name}}, {{contact.first_name}}, {{user.name}}, etc.)
  const effectiveContact = contact || {
    name: "Friend", first_name: "Friend", last_name: "", phone: data.to || "", email: "", company_name: "", company: "",
  };
  // Shared renderer: sub-account ({{location.*}}), custom values, custom fields, trigger links and the contact's
  // assigned user ({{user.*}}, else the sender).
  const message = rawMessage.includes("{{")
    ? renderTemplate(rawMessage, await loadMergeContext({
      subAccountId: accountId,
      contact: effectiveContact,
      fallbackUser: { ...(sender?.profile || {}), name: senderName, email: senderEmail },
      texts: [rawMessage],
    }))
    : rawMessage;

  const sent = await deliverSms(accountId, {
    to: data.to,
    from: data.from,
    message,
    mediaUrls: attachments.map((a) => a.url),
    contactId: contact?.id || null,
    contact,
  });
  const { sid, status, formattedTo, isWhatsApp } = sent;

  const cleanDigits = formattedTo.replace("whatsapp:", "").replace(/\D/g, "");
  if (!contact) contact = await findContactByPhone(accountId, cleanDigits);

  const label = isWhatsApp ? "WhatsApp" : attachments.length ? "MMS" : "SMS";
  const activityRef = await db.collection("Activity").add({
    type: isWhatsApp ? "whatsapp" : "sms",
    title: `${label} Sent to ${formattedTo.replace("whatsapp:", "")}`,
    description: message,
    contact_id: contact?.id || null,
    contact_name: contact?.name || formattedTo.replace("whatsapp:", ""),
    sub_account_id: accountId,
    owner_email: senderEmail,
    owner_name: senderName,
    sender_id: senderId,
    sender_name: senderName,
    sender_email: senderEmail,
    sender_photo: senderPhoto,
    // becomes "delivered" / "failed" / "undelivered" via smsStatusCallback (Twilio) or msg91Webhook (MSG91);
    // "queued" = a promotional MSG91 SMS waiting for 10:00 IST (sms/queue.js sends it)
    status: sent.queued ? "queued" : "sent",
    provider_sid: sid,
    direction: "outbound",
    to_number: formattedTo,
    ...fromNumberField(sent),
    ...(sent.provider === "msg91" ? { provider: "msg91", dlt_template_id: sent.dlt?.template_id || null } : {}),
    ...(sent.queued ? { queued_until: sent.send_after || null } : {}),
    ...(attachments.length ? { attachments: attachments.map(({ path, url, name, content_type, size }) => ({ path, url, name, content_type, size })) } : {}),
    ...(data.templateId ? { template_id: String(data.templateId) } : {}),
    ...(data.scheduledMessageId ? { scheduled_message_id: String(data.scheduledMessageId) } : {}),
    created_date: new Date().toISOString(),
  });
  // The person picked this number by hand (composer From): from now on it is this contact's conversation number.
  if (!isWhatsApp && contact?.id && data.from && conversationNumber.isManualFlag(data.fromChosen) && sent.fromSource === "chosen") {
    const cred = await getTwilioCredDoc(accountId);
    await conversationNumber.recordConversationNumber(db, {
      contactId: contact.id, cred: cred ? { ...cred, sub_account_id: accountId } : null, number: sent.formattedFrom, source: "manual_sms",
    });
  }
  // Audit log (Settings > Audit Logs): "Message Sent" by the person who sent it.
  await require("./audit/events").messageSent({ accountId, caller: sender, channel: isWhatsApp ? "whatsapp" : attachments.length ? "mms" : "sms", to: formattedTo, contact, activityId: activityRef.id });

  return {
    success: true,
    sid,
    status,
    channel: isWhatsApp ? "whatsapp" : "sms",
    activityId: activityRef.id,
    ...(sent.queued ? { queued: true, send_after: sent.send_after || null, notice: sent.notice || null } : {}),
  };
}

/** Callable: sends SMS / WhatsApp (to "whatsapp:+..."), optional `attachments` (MMS / WhatsApp media). */
// Binds the token encryption key: a sub-account on the WhatsApp Business Platform sends through its stored Meta token.
const sendSms = onCall({ secrets: require("./conversations/whatsapp/secrets").SECRETS }, async (request) => {
  const caller = await requireActiveUser(request);
  const accountId = await requireAccountAccess(request, request.data?.accountId);

  // Admins here first; then the legacy account-wide "send: false" switch; viewers are read-only; staff need
  // Conversations > "Send SMS messages" (WhatsApp included).
  const { assertCanSendMessages, loadSubAccount } = require("./lib/guard");
  assertCanSendMessages({ ...caller.profile, uid: caller.uid }, accountId, "sms", await loadSubAccount(accountId));

  const { scheduledMessageId, ...data } = request.data || {}; // only the scheduler may stamp a schedule id
  return performSmsSend(accountId, { uid: request.auth.uid, profile: caller.profile, token: request.auth.token }, data);
});

module.exports = { sendSms, deliverSms, formatE164, performSmsSend, findContactByPhone, fromNumberField };
