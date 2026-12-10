/**
 * Group text messages with customers (server/src/conversations/groupSms.js), off until a sub-account admin turns them
 * on. Live: a "group_sms" event on the sub-account's stream carries the group's id only; callers read again.
 */
import { pgRequest } from "@/lib/contactsApi";

const enc = encodeURIComponent;
const base = (accountId) => `/v1/accounts/${enc(accountId)}/group-sms`;
const one = (accountId, id) => `${base(accountId)}/${enc(id)}`;

/** Twilio: 10 people in a group text, our number included. */
export const MAX_GROUP_CONTACTS = 9;

/** -> { enabled, can_edit, numbers } */
const settingsOf = (r) => ({ ...r, enabled: r?.enabled === true, numbers: r?.numbers || [] });
export const getGroupSmsSettings = async (accountId) => settingsOf(await pgRequest("GET", `${base(accountId)}/settings`));
export const saveGroupSmsSettings = async (accountId, enabled) => settingsOf(await pgRequest("PUT", `${base(accountId)}/settings`, { body: { enabled } }));
/** -> { threads, unread } */
export const listGroups = (accountId) => pgRequest("GET", base(accountId));
export const getGroup = async (accountId, id) => (await pgRequest("GET", one(accountId, id))).thread;
export const createGroup = async (accountId, { contactIds, from, name }) => (await pgRequest("POST", base(accountId), { body: { contact_ids: contactIds, from, name } })).thread;
export const renameGroup = async (accountId, id, name) => (await pgRequest("PATCH", one(accountId, id), { body: { name } })).thread;
export const closeGroup = async (accountId, id) => (await pgRequest("POST", `${one(accountId, id)}/close`, { body: {} })).thread;
export const removeFromGroup = async (accountId, id, participantId) => (await pgRequest("DELETE", `${one(accountId, id)}/participants/${enc(participantId)}`)).thread;
/** -> { messages (oldest first), hasMore } */
export const listGroupMessages = (accountId, id, { before = null, limit = 50 } = {}) => pgRequest("GET", `${one(accountId, id)}/messages`, { query: { limit, before } });
export const sendGroupMessage = async (accountId, id, body) => (await pgRequest("POST", `${one(accountId, id)}/messages`, { body: { body } })).message;
export const markGroupRead = (accountId, id, seq) => pgRequest("POST", `${one(accountId, id)}/read`, { body: { seq } });
