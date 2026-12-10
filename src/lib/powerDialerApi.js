/** Power dialer sessions on the VPS (server/src/conversations/powerDialer.js). */
import { pgRequest } from "@/lib/contactsApi";

const enc = encodeURIComponent;
const base = (accountId) => `/v1/accounts/${enc(accountId)}/dialer-sessions`;
const one = (accountId, id) => `${base(accountId)}/${enc(id)}`;
const item = (accountId, id, itemId) => `${one(accountId, id)}/items/${enc(itemId)}`;

/** The server looks at no more picked contacts than this (and keeps the first 500 it can call). */
const MAX_PICKED = 2001;

export const listDialerSessions = async (accountId, { all = false } = {}) => (await pgRequest("GET", base(accountId), { query: all ? { all: "1" } : {} })).sessions || [];
/** selection: { contactIds } or { spec } (the Contacts list's filter). -> { session, excluded: { reason: n }, more } */
export const createDialerSession = (accountId, { selection, ...rest }) => pgRequest("POST", base(accountId), {
  body: { ...rest, ...(selection.spec ? { spec: selection.spec } : { contact_ids: selection.contactIds.slice(0, MAX_PICKED) }) },
});
export const getDialerSession = (accountId, id) => pgRequest("GET", one(accountId, id));
export const updateDialerSession = (accountId, id, patch) => pgRequest("PATCH", one(accountId, id), { body: patch });
export const nextDialerContact = (accountId, id, body) => pgRequest("POST", `${one(accountId, id)}/next`, { body });
export const dialDialerContact = (accountId, id, itemId, body) => pgRequest("POST", `${item(accountId, id, itemId)}/dial`, { body });
export const saveDialerOutcome = (accountId, id, itemId, body) => pgRequest("POST", `${item(accountId, id, itemId)}/outcome`, { body });

const TAB_KEY = "inasuitcase_power_dialer_tab";
let memoryTab = "";
const newTabId = () => Math.random().toString(36).slice(2) + Date.now().toString(36);
/** This browser tab's id: the same after a reload, another one in another tab. */
export function dialerTabId() {
  try {
    let id = sessionStorage.getItem(TAB_KEY);
    if (!id) {
      id = newTabId();
      sessionStorage.setItem(TAB_KEY, id);
    }
    return id;
  } catch {
    memoryTab = memoryTab || newTabId();
    return memoryTab;
  }
}

/** Outcomes: `value` is saved on the call (the words the dialer's own after-call form saves, where it has them). */
export const OUTCOMES = [
  { key: "interested", value: "Interested" },
  { key: "not_interested", value: "Not Interested" },
  { key: "no_answer", value: "No Answer" },
  { key: "left_voicemail", value: "Voicemail" },
  { key: "wrong_number", value: "Wrong / Invalid Number" },
  { key: "busy", value: "Busy" },
  { key: "call_back", value: "Call Back" },
];
export const CALL_BACK = "Call Back";
