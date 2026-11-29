/**
 * Outbound SMS / MMS / WhatsApp from the VPS (port of functions/src/twilioMessaging.js deliverSms + performSmsSend).
 *
 *   deliverSms(cx, accountId, { to, from, message, mediaUrls, fallbackFrom, contact })
 *     -> { sid, status, formattedTo, formattedFrom, fromSource: "chosen" | "conversation" | "default", isWhatsApp }
 *   performSmsSend(cx, accountId, sender, data) -> { success, sid, status, channel, activityId }
 *     writes the outbound message (provider_sid = MessageSid, so the status webhook updates it) and, when the person
 *     picked the From number by hand, the contact's conversation number.
 *
 * Sender rules: only numbers ASSIGNED to the sub-account (Settings > Phone System) or its default; a `from` that is
 * not one of them is refused (workflows: fallbackFrom -> the default). With no `from`: the contact's conversation
 * number while it is still assigned, else the default. WhatsApp: the configured WhatsApp sender wins.
 */
import { withTx } from "../db/tx.js";
import { InputError } from "../lib/contactModel.js";
import { newId } from "../lib/ids.js";
import { getContact } from "../repo/contacts.js";
import * as repo from "./repo.js";
import * as M from "./model.js";
import { SMS_RATE_LIMIT_PER_MINUTE } from "./context.js";
import { twilioErrorMessage } from "./twilio.js";

/** An InputError subclass so the API's error handler answers { error: { code, message } } with this status / code. */
export class SendError extends InputError {
  constructor(statusCode, code, message, details = null) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

const contactName = (c) => (c ? `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.name || null : null);

/**
 * WhatsApp on the Meta Cloud API (src/meta: Settings -> WhatsApp -> provider). Asked first for every "whatsapp:+..."
 * send, like twilioMessaging.deliverSms asks whatsapp/send.js routeWhatsApp: null = this sub-account's WhatsApp goes
 * through Twilio (below), else the message went through Meta ({ sid: wamid, status, formattedTo, isWhatsApp, provider }).
 */
let whatsappRouter = null;
export function registerWhatsAppRouter(fn) {
  whatsappRouter = fn;
}

export async function deliverSms(cx, accountId, { to, from = null, message, mediaUrls = [], fallbackFrom = false, contact = null }) {
  const rawTo = String(to || "").trim();
  if (!rawTo) throw new InputError("to is required.");
  const media = (Array.isArray(mediaUrls) ? mediaUrls : []).filter((u) => typeof u === "string" && /^https:\/\//.test(u)).slice(0, 10);
  const body = String(message || "").trim();
  if (!media.length && !body) throw new InputError("message is required.");
  if (!M.isLikelyPhone(rawTo)) throw new InputError(`"${rawTo}" doesn't look like a valid phone number.`);
  if (body.length > 1600) throw new InputError("Message is too long (max 1600 characters).");
  if (rawTo.startsWith("whatsapp:") && whatsappRouter) {
    const viaMeta = await whatsappRouter(accountId, { to: rawTo, message: body, mediaUrls: media, contactId: contact?.id || null });
    if (viaMeta) return { ...viaMeta, formattedFrom: viaMeta.formattedFrom || null, fromSource: "whatsapp_cloud", cred: null };
  }
  if (!cx.rateLimit.take(`sms:${accountId}`, SMS_RATE_LIMIT_PER_MINUTE)) {
    throw new SendError(429, "resource-exhausted", `Too many messages: at most ${SMS_RATE_LIMIT_PER_MINUTE} a minute from this sub-account. Try again in a moment.`);
  }

  const cred = await repo.getCredFor(cx.pool, cx.box, accountId);
  if (!cred?.account_sid || (!cred.auth_token && !(cred.api_key_sid && cred.api_secret))) {
    throw new SendError(412, "failed-precondition", "Twilio is not configured. Add your Account SID and Auth Token (or API Key) in Settings.");
  }
  const isWhatsApp = rawTo.startsWith("whatsapp:");
  const cc = cred.default_country_code || "91";
  const formattedTo = M.formatE164(rawTo, cc);
  let formattedFrom;
  let fromSource = "default";
  if (isWhatsApp) {
    let wa = cred.whatsapp_number || null;
    if (!wa && from && M.isOwnNumber(cred, from)) wa = from;
    if (!wa) throw new SendError(412, "failed-precondition", "No WhatsApp sender configured. Set a WhatsApp-enabled Twilio number in Settings → Phone Integration.");
    formattedFrom = wa.startsWith("whatsapp:") ? wa : `whatsapp:${M.formatE164(wa, cc)}`;
  } else {
    const fallback = M.defaultSender(cred);
    let requested = from || null;
    if (requested && !M.isOwnNumber(cred, requested)) {
      if (!fallbackFrom || !fallback) throw new SendError(403, "permission-denied", "That number is not assigned to this sub-account.");
      requested = null;
    }
    const preferred = requested ? null : M.conversationSenderFor(cred, contact);
    const chosen = requested || preferred || fallback;
    fromSource = requested ? "chosen" : preferred ? "conversation" : "default";
    if (!chosen) throw new SendError(412, "failed-precondition", "No Twilio phone number assigned to this sub-account. Assign one in Settings → Phone Numbers.");
    formattedFrom = M.formatE164(chosen, cc);
  }

  let result;
  try {
    result = await cx.twilioFor(cred).sendMessage({
      to: formattedTo, from: formattedFrom, body: body || undefined, mediaUrl: media, statusCallback: cx.webhookUrl("/webhooks/sms-status") || undefined,
    });
  } catch (err) {
    throw new SendError(400, "invalid-argument", twilioErrorMessage(err, formattedTo), { status: err?.status ?? null, code: err?.code ?? null });
  }
  return { sid: result.sid, status: result.status, formattedTo, formattedFrom, fromSource, isWhatsApp, cred };
}

/**
 * sender: { uid, profile, token } of the person sending, already allowed to send here by the caller.
 * data: { to, from, fromChosen, message, contactId, attachments, senderName, senderPhoto, templateId, scheduledMessageId }
 */
export async function performSmsSend(cx, accountId, sender, data = {}, { subAccount = null } = {}) {
  const attachments = M.cleanAttachments(data.attachments, accountId, { fileOrigins: cx.fileOrigins });
  if (!attachments.length && !String(data.message || "").trim()) throw new InputError("message is required.");
  let contact = null;
  if (data.contactId) {
    const row = await getContact(cx.pool, accountId, String(data.contactId));
    if (row) contact = { ...(row.extra || {}), ...row, company: row.company_name, name: contactName(row) };
  }
  if (!contact && data.to) {
    const row = await repo.findContactByPhone(cx.pool, accountId, data.to);
    if (row) contact = { ...(row.extra || {}), ...row, company: row.company_name, name: contactName(row) };
  }
  const isWhatsAppRequest = String(data.to || "").startsWith("whatsapp:");
  const dndChannel = isWhatsAppRequest ? "whatsapp" : "sms";
  if (contact && M.isChannelDnd(contact, dndChannel)) throw new SendError(412, "failed-precondition", M.dndRefusalMessage(contact, dndChannel));

  const profile = sender?.profile || {};
  const senderEmail = profile.email || sender?.token?.email || "";
  const senderName = data.senderName || profile.display_name || profile.name || profile.full_name || (senderEmail ? senderEmail.split("@")[0] : "Agent");
  const senderPhoto = data.senderPhoto || profile.photo_url || "";
  const raw = String(data.message || "");
  const message = raw.includes("{{")
    ? M.renderMergeTags(raw, { contact: contact || { first_name: "Friend", name: "Friend" }, user: { name: senderName, email: senderEmail }, location: subAccount || {} })
    : raw;

  const sent = await deliverSms(cx, accountId, { to: data.to, from: data.from || null, message, mediaUrls: attachments.map((a) => a.url), contact });
  const { sid, status, formattedTo, isWhatsApp } = sent;
  const label = isWhatsApp ? "WhatsApp" : attachments.length ? "MMS" : "SMS";
  const shownTo = formattedTo.replace("whatsapp:", "");
  const actor = { type: "user", id: sender?.uid || null, name: senderName, source: data.scheduledMessageId ? "scheduled" : "web" };
  const row = await withTx(cx.pool, actor, async (db) => {
    const r = await repo.insertActivity(db, {
      id: newId(),
      sub_account_id: accountId,
      agency_id: subAccount?.agency_id || null,
      contact_id: contact?.id || null,
      type: isWhatsApp ? "whatsapp" : "sms",
      direction: "outbound",
      status: "sent",
      title: `${label} Sent to ${shownTo}`,
      body: message,
      from_number: sent.formattedFrom,
      to_number: formattedTo,
      provider_sid: sid,
      sender_id: sender?.uid || null,
      data: {
        contact_name: contact?.name || shownTo,
        owner_email: senderEmail, owner_name: senderName, sender_name: senderName, sender_email: senderEmail, sender_photo: senderPhoto,
        provider: sent.provider || "twilio", sent_via: "vps",
        ...(attachments.length ? { attachments } : {}),
        ...(data.templateId ? { template_id: String(data.templateId).slice(0, 128) } : {}),
        ...(data.scheduledMessageId ? { scheduled_message_id: String(data.scheduledMessageId) } : {}),
      },
    });
    if (!isWhatsApp && contact?.id && data.from && M.isManualFlag(data.fromChosen) && sent.fromSource === "chosen") {
      const value = M.conversationNumberValue(contact, { cred: sent.cred, number: sent.formattedFrom, source: "manual_sms" });
      if (value) await repo.setConversationNumber(db, accountId, contact.id, value, sender?.uid || "system");
    }
    return r;
  });
  return { success: true, sid, status, channel: isWhatsApp ? "whatsapp" : "sms", activityId: row.id };
}
