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
