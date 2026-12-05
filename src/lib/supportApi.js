/**
 * The `support` callable (functions/src/support/api.js): a person's own requests, and the platform admins' inbox.
 * Errors keep `code` ("functions/already-exists") and `details` ({ requestId }).
 */
import { supportApi } from "@/lib/agencyApi";

export const getSupportConfig = (accountId) => supportApi("config", accountId ? { accountId } : {});
export const listRequests = (cursor) => supportApi("list", cursor ? { cursor } : {});
export const getRequest = (requestId) => supportApi("get", { requestId });
export const olderMessages = (requestId, cursor) => supportApi("messages", { requestId, cursor });
export const createRequest = (data) => supportApi("create", data);
export const replyToRequest = (requestId, message, screenshots = []) => supportApi("reply", { requestId, message, ...(screenshots.length ? { screenshots } : {}) });
export const solveRequest = (requestId) => supportApi("solve", { requestId });
/** One private screenshot: { type, data (base64) }. Never a link. */
export const loadScreenshot = (requestId, messageId, fileId) => supportApi("file", { requestId, messageId, fileId });

/** Platform admins only (the server checks). */
export const team = {
  list: (payload) => supportApi("admin_list", payload),
  counts: () => supportApi("admin_counts"),
  people: () => supportApi("admin_people"),
  get: (requestId) => supportApi("admin_get", { requestId }),
  messages: (requestId, cursor) => supportApi("admin_messages", { requestId, cursor }),
  reply: (requestId, message, solve = false) => supportApi("admin_reply", { requestId, message, ...(solve ? { solve: true } : {}) }),
  addNote: (requestId, body) => supportApi("admin_note", { requestId, body }),
  deleteNote: (noteId) => supportApi("admin_delete_note", { noteId }),
  update: (requestId, changes) => supportApi("admin_update", { requestId, changes }),
  exportRows: (payload) => supportApi("admin_export", payload),
};

/** base64 -> an object URL an <img> can show. Only picture types the server accepts. */
export function pictureUrl({ type, data }) {
  const safe = /^image\/(png|jpeg|webp)$/.test(type) ? type : "image/png";
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  return URL.createObjectURL(new Blob([bytes], { type: safe }));
}

/* ---- the support desk (server/src/support/deskApi.js, docs/vps/SUPPORT_DESK.md) ---- */

/** { entitlement: { tier, status, grace_until, capabilities: { open_case, live_chat, ... }, chat_hours } } */
export const getEntitlement = (accountId) => supportApi("entitlement", accountId ? { accountId } : {});
/** Rate a resolved request 1-5 (once). */
export const rateRequest = (requestId, score, comment = "") => supportApi("csat", { requestId, score, ...(comment ? { comment } : {}) });

/** The agent console (platform admins; the server checks). */
export const desk = {
  counts: () => supportApi("desk_counts"),
  queue: (payload) => supportApi("desk_queue", payload),
  get: (caseId) => supportApi("desk_case", { caseId }),
  transition: (caseId, to, extra = {}) => supportApi("desk_transition", { caseId, to, ...extra }),
  update: (caseId, changes) => supportApi("desk_update", { caseId, changes }),
  assign: (caseId, assignee) => supportApi("desk_assign", { caseId, assignee }),
  reply: (caseId, message, then, summary = "") => supportApi("desk_reply", { caseId, message, then, ...(summary ? { summary } : {}) }),
  note: (caseId, body) => supportApi("desk_note", { caseId, body }),
  escalate: (caseId, to, summary, warRoom = false) => supportApi("desk_escalate", { caseId, to, summary, war_room: warRoom }),
  merge: (caseId, into) => supportApi("desk_merge", { caseId, into }),
  bulk: (caseIds, op, value) => supportApi("desk_bulk", { caseIds, op, value }),
  macros: () => supportApi("desk_macros"),
  saveMacro: (macro) => supportApi("desk_macro_save", { macro }),
  deleteMacro: (macroId) => supportApi("desk_macro_delete", { macroId }),
  applyMacro: (caseId, macroId) => supportApi("desk_apply_macro", { caseId, macroId }),
  reports: (from, to) => supportApi("desk_reports", { from, to }),
  settings: () => supportApi("desk_settings"),
  saveSettings: (settings) => supportApi("desk_settings_save", { settings }),
  entitlements: (search, cursor) => supportApi("desk_entitlements", { search, ...(cursor ? { cursor } : {}) }),
  saveEntitlement: (agencyId, entitlement) => supportApi("desk_entitlement_save", { agencyId, entitlement }),
  agents: () => supportApi("desk_agents"),
  saveAgent: (agent) => supportApi("desk_agent_save", { agent }),
  presence: (presence) => supportApi("desk_presence", { presence }),
};
