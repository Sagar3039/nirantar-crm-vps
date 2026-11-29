/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/conversations/channels.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Website chat, Facebook Messenger and Instagram DMs in Conversations: the shared contract and the one callable the
 * inbox uses to reply on any of them.
 *
 * MESSAGE MODEL (same as SMS / WhatsApp / email): every message is an `Activity` doc
 *   { type: "live_chat" | "facebook" | "instagram", direction: "inbound" | "outbound", description: <text>,
 *     attachments?: [{ url, name, content_type, size }], contact_id, contact_name, sub_account_id, agency_id?,
 *     status: "completed" | "failed", provider_message_id, channel_thread_id, created_date, updated_date,
 *     title, owner_email (outbound: the sender's email) }
 *   - live_chat: channel_thread_id = ChatSession id
 *   - facebook:  channel_thread_id = `${pageId}:${psid}`
 *   - instagram: channel_thread_id = `${igAccountId}:${igsid}`
 *
 * CONTACT FIELDS (written by the channel modules when they match / create a contact):
 *   facebook_psid, facebook_page_id, instagram_igsid, instagram_account_id, instagram_username,
 *   chat_session_id (latest website chat), source ("Website chat" / "Facebook" / "Instagram" for new contacts)
 *
 * CHANNEL MODULES (each exports `cloudFunctions` and `send`):
 *   ./liveChat.js  send({ accountId, contactId, contact, text, attachments, sender }) -> { providerMessageId }
 *   ./meta.js      send({ accountId, contactId, contact, channel: "facebook"|"instagram", text, attachments, sender })
 *                    -> { providerMessageId }
 *   A send throws HttpsError with a clear message when the channel can't reach the contact (no chat session,
 *   page not connected, outside Meta's 24-hour window, ...).
 */
const { onCall, HttpsError } = require("../../apps/fb/https.cjs") /* VPS: was firebase-functions/v2/https */;
const { db } = require("../../apps/fb/admin.cjs") /* VPS: was ../lib/admin */;
const { requireActiveUser, requireAccountAccess, assertStaffCan, loadSubAccount } = require("../../apps/fb/guard.cjs") /* VPS: was ../lib/guard */;
const { isChannelDnd, dndRefusalMessage } = require("../../liveChat/vendor/helpers.cjs") /* VPS: was ./helpers */;

const CHANNELS = ["live_chat", "facebook", "instagram"];
const LABEL = { live_chat: "Chat", facebook: "Facebook", instagram: "Instagram" };
const DND_LABEL = { live_chat: "website chat", facebook: "Facebook Messenger", instagram: "Instagram DMs" };

function moduleFor(channel) {
  return channel === "live_chat" ? require("../../apps/fb/liveChatSend.cjs") /* VPS: was ./liveChat */ : require("./meta.cjs") /* VPS: was ./meta */;
}

/**
 * Sends one message on a channel and records it in the contact's conversation. Used by the inbox callable below and
 * by workflows (server side). Returns { activityId, providerMessageId }.
 */
async function deliverOutbound({ accountId, contactId, channel, text, attachments = [], sender = null, extra = {} }) {
  if (!CHANNELS.includes(channel)) throw new HttpsError("invalid-argument", "Unknown channel.");
  const body = String(text || "").trim();
  if (!body && !attachments.length) throw new HttpsError("invalid-argument", "Type a message first.");
  if (body.length > 2000) throw new HttpsError("invalid-argument", "Messages are limited to 2,000 characters.");
  const snap = await db.collection("Contact").doc(String(contactId || "")).get();
  const contact = snap.exists ? { id: snap.id, ...snap.data() } : null;
  if (!contact || contact.sub_account_id !== accountId) throw new HttpsError("not-found", "Contact not found.");
  // Do Not Disturb is enforced here too (the inbox also checks, but the server is the source of truth).
  if (isChannelDnd(contact, channel)) {
    const msg = dndRefusalMessage(contact, channel).replace(`for ${channel}.`, `for ${DND_LABEL[channel]}.`);
    throw new HttpsError("failed-precondition", msg);
  }

  const result = await moduleFor(channel).send({ accountId, contactId, contact, channel, text: body, attachments, sender });
  const now = new Date().toISOString();
  const ref = db.collection("Activity").doc();
  await ref.set({
    type: channel,
    direction: "outbound",
    title: `${LABEL[channel]} message sent`,
    description: body,
    ...(attachments.length ? { attachments } : {}),
    contact_id: contactId,
    contact_name: [contact.first_name, contact.last_name].filter(Boolean).join(" ") || contact.name || "",
    sub_account_id: accountId,
    agency_id: contact.agency_id || null,
    owner_email: sender?.email || "",
    sent_by_uid: sender?.uid || null,
    status: "completed",
    provider_message_id: result?.providerMessageId || null,
    channel_thread_id: result?.threadId || null,
    created_date: now,
    updated_date: now,
    ...extra,
  });
  return { activityId: ref.id, providerMessageId: result?.providerMessageId || null };
}

/** Callable for the inbox: { accountId, contactId, channel, text, attachments? } */
const sendChannelMessage = onCall(async (request) => {
  const caller = await requireActiveUser(request);
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  // Same permission as other chat-style replies (SMS / WhatsApp): Conversations > "Send SMS messages".
  assertStaffCan({ ...caller.profile, uid: caller.uid }, accountId, "conversations", "send_sms", "send messages", await loadSubAccount(accountId));
  const { contactId, channel, text } = request.data || {};
  const attachments = Array.isArray(request.data?.attachments) ? request.data.attachments.slice(0, 5) : [];
  return deliverOutbound({
    accountId, contactId, channel, text, attachments,
    sender: { uid: caller.uid, email: caller.profile?.email || caller.token?.email || "", name: caller.profile?.display_name || caller.profile?.first_name || "" },
  });
});

module.exports = { CHANNELS, LABEL, deliverOutbound, cloudFunctions: { sendChannelMessage } };
