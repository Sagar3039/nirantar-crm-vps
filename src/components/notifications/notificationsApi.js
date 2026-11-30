/**
 * Firestore reads/writes for the signed-in user's `Notification` docs (bell + Notifications page).
 *
 * Queries and the indexes they need (firestore.indexes.json):
 *   latest / "All" pages   user_id == uid, orderBy created_at desc            -> (user_id ASC, created_at DESC)
 *   "Unread" pages         user_id == uid, read == false, orderBy created_at desc -> (user_id ASC, read ASC, created_at DESC)
 *   unread ids / mark all  user_id == uid, read == false (equality only)      -> no composite index
 *
 * Rules (firestore.rules, match /Notification): a user reads their own docs, may flip only read / read_at, and
 * (once deployed) delete their own docs. A refused delete comes back as "permission-denied". Writes never throw:
 * they return { done, failed } so callers roll back only what failed (see writeFailureMessage).
 */
import { collection, deleteDoc, doc, getDocs, limit, orderBy, query, startAfter, updateDoc, where, writeBatch } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { backendEnv } from "@/lib/backendEnv";
import { vpsRequest } from "@/lib/vpsRecords";
import { NOTIFICATION_PAGE_SIZE, sortNewestFirst } from "./notificationUtils";

const COLLECTION = "Notification";
const BATCH = 400;

export const notificationsCollection = () => collection(db, COLLECTION);

/** One page of the feed. mode "unread" needs the (user_id, read, created_at) index. */
export function feedQuery(uid, mode = "all", cursor = null, size = NOTIFICATION_PAGE_SIZE) {
  const parts = [where("user_id", "==", uid)];
  if (mode === "unread") parts.push(where("read", "==", false));
  parts.push(orderBy("created_at", "desc"));
  if (cursor) parts.push(startAfter(cursor));
  parts.push(limit(size));
  return query(notificationsCollection(), ...parts);
}

/** Equality-only unread query (badge, "mark all read"): served by single-field indexes. */
export function unreadQuery(uid, size) {
  return query(notificationsCollection(), where("user_id", "==", uid), where("read", "==", false), limit(size));
}

export const toNotification = (d) => ({ id: d.id, ...d.data() });

export const isPermissionDenied = (err) => err?.code === "permission-denied" || /insufficient permissions/i.test(String(err?.message || ""));
export const isIndexMissing = (err) => err?.code === "failed-precondition";
const isNotFound = (err) => err?.code === "not-found";

/**
 * Runs one write per id in batches of 400. A batch is all-or-nothing, so one bad doc (already deleted elsewhere,
 * refused by the rules) would fail the rest: a failed batch is retried one write at a time to find which.
 * "not-found" counts as done (the doc is gone anyway). Never throws. Returns { done: ids, failed: [{ id, code }] }.
 */
async function runWrites(ids, { batchOp, singleOp }) {
  const list = [...new Set((ids || []).filter(Boolean))];
  const done = [];
  const failed = [];
  const settle = (id, err) => {
    if (isNotFound(err)) done.push(id);
    else failed.push({ id, code: isPermissionDenied(err) ? "permission-denied" : err?.code || "unknown" });
  };
  for (let i = 0; i < list.length; i += BATCH) {
    const chunk = list.slice(i, i + BATCH);
    try {
      const batch = writeBatch(db);
      chunk.forEach((id) => batchOp(batch, doc(db, COLLECTION, id)));
      await batch.commit();
      done.push(...chunk);
    } catch (err) {
      if (chunk.length === 1) {
        settle(chunk[0], err);
        continue;
      }
      const results = await Promise.allSettled(chunk.map((id) => singleOp(doc(db, COLLECTION, id))));
      results.forEach((r, k) => (r.status === "fulfilled" ? done.push(chunk[k]) : settle(chunk[k], r.reason)));
    }
  }
  if (failed.length) console.warn("[notifications] some writes failed:", failed.slice(0, 5));
  return { done, failed };
}

/*
 * The VPS bell (server/src/admin/notifications.js, staff_notifications): workflows of sub-accounts on the VPS notify
 * there, never in Firestore. While any sub-account runs on the VPS the bell shows both sources merged by id, and
 * read / delete / mark-all go to both (a missing id counts as done on either side).
 */
export const vpsBellOn = () => Boolean(backendEnv.VITE_CRM_API_URL) && String(backendEnv.VITE_CONTACTS_BACKEND || "") === "postgres";
const VPS_IDS = new Set();
const remember = (list) => { for (const n of list || []) if (n?.id) VPS_IDS.add(n.id); return list || []; };

/** One page of the VPS feed: { items, cursor } (cursor null at the end). */
export async function vpsFeedPage(mode = "all", cursor = null, size = NOTIFICATION_PAGE_SIZE) {
  const r = await vpsRequest("GET", "/v1/notifications", { query: { mode, limit: Math.min(size, 100), cursor } });
  return { items: remember(r.notifications), cursor: r.nextCursor || null };
}
/** Ids of the user's unread VPS notifications (newest 400). */
export async function vpsUnreadIds() {
  const r = await vpsRequest("GET", "/v1/notifications/unread");
  r.ids?.forEach((id) => VPS_IDS.add(id));
  return r.ids || [];
}
/** Firestore + VPS lists as one, newest first; the VPS copy wins for an id in both (imported notifications). */
export function mergeSources(fsList, vpsList) {
  const byId = new Map();
  for (const n of fsList || []) byId.set(n.id, n);
  for (const n of vpsList || []) byId.set(n.id, n);
  return sortNewestFirst([...byId.values()]);
}
/** Polls `load` now, every `everyMs` and when the tab gets focus. -> stop */
export function pollVps(load, everyMs = 30000) {
  if (!vpsBellOn()) return () => {};
  let stopped = false;
  const tick = () => { if (!stopped) load().catch((err) => console.warn("[notifications] VPS bell failed:", err?.code || err?.message)); };
  tick();
  const t = setInterval(tick, everyMs);
  const onFocus = () => tick();
  if (typeof window !== "undefined") window.addEventListener("focus", onFocus);
  return () => { stopped = true; clearInterval(t); if (typeof window !== "undefined") window.removeEventListener("focus", onFocus); };
}
async function vpsWrite(path, ids, body) {
  const mine = (ids || []).filter((id) => VPS_IDS.has(id));
  if (!mine.length || !vpsBellOn()) return { done: [], failed: [] };
  try {
    const r = await vpsRequest("POST", path, { body: { ...body, ids: mine } });
    return { done: r.done || [], failed: r.failed || [] };
  } catch (err) {
    return { done: [], failed: mine.map((id) => ({ id, code: err?.code || "unknown" })) };
  }
}
const both = (a, b) => {
  const failed = new Map();
  for (const f of [...a.failed, ...b.failed]) failed.set(f.id, f);
  return { done: [...new Set([...a.done, ...b.done])].filter((id) => !failed.has(id)), failed: [...failed.values()] };
};

/** Marks the ids read (or unread). Only read / read_at change, as the rules require. */
export async function setNotificationsRead(ids, read = true) {
  const data = { read: Boolean(read), read_at: read ? new Date().toISOString() : null };
  const [fs, vps] = await Promise.all([
    runWrites(ids, { batchOp: (batch, ref) => batch.update(ref, data), singleOp: (ref) => updateDoc(ref, data) }),
    vpsWrite("/v1/notifications/read", ids, { read: Boolean(read) }),
  ]);
  return both(fs, vps);
}

export async function deleteNotifications(ids) {
  const [fs, vps] = await Promise.all([
    runWrites(ids, { batchOp: (batch, ref) => batch.delete(ref), singleOp: (ref) => deleteDoc(ref) }),
    vpsWrite("/v1/notifications/delete", ids, {}),
  ]);
  return both(fs, vps);
}

/**
 * Marks every unread notification of the user read, however many there are (bounded).
 * Returns { count, failed } (stops at the first round with failures so it never loops on the same docs).
 */
export async function markAllNotificationsRead(uid) {
  let count = 0;
  if (vpsBellOn()) {
    try { count += Number((await vpsRequest("POST", "/v1/notifications/read-all", { body: {} })).count) || 0; } catch (err) { console.warn("[notifications] VPS mark all failed:", err?.code || err?.message); }
  }
  for (let round = 0; round < 25; round += 1) {
    const snap = await getDocs(unreadQuery(uid, BATCH));
    if (snap.empty) break;
    const res = await setNotificationsRead(snap.docs.map((d) => d.id), true);
    count += res.done.length;
    if (res.failed.length) return { count, failed: res.failed };
    if (snap.size < BATCH) break;
  }
  return { count, failed: [] };
}
