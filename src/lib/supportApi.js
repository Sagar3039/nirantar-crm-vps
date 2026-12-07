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
  breachReason: (caseId, milestone, reason, note = "") => supportApi("desk_breach_reason", { caseId, milestone, reason, note }),
  reports: (from, to) => supportApi("desk_reports", { from, to }),
  settings: () => supportApi("desk_settings"),
  saveSettings: (settings) => supportApi("desk_settings_save", { settings }),
  entitlements: (search, cursor) => supportApi("desk_entitlements", { search, ...(cursor ? { cursor } : {}) }),
  saveEntitlement: (agencyId, entitlement) => supportApi("desk_entitlement_save", { agencyId, entitlement }),
  agents: () => supportApi("desk_agents"),
  saveAgent: (agent) => supportApi("desk_agent_save", { agent }),
  presence: (presence) => supportApi("desk_presence", { presence }),
};

/* ---- help center + assistant, signed in (server/src/support/kbApi.js, docs/vps/HELP_CENTER.md) ---- */

const acct = (accountId) => (accountId ? { accountId } : {});
/** What the person may read follows their plan; accountId: the sub-account they are in (its agency's plan). */
export const kb = {
  home: (accountId) => supportApi("kb_home", acct(accountId)),
  search: (q, accountId) => supportApi("kb_search", { q, ...acct(accountId) }),
  article: (articleId, { accountId, session } = {}) => supportApi("kb_article", { articleId, ...acct(accountId), ...(session ? { session } : {}) }),
  vote: (articleId, helpful, accountId) => supportApi("kb_vote", { articleId, helpful, ...acct(accountId) }),
  /** Deflection: suggestions while the subject is typed (session: one visit of the form). */
  suggest: (q, session, accountId) => supportApi("kb_suggest", { q, session, ...acct(accountId) }),
  deflect: (session, { articleId, solved } = {}) => supportApi("kb_deflect", { session, ...(articleId ? { articleId } : {}), ...(solved ? { solved: true } : {}) }),
  ask: (sessionId, question, accountId) => supportApi("bot_ask", { ...(sessionId ? { sessionId } : {}), question, ...acct(accountId) }),
  feedback: (sessionId, helpful) => supportApi("bot_feedback", { sessionId, helpful }),
  /** "Talk to a person": a case with the conversation (Gold / Platinum; Free gets the upgrade answer). */
  handoff: (sessionId, message, accountId) => supportApi("bot_handoff", { sessionId, ...(message ? { message } : {}), ...acct(accountId) }),
};

/** The Knowledge Base tab of the support desk (platform admins; the server checks). */
export const kbDesk = {
  list: (payload = {}) => supportApi("desk_kb_list", payload),
  get: (articleId) => supportApi("desk_kb_get", { articleId }),
  taxonomy: () => supportApi("desk_kb_taxonomy"),
  save: (article) => supportApi("desk_kb_save", { article }),
  publish: (articleId) => supportApi("desk_kb_publish", { articleId }),
  setStatus: (articleId, to, successorId) => supportApi("desk_kb_status", { articleId, to, ...(successorId ? { successorId } : {}) }),
  reviewed: (articleId) => supportApi("desk_kb_reviewed", { articleId }),
  restore: (articleId, version) => supportApi("desk_kb_restore", { articleId, version }),
  remove: (articleId) => supportApi("desk_kb_delete", { articleId }),
  saveCategory: (category) => supportApi("desk_kb_category_save", { category }),
  deleteCategory: (categoryId) => supportApi("desk_kb_category_delete", { categoryId }),
  saveSection: (section) => supportApi("desk_kb_section_save", { section }),
  deleteSection: (sectionId) => supportApi("desk_kb_section_delete", { sectionId }),
  reports: (from, to) => supportApi("desk_kb_reports", { from, to }),
  fromCase: (caseId) => supportApi("desk_kb_from_case", { caseId }),
  importDocs: (publish = false) => supportApi("desk_kb_import", { publish }),
};
