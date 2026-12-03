/**
 * Saved smart lists (Contacts tabs): VPS only, the account records API (server/src/records/routes.js, collection
 * SmartList). The lists are evaluated on the server too (server/src/repo/contactQuery.js reads them by id).
 */
import { pgRequest } from "@/lib/contactsApi";

const enc = encodeURIComponent;
const path = (accountId, id = null) => `/v1/accounts/${enc(accountId)}/records/SmartList${id ? `/${enc(id)}` : ""}`;

/** Every saved list of the sub-account. */
export const listSmartLists = async (accountId) => (await pgRequest("GET", path(accountId), { query: { limit: 2000 } })).records || [];

/** -> the saved list ({ id, ...doc }). sub_account_id / agency_id are set by the server. */
export const createSmartList = async (accountId, doc) => {
  const { id: _i, sub_account_id: _s, agency_id: _a, ...record } = doc || {};
  return (await pgRequest("POST", path(accountId), { body: { record } })).record;
};

/** Merges `patch` into the list. -> the saved list. */
export const updateSmartList = async (accountId, id, patch) => {
  const { id: _i, sub_account_id: _s, agency_id: _a, ...rest } = patch || {};
  return (await pgRequest("PATCH", path(accountId, id), { body: { patch: rest } })).record;
};

export const deleteSmartList = (accountId, id) => pgRequest("DELETE", path(accountId, id));
