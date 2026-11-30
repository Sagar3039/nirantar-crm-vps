/**
 * Conversations "⋮" message menu - the parts that talk to Firebase (the pure rules are in messageInfoModel.js).
 *
 *   loadMessageExtras(src, accountId)   read-only: the email's CampaignRecipient row (opens / clicks / bounce, written by
 *                                       the tracking pixel and the email service's reports) and the bulk action / campaign that
 *                                       sent it ({ kind, id, name }). Anything this person may not read is skipped.
 *   resendMessage({...})                sends a failed message again through the same callables as the composer
 *                                       (sendSms / sendEmail / sendChannelMessage): the server checks permission, Do
 *                                       Not Disturb, the wallet and the WhatsApp 24-hour rule, and writes a new
 *                                       Activity. The failed one stays in the thread as it was.
 */
import { db } from "@/lib/firebase";
import { collection, doc, getDoc, getDocs, limit, query, where } from "firebase/firestore";
import { sendConversationSms, sendConversationEmail, sendChannelMessage } from "@/lib/conversationMessaging";
import { channelContactId } from "@/lib/conversationChannels";
import { messageSource, resendPlan } from "@/lib/messageInfoModel";
import { accountOnVps, vpsRequest } from "@/lib/vpsRecords";

async function readTenantDoc(coll, id, accountId) {
  if (!id || !accountId) return null;
  try {
    const snap = await getDoc(doc(db, coll, String(id)));
    if (!snap.exists()) return null;
    const data = snap.data();
    return data?.sub_account_id === accountId ? { id: snap.id, ...data } : null;
  } catch {
    return null; // no access (rules) or offline: Message Info shows what the message itself says
  }
}

export async function loadMessageExtras(src, accountId) {
  // A sub-account on the VPS: one read of GET /message-extras (server/src/records/conversationStats.js).
  if (accountOnVps(accountId)) {
    const q = { recipient_id: src.campaign_recipient_id || src.bulk_recipient_id || "", campaign_id: src.campaign_id || "", contact_id: src.contact_id || "", bulk_action_id: src.bulk_action_id || "" };
    try {
      const r = await vpsRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/message-extras`, { query: q });
      return { recipient: r.recipient || null, origin: r.origin || null };
    } catch {
      return { recipient: null, origin: null };
    }
  }
  let recipient = null;
  const rid = src.campaign_recipient_id || src.bulk_recipient_id;
  if (rid) {
    recipient = await readTenantDoc("CampaignRecipient", rid, accountId);
  } else if (src.campaign_id && src.contact_id && accountId) {
    try {
      const snap = await getDocs(query(
        collection(db, "CampaignRecipient"),
        where("sub_account_id", "==", accountId),
        where("campaign_id", "==", String(src.campaign_id)),
        where("contact_id", "==", String(src.contact_id)),
        limit(1),
      ));
      recipient = snap.empty ? null : snap.docs[0].data();
    } catch {
      recipient = null;
    }
  }

  let origin = null;
  // A bulk email carries its bulk action's id as campaign_id (it is sent through the campaign email path).
  const bulkId = src.bulk_action_id || (src.campaign_id && recipient?.bulk ? src.campaign_id : null);
  if (bulkId) {
    const a = await readTenantDoc("BulkAction", bulkId, accountId);
    origin = { kind: "bulk", id: String(bulkId), name: a ? a.title || a.action_name || a.name || "" : "" };
  } else if (src.campaign_id) {
    const a = await readTenantDoc("BulkAction", src.campaign_id, accountId);
    if (a) origin = { kind: "bulk", id: String(src.campaign_id), name: a.title || a.action_name || a.name || "" };
    else {
      const c = await readTenantDoc("Campaign", src.campaign_id, accountId);
      origin = { kind: "campaign", id: String(src.campaign_id), name: c?.name || "" };
    }
  }
  return { recipient, origin };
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
