/**
 * Conversations "⋮" message menu and "Message Info" - pure logic (no Firebase / React imports; unit-tested in
 * tests/message-info.test.js).
 *
 * A thread message is an Activity doc mapped for the chat (Conversations.jsx activityToMessage, ContactDetail). The
 * mapping keeps the stored fields this view needs in `message.meta` (pickMessageMeta), untouched: the chat mapping
 * fills gaps for display (a missing status reads "delivered", ContactDetail guesses numbers), Message Info must not.
 * Optimistic bubbles (still sending / failed before the server wrote anything) have no `meta`.
 *
 * Where the facts come from (functions/src):
 *   status, sent_at / delivered_at / read_at / failed_at   send paths + webhooks (smsWebhooks.js applyTwilioStatus,
 *                                                       sms/queue.js applyStatusToActivity, whatsapp/webhook.js)
 *   error / error_message / error_code                  plain reason (server) / provider code (Twilio, Meta, MSG91)
 *   provider_sid / provider_message_id, provider, email_provider, email_account   Twilio SID, wamid, MSG91 request id,
 *                                                       email ids; whose email account carried it (platform | customer)
 *   from_number / to_number / from_email / to_email / contact_email / reply_to   the two ends of the message
 *   sender_* / owner_*, automation_*, bulk_action_id, campaign_id, ai_generated / ai_agent_id, scheduled_message_id
 *   dlt_template_id (MSG91), whatsapp_template (Meta template sends), attachments, title (email subject)
 *   Email opens / clicks / bounces / spam reports live on the CampaignRecipient row of a workflow / bulk / campaign email
 *   (tracking pixel and links, the email service's reports) and are passed in as `recipient`; a one-to-one email keeps
 *   its own (opened_at, clicked_at, bounce_type, spam_reported_at, delayed_at - functions/src/growth/emailEvents.js).
 *   Per-message cost is not readable in the browser (UsageEvent / WalletTransaction are server-only), so it is not shown.
 */
import { smsSegments } from "./bulkMessagingModel.js";
import { bulkActionUrl } from "./bulkActionModel.js";
import { composerChannelFor, CHANNEL_LABELS, MAX_CHANNEL_TEXT } from "./conversationChannels.js";
import { formatDateTimeInZone, timeZoneAbbr } from "./localeDefaults.js";

// ---- the stored fields kept on a chat message -------------------------------------------------------------------

export const MESSAGE_META_FIELDS = [
  "type", "direction", "status", "created_date", "updated_date",
  "sent_at", "delivered_at", "read_at", "failed_at", "queued_until",
  "error", "error_code", "error_message", "delivery_error_code",
  "provider", "provider_sid", "provider_message_id", "email_provider", "email_account", "call_sid",
  "opened_at", "last_opened_at", "open_count", "clicked_at", "last_clicked_at", "click_count",
  "bounce_type", "spam_reported_at", "unsubscribed_at", "delayed_at", "delay_reason",
  "from_number", "to_number", "from_email", "to_email", "contact_email", "reply_to", "cc", "bcc",
  "contact_id", "contact_name", "sender_id", "sent_by_uid", "sender_name", "sender_email", "owner_name", "owner_email",
  "automated", "ai_generated", "ai_agent_id",
  "automation_id", "automation_name", "automation_run_id",
  "bulk_action_id", "bulk_recipient_id", "campaign_id", "campaign_recipient_id",
  "scheduled_message_id", "dlt_template_id", "whatsapp_template",
  "title", "duration_seconds", "opt_keyword", "attachments",
];

/** The Message Info fields of an Activity doc, as stored (read-only copy; absent fields stay absent). */
export function pickMessageMeta(activity) {
  const out = {};
  if (!activity || typeof activity !== "object") return out;
  for (const f of MESSAGE_META_FIELDS) {
    const v = activity[f];
    if (v !== undefined && v !== null && v !== "") out[f] = v;
  }
  return out;
}

const TYPE_ALIASES = {
  sms: "sms", mms: "sms", whatsapp: "whatsapp", email: "email", call: "call", note: "note", "internal comment": "note",
  live_chat: "live_chat", chat: "live_chat", facebook: "facebook", instagram: "instagram",
};

/** Activity type, whatever casing the page used ("SMS" / "WhatsApp" / "Internal Comment" on ContactDetail). */
export const normalizeType = (t) => TYPE_ALIASES[String(t || "").trim().toLowerCase()] || String(t || "sms").trim().toLowerCase();

const CHAT_TYPES = ["live_chat", "facebook", "instagram"];
const isChat = (type) => CHAT_TYPES.includes(type);
const clean = (v) => (v === undefined || v === null ? "" : String(v).trim());

/** The message's facts: stored fields (meta) over the chat mapping's display values. */
export function messageSource(message) {
  const m = message || {};
  const meta = m.meta && typeof m.meta === "object" ? m.meta : null;
  const src = { ...m, ...(meta || {}) };
  src.type = normalizeType(meta?.type || m.type);
  src.stored = Boolean(meta);
  // The chat shows a message without a status as delivered; here only a stored status counts.
  src.status = clean(meta ? meta.status : m.status).toLowerCase();
  src.direction = clean(meta?.direction || m.direction) || (m.isIncoming ? "inbound" : src.type === "note" ? "internal" : "outbound");
  if (src.type === "note") src.direction = "internal";
  src.created_date = meta?.created_date ?? m.rawDate ?? m.created_date ?? m.timestamp ?? null;
  if (!Array.isArray(src.attachments)) src.attachments = Array.isArray(m.attachments) ? m.attachments : [];
  return src;
}

/** A time value (ISO string, ms, Date, Firestore Timestamp) -> ms, or null. */
export function toMs(v) {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) && v > 0 ? v : null;
  if (v instanceof Date) return Number.isFinite(v.getTime()) ? v.getTime() : null;
  if (typeof v?.toDate === "function") { const d = v.toDate(); return d && Number.isFinite(d.getTime()) ? d.getTime() : null; }
  if (typeof v === "object" && Number.isFinite(v.seconds)) return v.seconds * 1000;
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : null;
}

/** "Nov 22, 2026, 3:07 PM IST" in the viewer's time zone (`tz`), "" when unknown. */
export function formatInfoTime(ms, tz) {
  if (!ms) return "";
  const when = formatDateTimeInZone(ms, tz);
  const abbr = tz ? timeZoneAbbr(tz, { date: new Date(ms) }) : "";
  return when ? `${when}${abbr ? ` ${abbr}` : ""}` : "";
}

// ---- why it failed --------------------------------------------------------------------------------------------

/** Carrier / WhatsApp error codes Twilio reports on status callbacks, in words (the server stores the code). */
export const SMS_ERROR_TEXT = {
  21610: "the person replied STOP, so they can't be texted.",
  21614: "the number isn't a mobile number.",
  30003: "the phone was switched off or out of reach.",
  30004: "the number has blocked messages.",
  30005: "the number doesn't exist or is no longer in service.",
  30006: "the number is a landline or can't receive texts.",
  30007: "the carrier filtered it as spam.",
  30008: "the carrier couldn't deliver it.",
  63016: "WhatsApp only allows a template message outside the 24-hour reply window.",
};

/**
 * Why an outgoing message failed: the server's plain reason (error), the provider's reason in words (error_message:
 * WhatsApp / MSG91), else the carrier's code in words. "" when nothing is known.
 */
export function deliveryFailureText(message) {
  const reason = String(message?.error || "").trim();
  if (reason) return reason;
  const providerReason = String(message?.error_message || "").trim();
  if (providerReason) return providerReason;
  const code = Number(message?.error_code || message?.delivery_error_code);
  if (SMS_ERROR_TEXT[code]) return SMS_ERROR_TEXT[code];
  return Number.isFinite(code) && code > 0 ? `the carrier couldn't deliver it (error ${code}).` : "";
}

const failedStatus = (s) => s === "failed" || s === "undelivered";

// ---- provider -------------------------------------------------------------------------------------------------

const TWILIO_SID = /^(SM|MM|CA)[0-9a-f]{32}$/i;

/** Who carried the message: { key, label } or null when the record does not say. */
export function providerOf(src) {
  const type = src.type;
  if (type === "note") return null;
  if (type === "email") {
    const p = clean(src.email_provider).toLowerCase();
    if (p === "google" || p === "gmail") return { key: "google", label: "Gmail" };
    if (p === "microsoft" || p === "outlook") return { key: "microsoft", label: "Outlook" };
    if (p === "ses") return { key: "ses", label: "AWS SES" };
    // Named only when it is the workspace's own account (older records do not say whose it was).
    if (p === "sendgrid") return { key: "sendgrid", label: src.email_account === "customer" ? "SendGrid" : "Email service" };
    return null;
  }
  if (type === "live_chat") return { key: "live_chat", label: "Website chat widget" };
  if (type === "facebook") return { key: "meta", label: "Facebook Messenger (Meta)" };
  if (type === "instagram") return { key: "meta", label: "Instagram (Meta)" };
  const sid = clean(src.provider_sid || src.call_sid);
  if (src.provider === "msg91") return { key: "msg91", label: "MSG91" };
  if (src.provider === "meta" || /^wamid\./.test(sid)) return { key: "meta", label: "WhatsApp Business Platform (Meta)" };
  if (TWILIO_SID.test(sid)) return { key: "twilio", label: "Twilio" };
  return null;
}

/** The provider's id for this message ({ label, value }) or null (a queued MSG91 SMS has only a placeholder). */
export function providerIdOf(src, provider = providerOf(src)) {
  const type = src.type;
  if (type === "note") return null;
  const value = type === "email" || isChat(type) ? clean(src.provider_message_id) : clean(src.provider_sid || src.call_sid);
  if (!value || /^dltq_/.test(value)) return null;
  const label = type === "call" ? "Call SID"
    : type === "email" || isChat(type) ? "Message ID"
      : provider?.key === "twilio" ? "Message SID"
        : provider?.key === "meta" ? "WhatsApp message ID"
          : provider?.key === "msg91" ? "Request ID" : "Provider message ID";
  return { label, value };
}

// ---- the two ends --------------------------------------------------------------------------------------------

const stripWa = (v) => clean(v).replace(/^whatsapp:/i, "");
const OUR_CHAT = { live_chat: "Your website chat", facebook: "Your Facebook page", instagram: "Your Instagram account" };
const listOf = (v) => (Array.isArray(v) ? v.map(clean).filter(Boolean).join(", ") : clean(v));

/** From / To rows ({ key, label, value, hint }) - only the ends the record knows. */
export function partiesOf(src, { contactName = "" } = {}) {
  const type = src.type;
  const inbound = src.direction === "inbound";
  const who = contactName || clean(src.contact_name) || "Contact";
  const rows = [];
  const add = (key, label, value, hint = "") => { if (clean(value)) rows.push({ key, label, value: clean(value), hint }); };
  if (type === "note") return rows;
  if (type === "email") {
    const contactAddr = clean(src.contact_email) || (inbound ? clean(src.from_email) : clean(src.to_email));
    if (inbound) {
      add("from", "From", src.from_email || contactAddr, who);
      add("to", "To", src.to_email, "Your mailbox");
    } else {
      add("from", "From", src.from_email, "Your sender address");
      add("to", "To", contactAddr || src.to_email, who);
      add("reply_to", "Reply-To", src.reply_to);
    }
    add("cc", "Cc", listOf(src.cc));
    add("bcc", "Bcc", listOf(src.bcc));
    return rows;
  }
  if (isChat(type)) {
    add("from", "From", inbound ? who : OUR_CHAT[type]);
    add("to", "To", inbound ? OUR_CHAT[type] : who);
    return rows;
  }
  // Texts sent before the sender was stored (only a Twilio delivery report filled it in, and on a Twilio account shared
  // by several sub-accounts those reports did not arrive): say so instead of leaving From out.
  const phoneLike = (v) => (/^\+?[\d\s()-]{7,}$/.test(stripWa(v)) ? stripWa(v) : "");
  const ours = stripWa(src.from_number) || (!inbound ? phoneLike(src.from) : "");
  if (ours || inbound) add("from", "From", ours, inbound ? who : "Your number");
  else if (src.provider !== "msg91" && clean(src.to_number)) add("from", "From", "Not recorded", "This older message did not save the number it was sent from");
  add("to", "To", stripWa(src.to_number), inbound ? "Your number" : who);
  return rows;
}

// ---- who sent it ---------------------------------------------------------------------------------------------

const enc = encodeURIComponent;

/** Link to what sent the message: { kind, id, label, href, resolve }. campaign_id may be a Campaign or a bulk email. */
export function originLinkOf(src, accountId) {
  if (!accountId || src.direction === "inbound") return null;
  const base = `/account/${enc(accountId)}`;
  if (src.automation_id) return { kind: "workflow", id: String(src.automation_id), label: "Open Workflow", href: `${base}/automation/${enc(src.automation_id)}` };
  if (src.bulk_action_id) return { kind: "bulk", id: String(src.bulk_action_id), label: "Open Bulk Action", href: bulkActionUrl(accountId, { id: src.bulk_action_id, module: "contacts" }) };
  if (src.campaign_id) return { kind: "campaign", id: String(src.campaign_id), label: "Open Campaign", href: `${base}/marketing?tab=emails&view=campaigns`, resolve: true };
  if (src.ai_agent_id) return { kind: "ai", id: String(src.ai_agent_id), label: "Open AI Agents", href: `${base}/ai-agents` };
  return null;
}

/** The link for an origin the page looked up (loadMessageExtras): a campaign_id that is a bulk action opens that. */
export function resolvedOriginLink(src, accountId, origin) {
  const link = originLinkOf(src, accountId);
  if (link?.kind === "campaign" && origin?.kind === "bulk") {
    return { kind: "bulk", id: link.id, label: "Open Bulk Action", href: bulkActionUrl(accountId, { id: link.id, module: "contacts" }) };
  }
  return link ? { ...link, resolve: false } : null;
}

/**
 * Who sent it: { kind: contact | person | workflow | bulk | campaign | ai, label, detail }. `origin` = the looked-up
 * bulk action / campaign ({ kind, name }) when known.
 */
export function senderOf(src, { contactName = "", origin = null } = {}) {
  if (src.direction === "inbound") return { kind: "contact", label: contactName || clean(src.contact_name) || "Contact", detail: "" };
  const person = clean(src.sender_name) || clean(src.owner_name) || clean(src.sender_email) || clean(src.owner_email);
  const personEmail = clean(src.sender_email) || clean(src.owner_email);
  if (src.ai_generated) {
    return {
      kind: "ai", label: clean(src.sender_name) || "AI agent",
      detail: src.automated ? "Sent automatically by an AI agent" : `Drafted by an AI agent, sent by ${personEmail || "a team member"}`,
    };
  }
  const autoName = /^Automation:\s*/i.test(person) ? person.replace(/^Automation:\s*/i, "") : "";
  if (src.automation_id || autoName) {
    return { kind: "workflow", label: clean(src.automation_name) || autoName || "Workflow", detail: "Sent by a workflow" };
  }
  const startedBy = person ? ` by ${person}` : "";
  if (src.bulk_action_id || (src.campaign_id && origin?.kind === "bulk")) {
    return { kind: "bulk", label: clean(origin?.name) || "Bulk action", detail: `Bulk action started${startedBy}` };
  }
  if (src.campaign_id) return { kind: "campaign", label: clean(origin?.name) || "Campaign", detail: `Campaign sent${startedBy}` };
  const details = [];
  if (personEmail && personEmail !== person) details.push(personEmail);
  if (src.scheduled_message_id) details.push("Scheduled send");
  return { kind: "person", label: person || "Team member", detail: details.join(" · ") };
}

// ---- status timeline -----------------------------------------------------------------------------------------

const CALL_STATUS = {
  completed: "Completed", "no-answer": "No answer", no_answer: "No answer", missed: "Missed", busy: "Busy", failed: "Failed",
  canceled: "Canceled", ringing: "Ringing", initiated: "Dialing", "in-progress": "In progress", voicemail: "Voicemail",
};

/**
 * What happened to the message, in order: [{ key, label, at (ms|null: time not recorded), tone, detail?, count?,
 * lastAt? }]. Only steps the record supports; `recipient` = its CampaignRecipient row (email opens / clicks / bounce).
 */
export function statusTimeline(src, recipient = null) {
  const created = toMs(src.created_date);
  const status = src.status;
  const type = src.type;
  if (type === "note") return [{ key: "added", label: "Added", at: created, tone: "neutral" }];
  if (type === "call") {
    const steps = [{ key: "started", label: src.direction === "inbound" ? "Call received" : "Call placed", at: created, tone: "neutral" }];
    if (status) steps.push({ key: "outcome", label: CALL_STATUS[status] || status, at: null, tone: ["missed", "failed", "busy", "no-answer", "no_answer", "canceled"].includes(status) ? "red" : "neutral", untimed: true });
    return steps;
  }
  if (src.direction === "inbound") return [{ key: "received", label: "Received", at: created, tone: "neutral" }];

  const steps = [];
  const failed = failedStatus(status);
  const hasProviderId = Boolean(clean(src.provider_sid || src.provider_message_id)) && !/^dltq_/.test(clean(src.provider_sid));
  const queued = Boolean(src.queued_until) || status === "queued" || /^dltq_/.test(clean(src.provider_sid));
  if (status === "sending") steps.push({ key: "sending", label: "Sending", at: created, tone: "neutral" });
  if (queued) {
    steps.push({
      key: "queued", label: "Queued", at: created, tone: status === "queued" ? "amber" : "neutral",
      detail: src.type === "sms" && (src.queued_until || src.provider === "msg91") ? "Promotional SMS go out between 10:00 and 21:00 IST (India DLT rules)." : "",
      until: toMs(src.queued_until),
    });
  }
  const sentAt = toMs(src.sent_at);
  const sent = Boolean(sentAt) || ["sent", "delivered", "read", "completed"].includes(status)
    || (failed && hasProviderId) || (!status && src.stored && !queued);
  if (sent) steps.push({ key: "sent", label: "Sent", at: sentAt || (queued ? null : created), tone: "neutral" });

  const deliveredAt = toMs(src.delivered_at) || toMs(recipient?.delivered_at);
  const delayedAt = toMs(recipient?.delayed_at) || toMs(src.delayed_at);
  if (delayedAt && !deliveredAt && !failed && !recipient?.bounced) {
    steps.push({ key: "delayed", label: "Delayed, still trying", at: delayedAt, tone: "amber", detail: clean(recipient?.delay_reason || src.delay_reason) });
  }
  if (deliveredAt || status === "delivered" || status === "read") steps.push({ key: "delivered", label: "Delivered", at: deliveredAt, tone: "green" });
  const readAt = toMs(src.read_at);
  if (readAt || status === "read") steps.push({ key: "read", label: "Read", at: readAt, tone: "green" });

  // A workflow / bulk / campaign email keeps these on its recipient row, a one-to-one email on itself.
  const seen = recipient || (type === "email" ? src : null);
  if (seen && (seen.opened || seen.opened_at)) {
    steps.push({ key: "opened", label: "Opened", at: toMs(seen.opened_at), tone: "green", count: Number(seen.open_count) || 1, lastAt: toMs(seen.last_opened_at) });
  }
  if (seen && (seen.clicked || seen.clicked_at)) {
    steps.push({ key: "clicked", label: "Link clicked", at: toMs(seen.clicked_at), tone: "green", count: Number(seen.click_count) || 1, lastAt: toMs(seen.last_clicked_at) });
  }
  if (seen && (seen.unsubscribed || seen.unsubscribed_at)) steps.push({ key: "unsubscribed", label: "Unsubscribed", at: toMs(seen.unsubscribed_at), tone: "amber" });
  if (seen && (seen.spam_reported || seen.spam_reported_at)) steps.push({ key: "spam", label: "Reported as spam", at: toMs(seen.spam_reported_at), tone: "red" });
  if (recipient?.bounced) {
    steps.push({ key: "bounced", label: recipient.hard_bounced === false ? "Bounced (temporary)" : "Bounced", at: toMs(recipient.bounced_at), tone: "red", detail: clean(recipient.bounce_reason) });
  }
  // A bounced email's own "not delivered" says the same as its recipient row's bounce.
  if (failed && !(recipient?.bounced && status === "undelivered")) {
    const bounced = type === "email" && status === "undelivered" ? clean(src.bounce_type) : "";
    steps.push({
      key: "failed", label: bounced ? (bounced === "Permanent" ? "Bounced" : "Bounced (temporary)") : status === "undelivered" ? "Not delivered" : "Failed", tone: "red",
      at: toMs(src.failed_at) || (sent ? null : created),
      detail: deliveryFailureText(src), code: clean(src.error_code || src.delivery_error_code),
    });
  }
  if (status === "canceled" || status === "cancelled") steps.push({ key: "canceled", label: "Canceled", at: toMs(src.updated_date), tone: "red", detail: deliveryFailureText(src) });
  return steps;
}

// ---- the whole view -----------------------------------------------------------------------------------------

const DIRECTION_LABEL = { inbound: "Incoming", outbound: "Outgoing", internal: "Internal" };

/**
 * Everything Message Info shows:
 *   { type, channelLabel, direction, directionLabel, heading, parties, sender, timeline, failure, provider, providerId,
 *     details: [{ key, label, value, mono? }], attachments, link, text }
 */
export function buildMessageInfo({ message, contactName = "", accountId = "", recipient = null, origin = null } = {}) {
  const src = messageSource(message);
  const type = src.type;
  const channelLabel = type === "note" ? "Internal note" : CHANNEL_LABELS[type] || type.toUpperCase();
  const directionLabel = DIRECTION_LABEL[src.direction] || "Outgoing";
  const text = String(message?.text ?? message?.content ?? "");
  const provider = providerOf(src);
  const details = [];
  if (type === "sms" && text) {
    const seg = smsSegments(text);
    details.push({ key: "length", label: "Length", value: `${seg.characters.toLocaleString("en-US")} characters · ${seg.segments} ${seg.segments === 1 ? "segment" : "segments"} (${seg.encoding})` });
  } else if ((type === "whatsapp" || isChat(type)) && text) {
    details.push({ key: "length", label: "Length", value: `${[...text].length.toLocaleString("en-US")} characters` });
  }
  if (src.dlt_template_id) details.push({ key: "dlt", label: "DLT template ID", value: clean(src.dlt_template_id), mono: true });
  const wt = src.whatsapp_template && typeof src.whatsapp_template === "object" ? src.whatsapp_template : null;
  if (wt?.name) {
    const extra = [clean(wt.language), wt.category ? clean(wt.category).charAt(0) + clean(wt.category).slice(1).toLowerCase() : ""].filter(Boolean).join(" · ");
    details.push({ key: "wa_template", label: "WhatsApp template", value: `${clean(wt.name)}${extra ? ` (${extra})` : ""}`, mono: false });
  }
  if (type === "email" && clean(src.title)) details.push({ key: "subject", label: "Subject", value: clean(src.title) });
  if (type === "call" && Number(src.duration_seconds) > 0) {
    const s = Math.round(Number(src.duration_seconds));
    details.push({ key: "duration", label: "Duration", value: `${Math.floor(s / 60)}m ${s % 60}s` });
  }
  if (src.opt_keyword) details.push({ key: "opt", label: "Keyword", value: src.opt_keyword === "stop" ? "Opt-out (STOP): Do Not Disturb turned on" : "Opt-in (START): Do Not Disturb turned off" });

  const timeline = statusTimeline(src, recipient);
  const failedStep = timeline.find((s) => s.key === "failed" || s.key === "bounced");
  const attachments = (src.attachments || []).filter((a) => a && (a.url || a.name)).map((a, i) => ({
    name: clean(a.name) || `Attachment ${i + 1}`, url: clean(a.url), size: Number(a.size) || 0, content_type: clean(a.content_type),
  }));
  return {
    type,
    channelLabel,
    direction: src.direction,
    directionLabel,
    heading: type === "note" ? "Internal note" : type === "call" ? `${directionLabel} call` : `${directionLabel} ${channelLabel}${type === "email" ? "" : " message"}`,
    parties: partiesOf(src, { contactName }),
    sender: senderOf(src, { contactName, origin }),
    timeline,
    failure: failedStep ? { reason: failedStep.detail || "", code: failedStep.code || "" } : null,
    provider,
    providerId: providerIdOf(src, provider),
    details,
    attachments,
    link: resolvedOriginLink(src, accountId, origin),
    text,
  };
}

// ---- the "⋮" menu --------------------------------------------------------------------------------------------

/** Text "Copy Text" copies ("" for calls and empty messages). */
export function copyTextOf(message) {
  const src = messageSource(message);
  if (src.type === "call") return "";
  return String(message?.text ?? message?.content ?? "").trim() ? String(message?.text ?? message?.content) : "";
}

/**
 * The composer channel "Reply" switches to for an incoming message, or null: SMS / WhatsApp need the contact's phone,
 * email their address, website chat / Facebook / Instagram a reachable channel (`chatChannels`, as the composer shows).
 */
export function replyChannelFor(message, { contact = null, chatChannels = [] } = {}) {
  const src = messageSource(message);
  if (src.direction !== "inbound") return null;
  const channel = composerChannelFor(src.type);
  if (!channel) return null;
  if (src.type === "sms" || src.type === "whatsapp") return contact?.phone ? channel : null;
  if (src.type === "email") return contact?.email ? channel : null;
  return chatChannels.includes(src.type) ? channel : null;
}

/** "Re: <subject>" for replying to an email (no double "Re:"). */
export function replySubject(subject) {
  const s = clean(subject);
  if (!s) return "";
  return /^re:/i.test(s) ? s : `Re: ${s}`;
}

/**
 * Can a failed message be sent again through the normal send callables (sendSms / sendEmail / sendChannelMessage -
 * they check permission, Do Not Disturb, the wallet and the WhatsApp 24-hour rule)? Returns { channel } or null.
 * Only stored messages (an optimistic stand-in goes back to the composer instead), never an approved WhatsApp
 * template (free text may be refused) or an email a workflow / campaign / bulk action built (its HTML is not stored),
 * and only files that are this sub-account's conversation uploads (what the send callables accept).
 */
export function resendPlan(message, { contact = null, chatChannels = [] } = {}) {
  const src = messageSource(message);
  if (typeof message?.id !== "string" || !src.stored) return null;
  if (src.direction !== "outbound" || !failedStatus(src.status)) return null;
  const text = String(message?.text ?? message?.content ?? "").trim();
  const files = src.attachments || [];
  const type = src.type;
  if (type === "sms" || type === "whatsapp") {
    if (src.whatsapp_template || !contact?.phone) return null;
    if (files.some((a) => !a?.path || !a?.url)) return null;
    return text || files.length ? { channel: type } : null;
  }
  if (type === "email") {
    if (src.automated || src.automation_id || src.campaign_id || src.bulk_action_id || src.ai_generated) return null;
    if (src.bounce_type === "Permanent") return null; // the address is dead (and on Do Not Disturb): sending again bounces again
    if (!contact?.email || !clean(src.title) || !text) return null;
    if (files.some((a) => !a?.path || !a?.url)) return null;
    return { channel: type };
  }
  if (isChat(type)) {
    if (!chatChannels.includes(type) || text.length > MAX_CHANNEL_TEXT) return null;
    if (files.some((a) => !a?.url)) return null;
    return text || files.length ? { channel: type } : null;
  }
  return null;
}

/**
 * Items of the "⋮" menu, in order: [{ key, label, href? , resolve? }]. `ctx` says what the page can do here:
 *   { accountId, canReply, canResend, canViewActivity }
 * Message Info is always there; the rest only when it works for this message.
 */
export function messageMenuItems(message, ctx = {}) {
  const src = messageSource(message);
  const items = [{ key: "info", label: "Message Info" }];
  if (copyTextOf(message)) items.push({ key: "copy", label: "Copy Text" });
  if (ctx.canReply) items.push({ key: "reply", label: "Reply" });
  if (ctx.canResend) items.push({ key: "resend", label: "Resend" });
  if (ctx.canViewActivity && src.stored) items.push({ key: "activity", label: "View in Activity" });
  const origin = originLinkOf(src, ctx.accountId);
  if (origin) items.push({ key: "origin", label: origin.label, href: origin.href, resolve: Boolean(origin.resolve) });
  return items;
}
