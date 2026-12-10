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
import { conversationMergeExtras } from "./mergeExtras.js";
import { withTx } from "../db/tx.js";
import { InputError } from "../lib/contactModel.js";
import { newId } from "../lib/ids.js";
import { getContact } from "../repo/contacts.js";
import * as repo from "./repo.js";
import * as M from "./model.js";
import { SMS_RATE_LIMIT_PER_MINUTE } from "./context.js";
import { twilioErrorMessage } from "./twilio.js";
import { randomUUID } from "node:crypto";
import { BillingError, STATUS_OF } from "../billing/core.js";
import { smsCategory, smsUnits, twilioAccountOf } from "../billing/hooks.js";
import { loadAccountMergeData, render } from "../lib/mergeData.js";
import { resolveAssignedUser } from "../workflows/context.js";
import { writeAudit } from "../admin/audit.js";
import { assertSmsNotOptedOut, assertWhatsappNotOptedOut, recordSmsUnsubscribed } from "./optOut.js";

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

/** A billing refusal (paused, restricted, wallet too low) as an API answer with the user-facing message. */
const billingRefusal = (err) => (err instanceof BillingError ? new SendError(STATUS_OF[err.code] || 400, err.code, err.message) : err);

/* The gates every SMS passes, 1:1 (deliverSms) and group (groupSms.js). */

/** Counts one message against the sub-account's per-minute limit, or refuses it. */
export function takeSmsSlot(cx, accountId) {
  if (!cx.rateLimit.take(`sms:${accountId}`, SMS_RATE_LIMIT_PER_MINUTE)) {
    throw new SendError(429, "resource-exhausted", `Too many messages: at most ${SMS_RATE_LIMIT_PER_MINUTE} a minute from this sub-account. Try again in a moment.`);
  }
}

/** The sub-account's Twilio credentials, or the refusal when there are none. */
export async function smsCredentials(cx, accountId) {
  const cred = await repo.getCredFor(cx.pool, cx.box, accountId);
  if (!cred?.account_sid || (!cred.auth_token && !(cred.api_key_sid && cred.api_secret))) {
    throw new SendError(412, "failed-precondition", "Twilio is not configured. Add your Account SID and Auth Token (or API Key) in Settings.");
  }
  return cred;
}

/**
 * Blocks when the agency is restricted or the sub-account paused; the wallet is involved only when the platform pays
 * Twilio for this message (whoPays): then it is prepaid here and given back if Twilio refuses it. -> ticket or null
 */
export async function reserveSms(cx, accountId, cred, usage, originKey = null) {
  if (!cx.billing) return null;
  try {
    return await cx.billing.checkCanSend(accountId, {
      service: smsCategory(usage), account: twilioAccountOf(cred), units: smsUnits(usage), originKey: `sms:${originKey ? String(originKey).slice(0, 200) : randomUUID()}`,
    });
  } catch (err) {
    throw billingRefusal(err);
  }
}

export async function deliverSms(cx, accountId, { to, from = null, message, mediaUrls = [], fallbackFrom = false, contact = null, originKey = null, skipRateLimit = false }) {
  const rawTo = String(to || "").trim();
  if (!rawTo) throw new InputError("to is required.");
  // Files of this sub-account on the VPS file store that need sign-in go out as signed links (providers fetch them).
  const media = (Array.isArray(mediaUrls) ? mediaUrls : []).filter((u) => typeof u === "string" && /^https:\/\//.test(u)).slice(0, 10)
    .map((u) => (cx.mediaUrlFor ? cx.mediaUrlFor(accountId, u) : u));
  const body = String(message || "").trim();
  if (!media.length && !body) throw new InputError("message is required.");
  if (!M.isLikelyPhone(rawTo)) throw new InputError(`"${rawTo}" doesn't look like a valid phone number.`);
  if (body.length > 1600) throw new InputError("Message is too long (max 1600 characters).");
  // A number that replied STOP (or Twilio refused with 21610) gets no SMS from any path until it replies START:
  // refused here, before any provider is called (src/conversations/optOut.js).
  // The same for WhatsApp: a STOP on WhatsApp blocks every WhatsApp send (Twilio or Meta) until START, whatever DND says.
  if (!rawTo.startsWith("whatsapp:")) await assertSmsNotOptedOut(cx.pool, accountId, rawTo);
  else await assertWhatsappNotOptedOut(cx.pool, accountId, rawTo);
  if (rawTo.startsWith("whatsapp:") && whatsappRouter) {
    // Meta WhatsApp meters itself (src/meta billingImpl: lock / wallet check, usage, refunds on failed statuses).
    const viaMeta = await whatsappRouter(accountId, { to: rawTo, message: body, mediaUrls: media, contactId: contact?.id || null });
    if (viaMeta) return { ...viaMeta, formattedFrom: viaMeta.formattedFrom || null, fromSource: "whatsapp_cloud", cred: null };
  }
  if (!skipRateLimit) takeSmsSlot(cx, accountId);
  // MSG91 (India DLT) when the sub-account chose it for SMS (src/sms): no Twilio fallback, as in Firebase.
  if (!rawTo.startsWith("whatsapp:") && cx.smsProvider) {
    let viaMsg91 = null;
    try {
      viaMsg91 = await cx.smsProvider.routeOutboundSms(accountId, { to: rawTo, body, mediaCount: media.length, contactId: contact?.id || null });
    } catch (err) {
      if (err instanceof BillingError) throw billingRefusal(err);
      if (err instanceof SendError || typeof err?.code !== "string") throw err;
      throw new SendError(PROVIDER_STATUS[err.code] || 400, err.code, err.message, err.details || null);
    }
    if (viaMsg91) return { ...viaMsg91, formattedFrom: null, fromSource: "msg91", cred: null };
  }

  const cred = await smsCredentials(cx, accountId);
  const isWhatsApp = rawTo.startsWith("whatsapp:");
  // The sub-account's calling code for a number written without "+" (repo.getCredFor; lib/phoneDefault.js).
  const cc = cred.default_country_code || "1";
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

  const account = twilioAccountOf(cred);
  const usage = { isWhatsApp, mediaCount: media.length, body };
  const ticket = await reserveSms(cx, accountId, cred, usage, originKey);

  let result;
  try {
    result = await cx.twilioFor(cred).sendMessage({
      to: formattedTo, from: formattedFrom, body: body || undefined, mediaUrl: media, statusCallback: cx.webhookUrl("/webhooks/sms-status") || undefined,
    });
  } catch (err) {
    if (ticket) await cx.billing.releaseUsage(ticket, "provider_rejected");
    if (M.isUnsubscribedError(err?.code) && !isWhatsApp) {
      // 21610: the recipient replied STOP to this sender. Recorded as an opt-out; not retried (412, not 5xx / 429).
      await withTx(cx.pool, { type: "system", source: "twilio" }, (db) => recordSmsUnsubscribed(db, { accountId, phone: formattedTo, sender: formattedFrom }))
        .catch(() => {});
      throw new SendError(412, "failed-precondition", M.SMS_OPTED_OUT_MESSAGE, { status: err?.status ?? null, code: 21610, opted_out: true });
    }
    throw new SendError(400, "invalid-argument", twilioErrorMessage(err, formattedTo), { status: err?.status ?? null, code: err?.code ?? null });
  }
  // Usage record (charge 0 on the customer's own Twilio; captures the prepaid charge otherwise). Never throws.
  if (cx.billing) await cx.billing.recordSms(accountId, { sid: result.sid, ...usage, account, ticket });
  return { sid: result.sid, status: result.status, formattedTo, formattedFrom, fromSource, isWhatsApp, cred };
}

const PROVIDER_STATUS = { "invalid-argument": 400, "failed-precondition": 412, "permission-denied": 403, "not-found": 404, unavailable: 503, "resource-exhausted": 429 };
const CHANNEL_LABEL = { sms: "SMS", mms: "MMS", whatsapp: "WhatsApp", email: "Email" };

/**
 * Merge tags of a conversation / bulk text (templateRender.renderTemplate with loadMergeContext): contact (a stub
 * "Friend" without one), the contact's assigned user else the sender, the sub-account, custom values, custom fields,
 * trigger links. `cache` (a Map) is shared by a bulk job.
 */
export async function renderMessage(cx, accountId, text, { contact = null, subAccount = null, sender = {}, cache = null, extra = {} } = {}) {
  const raw = String(text ?? "");
  if (!raw.includes("{{")) return raw;
  const acc = await loadAccountMergeData(cx.pool, accountId, [raw], cache).catch(() => ({ customValues: {}, customFieldKeys: null, triggerLinks: null }));
  let user = null;
  if (contact?.assigned_to && render.mergeNeeds([raw]).user) user = await resolveAssignedUser(cx.pool, contact.assigned_to, accountId).catch(() => null);
  return render.renderTemplate(raw, {
    contact: contact || { first_name: "Friend", name: "Friend" },
    user: user ? { ...user, name: user.display_name || user.full_name || user.name || "" } : { name: sender.name || "", email: sender.email || "" },
    location: subAccount ? { ...subAccount } : { id: accountId },
    ...acc,
    extra, opportunity: {}, trigger: {},
  });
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
  if (!isWhatsAppRequest) await assertSmsNotOptedOut(cx.pool, accountId, data.to || contact?.phone || "");
  else await assertWhatsappNotOptedOut(cx.pool, accountId, data.to || contact?.phone || "");
  if (contact && M.isChannelDnd(contact, dndChannel)) throw new SendError(412, "failed-precondition", M.dndRefusalMessage(contact, dndChannel));

  const profile = sender?.profile || {};
  const senderEmail = profile.email || sender?.token?.email || "";
  const senderName = data.senderName || profile.display_name || profile.name || profile.full_name || (senderEmail ? senderEmail.split("@")[0] : "Agent");
  const senderPhoto = data.senderPhoto || profile.photo_url || "";
  const raw = String(data.message || "");
  // a reply can also use {{message.*}} (the contact's last message) and {{client_portal.*}}
  const message = raw.includes("{{")
    ? await renderMessage(cx, accountId, raw, { contact, subAccount, sender: { name: senderName, email: senderEmail }, extra: await conversationMergeExtras(cx.pool, accountId, contact, [raw]) })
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
      status: sent.queued ? "queued" : "sent",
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
        ...(sent.provider === "msg91" ? { dlt_template_id: sent.dlt?.template_id || null, ...(sent.queued ? { queued_until: sent.send_after } : {}) } : {}),
        ...(attachments.length ? { attachments } : {}),
        ...(data.templateId ? { template_id: String(data.templateId).slice(0, 128) } : {}),
        ...(data.scheduledMessageId ? { scheduled_message_id: String(data.scheduledMessageId) } : {}),
      },
    });
    if (!isWhatsApp && contact?.id && data.from && M.isManualFlag(data.fromChosen) && sent.fromSource === "chosen") {
      const value = M.conversationNumberValue(contact, { cred: sent.cred, number: sent.formattedFrom, source: "manual_sms" });
      if (value) await repo.setConversationNumber(db, accountId, contact.id, value, sender?.uid || "system");
    }
    // Audit log "Message Sent" (functions/src/audit/events.js messageSent): person-initiated sends only.
    if (sender?.uid) {
      const channel = isWhatsApp ? "whatsapp" : attachments.length ? "mms" : "sms";
      await writeAudit(db, {
        agencyId: subAccount?.agency_id || null, subAccountId: accountId, actor: { uid: sender.uid, profile: sender.profile, token: sender.token }, action: "message.sent", module: "conversations",
        targetType: contact ? "Contact" : "Activity", documentId: contact?.id || r.id, documentName: contact?.name || shownTo,
        summary: `${CHANNEL_LABEL[channel]} sent to ${shownTo}`, links: { contact_id: contact?.id || null, activity_id: r.id }, metadata: { channel },
      });
    }
    return r;
  });
  return { success: true, sid, status, channel: isWhatsApp ? "whatsapp" : "sms", activityId: row.id, ...(sent.queued ? { queued: true, send_after: sent.send_after, notice: sent.notice } : {}) };
}
