/**
 * Conversations "⋮" message menu - the parts that talk to the server (the pure rules are in messageInfoModel.js).
 *
 *   loadMessageExtras(src, accountId)   read-only: the email's CampaignRecipient row (opens / clicks / bounce, written by
 *                                       the tracking pixel and the email service's reports) and the bulk action / campaign that
 *                                       sent it ({ kind, id, name }). Anything this person may not read is skipped.
 *   resendMessage({...})                sends a failed message again through the same callables as the composer
 *                                       (sendSms / sendEmail / sendChannelMessage): the server checks permission, Do
 *                                       Not Disturb, the wallet and the WhatsApp 24-hour rule, and writes a new
 *                                       Activity. The failed one stays in the thread as it was.
 */
import { sendConversationSms, sendConversationEmail, sendChannelMessage } from "@/lib/conversationMessaging";
import { channelContactId } from "@/lib/conversationChannels";
import { messageSource, resendPlan } from "@/lib/messageInfoModel";
import { vpsRequest } from "@/lib/vpsRecords";

/** One read of GET /message-extras (server/src/records/conversationStats.js). */
export async function loadMessageExtras(src, accountId) {
  if (!accountId) return { recipient: null, origin: null };
  const q = { recipient_id: src.campaign_recipient_id || src.bulk_recipient_id || "", campaign_id: src.campaign_id || "", contact_id: src.contact_id || "", bulk_action_id: src.bulk_action_id || "" };
  try {
    const r = await vpsRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/message-extras`, { query: q });
    return { recipient: r.recipient || null, origin: r.origin || null };
  } catch {
    return { recipient: null, origin: null }; // no access or offline: Message Info shows what the message itself says
  }
}

const senderLabel = (u) => u?.displayName || u?.name || u?.email?.split("@")[0] || "Agent";

export async function resendMessage({ message, contact, accountId, thread = [], chatChannels = [], fromNumber, mailboxProvider, user }) {
  const plan = resendPlan(message, { contact, chatChannels });
  if (!plan) throw new Error("This message can't be sent again from here.");
  const src = messageSource(message);
  const text = String(message?.text ?? message?.content ?? "");
  const contactId = (typeof src.contact_id === "string" && src.contact_id) || contact?.id || null;
  const files = (src.attachments || []).map(({ path, url, name, content_type, size }) => ({
    ...(path ? { path } : {}), url, name: name || "file", content_type: content_type || "application/octet-stream", size: Number(size) || 0,
  }));
  const sender = { senderName: senderLabel(user), senderPhoto: user?.photoURL || user?.photo_url || "" };

  if (plan.channel === "sms" || plan.channel === "whatsapp") {
    const isWhatsApp = plan.channel === "whatsapp";
    return sendConversationSms({
      accountId,
      to: isWhatsApp ? `whatsapp:${contact.phone}` : contact.phone,
      // WhatsApp always goes out from the WhatsApp sender configured for the sub-account (as from the composer).
      ...(!isWhatsApp && fromNumber ? { from: fromNumber } : {}),
      message: text,
      contactId,
      ...sender,
      ...(files.length ? { attachments: files } : {}),
    });
  }
  if (plan.channel === "email") {
    return sendConversationEmail({
      to: contact.email,
      subject: String(src.title || "").trim(),
      text,
      subAccountId: accountId,
      contactId,
      ...sender,
      ...(mailboxProvider ? { mailboxProvider } : {}),
      ...(files.length ? { attachments: files } : {}),
    });
  }
  return sendChannelMessage({
    accountId,
    contactId: channelContactId(plan.channel, contact, thread),
    channel: plan.channel,
    text,
    ...(files.length ? { attachments: files.map(({ url, name, content_type, size }) => ({ url, name, content_type, size })) } : {}),
  });
}
