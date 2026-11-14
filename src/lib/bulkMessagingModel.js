/**
 * Bulk SMS / email - pure logic shared by the Contacts bulk dialogs and the Bulk Actions log.
 * (No Firebase imports, so it is unit-tested in tests/bulk-messaging.test.js.)
 * The eligibility rules mirror functions/src/bulkMessaging.js - the server re-checks every contact at send time.
 */

// ---- SMS length ----------------------------------------------------------------
// Texts made only of GSM-7 characters fit 160 per message (153 when split in several); anything else (emoji, most
// non-Latin scripts, curly quotes...) switches the whole message to UCS-2: 70 per message (67 when split). The old
// counter assumed 160 / 153 always, so an emoji message was billed as 2-3x the segments shown.
const GSM_BASIC = "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM_EXT = "^{}\\[~]|€"; // each takes two characters

export function smsSegments(text) {
  const s = String(text ?? "");
  if (!s) return { encoding: "GSM-7", characters: 0, units: 0, segments: 0, perSegment: 160 };
  let gsm = true;
  let units = 0;
  for (const ch of s) {
    if (GSM_BASIC.includes(ch)) units += 1;
    else if (GSM_EXT.includes(ch)) units += 2;
    else { gsm = false; break; }
  }
  if (gsm) {
    const segments = units <= 160 ? 1 : Math.ceil(units / 153);
    return { encoding: "GSM-7", characters: [...s].length, units, segments, perSegment: units <= 160 ? 160 : 153 };
  }
  const ucs = s.length; // UTF-16 code units: an emoji costs 2
  const segments = ucs <= 70 ? 1 : Math.ceil(ucs / 67);
  return { encoding: "Unicode", characters: [...s].length, units: ucs, segments, perSegment: ucs <= 70 ? 70 : 67 };
}

// ---- who can receive it ----------------------------------------------------------
export const SKIP_LABELS = {
  no_phone: "No valid phone number",
  dnd_sms: "SMS Do Not Disturb",
  dnd_whatsapp: "WhatsApp Do Not Disturb",
  no_valid_email: "No valid email",
  unsubscribed_or_dnd_email: "Unsubscribed / email DND",
  duplicate_address: "Duplicate address",
  contact_not_found: "Contact no longer exists",
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const isDnd = (c, ch) => Boolean(c?.dnd_settings?.all || c?.dnd_settings?.[ch]);

export function classifyContact(channel, contact) {
  if (!contact) return { ok: false, reason: "contact_not_found" };
  if (channel === "sms" || channel === "whatsapp") {
    const digits = String(contact.phone || "").replace(/\D/g, "");
    if (digits.length < 7) return { ok: false, reason: "no_phone" };
    if (isDnd(contact, channel)) return { ok: false, reason: channel === "whatsapp" ? "dnd_whatsapp" : "dnd_sms" };
    return { ok: true, address: digits, key: digits.slice(-10) }; // same number written with / without country code = one contact
  }
  const email = String(contact.email || "").trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return { ok: false, reason: "no_valid_email" };
  if (isDnd(contact, "email")) return { ok: false, reason: "unsubscribed_or_dnd_email" };
  return { ok: true, address: email, key: email };
}

/** Preview of who will / will not get the message: { eligible: Contact[], skipped: [{contact, reason}], counts: {reason: n} } */
export function summarizeRecipients(channel, contacts) {
  const seen = new Set();
  const eligible = [];
  const skipped = [];
  const counts = {};
  for (const contact of contacts || []) {
    let check = classifyContact(channel, contact);
    if (check.ok && seen.has(check.key)) check = { ok: false, reason: "duplicate_address" };
    if (check.ok) { seen.add(check.key); eligible.push(contact); } else { skipped.push({ contact, reason: check.reason }); counts[check.reason] = (counts[check.reason] || 0) + 1; }
  }
  return { eligible, skipped, counts };
}

// ---- delivery options --------------------------------------------------------------
export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const REPEAT_UNITS = ["minutes", "hours", "days"];
export const MAX_RECIPIENTS = 5000;

export function defaultDelivery() {
  let timezone = "UTC";
  try { timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch (err) { console.debug("bulkMessagingModel timezone fallback to UTC:", err); }
  return { mode: "now", scheduledAt: "", batchQuantity: 50, repeatAfter: 1, repeatUnit: "hours", limitDays: false, sendOnDays: [1, 2, 3, 4, 5], limitHours: false, windowStart: "09:00", windowEnd: "18:00", timezone };
}

/** Problems with the delivery form, as a list of messages (empty = fine). */
export function validateDelivery(d, now = Date.now()) {
  const errors = [];
  if (d.mode === "scheduled") {
    const t = new Date(d.scheduledAt).getTime();
    if (!d.scheduledAt || Number.isNaN(t)) errors.push("Choose the date and time to send.");
    else if (t < now + 60000) errors.push("The send time must be at least a minute in the future.");
  }
  if (d.mode === "drip") {
    const q = Number(d.batchQuantity);
    if (!Number.isInteger(q) || q < 1 || q > 10000) errors.push("Batch quantity must be a whole number from 1 to 10,000.");
    const r = Number(d.repeatAfter);
    if (!Number.isInteger(r) || r < 1) errors.push("Repeat after must be a whole number of at least 1.");
    if (!REPEAT_UNITS.includes(d.repeatUnit)) errors.push("Choose minutes, hours or days.");
  }
  if (d.mode !== "scheduled") {
    if (d.limitDays && !(d.sendOnDays || []).length) errors.push("Choose at least one day to send on.");
    if (d.limitHours && !(d.windowStart < d.windowEnd)) errors.push("The sending window must end after it starts.");
  }
  return errors;
}

/** Form state -> the payload fields the server expects. */
export function buildDeliveryPayload(d) {
  const out = { mode: d.mode };
  if (d.mode === "scheduled") out.scheduled_at = new Date(d.scheduledAt).toISOString();
  if (d.mode === "drip") Object.assign(out, { batch_quantity: Number(d.batchQuantity), repeat_after: Number(d.repeatAfter), repeat_unit: d.repeatUnit });
  if (d.mode !== "scheduled") {
    if (d.limitDays) out.send_on_days = [...d.sendOnDays].sort();
    if (d.limitHours) Object.assign(out, { window_start: d.windowStart, window_end: d.windowEnd });
    if (d.limitDays || d.limitHours) out.timezone = d.timezone;
  }
  return out;
}

/** Number of drip rounds for a list: 780 contacts in batches of 100 -> 8 (as in HighLevel's own example). */
export function dripRounds(total, batchQuantity) {
  const q = Math.max(1, Number(batchQuantity) || 1);
  return Math.ceil(Math.max(0, total) / q);
}

export function describeDelivery(action) {
  if (!action) return "";
  if (action.mode === "scheduled") return `Scheduled for ${new Date(action.scheduled_at).toLocaleString()}`;
  if (action.mode === "drip") {
    const d = action.drip || action.drip_config || {};
    return `Drip: ${d.batchQuantity} every ${d.repeatAfter} ${d.repeatUnit}`;
  }
  return "Sent all at once";
}

// ---- Bulk Actions log ------------------------------------------------------------------
export const ACTIVE_STATUSES = ["preparing", "scheduled", "in_progress", "paused"];
export const isPending = (a) => ACTIVE_STATUSES.includes(a?.status);

/** Pending = still working or waiting; Completed = finished (also cancelled / failed), like HighLevel's toggle. */
export function filterActions(actions, view) {
  return (actions || []).filter((a) => (view === "completed" ? !isPending(a) : isPending(a)));
}

export function progressOf(action) {
  const s = action?.stats || {};
  const eligible = Number(s.eligible ?? s.total ?? 0);
  const done = (s.sent || 0) + (s.failed || 0);
  return { eligible, done, percent: eligible > 0 ? Math.min(100, Math.round((done / eligible) * 100)) : 0 };
}

export const canPause = (a) => ["scheduled", "in_progress"].includes(a?.status);
export const canResume = (a) => a?.status === "paused";
export const canCancel = (a) => ["scheduled", "in_progress", "paused", "preparing"].includes(a?.status);
export const canRunNow = (a) => ["scheduled", "in_progress"].includes(a?.status) && (a?.mode === "scheduled" || a?.mode === "drip");
