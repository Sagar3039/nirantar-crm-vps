/**
 * Conversations channels - pure logic (no Firebase / React imports, unit-tested in tests/conversations-channels.test.js).
 *
 * Every message is an Activity doc; its `type` is the channel: sms | whatsapp | email | call | note and the chat-style
 * channels live_chat (website chat widget) | facebook (Messenger) | instagram (DMs) - see
 * functions/src/conversations/channels.js for the shared contract. This file answers the inbox's channel questions:
 * labels, the list filter, which channels the composer can reply on and which one it starts on, and friendly errors.
 *
 * Composer channels are the button ids ChatThread shows: "SMS" | "WhatsApp" | "Email" | "Chat" | "Facebook" |
 * "Instagram" | "Note".
 */
import { lt } from "./libText.js";

/** Chat-style channels sent through the sendChannelMessage callable (website chat, Facebook Messenger, Instagram). */
export const CHAT_CHANNELS = ["live_chat", "facebook", "instagram"];

/** Activity types the inbox shows as conversation messages. */
export const INBOX_MESSAGE_TYPES = ["sms", "whatsapp", "email", "call", "note", ...CHAT_CHANNELS];

/**
 * Activity types that are conversations with a customer (no internal notes), for counts such as the Launchpad's.
 * voicemail: the fallback type voiceWebhooks writes when a recording has no call to attach to.
 */
export const CONVERSATION_ACTIVITY_TYPES = [...INBOX_MESSAGE_TYPES.filter((t) => t !== "note"), "voicemail"];

export const CHANNEL_LABELS = {
  sms: "SMS",
  whatsapp: "WhatsApp",
  email: "Email",
  call: "Call",
  note: "Internal Note",
  live_chat: "Chat",
  facebook: "Facebook",
  instagram: "Instagram",
};

/** Short label of an Activity type ("Chat", "Facebook", ...). Unknown types read as SMS, like the inbox always did. */
export const channelLabel = (type) => CHANNEL_LABELS[type] || "SMS";

export const isChatChannel = (type) => CHAT_CHANNELS.includes(type);

/** Composer button id -> Activity type. */
export const COMPOSER_CHANNEL_TYPE = {
  SMS: "sms",
  WhatsApp: "whatsapp",
  Email: "email",
  Chat: "live_chat",
  Facebook: "facebook",
  Instagram: "instagram",
};
const TYPE_COMPOSER = Object.fromEntries(Object.entries(COMPOSER_CHANNEL_TYPE).map(([k, v]) => [v, k]));

/** Activity type -> composer button id (null for calls / notes / unknown types). */
export const composerChannelFor = (type) => TYPE_COMPOSER[type] || null;

/** Is this composer channel one of website chat / Facebook / Instagram (sent with sendChannelMessage)? */
export const isChatComposerChannel = (channel) => isChatChannel(COMPOSER_CHANNEL_TYPE[channel]);

/** Limits of sendChannelMessage (functions/src/conversations/channels.js). */
export const MAX_CHANNEL_TEXT = 2000;
export const MAX_CHANNEL_ATTACHMENTS = 5;

/** The contact field that says a contact can be reached on a chat channel (written by the channel modules). */
export const CONTACT_CHANNEL_FIELD = {
  live_chat: "chat_session_id",
  facebook: "facebook_psid",
  instagram: "instagram_igsid",
};

/** Inbox list channel filter. */
export const INBOX_CHANNEL_FILTERS = [
  { key: "all", get label() { return lt("conversationChannels.inbox_channel_filters.all", {}, "All channels"); } },
  { key: "sms", label: "SMS" },
  { key: "whatsapp", label: "WhatsApp" },
  { key: "email", get label() { return lt("conversationChannels.inbox_channel_filters.email", {}, "Email"); } },
  { key: "live_chat", get label() { return lt("conversationChannels.inbox_channel_filters.live_chat", {}, "Chat"); } },
  { key: "facebook", label: "Facebook" },
  { key: "instagram", label: "Instagram" },
];

const visible = (thread) => (thread || []).filter((m) => m && m.type !== "note");

/** Does the conversation have a message on this channel? "all" (or nothing) matches every conversation. */
export function threadMatchesChannelFilter(thread, filter) {
  if (!filter || filter === "all") return true;
  return visible(thread).some((m) => m.type === filter);
}

const isInbound = (m) => Boolean(m && (m.isIncoming || m.from === "contact" || m.direction === "inbound"));

/** The newest message the contact sent on a channel the composer can answer on (not calls / notes), or null. */
export function latestInboundReplyable(thread) {
  const t = visible(thread);
  for (let i = t.length - 1; i >= 0; i--) {
    if (isInbound(t[i]) && composerChannelFor(t[i].type)) return t[i];
  }
  return null;
}

/**
 * Website chat / Facebook / Instagram channels this contact can be messaged on: the contact has the channel's id
 * (chat_session_id / facebook_psid / instagram_igsid) or the thread already has messages on it. Returned in a fixed
 * order (live_chat, facebook, instagram).
 */
export function reachableChatChannels(contact, thread) {
  const types = new Set(visible(thread).map((m) => m.type));
  return CHAT_CHANNELS.filter((ch) => types.has(ch) || Boolean(contact?.[CONTACT_CHANNEL_FIELD[ch]]));
}

/**
 * Inbox contact merge: the inbox shows duplicate contacts (same phone / email) as one conversation. Copies the chat
 * channel ids a duplicate has onto the merged contact and remembers which contact doc holds each one
 * (`_channelContactIds`), so a reply goes to the contact the channel module knows. Mutates and returns `canonical`.
 */
export function mergeChannelFields(canonical, duplicate) {
  if (!canonical) return canonical;
  const owners = { ...(canonical._channelContactIds || {}) };
  for (const field of Object.values(CONTACT_CHANNEL_FIELD)) {
    if (canonical[field] && !owners[field]) owners[field] = canonical.id;
    if (!canonical[field] && duplicate?.[field]) {
      canonical[field] = duplicate[field];
      owners[field] = duplicate.id;
    }
  }
  for (const extra of ["facebook_page_id", "facebook_page_name", "instagram_account_id", "instagram_username"]) {
    if (!canonical[extra] && duplicate?.[extra]) canonical[extra] = duplicate[extra];
  }
  canonical._channelContactIds = owners;
  return canonical;
}

/** The composer channel buttons for a conversation: SMS / WhatsApp / Email always, chat channels when reachable. */
export function composerChannelOptions(contact, thread) {
  return ["SMS", "WhatsApp", "Email", ...reachableChatChannels(contact, thread).map(composerChannelFor)];
}

/** Can the composer send on this channel to this contact right now (phone / email / chat id present)? */
export function canUseComposerChannel(channel, contact, thread) {
  if (channel === "Note") return true;
  if (channel === "SMS" || channel === "WhatsApp") return Boolean(contact?.phone);
  if (channel === "Email") return Boolean(contact?.email);
  const type = COMPOSER_CHANNEL_TYPE[channel];
  return Boolean(type && reachableChatChannels(contact, thread).includes(type));
}

/**
 * Which channel the composer starts on when a conversation is opened: the channel of the contact's latest message
 * (so a Facebook message is answered on Facebook), else the current choice if it still works for this contact, else
 * SMS / Email / the first chat channel the contact can be reached on. smsOff (textingSetup): the sub-account has no
 * phone number to text from, so Email takes the place of SMS when the contact has an address.
 */
export function defaultComposerChannel(contact, thread, current = "SMS", { smsOff = false } = {}) {
  const usable = (ch) => (smsOff && ch === "SMS" && contact?.email ? "Email" : ch);
  const inbound = latestInboundReplyable(thread);
  if (inbound) return usable(composerChannelFor(inbound.type));
  if (current && current !== "Note" && canUseComposerChannel(current, contact, thread)) return usable(current);
  if (contact?.phone) return usable("SMS");
  if (contact?.email) return "Email";
  const chat = reachableChatChannels(contact, thread)[0];
  return chat ? composerChannelFor(chat) : "SMS";
}

/** Is this error "no phone service is connected here" (and not a hiccup, which says nothing about it)? */
export function isNoPhoneError(err) {
  return /twilio is not (configured|connected)/i.test(String(err?.serverMessage || err?.message || ""));
}

/**
 * Can this sub-account text yet? From useTwilioNumbers ({ numbers, allNumbers, loading, error }) and the SMS provider
 * (MSG91 sends texts without a number). -> { smsOff, phoneOff }: no way to send SMS / no phone service at all (WhatsApp
 * through Twilio needs one). Only a known "nothing connected" may stop anyone from sending: both stay false while it
 * is loading, when it could not be read, and when the phone account has numbers but none is this sub-account's own
 * (it may text from its agency's number).
 */
export function textingSetup({ loading = false, error = null, numbers = [], allNumbers = [], msg91 = false, providerLoading = false } = {}) {
  const phoneOff = !loading && isNoPhoneError(error);
  const noNumber = !loading && !error && !(numbers || []).length && !(allNumbers || []).length;
  return { phoneOff, smsOff: (phoneOff || noNumber) && !msg91 && !providerLoading };
}

/**
 * The contact id to send a chat-channel message to. The inbox merges duplicate contacts (same phone / email) into one
 * conversation and the channel's id lives on one of them: prefers the contact of the newest message on that channel,
 * then the contact doc that holds the channel's id (mergeChannelFields), then the conversation's own id.
 */
export function channelContactId(type, contact, thread) {
  const t = visible(thread);
  for (let i = t.length - 1; i >= 0; i--) {
    if (t[i].type === type && typeof t[i].contact_id === "string" && t[i].contact_id) return t[i].contact_id;
  }
  const owner = contact?._channelContactIds?.[CONTACT_CHANNEL_FIELD[type]];
  return owner || contact?.id || null;
}

/** DND for one channel (dnd_settings is what the server enforces; `dnd` is the legacy copy the inbox used to write). */
export function isChannelDnd(contact, type) {
  const dnd = { ...(contact?.dnd || {}), ...(contact?.dnd_settings || {}) };
  return Boolean(dnd.all || dnd[type]);
}

/** DND toggles for the chat channels (same keys as Activity types and the workflow "Update DND" action). */
export const CHAT_DND_TOGGLES = [
  { key: "live_chat", get label() { return lt("conversationChannels.chat_dnd_toggles.live_chat", {}, "Website chat"); } },
  { key: "facebook", label: "Facebook Messenger" },
  { key: "instagram", get label() { return lt("conversationChannels.chat_dnd_toggles.instagram", {}, "Instagram DMs"); } },
];

/**
 * The message to show when sendChannelMessage fails. The server's HttpsError message is written for people (no chat
 * session, page not connected, Meta's 24-hour rule ...) and is shown as is; transport errors get plain wording.
 */
export function channelSendErrorMessage(err, channel = "") {
  const label = CHANNEL_LABELS[COMPOSER_CHANNEL_TYPE[channel]] || CHANNEL_LABELS[channel] || "message";
  const code = String(err?.code || "").replace(/^functions\//, "");
  const raw = String(err?.message || "").trim();
  if (code === "unavailable" || code === "deadline-exceeded" || /network|failed to fetch/i.test(raw)) {
    return "Couldn't reach the server. Check your connection and try again.";
  }
  if (code === "unauthenticated") return "Your session has expired. Sign in again to send messages.";
  if (code === "permission-denied" && !raw) return "You don't have permission to send messages in this sub-account.";
  if (code === "resource-exhausted" && !raw) return "Too many messages at once. Wait a moment and try again.";
  if (!raw || code === "internal" || /^internal$/i.test(raw)) {
    return `Couldn't send the ${label === "message" ? "message" : `${label} message`}. Please try again.`;
  }
  return raw;
}

const firstOf = (obj, keys) => {
  for (const k of keys) {
    const v = obj?.[k];
    if (v !== undefined && v !== null && String(v).trim() !== "") return v;
  }
  return null;
};

const toIso = (v) => {
  if (!v) return null;
  if (typeof v?.toDate === "function") return v.toDate().toISOString();
  if (typeof v === "object" && Number.isFinite(v.seconds)) return new Date(v.seconds * 1000).toISOString();
  const d = new Date(typeof v === "number" ? v : String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

/**
 * What the context panel shows about a website chat (ChatSession doc, read-only): the page the visitor is / was on,
 * when the chat started, and any details they typed in. Tolerates the different field names a session may use.
 */
export function chatSessionDetails(session) {
  if (!session) return null;
  const pageUrl = firstOf(session, ["page_url", "current_page_url", "last_page_url", "url", "page"]);
  return {
    pageUrl: pageUrl ? String(pageUrl) : null,
    pageTitle: firstOf(session, ["page_title", "current_page_title", "title"]),
    startedAt: toIso(firstOf(session, ["started_at", "created_at", "created_date"])),
    lastSeenAt: toIso(firstOf(session, ["last_seen_at", "last_message_at", "updated_at", "updated_date"])),
    visitorName: firstOf(session, ["visitor_name", "name"]),
    visitorEmail: firstOf(session, ["visitor_email", "email"]),
    visitorPhone: firstOf(session, ["visitor_phone", "phone"]),
    referrer: firstOf(session, ["referrer", "referrer_url"]),
    status: firstOf(session, ["status"]),
  };
}

/** Does the context panel have website chat / Facebook / Instagram details to show for this contact? */
export function hasContactChannels(contact, chatChannels = []) {
  return Boolean(contact?.chat_session_id || contact?.facebook_psid || contact?.instagram_igsid || (chatChannels || []).length);
}

/** Facebook / Instagram identity on a contact, for the context panel (null when the contact has none). */
export function socialIdentity(contact) {
  if (!contact) return null;
  const fb = contact.facebook_psid
    ? { pageName: firstOf(contact, ["facebook_page_name"]), name: firstOf(contact, ["facebook_name", "facebook_profile_name"]) }
    : null;
  const ig = contact.instagram_igsid
    ? { username: firstOf(contact, ["instagram_username"]) ? String(contact.instagram_username).replace(/^@/, "") : null, accountName: firstOf(contact, ["instagram_account_name", "instagram_account_username"]) }
    : null;
  return fb || ig ? { facebook: fb, instagram: ig } : null;
}
