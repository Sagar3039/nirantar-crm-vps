/**
 * The signed-in user's notifications (bell + Notifications page), on the VPS: GET /v1/notifications (pages), GET
 * /v1/notifications/unread, POST read / read-all / delete. Writes never throw: they return { done, failed } so
 * callers roll back only what failed (see writeFailureMessage).
 */
import { backendEnv } from "@/lib/backendEnv";
import { vpsRequest } from "@/lib/vpsRecords";
import { NOTIFICATION_PAGE_SIZE, sortNewestFirst } from "./notificationUtils";

/** The Firebase "index still building" answer; the VPS never gives it, kept for the pages that check. */
export const isIndexMissing = (err) => err?.code === "failed-precondition";
export const isPermissionDenied = (err) => err?.code === "permission-denied" || /insufficient permissions/i.test(String(err?.message || ""));

/*
 * The bell lives on the VPS only (server/src/admin/notifications.js, staff_notifications; Firestore Notification
 * documents were loaded there by the importer). Polled every 30 s and when the tab gets focus.
 */
export const vpsBellOn = () => Boolean(backendEnv.VITE_CRM_API_URL);

/** One page of the feed: { items, cursor } (cursor null at the end). */
export async function vpsFeedPage(mode = "all", cursor = null, size = NOTIFICATION_PAGE_SIZE) {
  const r = await vpsRequest("GET", "/v1/notifications", { query: { mode, limit: Math.min(size, 100), cursor } });
  return { items: r.notifications || [], cursor: r.nextCursor || null };
}
/** Ids of the user's unread notifications (newest 400). */
export async function vpsUnreadIds() {
  const r = await vpsRequest("GET", "/v1/notifications/unread");
  return r.ids || [];
}
/** Two lists as one, newest first; the second wins for an id in both. */
export function mergeSources(a, b) {
  const byId = new Map();
  for (const n of a || []) byId.set(n.id, n);
  for (const n of b || []) byId.set(n.id, n);
  return sortNewestFirst([...byId.values()]);
}
/** Polls `load` now, every `everyMs` and when the tab gets focus. -> stop */
export function pollVps(load, everyMs = 30000) {
  if (!vpsBellOn()) return () => {};
  let stopped = false;
  const tick = () => { if (!stopped) load().catch((err) => console.warn("[notifications] bell failed:", err?.code || err?.message)); };
  tick();
  const t = setInterval(tick, everyMs);
  const onFocus = () => tick();
  if (typeof window !== "undefined") window.addEventListener("focus", onFocus);
  return () => { stopped = true; clearInterval(t); if (typeof window !== "undefined") window.removeEventListener("focus", onFocus); };
}
async function vpsWrite(path, ids, body) {
  const list = [...new Set((ids || []).filter(Boolean))];
  if (!list.length) return { done: [], failed: [] };
  try {
    const r = await vpsRequest("POST", path, { body: { ...body, ids: list } });
    return { done: r.done || [], failed: r.failed || [] };
  } catch (err) {
    return { done: [], failed: list.map((id) => ({ id, code: err?.code || "unknown" })) };
  }
}

/** Marks the ids read (or unread). */
export const setNotificationsRead = (ids, read = true) => vpsWrite("/v1/notifications/read", ids, { read: Boolean(read) });
export const deleteNotifications = (ids) => vpsWrite("/v1/notifications/delete", ids, {});

/** Marks every unread notification of the user read. -> { count, failed } */
export async function markAllNotificationsRead() {
  try {
    return { count: Number((await vpsRequest("POST", "/v1/notifications/read-all", { body: {} })).count) || 0, failed: [] };
  } catch (err) {
    console.warn("[notifications] mark all failed:", err?.code || err?.message);
    return { count: 0, failed: [{ id: "*", code: err?.code || "unknown" }] };
  }
}
