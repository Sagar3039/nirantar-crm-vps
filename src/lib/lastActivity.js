/**
 * Contact "Last Activity" in the browser: reading, labelling and formatting it. Pure (no DOM / Firebase), importable
 * from Node tests.
 *
 * The server keeps it (functions/src/lib/lastActivity.js): Contact.last_activity_at (ISO) and last_activity_type,
 * moved forward on every real interaction - messages either way, calls, notes, tasks, bookings, forms, lead ads, deals,
 * payments, documents. Browsers never write those two fields (firestore.rules refuses it; stripServerContactFields).
 * Contacts from before it existed fall back to their legacy fields until scripts/backfillLastActivity.js has run:
 * `last_activity` (forms, website chat, lead ads, CSV imports) and `last_contacted` (unless it is only the creation
 * stamp the old "Add contact" form copied into it). Never `updated_at`: editing a contact is not activity.
 */

export const LAST_ACTIVITY_FIELD = "last_activity_at";
export const LAST_ACTIVITY_TYPE_FIELD = "last_activity_type";
/** Contact fields only the server writes. */
export const SERVER_CONTACT_FIELDS = Object.freeze([LAST_ACTIVITY_FIELD, LAST_ACTIVITY_TYPE_FIELD]);

const FUTURE_SKEW_MS = 5 * 60 * 1000;
const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Anything date-like (ISO string, Date, Firestore Timestamp, epoch ms) -> epoch ms, or null. */
export function toMillis(v) {
  if (v === undefined || v === null || v === "") return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.getTime();
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "object") {
    if (typeof v.toMillis === "function") return v.toMillis();
    if (typeof v.toDate === "function") return toMillis(v.toDate());
    const s = typeof v.seconds === "number" ? v.seconds : typeof v._seconds === "number" ? v._seconds : null;
    return s === null ? null : s * 1000;
  }
  const t = Date.parse(String(v));
  return Number.isNaN(t) ? null : t;
}

/** Newest legacy value (see the header), as stored, or null. */
function legacyValue(c, now) {
  const created = [c.created_date, c.created_at, c.createdAt].filter((v) => v !== undefined && v !== null).map(String);
  let best = null;
  let bestT = null;
  for (const f of ["last_activity", "last_contacted"]) {
    const v = c[f];
    if (v === undefined || v === null || v === "") continue;
    if (f === "last_contacted" && created.includes(String(v))) continue;
    const t = toMillis(v);
    if (t === null || t > now + FUTURE_SKEW_MS) continue;
    if (bestT === null || t > bestT) { best = v; bestT = t; }
  }
  return best;
}

/** When the contact was last active (the stored value: usually an ISO string), or null. */
export function lastActivityOf(contact, now = Date.now()) {
  const c = contact || {};
  const v = c[LAST_ACTIVITY_FIELD];
  if (toMillis(v) !== null) return v;
  return legacyValue(c, now);
}

/** Epoch ms of lastActivityOf, or null (for sorting and date conditions). */
export function lastActivityMillis(contact, now = Date.now()) {
  return toMillis(lastActivityOf(contact, now));
}

/** What the last activity was, when the server recorded it (canonical field only). */
export function lastActivityType(contact) {
  const c = contact || {};
  return toMillis(c[LAST_ACTIVITY_FIELD]) !== null && typeof c[LAST_ACTIVITY_TYPE_FIELD] === "string" ? c[LAST_ACTIVITY_TYPE_FIELD] : "";
}

const CHANNEL_LABEL = { sms: "SMS", whatsapp: "WhatsApp", email: "Email", chat: "Website chat", facebook: "Facebook message", instagram: "Instagram message" };
const TYPE_LABEL = {
  call_inbound: "Incoming call",
  call_outbound: "Outgoing call",
  voicemail: "Voicemail",
  note: "Note added",
  task: "Task",
  appointment: "Appointment",
  form: "Form submitted",
  lead_ad: "Lead ad",
  opportunity: "Opportunity",
  payment: "Payment",
  document: "Document",
};

/** "SMS received", "Email sent", "Incoming call", "Note added"...; "" for unknown / missing types. */
export function lastActivityTypeLabel(type) {
  const t = String(type || "");
  if (TYPE_LABEL[t]) return TYPE_LABEL[t];
  const m = /^(sms|whatsapp|email|chat|facebook|instagram)_(inbound|outbound)$/.exec(t);
  if (!m) return "";
  return `${CHANNEL_LABEL[m[1]]} ${m[2] === "inbound" ? "received" : "sent"}`;
}

/**
 * Relative time for a table cell: "just now", "5 min ago", "3 hours ago", "yesterday", "12 days ago"; past 30 days
 * the date itself ("Mar 4, 2026", in `timeZone` when given). "" for empty / invalid values.
 */
export function formatRelativeTime(value, { now = Date.now(), timeZone, locale = "en-US" } = {}) {
  const t = toMillis(value);
  if (t === null) return "";
  const diff = Math.max(0, now - t); // a little ahead (clock skew) reads as "just now"
  if (diff < MINUTE) return "just now";
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)} min ago`;
  if (diff < DAY) {
    const h = Math.floor(diff / HOUR);
    return `${h} hour${h === 1 ? "" : "s"} ago`;
  }
  const d = Math.floor(diff / DAY);
  if (d === 1) return "yesterday";
  if (d < 30) return `${d} days ago`;
  const opts = { month: "short", day: "numeric", year: "numeric" };
  try {
    return new Date(t).toLocaleDateString(locale, timeZone ? { ...opts, timeZone } : opts);
  } catch {
    return new Date(t).toLocaleDateString(locale, opts);
  }
}

/**
 * Everything a Last Activity cell shows: { value, ms, relative, title, type, typeLabel } (value null and relative ""
 * when the contact has none). `formatFull(value)` renders the full date and time for the hover title (pass
 * formatDateTimeInZone bound to the viewer's zone).
 */
export function lastActivityDisplay(contact, { now = Date.now(), timeZone, formatFull } = {}) {
  const value = lastActivityOf(contact, now);
  const ms = toMillis(value);
  const type = lastActivityType(contact);
  const typeLabel = lastActivityTypeLabel(type);
  if (ms === null) return { value: null, ms: null, relative: "", title: "", type, typeLabel };
  const full = typeof formatFull === "function" ? formatFull(value) : new Date(ms).toISOString();
  return {
    value,
    ms,
    relative: formatRelativeTime(value, { now, timeZone }),
    title: [full, typeLabel].filter(Boolean).join(" · "),
    type,
    typeLabel,
  };
}

/** The audit log's "who made this write" stamp (src/lib/auditStamp.js): a copy must never carry an old one back. */
const ACTOR_STAMP_FIELDS = ["updated_by", "updated_by_source", "updated_by_at", "updated_by_ref", "updated_by_name"];

/**
 * A copy of contact data without the server-only fields or an old audit stamp (every browser contact write goes
 * through this; the write itself adds a fresh stamp).
 */
export function stripServerContactFields(data) {
  if (!data || typeof data !== "object") return data;
  const out = { ...data };
  for (const f of SERVER_CONTACT_FIELDS) delete out[f];
  for (const f of ACTOR_STAMP_FIELDS) delete out[f];
  return out;
}

// Contacts-table column / sort keys from before the field had one name (saved smart lists keep them).
const LEGACY_COLUMN_KEYS = { last_contacted: LAST_ACTIVITY_FIELD, last_activity: LAST_ACTIVITY_FIELD };

/** "last_contacted" (and "last_activity") -> "last_activity_at"; any other key unchanged. */
export function normalizeContactColumnKey(key) {
  return LEGACY_COLUMN_KEYS[key] || key;
}

/** A column list with legacy keys renamed and duplicates dropped (first one wins). */
export function normalizeContactColumns(keys) {
  const out = [];
  for (const k of Array.isArray(keys) ? keys : []) {
    const n = normalizeContactColumnKey(k);
    if (!out.includes(n)) out.push(n);
  }
  return out;
}
