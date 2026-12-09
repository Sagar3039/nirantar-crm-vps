/**
 * The Conversations inbox's SLA, saved views, response analytics and thread activities on the VPS
 * (server/src/conversations/inbox.js). Only sub-accounts on the VPS have them: callers hide the features when a call
 * fails (Firestore sub-accounts).
 */
import { pgRequest } from "@/lib/contactsApi";

const enc = encodeURIComponent;
const acc = (accountId) => `/v1/accounts/${enc(accountId)}`;

export const getSlaSettings = (accountId) => pgRequest("GET", `${acc(accountId)}/conversations/sla-settings`);
export const saveSlaSettings = (accountId, { enabled, settings }) => pgRequest("PUT", `${acc(accountId)}/conversations/sla-settings`, { body: { enabled, settings } });
export const dismissSla = (accountId, key) => pgRequest("POST", `${acc(accountId)}/conversations/${enc(key)}/sla/dismiss`, { body: {} });

export const listInboxViews = async (accountId) => (await pgRequest("GET", `${acc(accountId)}/inbox-views`)).views || [];
export const createInboxView = async (accountId, { name, config }) => (await pgRequest("POST", `${acc(accountId)}/inbox-views`, { body: { name, config } })).view;
export const updateInboxView = async (accountId, id, patch) => (await pgRequest("PATCH", `${acc(accountId)}/inbox-views/${enc(id)}`, { body: patch })).view;
export const deleteInboxView = (accountId, id) => pgRequest("DELETE", `${acc(accountId)}/inbox-views/${enc(id)}`);

export const getResponseStats = (accountId, { from, to }) => pgRequest("GET", `${acc(accountId)}/conversations/response-stats`, { query: { from, to } });
export const getThreadActivities = async (accountId, key) => (await pgRequest("GET", `${acc(accountId)}/conversations/${enc(key)}/activities`)).activities || [];

/** The server's summaries (SLA, last manual message, last outbound type) of up to 500 conversations by key. */
export async function getConversationSummaries(accountId, keys) {
  const out = [];
  for (let i = 0; i < keys.length; i += 200) {
    const part = keys.slice(i, i + 200);
    const r = await pgRequest("GET", `${acc(accountId)}/conversations`, { query: { keys: part.join(","), limit: 200 } });
    out.push(...(r.conversations || []));
  }
  return out;
}
