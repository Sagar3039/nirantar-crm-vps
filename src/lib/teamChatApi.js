/**
 * Team Chat on the VPS (server/src/conversations/teamChat.js): the sub-account's people message each other.
 * Live: an "team_chat" event on the sub-account's stream carries the chat id only; callers read again.
 */
import { pgRequest } from "@/lib/contactsApi";

const enc = encodeURIComponent;
const base = (accountId) => `/v1/accounts/${enc(accountId)}/team-chats`;
const one = (accountId, id) => `${base(accountId)}/${enc(id)}`;

/** -> { chats, unread } */
export const listTeamChats = async (accountId) => {
  const r = await pgRequest("GET", base(accountId));
  return { chats: r.chats || [], unread: r.unread || 0 };
};
export const startDirectChat = async (accountId, userId) => (await pgRequest("POST", base(accountId), { body: { kind: "dm", user_id: userId } })).chat;
export const createChannel = async (accountId, { name, memberIds }) => (await pgRequest("POST", base(accountId), { body: { kind: "channel", name, member_ids: memberIds } })).chat;
export const renameChannel = async (accountId, id, name) => (await pgRequest("PATCH", one(accountId, id), { body: { name } })).chat;
export const addChannelMembers = async (accountId, id, userIds) => (await pgRequest("POST", `${one(accountId, id)}/members`, { body: { user_ids: userIds } })).chat;
/** Own uid: leave the channel. */
export const removeChannelMember = (accountId, id, uid) => pgRequest("DELETE", `${one(accountId, id)}/members/${enc(uid)}`);

/** -> { messages (oldest first), hasMore } */
export const listTeamMessages = (accountId, id, { before = null, limit = 50 } = {}) => pgRequest("GET", `${one(accountId, id)}/messages`, { query: { limit, before } });
export const sendTeamMessage = async (accountId, id, body) => (await pgRequest("POST", `${one(accountId, id)}/messages`, { body })).message;
export const editTeamMessage = async (accountId, id, mid, body) => (await pgRequest("PATCH", `${one(accountId, id)}/messages/${enc(mid)}`, { body })).message;
export const deleteTeamMessage = async (accountId, id, mid) => (await pgRequest("DELETE", `${one(accountId, id)}/messages/${enc(mid)}`)).message;
export const markTeamChatRead = (accountId, id, seq) => pgRequest("POST", `${one(accountId, id)}/read`, { body: { seq } });

export const MAX_TEAM_FILE = 25 * 1024 * 1024;
/** One file for a chat, stored where only its members can open it. -> { path, name, content_type, size } */
export async function uploadTeamFile(accountId, chatId, file) {
  const { pgUploadFile } = await import("@/lib/marketingApi");
  const up = await pgUploadFile(accountId, `teamchat/${chatId}`, file);
  return { path: up.path, name: file.name || up.name, content_type: up.content_type, size: up.size };
}

/**
 * The newest page read again, put behind the older messages already on screen. A gap (more new messages than one page)
 * drops the older ones: they load again by scrolling. -> { messages, hasMore }
 */
export function mergeNewest(shown, page) {
  const first = page.messages[0]?.seq;
  if (first === undefined) return { messages: [], hasMore: false };
  const older = shown.messages.filter((m) => m.seq < first);
  if (!older.length) return page;
  if (older[older.length - 1].seq < first - 1) return page;
  return { messages: [...older, ...page.messages], hasMore: shown.hasMore };
}
