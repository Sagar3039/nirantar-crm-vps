/**
 * Conversations composer -> Cloud Functions. The server writes every outbound Activity (sendSms / sendEmail) and owns
 * scheduled messages (scheduleMessage), so the browser never writes a message record itself.
 *
 *   sendConversationSms({ accountId, to, from, message, contactId, attachments })   -> { activityId, sid, ... }
 *   sendConversationEmail({ subAccountId, to, subject, text, contactId, mailboxProvider, attachments }) -> { activityId, from, provider }
 *   scheduleConversationMessage({ accountId, op, ... })                            -> { id, status, send_at }
 *   sendChannelMessage({ accountId, contactId, channel, text, attachments })      -> { activityId, providerMessageId }
 *       channel: "live_chat" | "facebook" | "instagram" (website chat, Messenger, Instagram DMs);
 *       attachments: up to 5 [{ url, name, content_type, size }]. Errors carry a message written for people.
 *   uploadConversationAttachment(accountId, contactId, file)                      -> { path, url, name, content_type, size }
 */
import { httpsCallable } from "@/lib/callable";
import { functions, getStorageInstance } from "@/lib/firebase";
import { callConversations } from "@/lib/conversationsApi";
import { accountOnVps, vpsRequest } from "@/lib/vpsRecords";

const call = async (name, payload) => (await httpsCallable(functions, name)(payload)).data;
/** SMS and scheduled messages of a sub-account on PostgreSQL go to the VPS API (conversationsApi.callConversations). */
const routed = async (name, payload) => (await callConversations(name, payload)).data;

export const sendConversationSms = (payload) => routed("sendSms", payload);
/** E-mail of a sub-account on the VPS: POST /v1/accounts/:a/messages/email (server/src/records/conversationEmail.js). */
export const sendConversationEmail = (payload) => (accountOnVps(payload?.subAccountId)
  ? vpsRequest("POST", `/v1/accounts/${encodeURIComponent(payload.subAccountId)}/messages/email`, { body: payload })
  : call("sendEmail", payload));
export const scheduleConversationMessage = (payload) => routed("scheduleMessage", payload);
export const sendChannelMessage = (payload) => call("sendChannelMessage", payload);

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

/** Uploads one file to accounts/{accountId}/conversations/{contactId}/... and returns the attachment descriptor. */
export async function uploadConversationAttachment(accountId, contactId, file) {
  if (file.size > MAX_ATTACHMENT_BYTES) throw new Error("File too large (max 10 MB).");
  const safe = String(file.name || "file").replace(/[^\w.\- ]+/g, "_").slice(0, 120) || "file";
  if (accountOnVps(accountId)) return uploadToVps(accountId, contactId, file, safe);
  const path = `accounts/${accountId}/conversations/${contactId || "unknown"}/${Date.now()}_${safe}`;
  const [{ ref, uploadBytes, getDownloadURL }, storage] = await Promise.all([import("firebase/storage"), getStorageInstance()]);
  const storageRef = ref(storage, path);
  await uploadBytes(storageRef, file, { contentType: file.type || "application/octet-stream" });
  const url = await getDownloadURL(storageRef);
  return { path, url, name: file.name || safe, content_type: file.type || "application/octet-stream", size: file.size || 0 };
}

/**
 * A sub-account on the VPS: the VPS file store (POST /v1/accounts/:a/uploads, area conversations/<contact>). The
 * message keeps the stable link (shown in the app with the file-session cookie); the server signs it when Twilio /
 * Meta must fetch it (server/src/conversations/context.js providerMediaUrl).
 */
async function uploadToVps(accountId, contactId, file, safe) {
  const { pgUploadFile, ensureFilesSession } = await import("@/lib/marketingApi");
  const folder = /^[A-Za-z0-9_-]{1,64}$/.test(String(contactId || "")) ? String(contactId) : "unknown";
  const up = await pgUploadFile(accountId, `conversations/${folder}`, file, undefined, { name: file.name || safe, contentType: file.type || "application/octet-stream" });
  ensureFilesSession().catch(() => {});
  return { path: up.path, url: up.url, name: file.name || safe, content_type: up.content_type || file.type || "application/octet-stream", size: up.size ?? file.size ?? 0 };
}

/** Human file size: 1.2 MB / 340 KB. */
export function formatBytes(n) {
  const b = Number(n) || 0;
  if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
  if (b >= 1024) return `${Math.round(b / 1024)} KB`;
  return b ? `${b} B` : "";
}
