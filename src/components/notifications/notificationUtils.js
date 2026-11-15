/** Pure helpers for the top-bar notification bell (no React / Firebase, so tests can import them). */

export const NOTIFICATION_LIMIT = 30;
export const UNREAD_CAP = 99;

/** "3", "99+" or "" for the badge. */
export function unreadLabel(count) {
  const n = Number(count) || 0;
  if (n <= 0) return "";
  return n > UNREAD_CAP ? `${UNREAD_CAP}+` : String(n);
}

/** Only in-app paths are followed: the server writes "/account/<id>/...", anything else is ignored. */
export function safeLink(link) {
  const s = String(link || "");
  return s.startsWith("/") && !s.startsWith("//") ? s : "";
}

/** created_at is an ISO string (server) - tolerate Firestore Timestamps and millis too. */
export function toMillis(value) {
  if (!value) return 0;
  if (typeof value === "number") return value;
  if (typeof value.toMillis === "function") return value.toMillis();
  const t = Date.parse(value);
  return Number.isNaN(t) ? 0 : t;
}

/** Compact relative time: "now", "5m", "3h", "2d", then a short date. */
export function timeAgo(value, now = Date.now()) {
  const ms = toMillis(value);
  if (!ms) return "";
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** Newest first; the query already orders them, this keeps optimistic updates in order too. */
export function sortNewestFirst(list) {
  return [...(list || [])].sort((a, b) => toMillis(b.created_at) - toMillis(a.created_at));
}
