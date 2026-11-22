/**
 * Contact "Last Activity": one canonical pair of fields on Contact, kept by the server only.
 *
 *   last_activity_at    ISO time of the contact's latest real interaction
 *   last_activity_type  what it was (LAST_ACTIVITY_TYPES): sms_inbound / sms_outbound, whatsapp_*, email_*, chat_*,
 *                       facebook_*, instagram_*, call_inbound / call_outbound, voicemail, note, task, appointment, form,
 *                       lead_ad, opportunity, payment, document
 *
 * Kept by:
 *   - the Activity trigger (automation/triggers.js): every new qualifying Activity, one moved to another contact by a
 *     merge, and a task marked done;
 *   - the Appointment and Deal triggers: bookings, reschedules and status changes; deals created / moved / won / lost
 *     (calendar sync, workflow steps, the public API and bulk moves write no Activity for those);
 *   - payments (automation/growthTriggers.js: payment received, invoice paid) and e-sign documents
 *     (documents/context.js: sent, viewed, signed, completed, declined);
 *   - forms, website chat and lead ads inline with their contact upsert (lastActivityPatch);
 *   - scripts/backfillLastActivity.js, once, for the history before this existed.
 * The time only ever moves forward (touchLastActivity: a transaction keeping the newest), so redelivered, late,
 * out-of-order and concurrent events are all safe. Browsers never write these fields (firestore.rules refuses it).
 *
 * What counts - "the last time something happened with this person", as in GoHighLevel:
 *   messages in either direction on every channel (SMS, WhatsApp, email, website chat, Facebook, Instagram), workflow /
 *   bulk / campaign / AI sends included (the contact received them), but not an outbound message that failed outright;
 *   calls and voicemails; form submissions and lead ads; appointments booked, rescheduled, cancelled or reminded;
 *   notes and tasks a person adds, and a task completed; opportunities created, moved, won or lost; payments received;
 *   e-sign documents sent, viewed, signed or declined; files added to the contact.
 * What does not: the "Contact created" timeline entry, profile edits ("Contact Updated"), opt-in / opt-out keyword
 * logs, trigger-link clicks and email opens / clicks / bounces (tracking pixels, image proxies and link scanners fire
 * those without the person; the send itself already counted), notes and tasks a workflow made, deals a workflow or an
 * import made or moved, merge / import / invite logs, calendar-sync copies of outside events, anything marked system.
 */

const FIELD = "last_activity_at";
const TYPE_FIELD = "last_activity_type";

/** Every value last_activity_type can hold (the browser's labels: src/lib/lastActivity.js). */
const MESSAGE_CHANNELS = { sms: "sms", whatsapp: "whatsapp", email: "email", live_chat: "chat", facebook: "facebook", instagram: "instagram" };
const LAST_ACTIVITY_TYPES = Object.freeze([
  ...Object.values(MESSAGE_CHANNELS).flatMap((c) => [`${c}_inbound`, `${c}_outbound`]),
  "call_inbound", "call_outbound", "voicemail", "note", "task", "appointment", "form", "lead_ad", "opportunity", "payment", "document",
]);

// Several events for one contact within this window, of the same kind, keep the first time: a website chat or an SMS
// back-and-forth does not rewrite the contact (and wake its triggers) for every line. A different kind still updates.
const COALESCE_MS = 60 * 1000;
// Provider / browser clocks run ahead now and then: a time further than this in the future is taken as "now".
const FUTURE_SKEW_MS = 5 * 60 * 1000;

const FAILED_STATUSES = new Set(["failed", "undelivered", "bounced", "error", "rejected", "canceled", "cancelled"]);
const lc = (v) => String(v ?? "").trim().toLowerCase();

/** Anything date-like (ISO string, Date, Firestore Timestamp, epoch ms) -> epoch ms, or null. */
function toMs(v) {
  if (v === undefined || v === null || v === "") return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.getTime();
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "object") {
    if (typeof v.toMillis === "function") return v.toMillis();
    if (typeof v.toDate === "function") return toMs(v.toDate());
    const s = typeof v.seconds === "number" ? v.seconds : typeof v._seconds === "number" ? v._seconds : null;
    return s === null ? null : s * 1000;
  }
  const t = Date.parse(String(v));
  return Number.isNaN(t) ? null : t;
}

/** First parseable time among the fields of `rec`, or null. */
function firstTime(rec, fields) {
  for (const f of fields) {
    const t = toMs(rec?.[f]);
    if (t !== null) return t;
  }
  return null;
}

/** Notes the system writes itself are not "added" by anyone (same test as the workflow engine's note_added). */
function isSystemNote(a) {
  if (require("../automation/engine").isSystemNote(a)) return true;
  return /^(workflow note|merged \d+ duplicate contacts?)$/i.test(String(a?.title || "").trim());
}

const isTaskDone = (t) => Boolean(t) && (t.status === "completed" || t.completed === true);
const isAutomated = (a) => Boolean(a?.automated || a?.automation_id || a?.system === true);

const ACTIVITY_DATE_FIELDS = ["created_date", "created_at", "timestamp"];

/**
 * What an Activity document says about its contact's last activity: { type, at } (at: epoch ms, or null when the
 * record has no date) or null when it does not count. Pure.
 */
function classifyActivity(a) {
  if (!a || typeof a !== "object" || a.system === true) return null;
  const kind = lc(a.type);
  const direction = lc(a.direction);
  const at = firstTime(a, ACTIVITY_DATE_FIELDS);
  const channel = MESSAGE_CHANNELS[kind];
  if (channel) {
    if (direction !== "inbound" && direction !== "outbound") return null;
    if (direction === "outbound" && FAILED_STATUSES.has(lc(a.status))) return null; // never reached the contact
    return { type: `${channel}_${direction}`, at };
  }
  switch (kind) {
    case "call":
      return direction === "inbound" || direction === "outbound" ? { type: `call_${direction}`, at } : null;
    case "voicemail":
      return { type: "voicemail", at };
    case "note":
      return isSystemNote(a) ? null : { type: "note", at };
    case "task":
      return isAutomated(a) ? null : { type: "task", at };
    case "meeting":
    case "appointment":
      return { type: "appointment", at };
    case "form_submission":
    case "form":
    case "survey":
      return { type: "form", at };
    case "lead_ad":
      return { type: "lead_ad", at };
    case "opportunity":
      return isAutomated(a) ? null : { type: "opportunity", at };
    case "payment":
    case "invoice":
      return { type: "payment", at };
    case "document":
      return { type: "document", at };
    default:
      // "contact" (Contact created), "email_event" (opens / clicks / bounces), "import", "team" and anything unknown.
      return null;
  }
}

/**
 * The last-activity candidate for one Activity write, or null: { contactId, subAccountId, type, at }.
 *   created                       -> the activity itself
 *   contact_id changed (a merge)  -> the activity, for the contact it now belongs to
 *   a task marked done            -> "task" at its completion time
 * Other edits (delivery status, call duration, read flags, note text) are not new activity.
 */
function activityCandidate(before, after) {
  if (!after || typeof after.contact_id !== "string" || !after.contact_id || typeof after.sub_account_id !== "string" || !after.sub_account_id) return null;
  const base = { contactId: after.contact_id, subAccountId: after.sub_account_id };
  if (!before || before.contact_id !== after.contact_id) {
    const c = classifyActivity(after);
    return c ? { ...base, ...c } : null;
  }
  if (lc(after.type) === "task" && !isTaskDone(before) && isTaskDone(after) && !isAutomated(after)) {
    return { ...base, type: "task", at: firstTime(after, ["completed_at", "updated_date", "updated_at"]) };
  }
  return null;
}

/** Appointment writes: a booking (not a calendar-sync copy), a reschedule or a status change. */
function appointmentCandidate(before, after) {
  if (!after || typeof after.contact_id !== "string" || !after.contact_id || typeof after.sub_account_id !== "string" || !after.sub_account_id) return null;
  const base = { contactId: after.contact_id, subAccountId: after.sub_account_id, type: "appointment" };
  if (!before || before.contact_id !== after.contact_id) {
    if (after.external_provider) return null; // pulled in from Google / Outlook by the calendar sync
    return { ...base, at: firstTime(after, ["created_at", "created_date"]) };
  }
  // The sync rewriting its own copy is not something the contact did.
  if (after.last_synced_at && after.last_synced_at !== before.last_synced_at) return null;
  const moved = String(before.start_time || "") !== String(after.start_time || "");
  const status = lc(before.status) !== lc(after.status);
  if (!moved && !status) return null;
  return { ...base, at: firstTime(after, ["updated_at", "updated_date", "rescheduled_at", "cancelled_at"]) };
}

/** Deal writes: created, moved to another stage / pipeline, or won / lost / reopened - by a person, not a workflow. */
function dealCandidate(before, after) {
  if (!after || typeof after.contact_id !== "string" || !after.contact_id || typeof after.sub_account_id !== "string" || !after.sub_account_id) return null;
  const engine = require("../automation/engine");
  const base = { contactId: after.contact_id, subAccountId: after.sub_account_id, type: "opportunity" };
  if (!before || before.contact_id !== after.contact_id) {
    if (!before && (after.migrated_from === "Opportunity" || after.created_source === "import" || after.import_batch_id)) return null;
    if (!before && after.automation_meta?.last_run_id) return null; // made by a workflow step
    return { ...base, at: firstTime(after, before ? ["updated_at", "updated_date"] : ["created_at", "created_date"]) };
  }
  if (engine.isAutomationWrite(before, after)) return null;
  const fields = engine.dealChangedFields(before, after);
  if (!fields.includes("stage") && !fields.includes("status") && !fields.includes("pipeline")) return null;
  return { ...base, at: firstTime(after, ["updated_at", "updated_date", "last_stage_change", "last_status_change"]) };
}

/** The candidate time, clamped: missing -> now, far in the future -> now. */
function effectiveTime(at, now = Date.now()) {
  const t = toMs(at);
  if (t === null || t > now + FUTURE_SKEW_MS) return now;
  return t;
}

/**
 * Fields for an inline contact write (forms, website chat, lead ads): the canonical pair when `at` is newer than what
 * the contact already holds, else {}. `existing` = the contact as read (null for a new one).
 */
function lastActivityPatch(existing, at, type) {
  const t = toMs(at);
  if (t === null || !LAST_ACTIVITY_TYPES.includes(type)) return {};
  const cur = toMs(existing?.[FIELD]);
  if (cur !== null && cur >= t) return {};
  return { [FIELD]: new Date(t).toISOString(), [TYPE_FIELD]: type };
}

/**
 * Moves the contact's last activity forward to `at` (never back), in a transaction. Returns what happened:
 * "updated" | "unchanged" (already as new, or the same kind within COALESCE_MS) | "missing" (no such contact) |
 * "other_account" (the contact is not in `subAccountId`: an Activity can't touch another tenant's contact) | "invalid".
 */
async function touchLastActivity(db, { contactId, subAccountId = null, type, at = null, now = Date.now(), coalesceMs = COALESCE_MS } = {}) {
  if (!contactId || typeof contactId !== "string" || contactId.includes("/") || !LAST_ACTIVITY_TYPES.includes(type)) return "invalid";
  const t = effectiveTime(at, now);
  const ref = db.collection("Contact").doc(contactId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return "missing";
    const c = snap.data() || {};
    if (subAccountId && c.sub_account_id !== subAccountId) return "other_account";
    const cur = toMs(c[FIELD]);
    if (cur !== null && cur >= t) return "unchanged";
    if (cur !== null && t - cur < coalesceMs && c[TYPE_FIELD] === type) return "unchanged";
    // Deliberately no updated_at / updated_date: this is not an edit of the contact.
    tx.update(ref, { [FIELD]: new Date(t).toISOString(), [TYPE_FIELD]: type });
    return "updated";
  });
}

/** Applies a candidate (from activityCandidate / appointmentCandidate / dealCandidate). Null -> "skipped". */
async function applyCandidate(db, candidate, { now = Date.now() } = {}) {
  if (!candidate) return "skipped";
  return touchLastActivity(db, { ...candidate, now });
}

const applyActivityWrite = (db, before, after, opts) => applyCandidate(db, activityCandidate(before, after), opts);
const applyAppointmentWrite = (db, before, after, opts) => applyCandidate(db, appointmentCandidate(before, after), opts);
const applyDealWrite = (db, before, after, opts) => applyCandidate(db, dealCandidate(before, after), opts);

/** Workflow trigger events that are a payment from the contact (growthTriggers.js, after the contact is resolved). */
const PAYMENT_EVENT_TYPES = new Set(["payment_received", "invoice_paid", "order_submitted"]);
/** E-sign document events (documents/context.js emitDocEvent) that are an interaction with the recipient. */
const DOCUMENT_EVENT_TYPES = new Set(["document_sent", "document_viewed", "document_signed", "document_completed", "document_declined"]);

/** The newest of the legacy fields older contacts carry (last_activity from forms / chat / lead ads / CSV imports;
 *  last_contacted, unless it is just the creation stamp the old "Add contact" form copied into it). Epoch ms or null. */
function legacyLastActivity(c, now = Date.now()) {
  if (!c) return null;
  let best = null;
  const created = [c.created_date, c.created_at, c.createdAt].map((v) => (v === undefined || v === null ? null : String(v)));
  for (const f of ["last_activity", "last_contacted"]) {
    const v = c[f];
    if (f === "last_contacted" && v !== undefined && v !== null && created.includes(String(v))) continue;
    const t = toMs(v);
    if (t === null || t > now + FUTURE_SKEW_MS) continue;
    if (best === null || t > best) best = t;
  }
  return best;
}

/** The contact's last activity as the lists show it: the canonical field, else the newest legacy one. ISO or null. */
function lastActivityOf(c, now = Date.now()) {
  const t = toMs(c?.[FIELD]);
  if (t !== null) return new Date(t).toISOString();
  const legacy = legacyLastActivity(c, now);
  return legacy === null ? null : new Date(legacy).toISOString();
}

module.exports = {
  FIELD, TYPE_FIELD, LAST_ACTIVITY_TYPES, COALESCE_MS, FUTURE_SKEW_MS, PAYMENT_EVENT_TYPES, DOCUMENT_EVENT_TYPES,
  toMs, classifyActivity, activityCandidate, appointmentCandidate, dealCandidate, effectiveTime,
  lastActivityPatch, touchLastActivity, applyCandidate, applyActivityWrite, applyAppointmentWrite, applyDealWrite,
  legacyLastActivity, lastActivityOf,
};
