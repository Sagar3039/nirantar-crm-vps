/**
 * Helpers for the top-bar notification bell and the Notifications page. No Firebase here, so tests can import them;
 * React is used only by the small device-preferences hook at the bottom.
 */
import { useCallback, useSyncExternalStore } from "react";
import i18next from "i18next";
import { formatDate, formatDateTime } from "../../i18n/format.js";

/**
 * notifications:<key> in the person's language, read at display time. Until the i18n runtime has started (unit tests
 * import this file without Vite) it is the English text given here, with its {{values}} filled in.
 */
function tr(key, english, values = {}) {
  if (i18next.isInitialized) return i18next.t(`notifications:${key}`, { ...values, defaultValue: english });
  return String(english).replace(/\{\{\s*(\w+)\s*\}\}/g, (m, name) => (values[name] !== undefined ? String(values[name]) : m));
}

export const NOTIFICATION_LIMIT = 30;
export const NOTIFICATION_PAGE_SIZE = 30;
export const UNREAD_CAP = 99;

/** "3", "99+" or "" for the badge. */
export function unreadLabel(count) {
  const n = Number(count) || 0;
  if (n <= 0) return "";
  return n > UNREAD_CAP ? `${UNREAD_CAP}+` : String(n);
}

/**
 * Only in-app paths are followed: the server writes "/account/<id>/...", anything else is ignored. Rejects
 * protocol-relative tricks ("//x", "/\x"), whitespace / control characters (browsers strip tabs and newlines, so
 * "/<tab>/evil.com" would become "//evil.com"), backslashes, and anything that resolves to another origin.
 */
export function safeLink(link, origin) {
  const s = String(link || "");
  if (!/^\/(?![/\\])/.test(s)) return "";
  if (/[\s\u0000-\u001f\u007f-\u009f\\]/.test(s)) return "";
  const base = origin || (typeof window !== "undefined" && window.location?.origin) || "http://localhost";
  try {
    const baseOrigin = new URL(base).origin;
    return new URL(s, baseOrigin).origin === baseOrigin ? s : "";
  } catch {
    return "";
  }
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
  if (s < 60) return tr("time.now", "now");
  if (s < 3600) return tr("time.minutes", "{{n}}m", { n: Math.floor(s / 60) });
  if (s < 86400) return tr("time.hours", "{{n}}h", { n: Math.floor(s / 3600) });
  if (s < 7 * 86400) return tr("time.days", "{{n}}d", { n: Math.floor(s / 86400) });
  return formatDate(ms, { month: "short", day: "numeric" });
}

/** Full date + time for tooltips ("Nov 18, 2026, 9:05 AM"). */
export function fullTime(value) {
  const ms = toMillis(value);
  return ms ? formatDateTime(ms) : "";
}

/**
 * Firestore's order for `orderBy("created_at", "desc")`: newest first, ties broken by document id, also descending.
 * Negative when `a` comes first.
 */
export function compareNewestFirst(a, b) {
  const d = toMillis(b?.created_at) - toMillis(a?.created_at);
  if (d) return d;
  const ia = String(a?.id ?? "");
  const ib = String(b?.id ?? "");
  return ia === ib ? 0 : ia > ib ? -1 : 1;
}

/** Newest first; the query already orders them, this keeps optimistic updates in order too. */
export function sortNewestFirst(list) {
  return [...(list || [])].sort(compareNewestFirst);
}

/** The last (oldest) item of a list in Firestore order, or null. */
function oldestOf(list) {
  let oldest = null;
  for (const n of list || []) if (!oldest || compareNewestFirst(n, oldest) > 0) oldest = n;
  return oldest;
}

/* ------------------------------------------------------------------ types & filters ------------------------------------------------------------------ */

/**
 * Filter chips on the Notifications page (`label` is read at display time, in the person's language). A type belongs to the first category listing it; unknown types fall back
 * on their prefix (see categoryOf) and then on "other".
 */
export const NOTIFICATION_CATEGORIES = [
  { key: "leads", get label() { return tr("categories.leads", "Leads"); }, types: ["new_lead", "contact_assigned", "form_submitted"] },
  { key: "messages", get label() { return tr("categories.messages", "Messages"); }, types: ["client_reply", "missed_call"] },
  { key: "appointments", get label() { return tr("categories.appointments", "Appointments"); }, types: ["appointment_booked", "appointment_cancelled"] },
  { key: "tasks", get label() { return tr("categories.tasks", "Tasks"); }, types: ["task_assigned"] },
  { key: "opportunities", get label() { return tr("categories.opportunities", "Opportunities"); }, types: ["new_deal", "deal_assigned"] },
  { key: "documents", get label() { return tr("categories.documents", "Documents"); }, types: ["document"] },
  { key: "payments", get label() { return tr("categories.payments", "Payments"); }, types: ["payment_received", "payment_failed", "estimate_answered"] },
  { key: "access", get label() { return tr("categories.access", "Access requests"); }, types: ["access_request", "access_request_resolved"] },
  { key: "suggestions", get label() { return tr("categories.suggestions", "Suggestions"); }, types: ["suggestion_update", "suggestion_answer", "suggestion_new"] },
  { key: "support", get label() { return tr("categories.support", "Support"); }, types: ["support_reply", "support_status", "support_new"] },
  { key: "bulk", get label() { return tr("categories.bulk", "Bulk actions"); }, types: ["bulk_action"] },
  { key: "other", get label() { return tr("categories.other", "Other"); }, types: [] },
];

const CATEGORY_OF_TYPE = new Map(NOTIFICATION_CATEGORIES.flatMap((c) => c.types.map((t) => [t, c.key])));
const CATEGORY_PREFIXES = [
  [/^appointment/, "appointments"],
  [/^(document|contract|proposal)/, "documents"],
  [/^(payment|invoice|subscription)/, "payments"],
  [/^access_request/, "access"],
  [/^task/, "tasks"],
  [/^(deal|opportunity)/, "opportunities"],
  [/^(lead|form|contact)/, "leads"],
  [/(reply|message|call|sms|chat)/, "messages"],
];

/** Category key for a notification type ("other" when nothing fits). */
export function categoryOf(type) {
  const t = String(type || "").toLowerCase();
  if (CATEGORY_OF_TYPE.has(t)) return CATEGORY_OF_TYPE.get(t);
  for (const [re, key] of CATEGORY_PREFIXES) if (re.test(t)) return key;
  return "other";
}

export function categoryLabel(key) {
  return NOTIFICATION_CATEGORIES.find((c) => c.key === key)?.label || "";
}

/** Client-side view of the loaded pages: { unreadOnly, category: "all" | category key }. */
export function filterNotifications(list, { unreadOnly = false, category = "all" } = {}) {
  return (list || []).filter((n) => (!unreadOnly || !n.read) && (category === "all" || !category || categoryOf(n.type) === category));
}

/**
 * Day buckets for the list: "Today" and "Earlier" (bell), or "Today" / "Yesterday" / "Earlier" (page).
 * Empty buckets are left out. Days follow the browser's local time.
 */
export function groupByDay(list, now = Date.now(), { yesterday = false } = {}) {
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const today0 = startOfToday.getTime();
  const startOfYesterday = new Date(today0);
  startOfYesterday.setDate(startOfYesterday.getDate() - 1);
  const yesterday0 = startOfYesterday.getTime();
  const buckets = [
    { key: "today", label: tr("days.today", "Today"), items: [] },
    ...(yesterday ? [{ key: "yesterday", label: tr("days.yesterday", "Yesterday"), items: [] }] : []),
    { key: "earlier", label: tr("days.earlier", "Earlier"), items: [] },
  ];
  const byKey = Object.fromEntries(buckets.map((b) => [b.key, b]));
  for (const n of sortNewestFirst(list)) {
    const ms = toMillis(n.created_at);
    if (ms >= today0) byKey.today.items.push(n);
    else if (yesterday && ms >= yesterday0) byKey.yesterday.items.push(n);
    else byKey.earlier.items.push(n);
  }
  return buckets.filter((b) => b.items.length);
}

/* ------------------------------------------------------------------ lists & pages ------------------------------------------------------------------ */

/** Union of two lists by id (later lists win), newest first. */
export function mergePages(existing, incoming) {
  const byId = new Map((existing || []).map((n) => [n.id, n]));
  for (const n of incoming || []) byId.set(n.id, n);
  return sortNewestFirst([...byId.values()]);
}

/**
 * Applies a snapshot of the live first page (a `limit(pageSize)` window) to everything loaded so far.
 * A doc that leaves a full window only because newer ones pushed it down is kept (it is still a real notification,
 * older pages start after it). A doc that leaves from inside the window, or from a window that is not full, is gone
 * for real (deleted, or no longer matches - e.g. read, on the Unread query) and is dropped.
 */
export function mergeLiveWindow(existing, windowDocs, removedDocs, pageSize = NOTIFICATION_PAGE_SIZE) {
  const byId = new Map((existing || []).map((n) => [n.id, n]));
  const win = windowDocs || [];
  const last = win.length >= pageSize ? oldestOf(win) : null;
  for (const r of removedDocs || []) {
    // Inside the window = sorts at or before its last doc (created_at, then id - same order as the query).
    if (!last || compareNewestFirst(r, last) <= 0) byId.delete(r.id);
  }
  for (const n of win) byId.set(n.id, n);
  return sortNewestFirst([...byId.values()]);
}

/** Sets `read` (and read_at) on the given ids, leaving everything else as is. */
export function patchRead(list, ids, read) {
  const set = new Set(ids);
  const at = read ? new Date().toISOString() : null;
  return (list || []).map((n) => (set.has(n.id) ? { ...n, read, read_at: at } : n));
}

/**
 * Remembers which notifications were already on screen, so only ones that arrive later get a toast / desktop alert.
 * The first list it is given (a `limit(windowSize)` window, newest first) is the baseline: nothing is announced.
 * After that, take(list) returns unread docs it has never seen. When the previous window was full, a doc must also
 * sort before that window's last doc (created_at, then id): an older doc that slides up into the window because
 * another one was deleted is not new. While the window has never been full it holds every doc, so anything unseen
 * is new.
 */
export function createArrivalTracker({ windowSize = NOTIFICATION_LIMIT } = {}) {
  const seen = new Set();
  let started = false;
  // Last doc of the most recent full window. Kept while the window is briefly short (a local delete shows 29 docs
  // until the server refills it with an older one), so the refill is not mistaken for an arrival.
  let prevLast = null;
  const remember = (items) => {
    items.forEach((n) => seen.add(n.id));
    if (items.length >= windowSize) prevLast = oldestOf(items);
  };
  return {
    take(list) {
      const items = list || [];
      if (!started) {
        started = true;
        remember(items);
        return [];
      }
      const fresh = items.filter((n) => !seen.has(n.id) && !n.read && (!prevLast || compareNewestFirst(n, prevLast) < 0));
      remember(items);
      return sortNewestFirst(fresh);
    },
    get started() {
      return started;
    },
  };
}

/* ------------------------------------------------------------------ alert pacing ------------------------------------------------------------------ */

/** Arrivals are collected for `bufferMs`, then announced together within these limits. */
export const ALERT_LIMITS = Object.freeze({ bufferMs: 1500, windowMs: 10_000, maxToasts: 3, chimeGapMs: 5000 });

export const EMPTY_ALERT_STATE = Object.freeze({ toastTimes: [], summaryAt: 0, summaryCount: 0, chimeAt: 0, desktopAt: 0, desktopCount: 0 });

/**
 * Decides how to announce `count` new notifications at `now`, given what was shown recently (state) and which
 * channels are on (opts.toast / opts.sound / opts.desktop - desktop means "tab hidden, allowed and switched on").
 *   toasts         - how many individual toasts (at most maxToasts per windowMs, across groups)
 *   summaryCount   - > 0: show/update the one "N more new notifications" toast with this running total
 *   chime          - play the sound (at most once per chimeGapMs)
 *   desktop        - "single" (one arrived, no desktop alert within the window) | "summary" (one fixed-tag summary,
 *                    desktopCount = running total) | "none"
 * Returns { ...plan, state } with the updated state.
 */
export function planAlerts(count, state = EMPTY_ALERT_STATE, now = Date.now(), opts = {}) {
  const { toast: wantToast = true, sound: wantSound = true, desktop: wantDesktop = true, limits = ALERT_LIMITS } = opts;
  const s = { ...EMPTY_ALERT_STATE, ...(state || {}) };
  const n = Math.max(0, Number(count) || 0);
  const recent = s.toastTimes.filter((t) => now - t < limits.windowMs);
  const toasts = wantToast ? Math.min(n, Math.max(0, limits.maxToasts - recent.length)) : 0;
  const rest = wantToast ? n - toasts : 0;
  const summaryOpen = Boolean(s.summaryAt) && now - s.summaryAt < limits.windowMs;
  const summaryCount = rest > 0 ? (summaryOpen ? s.summaryCount : 0) + rest : 0;
  const chime = wantSound && n > 0 && now - (s.chimeAt || 0) >= limits.chimeGapMs;
  const desktopOpen = Boolean(s.desktopAt) && now - s.desktopAt < limits.windowMs;
  const desktop = !wantDesktop || n === 0 ? "none" : n === 1 && !desktopOpen ? "single" : "summary";
  const desktopCount = desktop === "summary" ? (desktopOpen ? s.desktopCount : 0) + n : desktop === "single" ? 1 : 0;
  return {
    toasts,
    summaryCount,
    chime,
    desktop,
    desktopCount,
    state: {
      toastTimes: [...recent, ...Array(toasts).fill(now)],
      summaryAt: summaryCount ? now : s.summaryAt,
      summaryCount: summaryCount || (summaryOpen ? s.summaryCount : 0),
      chimeAt: chime ? now : s.chimeAt,
      desktopAt: desktop !== "none" ? now : s.desktopAt,
      desktopCount: desktop !== "none" ? desktopCount : s.desktopCount,
    },
  };
}

/**
 * Several open tabs all see the same arrivals; only the first to claim an id announces it. `claims` is
 * { [id]: claimedAtMs } (kept in localStorage); entries older than ttlMs are dropped. Returns { mine, claims }.
 */
export function claimIds(claims, ids, now = Date.now(), ttlMs = 10 * 60_000) {
  const next = {};
  for (const [id, at] of Object.entries(claims && typeof claims === "object" ? claims : {})) {
    if (typeof at === "number" && now - at < ttlMs) next[id] = at;
  }
  const mine = [];
  for (const id of ids || []) {
    if (next[id]) continue;
    next[id] = now;
    mine.push(id);
  }
  return { mine, claims: next };
}

/**
 * What to tell the person after a write. result: { done: ids, failed: [{ id, code }] } (notificationsApi).
 * action: "remove" | "read" | "unread". "" when nothing failed. "Removing isn't switched on yet" only when every
 * remove was refused by the rules (none went through).
 */
export function writeFailureMessage(result, action = "remove") {
  const failed = result?.failed || [];
  if (!failed.length) return "";
  const done = result?.done?.length || 0;
  if (action === "remove" && !done && failed.every((f) => f.code === "permission-denied")) {
    return tr("write_failed.remove_off", "Removing notifications isn't switched on yet. You can mark them as read instead.");
  }
  const total = failed.length + done;
  const values = { failed: failed.length, total };
  if (action === "remove") {
    return total === 1 ? tr("write_failed.remove_single", "Couldn't remove the notification. Try again.") : tr("write_failed.remove_some", "Couldn't remove {{failed}} of {{total}} notifications. Try again.", values);
  }
  if (action === "unread") {
    return total === 1 ? tr("write_failed.unread_single", "Couldn't mark as unread the notification. Try again.") : tr("write_failed.unread_some", "Couldn't mark as unread {{failed}} of {{total}} notifications. Try again.", values);
  }
  return total === 1 ? tr("write_failed.read_single", "Couldn't mark as read the notification. Try again.") : tr("write_failed.read_some", "Couldn't mark as read {{failed}} of {{total}} notifications. Try again.", values);
}

/* ------------------------------------------------------------------ paths & title ------------------------------------------------------------------ */

/**
 * Where "View all" goes: the sub-account's page when the person is inside a sub-account, else the agency one.
 * Decided from the URL (not useParams: agency pages such as /sub-accounts/:accountId/config have an accountId too).
 */
export function notificationsPathFor(pathname) {
  const m = /^\/account\/([^/?#]+)/.exec(String(pathname || ""));
  return m ? `/account/${m[1]}/notifications` : "/notifications";
}

const UNREAD_PREFIX_RE = /^\(\d+\+?\)\s*/;

/**
 * Screens that put their own count in the tab title while open (Conversations: unread conversations). There the
 * bell leaves a count it did not write alone; anywhere else it takes over any count it finds (e.g. a stale one).
 */
export function screenOwnsTitleCount(pathname) {
  return /^\/account\/[^/]+\/conversations(\/|$)/.test(String(pathname || ""));
}

export function hasUnreadPrefix(title) {
  return UNREAD_PREFIX_RE.test(String(title || ""));
}

export function stripUnreadPrefix(title) {
  return String(title || "").replace(UNREAD_PREFIX_RE, "");
}

/** "(3) Inasuitcase" for 3 unread, the bare title for none. Replaces any count already there. */
export function withUnreadPrefix(title, count) {
  const base = stripUnreadPrefix(title);
  const label = unreadLabel(count);
  return label ? `(${label}) ${base}` : base;
}

/* ------------------------------------------------------------------ account (Users doc) preferences ------------------------------------------------------------------ */

/**
 * Users/{uid}.notifications switches the server reads (functions/src/automation/staffNotify.js, push:
 * functions/src/push/prefs.js). Missing keys use these defaults: everything on except texting replies.
 */
export const STAFF_PREF_DEFAULTS = Object.freeze({
  in_app: true,
  unassigned: true,
  push: true,
  push_leads: true,
  push_messages: true,
  push_appointments: true,
  push_tasks: true,
  push_payments: true,
  push_deals: true,
  push_other: true,
  email: true,
  new_lead: true,
  new_deal: true,
  appointment_booked: true,
  email_tasks: true,
  email_payments: true,
  email_messages: false,
  email_forms: false,
  email_suggestions: false,
  email_other: true,
  sms: false,
});

/**
 * One switch per kind of email, under the master switch `email` (functions/src/lib/notifyEmail.js EMAIL_SWITCHES).
 * The Notifications page shows notifications:prefs.items.<key>.label / .hint.
 */
export const EMAIL_SWITCHES = Object.freeze([
  { key: "new_lead", get label() { return tr("prefs.items.new_lead.label", "Contacts assigned to me"); } },
  { key: "new_deal", get label() { return tr("prefs.items.new_deal.label", "Opportunities assigned to me"); } },
  { key: "appointment_booked", get label() { return tr("prefs.items.appointment_booked.label", "Appointments with me: booked or cancelled"); } },
  { key: "email_tasks", get label() { return tr("prefs.items.email_tasks.label", "Tasks assigned to me"); } },
  { key: "email_payments", get label() { return tr("prefs.items.email_payments.label", "Payments and estimates"); }, get hint() { return tr("prefs.items.email_payments.hint", "Payments received or failed, estimates accepted or declined. For admins."); }, adminOnly: true },
  { key: "email_messages", get label() { return tr("prefs.items.email_messages.label", "New messages and missed calls"); }, get hint() { return tr("prefs.items.email_messages.hint", "At most one email an hour for each contact assigned to you."); } },
  { key: "email_forms", get label() { return tr("prefs.items.email_forms.label", "Form submissions"); }, get hint() { return tr("prefs.items.email_forms.hint", "A form can also email a fixed list of people: see the form's settings."); } },
  { key: "email_suggestions", get label() { return tr("prefs.items.email_suggestions.label", "Suggestions I follow"); } },
  { key: "email_other", get label() { return tr("prefs.items.email_other.label", "Everything else"); }, get hint() { return tr("prefs.items.email_other.hint", "Declined documents, posts that did not go out, lost connections, access requests and support answers."); } },
]);

export function staffPrefOn(prefs, key) {
  const v = prefs?.[key];
  return STAFF_PREF_DEFAULTS[key] === false ? v === true : v !== false;
}

/* ------------------------------------------------------------------ device alert preferences (localStorage) ------------------------------------------------------------------ */

export const ALERT_PREFS_KEY = "nirantar_notification_alerts";
export const DEFAULT_ALERT_PREFS = Object.freeze({ toast: true, desktop: false, sound: false });

/** Parses the stored JSON; anything missing or broken falls back to the defaults. */
export function parseAlertPrefs(raw) {
  let o = null;
  try {
    o = raw ? JSON.parse(raw) : null;
  } catch {
    o = null;
  }
  if (!o || typeof o !== "object") return DEFAULT_ALERT_PREFS;
  return { toast: o.toast !== false, desktop: o.desktop === true, sound: o.sound === true };
}

const prefListeners = new Set();
let memoryRaw = null; // used when localStorage is unavailable (private mode, blocked storage)
let prefCache = { raw: undefined, value: DEFAULT_ALERT_PREFS };

function storage() {
  try {
    return typeof window !== "undefined" && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

function readRaw() {
  const s = storage();
  if (!s) return memoryRaw;
  try {
    return s.getItem(ALERT_PREFS_KEY) ?? memoryRaw;
  } catch {
    return memoryRaw;
  }
}

/** Current device prefs (same object until they change, as useSyncExternalStore needs). */
export function readAlertPrefs() {
  const raw = readRaw();
  if (raw !== prefCache.raw) prefCache = { raw, value: parseAlertPrefs(raw) };
  return prefCache.value;
}

export function writeAlertPrefs(patch) {
  const next = { ...readAlertPrefs(), ...(patch || {}) };
  const raw = JSON.stringify(next);
  memoryRaw = raw;
  try {
    storage()?.setItem(ALERT_PREFS_KEY, raw);
  } catch (err) {
    console.debug("[notifications] could not save alert preferences:", err?.message);
  }
  prefListeners.forEach((l) => l());
  return readAlertPrefs();
}

function subscribePrefs(listener) {
  prefListeners.add(listener);
  const onStorage = (e) => {
    if (!e.key || e.key === ALERT_PREFS_KEY) listener();
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    prefListeners.delete(listener);
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

/** [prefs, setPrefs(patch)] for this browser: { toast, desktop, sound }. Synced across tabs. */
export function useAlertPrefs() {
  const prefs = useSyncExternalStore(subscribePrefs, readAlertPrefs, () => DEFAULT_ALERT_PREFS);
  const setPrefs = useCallback((patch) => writeAlertPrefs(patch), []);
  return [prefs, setPrefs];
}
