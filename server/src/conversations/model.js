/**
 * Conversations: pure rules shared by the API, the webhooks and the worker (no database here). Each block names the
 * Firebase code it ports, so the two can be kept in step:
 *   phones              twilioMessaging.formatE164 / isLikelyPhone, guard.getPhoneSearchCandidates
 *   sender numbers      lib/senderNumbers.js, conversations/conversationNumber.js
 *   delivery status     lib/messageStatus.js (twilioStatusPatch)
 *   DND / STOP / START  conversations/helpers.js
 *   attachments         conversations/helpers.js cleanAttachments, twilioMediaAttachments
 *   schedules           conversations/helpers.js validateSchedule
 *   ring targets        voiceWebhooks.ringTargets
 *   recording settings  lib/callRecording.js
 *   activity rows       Firestore Activity document <-> activities row
 */
import { InputError } from "../lib/contactModel.js";
import { normalizePhoneWithDefault } from "../lib/phoneDefault.js";

export const INBOX_MESSAGE_TYPES = ["sms", "whatsapp", "email", "call", "note", "live_chat", "facebook", "instagram"];

/* ---- phones ---------------------------------------------------------------------------------------------------- */

export const digitsOf = (v) => String(v ?? "").replace(/^whatsapp:/i, "").replace(/\D/g, "");
export const tailOf = (v) => digitsOf(v).slice(-10);

export function isLikelyPhone(raw) {
  return /^\+?[0-9()\-.\s]{7,20}$/.test(String(raw || "").replace("whatsapp:", "").trim());
}

/**
 * "+<code><number>" form; "whatsapp:" kept. A number without "+" is read with `defaultCountryCode` (the SUB-ACCOUNT's
 * calling code, lib/phoneDefault.js); one with "+" keeps its own. A value that can't be read is returned as digits
 * (the provider then refuses it) instead of being given a wrong country.
 */
export function formatE164(phone, defaultCountryCode = "1") {
  if (!phone) return phone;
  const isWhatsApp = /^whatsapp:/i.test(String(phone));
  const raw = String(phone).replace(/^whatsapp:/i, "").trim();
  const out = normalizePhoneWithDefault(raw, defaultCountryCode) || raw.replace(/[^\d+]/g, "");
  return isWhatsApp ? `whatsapp:${out}` : out;
}

/* ---- sender numbers (lib/senderNumbers.js, conversations/conversationNumber.js) -------------------------------- */

/** The sub-account's own numbers: default first, then assigned, no duplicates. Never the Twilio account's full list. */
export function ownNumbers(cred) {
  const out = [];
  const seen = new Set();
  for (const n of [cred?.default_number, ...(Array.isArray(cred?.assigned_numbers) ? cred.assigned_numbers : [])]) {
    const d = digitsOf(n);
    if (!d || seen.has(d)) continue;
    seen.add(d);
    out.push(String(n));
  }
  return out;
}
export const ownNumberOf = (cred, number) => {
  const d = digitsOf(number);
  return d ? ownNumbers(cred).find((n) => digitsOf(n) === d) || null : null;
};
export const isOwnNumber = (cred, number) => Boolean(ownNumberOf(cred, number));
export const defaultSender = (cred) => ownNumbers(cred)[0] || null;
/** A browser dialer identity ("client:<uid>") or an empty value is not a number someone picked. */
export const isPickedNumber = (v) => typeof v === "string" && v.trim() !== "" && !/^client:/i.test(v.trim());
export const isManualFlag = (v) => v === true || v === "1" || v === "true";

export const CONVERSATION_NUMBER_SOURCES = ["inbound_sms", "inbound_call", "manual_sms", "manual_call"];

/** The contact's conversation number while it is still one of the sub-account's numbers, else null. */
export function conversationSenderFor(cred, contact) {
  const v = contact?.conversation_number;
  const stored = v && typeof v === "object" ? String(v.number || "") : "";
  return stored ? ownNumberOf(cred, stored) : null;
}

/** { number, source, at } to store as contact.conversation_number, or null when the event changes nothing. */
export function conversationNumberValue(contact, { cred, number, source, at = new Date().toISOString() }) {
  if (!CONVERSATION_NUMBER_SOURCES.includes(source)) return null;
  const own = ownNumberOf(cred, number);
  if (!own) return null;
  const cur = contact?.conversation_number && typeof contact.conversation_number === "object" ? contact.conversation_number : null;
  if (cur?.at && String(cur.at) > String(at)) return null;
  if (cur && digitsOf(cur.number) === digitsOf(own) && cur.source === source && String(cur.at || "").slice(0, 19) === String(at).slice(0, 19)) return null;
  return { number: own, source, at };
}

/* ---- delivery status (lib/messageStatus.js) -------------------------------------------------------------------- */

const STATUS_RANK = { accepted: 0, scheduled: 0, queued: 0, sending: 0, sent: 1, failed: 2, undelivered: 2, canceled: 2, delivered: 3, read: 4 };
const STATUS_TIME_FIELD = { sent: "sent_at", delivered: "delivered_at", read: "read_at", failed: "failed_at", undelivered: "failed_at" };
export const statusRank = (s) => (Object.prototype.hasOwnProperty.call(STATUS_RANK, s) ? STATUS_RANK[s] : -1);

/**
 * The fields one Twilio status callback sets on a message ({ status?, data: {...} }), or null when it changes nothing.
 * Status only moves forward; each status's time is stored once; the sender number fills in when missing.
 */
export function twilioStatusPatch(current, { status, errorCode = null, from = null } = {}, atIso = new Date().toISOString()) {
  const cur = current || {};
  const out = {};
  const data = {};
  const next = statusRank(status);
  const field = STATUS_TIME_FIELD[status];
  if (next >= 0 && next >= statusRank(String(cur.status || "")) && field && !cur[field]) data[field] = atIso;
  if (next >= 0 && next > statusRank(String(cur.status || ""))) {
    out.status = status;
    if (errorCode) data.error_code = String(errorCode);
  }
  if (from && !cur.from_number) out.from_number = String(from).slice(0, 64);
  if (!Object.keys(out).length && !Object.keys(data).length) return null;
  data.updated_date = atIso;
  return { ...out, data };
}

/* ---- DND and STOP / START (conversations/helpers.js) ----------------------------------------------------------- */

export const dndOf = (contact) => ({ ...(contact?.dnd && typeof contact.dnd === "object" ? contact.dnd : {}), ...(contact?.dnd_settings || {}) });
export function isChannelDnd(contact, channel) {
  const d = dndOf(contact);
  return Boolean(d.all || d[channel]);
}
const CHANNEL_LABEL = { sms: "SMS", whatsapp: "WhatsApp", email: "email", calls: "calls" };
export function dndRefusalMessage(contact, channel) {
  const d = dndOf(contact);
  const name = [contact?.first_name, contact?.last_name].filter(Boolean).join(" ").trim() || contact?.name || "This contact";
  if (d.all) return `${name} has Do Not Disturb turned on for all channels. Turn it off on the contact's DND settings to message them.`;
  return `${name} has Do Not Disturb turned on for ${CHANNEL_LABEL[channel] || channel}. Turn it off on the contact's DND settings, or use another channel.`;
}

/*
 * Opt-out keywords. Twilio (and the US carriers behind it) act on these by themselves: on STOP the sender (number or
 * Messaging Service) is blocked for that recipient at once and Twilio sends the confirmation; any reply of ours fails
 * with error 21610. So for these words the CRM records the opt-out and sends NOTHING (Twilio's documented defaults,
 * docs/messaging/tutorials/advanced-opt-out). Matching: case-insensitive, surrounding whitespace / punctuation ignored,
 * "OPT OUT" / "opt-out" = OPTOUT, "STOP ALL" = STOPALL; a sentence ("please stop texting me") is not a keyword.
 */
export const CARRIER_STOP_WORDS = new Set(["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT", "OPTOUT", "REVOKE"]);
export const CARRIER_START_WORDS = new Set(["START", "UNSTOP", "YES"]);
export const CARRIER_HELP_WORDS = new Set(["HELP", "INFO"]);
const START_WORDS = new Set(["START", "UNSTOP"]); // YES re-subscribes only someone who is opted out (classifyOptKeyword)
/** The refusal for any SMS to a number that replied STOP (all send paths: composer, bulk, workflows, AI, scheduled). */
export const SMS_OPTED_OUT_MESSAGE = "This contact replied STOP and can't receive SMS from this number until they reply START.";
/** The refusal for any WhatsApp message to a number that replied STOP on WhatsApp (src/conversations/optOut.js). */
export const WHATSAPP_OPTED_OUT_MESSAGE = "This contact replied STOP on WhatsApp. WhatsApp messages are blocked until they reply START.";
export function optKeywordToken(body) {
  let w = String(body || "").trim().replace(/[.!?,;:'"\s]+$/g, "").replace(/^[.!?,;:'"\s]+/g, "").toUpperCase();
  const joined = /^(OPT|STOP)[\s_-]*(OUT|ALL)$/.exec(w);
  if (joined) w = joined[1] + joined[2];
  return !w || /\s/.test(w) ? null : w;
}
export function customOptOutWords(value) {
  return String(value || "").toUpperCase().split(/[\s,;]+/).filter((w) => /^[A-Z0-9]{2,20}$/.test(w) && !CARRIER_START_WORDS.has(w));
}
/** "stop" | "start" | null: only a message that is JUST the keyword counts (WhatsApp, and the SMS rules below). */
export function parseOptKeyword(body, { stopWords = [] } = {}) {
  const w = optKeywordToken(body);
  if (!w) return null;
  if (CARRIER_STOP_WORDS.has(w) || stopWords.includes(w)) return "stop";
  if (START_WORDS.has(w)) return "start";
  return null;
}
/**
 * An inbound SMS against the opt-out rules -> { keyword: "stop" | "start" | "help" | null, carrier, word }.
 * carrier = Twilio / the carrier handles it and sends its own confirmation (we send none). `optOutType` is Twilio's
 * OptOutType webhook parameter (STOP / START / HELP, sent when Advanced Opt-Out is on): Twilio treated the message as
 * that keyword, whatever its words. `optedOut`: YES is an opt-in only for someone who is opted out (else just "yes").
 * The sub-account's own opt-out words (compliance.a2p.opt_out_keywords) are not carrier keywords: carrier = false,
 * so the CRM still confirms them.
 */
export function classifyOptKeyword(body, { stopWords = [], optOutType = null, optedOut = false } = {}) {
  const w = optKeywordToken(body);
  const type = String(optOutType || "").trim().toUpperCase();
  if (type === "STOP") return { keyword: "stop", carrier: true, word: w };
  if (type === "START") return { keyword: "start", carrier: true, word: w };
  if (type === "HELP") return { keyword: "help", carrier: true, word: w };
  if (!w) return { keyword: null, carrier: false, word: null };
  if (CARRIER_STOP_WORDS.has(w)) return { keyword: "stop", carrier: true, word: w };
  if (START_WORDS.has(w) || (w === "YES" && optedOut)) return { keyword: "start", carrier: true, word: w };
  if (CARRIER_HELP_WORDS.has(w)) return { keyword: "help", carrier: true, word: w };
  if (stopWords.includes(w)) return { keyword: "stop", carrier: false, word: w };
  return { keyword: null, carrier: false, word: w };
}
/** Twilio error 21610 "Attempt to send to unsubscribed recipient" (REST answer or status callback ErrorCode). */
export const isUnsubscribedError = (code) => String(code ?? "").trim() === "21610";
export function applyOptKeyword(dnd, channel, keyword) {
  const next = { ...(dnd || {}) };
  if (keyword === "stop") next[channel] = true;
  if (keyword === "start") next[channel] = false;
  return next;
}
export function optConfirmationText(keyword, businessName) {
  const who = businessName ? ` from ${businessName}` : "";
  return keyword === "stop"
    ? `You have been unsubscribed and will not receive more messages${who}. Reply START to subscribe again.`
    : `You have been resubscribed to messages${who}. Reply STOP to unsubscribe.`;
}

/* ---- attachments ----------------------------------------------------------------------------------------------- */

/** Twilio inbound body -> [{ url, content_type, name, source }] (NumMedia / MediaUrlN / MediaContentTypeN). */
export function twilioMediaAttachments(body) {
  const n = Math.min(Number(body?.NumMedia || 0) || 0, 10);
  const out = [];
  for (let i = 0; i < n; i++) {
    const url = body[`MediaUrl${i}`];
    if (!url || !/^https:\/\//i.test(url)) continue;
    const type = String(body[`MediaContentType${i}`] || "application/octet-stream");
    out.push({ url, content_type: type, name: `attachment-${i + 1}.${(type.split("/")[1] || "bin").split(";")[0]}`, source: "twilio" });
  }
  return out;
}

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

/**
 * Client-supplied attachments [{ path, url, name, content_type, size }]: only files of this sub-account's
 * conversations folder or Media Storage, on Firebase Storage or on this server's file store (`fileOrigins`), so a
 * caller can never make Twilio fetch an arbitrary URL or another tenant's file.
 */
export function cleanAttachments(raw, accountId, { fileOrigins = [] } = {}) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new InputError("attachments must be a list.");
  if (raw.length > 10) throw new InputError("Attach at most 10 files.");
  const prefix = `accounts/${accountId}/conversations/`;
  const media = `accounts/${accountId}/media/`;
  let total = 0;
  return raw.map((a) => {
    const path = String(a?.path || "");
    const url = String(a?.url || "");
    const inLibrary = path.startsWith(media) && !path.startsWith(`${media}_replace/`);
    if (!(path.startsWith(prefix) || inLibrary) || path.includes("..")) throw new InputError("Attachment is not in this sub-account's conversation files or Media Storage.");
    let u;
    try { u = new URL(url); } catch { throw new InputError("Attachment URL is invalid."); }
    const firebase = u.protocol === "https:" && (u.hostname === "firebasestorage.googleapis.com" || u.hostname.endsWith(".firebasestorage.app") || u.hostname === "storage.googleapis.com");
    const ours = fileOrigins.some((o) => url.startsWith(String(o).replace(/\/+$/, "") + "/"));
    if (!firebase && !ours) throw new InputError("Attachment URL must be a Firebase Storage or CRM file URL.");
    if (!decodeURIComponent(u.pathname).includes(path)) throw new InputError("Attachment URL does not match its file path.");
    const size = Math.max(0, Number(a?.size) || 0);
    total += size;
    if (size > MAX_ATTACHMENT_BYTES || total > MAX_ATTACHMENT_BYTES) throw new InputError("Attachments are limited to 10 MB in total.");
    return { path, url, name: String(a?.name || path.split("/").pop() || "file").slice(0, 200), content_type: String(a?.content_type || "application/octet-stream").slice(0, 100), size };
  });
}

/* ---- merge tags (a subset of lib/templateRender.js) ------------------------------------------------------------ */

/** {{contact.first_name}}, {{contact.name}}, {{contact.phone}}, {{contact.email}}, {{contact.company_name}},
 *  {{user.name}}, {{user.email}}, {{location.name}}. Unknown tags are left as they are (the Firebase renderer also
 *  knows custom values, custom fields and trigger links: docs/vps/CONVERSATIONS.md "Gaps"). */
export function renderMergeTags(text, { contact = {}, user = {}, location = {} } = {}) {
  const name = `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || contact.name || "";
  const values = {
    "contact.first_name": contact.first_name || "", "contact.last_name": contact.last_name || "", "contact.name": name,
    "contact.full_name": name, "contact.phone": contact.phone || "", "contact.email": contact.email || "",
    "contact.company_name": contact.company || contact.company_name || "",
    "user.name": user.name || "", "user.first_name": String(user.name || "").split(" ")[0], "user.email": user.email || "",
    "location.name": location.name || "", "location.phone": location.phone || "", "location.email": location.email || "",
  };
  return String(text || "").replace(/\{\{\s*([a-z_]+\.[a-z_]+)\s*\}\}/gi, (m, key) => (Object.prototype.hasOwnProperty.call(values, key.toLowerCase()) ? values[key.toLowerCase()] : m));
}

/* ---- scheduled messages (conversations/helpers.js validateSchedule) -------------------------------------------- */

export function validateSchedule(input, nowMs = Date.now()) {
  const channel = String(input?.channel || "").toLowerCase();
  if (!["sms", "whatsapp", "email"].includes(channel)) throw new InputError("channel must be sms, whatsapp or email.");
  const sendAt = new Date(input?.send_at || input?.sendAt || "");
  if (Number.isNaN(sendAt.getTime())) throw new InputError("Pick a valid date and time to send.");
  if (sendAt.getTime() < nowMs + 60000) throw new InputError("Pick a time at least 1 minute from now.");
  if (sendAt.getTime() > nowMs + 366 * 86400000) throw new InputError("Messages can be scheduled up to a year ahead.");
  const body = String(input?.body ?? "").trim();
  const hasAttachments = Array.isArray(input?.attachments) && input.attachments.length > 0;
  if (!body && !hasAttachments) throw new InputError("Write a message to schedule.");
  if (channel === "email") {
    const subject = String(input?.subject ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 998);
    if (!subject) throw new InputError("Add a subject.");
    if (body.length > 200000) throw new InputError("This email is too long.");
    return { channel, sendAtIso: sendAt.toISOString(), body, subject };
  }
  if (body.length > 1600) throw new InputError("Message is too long (max 1600 characters).");
  return { channel, sendAtIso: sendAt.toISOString(), body };
}

/** The composer's email choices kept with a scheduled email (scheduled_messages.data.email_options): the body of a live send. */
export function scheduledEmailOptions(input = {}) {
  const out = {};
  const text = (key, max) => { if (typeof input[key] === "string" && input[key].trim()) out[key] = input[key].slice(0, max); };
  text("html", 500000);
  text("from", 320);
  text("replyTo", 320);
  text("senderName", 200);
  text("senderPhoto", 500);
  text("transport", 20);
  text("mailboxProvider", 20);
  for (const key of ["cc", "bcc"]) {
    const list = (Array.isArray(input[key]) ? input[key] : String(input[key] ?? "").split(/[,;\s]+/)).slice(0, 50).map((v) => String(v ?? "").trim().slice(0, 320)).filter(Boolean);
    if (list.length) out[key] = list;
  }
  return out;
}

/* ---- inbound calls (voiceWebhooks.ringTargets) ----------------------------------------------------------------- */

/** users: [{ uid, data }] already filtered to people who may take calls here -> { clients: [uid], numbers: [E.164] }. */
export function ringTargets(users, to, mainNumber = null) {
  const dialled = digitsOf(to);
  const isMain = Boolean(mainNumber) && digitsOf(mainNumber) === dialled;
  const dedicated = dialled && !isMain ? users.filter((u) => digitsOf(u.data?.call_settings?.inbound_number) === dialled) : [];
  const ring = dedicated.length ? dedicated : users;
  const clients = [];
  const numbers = [];
  for (const u of ring) {
    const fw = Array.isArray(u.data?.call_settings?.forward_calls_to) && u.data.call_settings.forward_calls_to.length ? u.data.call_settings.forward_calls_to : ["web_app"];
    const phone = String(u.data?.phone_number || u.data?.phone || "").trim();
    const canPhone = fw.includes("my_phone") && /^\+[1-9]\d{7,14}$/.test(phone);
    if (fw.includes("web_app") || !canPhone) clients.push(u.uid);
    if (canPhone && !numbers.includes(phone)) numbers.push(phone);
  }
  return { clients, numbers };
}

/** A dialer identity "client:<uid>" from Caller / From, or null. */
export function dialerIdentity(body) {
  for (const v of [body?.Caller, body?.From]) {
    const m = typeof v === "string" ? /^client:([A-Za-z0-9_-]{1,128})$/.exec(v.trim()) : null;
    if (m) return m[1];
  }
  return null;
}

export function formatCallDuration(totalSeconds) {
  const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(Math.floor(sec / 3600))} hr, ${pad(Math.floor((sec % 3600) / 60))} min, ${pad(sec % 60)} sec`;
}

/* ---- call recording settings (lib/callRecording.js) ------------------------------------------------------------ */

export const DEFAULT_NOTICE_TEXT = "This call may be recorded for quality and training purposes.";
export const RECORDING_SID_RE = /^RE[0-9a-fA-F]{32}$/;
export function recordingSettings(settings) {
  const s = settings && typeof settings === "object" ? settings : {};
  const text = typeof s.call_recording_notice_text === "string" ? s.call_recording_notice_text.replace(/\s+/g, " ").trim() : "";
  return {
    mode: ["off", "inbound", "outbound", "all"].includes(s.call_recording_mode) ? s.call_recording_mode : "off",
    notice: s.call_recording_notice !== false,
    noticeText: text ? text.slice(0, 300) : DEFAULT_NOTICE_TEXT,
  };
}
export const shouldAutoRecord = (s, direction) => Boolean(s && s.mode !== "off" && (s.mode === "all" || s.mode === direction));
export const shouldAnnounce = (s) => Boolean(s && s.notice && s.mode && s.mode !== "off");

const REC_RANK = { "in-progress": 1, paused: 1, stopped: 2, processing: 2, completed: 3, failed: 3, absent: 3 };
/** Recording status only moves forward (callRecording.nextStatus). */
export function nextRecordingStatus(prev, incoming) {
  const inc = incoming === "stopped" ? "processing" : incoming;
  if (!inc) return prev || "in-progress";
  if (!prev) return inc;
  const rp = REC_RANK[prev] || 0;
  const ri = REC_RANK[inc] || 0;
  if (rp >= 3 || ri < rp) return prev;
  return ri === 0 ? prev : inc;
}

/* ---- Activity documents <-> rows ------------------------------------------------------------------------------- */

const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);
const COLUMN_FIELDS = new Set(["id", "sub_account_id", "agency_id", "contact_id", "type", "direction", "status", "title", "description",
  "from_number", "to_number", "provider_sid", "sender_id", "created_date", "created_at", "updated_date", "updated_at", "party_digits", "conv_key"]);

/** A Firestore Activity document (import, or what the webhooks build) -> row values. */
export function activityRowFromDoc(id, doc) {
  const data = {};
  for (const [k, v] of Object.entries(doc || {})) if (!COLUMN_FIELDS.has(k) && v !== undefined) data[k] = v;
  const created = doc?.created_date || doc?.created_at || null;
  const t = (v) => (v === undefined || v === null || v === "" ? null : String(v));
  return {
    id, sub_account_id: String(doc.sub_account_id), agency_id: t(doc.agency_id), contact_id: t(doc.contact_id), type: String(doc.type || "note"),
    direction: t(doc.direction), status: t(doc.status), title: t(doc.title), body: doc.description === undefined || doc.description === null ? null : String(doc.description),
    from_number: t(doc.from_number), to_number: t(doc.to_number), provider_sid: t(doc.provider_sid), sender_id: t(doc.sender_id),
    data, created_at: created ? new Date(created).toISOString() : new Date().toISOString(),
    updated_at: doc?.updated_date ? new Date(doc.updated_date).toISOString() : null,
  };
}

/** An activities row -> the Activity document the React app reads (created_date, description, ...). */
export function activityDoc(r) {
  if (!r) return null;
  const doc = {
    ...(r.data || {}),
    id: r.id,
    sub_account_id: r.sub_account_id,
    contact_id: r.contact_id ?? null,
    type: r.type,
    created_date: iso(r.created_at),
    updated_date: iso(r.updated_at),
  };
  for (const [col, field] of [["agency_id", "agency_id"], ["direction", "direction"], ["status", "status"], ["title", "title"], ["body", "description"],
    ["from_number", "from_number"], ["to_number", "to_number"], ["provider_sid", "provider_sid"], ["sender_id", "sender_id"]]) {
    if (r[col] !== null && r[col] !== undefined) doc[field] = r[col];
  }
  if (r.source_table) doc._source = r.source_table;
  return doc;
}

/** The parts of an Activity the browser may change itself (read receipts / manual unread, as firestore.rules allows). */
export const BROWSER_ACTIVITY_FIELDS = new Set(["read", "read_at", "read_by", "manual_unread_at", "manual_unread_by", "is_on_hold"]);

/** Conversation key in a URL: a contact id, or "n:<digits>" for messages without a contact. */
export function parseConversationKey(key) {
  const s = String(key || "");
  if (/^n:\d{5,15}$/.test(s)) return { key: s, contactId: null, digits: s.slice(2) };
  if (/^[A-Za-z0-9_-]{1,128}$/.test(s)) return { key: s, contactId: s, digits: null };
  throw new InputError("That conversation id is not valid.");
}

/* ---- inbox filters (src/lib/conversationContactFilters.js) ----------------------------------------------------- */

const IS_OPS = ["is", "is_not"];
const WHEN_OPS = ["after", "before"];
export const CONVERSATION_FILTER_TYPES = {
  assigned: IS_OPS, mention: ["is"], tag: IS_OPS, channel: IS_OPS, direction: IS_OPS, status: IS_OPS, source: IS_OPS, dnd: ["is"],
  last_message: WHEN_OPS, created: WHEN_OPS, follower: IS_OPS, outbound_type: IS_OPS, sla: IS_OPS,
};
export const OUTBOUND_KINDS = ["manual", "workflow", "bulk", "ai"];
export const SLA_FILTER_VALUES = ["overdue", "due_soon", "on_track", "any"];
const FILTER_CHANNEL_TYPES = ["sms", "whatsapp", "email", "call", "live_chat", "facebook", "instagram"];
export const MAX_FILTER_CONDITIONS = 12;

/**
 * `?filters=` of the inbox list (JSON `{ match: "all"|"any", conditions: [{ type, op, value }] }`, what the browser's
 * contactFilterQuery sends) -> the same, checked; null when there is none. Bad input is a 400, never a silent "all".
 */
export function parseConversationFilters(raw) {
  if (raw === undefined || raw === null || raw === "") return null;
  let f = raw;
  if (typeof raw === "string") {
    try { f = JSON.parse(raw); } catch { throw new InputError("filters must be JSON."); }
  }
  if (!f || typeof f !== "object" || !Array.isArray(f.conditions)) throw new InputError("filters must be { match, conditions: [...] }.");
  if (f.conditions.length > MAX_FILTER_CONDITIONS) throw new InputError(`Use at most ${MAX_FILTER_CONDITIONS} filter conditions.`);
  const conditions = f.conditions.map((c) => {
    const ops = CONVERSATION_FILTER_TYPES[c?.type];
    if (!ops) throw new InputError(`Unknown filter type "${String(c?.type).slice(0, 40)}".`);
    if (!ops.includes(c.op)) throw new InputError(`Filter "${c.type}" does not take the operator "${String(c.op).slice(0, 20)}".`);
    const value = String(c.value ?? "").trim().slice(0, 200);
    if (!value) throw new InputError(`Filter "${c.type}" needs a value.`);
    if (c.type === "channel" && !FILTER_CHANNEL_TYPES.includes(value)) throw new InputError("Unknown channel.");
    if (c.type === "direction" && !["inbound", "outbound"].includes(value)) throw new InputError("Direction is inbound or outbound.");
    if (c.type === "dnd" && !["on", "off"].includes(value)) throw new InputError("DND is on or off.");
    if (c.type === "outbound_type" && !OUTBOUND_KINDS.includes(value)) throw new InputError("Last outbound message type is manual, workflow, bulk or ai.");
    if (c.type === "sla" && !SLA_FILTER_VALUES.includes(value)) throw new InputError("SLA is overdue, due_soon, on_track or any.");
    if ((c.type === "last_message" || c.type === "created") && !Number.isFinite(Date.parse(value))) throw new InputError("A date filter needs a date.");
    return { type: c.type, op: c.op, value };
  });
  if (!conditions.length) return null;
  return { match: f.match === "any" ? "any" : "all", conditions };
}

/* ---- @mentions in internal notes (src/lib/noteMentions.js) ---------------------------------------------------- */

/** The uids a note mentions: strings that look like ids, at most 20, no repeats. */
export function cleanMentions(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((v) => String(v || "").trim()).filter((v) => /^[A-Za-z0-9_-]{1,128}$/.test(v)))].slice(0, 20);
}
