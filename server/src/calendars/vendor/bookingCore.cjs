/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/calendar/bookingCore.js on 2026-11-29.
 * Pure logic shared with the Firebase calendars, so both compute slots / tokens / messages identically.
 * Update by copying the file again; do not edit the logic here. */
/**
 * Pure helpers for booking calendars (no Firestore / network), unit tested in
 * functions/test/calendars-booking.test.js:
 *
 *   - calendar normalisation (types, team modes, defaults)
 *   - converting a CalendarSchedule doc (Settings > Calendars > Availability) into engine hours
 *   - intake form validation (custom questions + consent)
 *   - signed appointment manage tokens (HMAC; only the SHA-256 hash is stored)
 *   - reminder due logic, message rendering and .ics generation
 */
const { BRAND } = require("../../lib/brand.cjs"); // VPS: product name
const crypto = require("crypto");
const { isValidTimeZone } = require("./availability.cjs"); // VPS: path
const { renderEmail, subjectLine, plainName } = require("./emailLayout.cjs"); // VPS: path

const DAY_KEYS = { Sun: "sun", Mon: "mon", Tue: "tue", Wed: "wed", Thu: "thu", Fri: "fri", Sat: "sat" };
const CALENDAR_TYPES = ["personal", "round_robin", "collective", "class", "service"];
const FIELD_TYPES = ["text", "textarea", "email", "phone", "number", "select", "checkbox", "date"];
const DEFAULT_REMINDER_OFFSETS = [1440, 60];
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
// The zone used when neither the calendar nor its sub-account has one: the product's home market (same rule as
// src/lib/localeDefaults.js). It used to be UTC, which put "9 to 5" at 2:30-10:30 PM for Indian calendars.
const PRODUCT_DEFAULT_TIMEZONE = "Asia/Kolkata";
const INDIA_ZONES = new Set(["Asia/Kolkata", "Asia/Calcutta"]);

const clampInt = (v, lo, hi, dflt) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};

/** "GMT-05:00 America/New_York (EST)" | "America/New_York" | "UTC (UTC)" -> IANA zone (or null). */
function parseScheduleTimezone(value) {
  const s = String(value || "").trim();
  if (!s) return null;
  if (isValidTimeZone(s)) return s;
  const m = /([A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+)/.exec(s);
  if (m && isValidTimeZone(m[1])) return m[1];
  if (/\bUTC\b/.test(s)) return "UTC";
  return null;
}

/** "08:30 AM" | "8:30 pm" | "17:00" -> "HH:MM" (24h) or null. */
function to24h(value) {
  const s = String(value || "").trim();
  let m = /^(\d{1,2}):(\d{2})\s*([AaPp][Mm])$/.exec(s);
  if (m) {
    let h = Number(m[1]) % 12;
    if (/p/i.test(m[3])) h += 12;
    return `${String(h).padStart(2, "0")}:${m[2]}`;
  }
  m = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (m && Number(m[1]) <= 24) return `${String(Number(m[1])).padStart(2, "0")}:${m[2]}`;
  return null;
}

/** Window with end "00:00" (midnight) means end of day. */
function windowOf(start, end) {
  const s = to24h(start);
  let e = to24h(end);
  if (!s || !e) return null;
  if (e === "00:00") e = "24:00";
  return e > s ? { start: s, end: e } : null;
}

/**
 * CalendarSchedule doc -> { timezone, hours, overrides } for the engine.
 * weekly_hours: { Mon: { enabled, slots: [{ start: "08:00 AM", end: "05:00 PM" }] } }
 * date_specific_hours: [{ date: "YYYY-MM-DD", unavailable, startTime, endTime }]
 */
function scheduleDocToEngine(docData, fallbackTz = "UTC") {
  if (!docData || typeof docData !== "object") return null;
  const hours = {};
  for (const [label, key] of Object.entries(DAY_KEYS)) {
    const day = docData.weekly_hours?.[label];
    hours[key] = day && day.enabled !== false ? (day.slots || []).map((w) => windowOf(w.start, w.end)).filter(Boolean) : [];
  }
  const overrides = {};
  for (const o of Array.isArray(docData.date_specific_hours) ? docData.date_specific_hours : []) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(o?.date || ""))) continue;
    if (o.unavailable) overrides[o.date] = [];
    else {
      const w = windowOf(o.startTime || o.start, o.endTime || o.end);
      overrides[o.date] = [...(overrides[o.date] || []), ...(w ? [w] : [])];
    }
  }
  return { timezone: parseScheduleTimezone(docData.timezone) || fallbackTz, hours, overrides };
}

/** Calendar-level hours stored by the settings form (already 24h { mon: [{start,end}] }) -> sanitised copy. */
function sanitizeHours(hours) {
  const out = {};
  for (const key of Object.values(DAY_KEYS)) {
    out[key] = (Array.isArray(hours?.[key]) ? hours[key] : []).map((w) => windowOf(w.start, w.end)).filter(Boolean);
  }
  return out;
}

function sanitizeOverrides(list) {
  const out = {};
  for (const o of Array.isArray(list) ? list : []) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(o?.date || ""))) continue;
    if (o.unavailable) out[o.date] = [];
    else {
      const w = windowOf(o.start || o.startTime, o.end || o.endTime);
      out[o.date] = [...(out[o.date] || []), ...(w ? [w] : [])];
    }
  }
  return out;
}

/** Legacy "type" labels ("Round robin", "Collective") -> calendar_type. */
function calendarTypeOf(raw) {
  const t = String(raw?.calendar_type || raw?.type || "").toLowerCase().replace(/[\s-]+/g, "_");
  if (CALENDAR_TYPES.includes(t)) return t;
  if (t.includes("round")) return "round_robin";
  if (t.includes("collective")) return "collective";
  if (t.includes("class")) return "class";
  if (t.includes("service")) return "service";
  if (raw?.mode === "collective") return "collective";
  return "personal";
}

function normalizeFormFields(list) {
  return (Array.isArray(list) ? list : [])
    .slice(0, 30)
    .map((f, i) => ({
      id: String(f?.id || `q${i + 1}`).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || `q${i + 1}`,
      label: String(f?.label || "").trim().slice(0, 200),
      type: FIELD_TYPES.includes(f?.type) ? f.type : "text",
      required: Boolean(f?.required),
      options: (Array.isArray(f?.options) ? f.options : []).map((o) => String(o).trim().slice(0, 100)).filter(Boolean).slice(0, 50),
      map_to: f?.map_to ? String(f.map_to).slice(0, 100) : "",
    }))
    .filter((f) => f.label);
}

function normalizeReminders(r) {
  const offsets = (Array.isArray(r?.offsets_minutes) ? r.offsets_minutes : DEFAULT_REMINDER_OFFSETS)
    .map((v) => clampInt(v, 5, 60 * 24 * 14, null))
    .filter((v) => v !== null);
  return {
    email_enabled: r?.email_enabled !== false,
    sms_enabled: r?.sms_enabled === true,
    offsets_minutes: [...new Set(offsets)].sort((a, b) => b - a).slice(0, 5),
  };
}

/**
 * BookingCalendar doc -> engine config with every default filled in.
 * Nothing here invents a calendar: the caller must have loaded a real doc.
 */
function normalizeCalendar(raw, { accountTimezone } = {}) {
  const calendarType = calendarTypeOf(raw);
  const duration = clampInt(raw.duration_minutes, 5, 720, 30);
  const accountTz = parseScheduleTimezone(accountTimezone);
  let tz = isValidTimeZone(raw.timezone) ? raw.timezone : parseScheduleTimezone(raw.timezone) || accountTz || PRODUCT_DEFAULT_TIMEZONE;
  // Custom hours edited in the calendar form are stored in the same shape as a CalendarSchedule doc.
  const custom = raw.custom_schedule && typeof raw.custom_schedule === "object" ? scheduleDocToEngine(raw.custom_schedule, tz) : null;
  if (custom && raw.availability_source === "custom") tz = custom.timezone;
  const members = (Array.isArray(raw.members) ? raw.members : [])
    .filter((m) => m && (m.uid || m.id))
    .map((m) => ({
      uid: String(m.uid || m.id),
      email: String(m.email || "").toLowerCase(),
      name: String(m.name || m.email || "").slice(0, 120),
      priority: clampInt(m.priority, 0, 10, 5),
    }));
  return {
    ...raw,
    calendar_type: calendarType,
    mode: calendarType === "collective" ? "collective" : "round_robin",
    round_robin_strategy: raw.round_robin_strategy === "equal_distribution" ? "equal_distribution" : "availability",
    availability_source: raw.availability_source === "custom" ? "custom" : "members",
    timezone: tz,
    // The sub-account's own zone (null when it has none): default hours of a member who never saved a schedule.
    account_timezone: accountTz,
    hours: custom ? custom.hours : sanitizeHours(raw.hours),
    date_overrides: custom ? custom.overrides : sanitizeOverrides(raw.date_overrides),
    duration_minutes: duration,
    slot_interval_minutes: clampInt(raw.slot_interval_minutes, 5, 720, duration),
    buffer_before: clampInt(raw.buffer_before, 0, 240, 0),
    buffer_after: clampInt(raw.buffer_after, 0, 240, 0),
    min_notice_minutes: clampInt(raw.min_notice_minutes, 0, 60 * 24 * 60, 60),
    max_days_ahead: clampInt(raw.max_days_ahead, 1, 730, 60),
    max_per_day: clampInt(raw.max_per_day, 0, 500, 0),
    seats_per_slot: calendarType === "class" || calendarType === "service" ? clampInt(raw.seats_per_slot, 1, 1000, 1) : 1,
    members,
    form_fields: normalizeFormFields(raw.form_fields),
    consent: {
      enabled: Boolean(raw.consent?.enabled),
      required: raw.consent?.required !== false,
      text: String(raw.consent?.text || "I agree to receive messages about this appointment.").slice(0, 600),
    },
    reminders: normalizeReminders(raw.reminders),
    notify_assigned_user: raw.notify_assigned_user !== false,
    allow_reschedule: raw.allow_reschedule !== false,
    allow_cancel: raw.allow_cancel !== false,
    conference_provider: ["google_meet", "teams", "none"].includes(raw.conference_provider)
      ? raw.conference_provider
      : raw.appointment_type === "video" ? "google_meet" : "none",
  };
}

/** Public-safe view of a calendar's intake form. */
function publicFormFields(cfg) {
  return cfg.form_fields.map(({ id, label, type, required, options }) => ({ id, label, type, required, options }));
}

/**
 * Validates intake answers against the calendar's questions.
 * Returns { answers: { [id]: value }, errors: [message] }. Unknown keys are dropped.
 */
function validateAnswers(fields, raw, { consentRequired = false, consentGiven = false } = {}) {
  const answers = {};
  const errors = [];
  const src = raw && typeof raw === "object" ? raw : {};
  for (const f of fields) {
    let v = src[f.id];
    if (f.type === "checkbox") v = v === true || v === "true";
    else v = v === undefined || v === null ? "" : String(v).trim().slice(0, f.type === "textarea" ? 4000 : 500);
    const empty = f.type === "checkbox" ? v !== true : v === "";
    if (f.required && empty) {
      errors.push(`"${f.label}" is required.`);
      continue;
    }
    if (empty) continue;
    if (f.type === "email" && !EMAIL_RE.test(v)) errors.push(`"${f.label}" must be a valid email.`);
    else if (f.type === "number" && !Number.isFinite(Number(v))) errors.push(`"${f.label}" must be a number.`);
    else if (f.type === "select" && f.options.length && !f.options.includes(v)) errors.push(`Choose one of the options for "${f.label}".`);
    else if (f.type === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(v)) errors.push(`"${f.label}" must be a date.`);
    answers[f.id] = v;
  }
  if (consentRequired && !consentGiven) errors.push("Please accept the consent statement to book.");
  return { answers, errors };
}

/** Answers -> { "custom_fields.<id>": value } patch for mapped contact custom fields. */
function contactFieldPatch(fields, answers) {
  const patch = {};
  for (const f of fields) {
    if (!f.map_to || answers[f.id] === undefined) continue;
    const key = String(f.map_to).replace(/[.\s/]/g, "_");
    if (key) patch[`custom_fields.${key}`] = answers[f.id];
  }
  return patch;
}

// ---- manage tokens --------------------------------------------------------

const b64url = (buf) => Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** Token = "<appointmentId>.<HMAC(key, id:nonce)>". Deterministic so reminders can rebuild the link without storing it. */
function signManageToken(key, appointmentId, nonce) {
  if (!key || !appointmentId || !nonce) throw new Error("signManageToken needs key, appointmentId and nonce");
  const mac = crypto.createHmac("sha256", key).update(`${appointmentId}:${nonce}`).digest();
  return `${appointmentId}.${b64url(mac.subarray(0, 24))}`;
}

const hashToken = (token) => crypto.createHash("sha256").update(String(token)).digest("hex");

function parseManageToken(token) {
  const m = /^([A-Za-z0-9_-]{1,128})\.([A-Za-z0-9_-]{20,64})$/.exec(String(token || "").trim());
  return m ? { appointmentId: m[1] } : null;
}

function tokenMatches(token, storedHash) {
  if (!storedHash || typeof storedHash !== "string") return false;
  const a = Buffer.from(hashToken(token), "hex");
  const b = Buffer.from(storedHash, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---- reminders ------------------------------------------------------------

const ACTIVE_STATUSES = new Set(["scheduled", "confirmed", "rescheduled"]);

/**
 * Which reminder offsets (minutes before start) are due now and not yet sent.
 * A reminder whose send time was before the booking was made is skipped (no "24h" reminder for a booking made 2h out).
 */
function dueReminderOffsets(appt, offsets, now = Date.now(), { all = false } = {}) {
  if (!ACTIVE_STATUSES.has(appt.status || "scheduled")) return [];
  const start = new Date(appt.start_time).getTime();
  if (!Number.isFinite(start) || start <= now) return [];
  const createdRaw = new Date(appt.rescheduled_at || appt.created_at || 0).getTime();
  const created = Number.isFinite(createdRaw) ? createdRaw : 0;
  const sent = appt.reminders_sent || {};
  const due = offsets.filter((off) => {
    const sendAt = start - off * 60000;
    return now >= sendAt && sendAt >= created && !sent[String(off)];
  });
  // Only the closest one if several are due at once (e.g. after downtime): no burst of reminders.
  // ({ all: true } lists every due offset so the caller can mark the older ones as skipped.)
  if (all) return due;
  return due.length ? [Math.min(...due)] : [];
}

function offsetLabel(min) {
  if (min % 1440 === 0) return `${min / 1440} day${min === 1440 ? "" : "s"}`;
  if (min % 60 === 0) return `${min / 60} hour${min === 60 ? "" : "s"}`;
  return `${min} minutes`;
}

/**
 * "Wednesday, 25 November 2026 at 6:30 pm IST" for Indian zones (en-US wrote "November 25 ... GMT+5:30" to Indian
 * contacts), "Wednesday, November 25, 2026 at 8:00 AM EST" elsewhere.
 */
function formatWhen(iso, tz) {
  const zone = isValidTimeZone(tz) ? tz : "UTC";
  try {
    return new Date(iso).toLocaleString(INDIA_ZONES.has(zone) ? "en-IN" : "en-US", {
      timeZone: zone, weekday: "long", month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
    });
  } catch {
    return new Date(iso).toUTCString();
  }
}

/**
 * The emails (and the text message) about one appointment. Returns { subject, text, html, sms }.
 * kind: "confirmation" | "reminder" | "rescheduled" | "cancelled"   to the person who booked
 *       "guest_..." (the same four)                                  to a guest they added: never the booker's answers,
 *                                                                    contact details, reason, or their manage link
 *       "host_new" | "host_rescheduled" | "host_cancelled"           to the team member(s)
 */
function renderAppointmentMessage(kind, { calendarName, businessName, contactName, contactEmail, contactPhone, hostName, when, location, meetingUrl, manageUrl, offsetMin, reason, answers = [], brand = null, calendarUrl = "" }) {
  const event = calendarName || "Appointment";
  const guest = kind.startsWith("guest_");
  const isHost = kind.startsWith("host_");
  const booker = guest ? plainName(contactName, 60) || "Someone" : contactName;
  const texts = {
    confirmation: [`Confirmed: ${event} on ${when}`, "Appointment confirmed", `Hi ${contactName || "there"}, your appointment is confirmed.`],
    reminder: [`Reminder: ${event} ${offsetMin ? `in ${offsetLabel(offsetMin)}` : "soon"}`, "Appointment reminder", `Hi ${contactName || "there"}, this is a reminder of your appointment.`],
    rescheduled: [`Rescheduled: ${event} on ${when}`, "Appointment rescheduled", `Hi ${contactName || "there"}, your appointment has been moved to the new time below.`],
    cancelled: [`Cancelled: ${event} on ${when}`, "Appointment cancelled", `Hi ${contactName || "there"}, your appointment has been cancelled.`],
    guest_confirmation: [`Invitation: ${event} on ${when}`, "You are invited", `${booker} added you as a guest to this appointment.`],
    guest_reminder: [`Reminder: ${event} ${offsetMin ? `in ${offsetLabel(offsetMin)}` : "soon"}`, "Appointment reminder", `A reminder of the appointment ${booker} added you to.`],
    guest_rescheduled: [`Rescheduled: ${event} on ${when}`, "Appointment rescheduled", `The appointment ${booker} added you to has been moved to the new time below.`],
    guest_cancelled: [`Cancelled: ${event} on ${when}`, "Appointment cancelled", `The appointment ${booker} added you to has been cancelled.`],
    host_new: [`New booking: ${event} with ${contactName}`, "New appointment booked", `${contactName} booked ${event}.`],
    host_rescheduled: [`Rescheduled: ${event} with ${contactName}`, "Appointment rescheduled", `${contactName} moved ${event} to a new time.`],
    host_cancelled: [`Cancelled: ${event} with ${contactName}`, "Appointment cancelled", `${contactName} cancelled ${event}.`],
  };
  const [subject, heading, line] = texts[kind] || texts.confirmation;
  const cancelled = kind.endsWith("cancelled");
  const canManage = !isHost && !guest && manageUrl && !cancelled;
  const { html, text } = renderEmail({
    title: heading,
    intro: line,
    blocks: [
      {
        type: "rows",
        rows: [
          ["Event", event],
          ["When", when],
          ["With", isHost ? contactName : hostName || businessName],
          ...(isHost ? [["Email", contactEmail], ["Phone", contactPhone]] : []),
          ["Location", location],
          ["Join link", cancelled ? "" : meetingUrl],
          ["Reason", guest ? "" : reason],
          ...(guest ? [] : answers.map((a) => [a.label, a.value])),
        ],
      },
      canManage ? "Need to reschedule or cancel?" : null,
    ],
    button: canManage ? { label: "Reschedule or Cancel", url: manageUrl } : isHost && calendarUrl ? { label: "Open Calendar", url: calendarUrl } : null,
    footer: guest ? ["You can ignore this email if you don't know the person who added you."] : "",
    brand: brand || { name: businessName },
  });
  const smsParts = [
    kind === "reminder" ? `Reminder: ${event} ${when}` : kind === "rescheduled" ? `Rescheduled: ${event} ${when}` : kind === "cancelled" ? `Cancelled: ${event} ${when}` : `Confirmed: ${event} ${when}`,
    meetingUrl ? `Join: ${meetingUrl}` : location ? `Where: ${location}` : "",
    canManage ? `Manage: ${manageUrl}` : "",
    businessName ? `- ${businessName}` : "",
  ].filter(Boolean);
  return { subject: subjectLine(subject), text, html, sms: smsParts.join("\n").slice(0, 600) };
}

/** The other people a booker added, once each, without the booker (at most 10). */
function guestAddresses(appt) {
  const own = String(appt?.contact_email || "").trim().toLowerCase();
  const list = (Array.isArray(appt?.guests) ? appt.guests : []).map((g) => (typeof g === "string" ? g.trim().toLowerCase() : "")).filter((g) => g !== own && EMAIL_RE.test(g));
  return [...new Set(list)].slice(0, 10);
}

// ---- .ics -----------------------------------------------------------------

const icsEscape = (s) => String(s ?? "").replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
const icsTime = (iso) => new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

function buildIcs({ uid, start, end, title, description, location, url, organizerName, status = "CONFIRMED", sequence = 0, now = Date.now() }) {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `PRODID:-//${BRAND.name}//Booking//EN`, // VPS: product name
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${icsEscape(uid)}@nirantarcrm`,
    `DTSTAMP:${icsTime(new Date(now).toISOString())}`,
    `DTSTART:${icsTime(start)}`,
    `DTEND:${icsTime(end)}`,
    `SEQUENCE:${sequence}`,
    `SUMMARY:${icsEscape(title)}`,
    description ? `DESCRIPTION:${icsEscape(description)}` : null,
    location ? `LOCATION:${icsEscape(location)}` : null,
    url ? `URL:${icsEscape(url)}` : null,
    organizerName ? `ORGANIZER;CN=${icsEscape(organizerName)}:mailto:no-reply@nirantarcrm.invalid` : null,
    `STATUS:${status}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ]
    .filter(Boolean)
    .join("\r\n");
}

/** Best-effort client IP for rate limiting (never stored raw). */
function clientKey(request) {
  const raw = request?.rawRequest;
  const fwd = String(raw?.headers?.["x-forwarded-for"] || "").split(",")[0].trim();
  const ip = fwd || raw?.ip || raw?.socket?.remoteAddress || "unknown";
  return crypto.createHash("sha256").update(ip).digest("hex").slice(0, 24);
}

module.exports = {
  CALENDAR_TYPES,
  FIELD_TYPES,
  DEFAULT_REMINDER_OFFSETS,
  EMAIL_RE,
  PRODUCT_DEFAULT_TIMEZONE,
  parseScheduleTimezone,
  to24h,
  scheduleDocToEngine,
  sanitizeHours,
  sanitizeOverrides,
  calendarTypeOf,
  normalizeCalendar,
  normalizeFormFields,
  normalizeReminders,
  publicFormFields,
  validateAnswers,
  contactFieldPatch,
  signManageToken,
  hashToken,
  parseManageToken,
  tokenMatches,
  dueReminderOffsets,
  offsetLabel,
  formatWhen,
  renderAppointmentMessage,
  guestAddresses,
  buildIcs,
  clientKey,
  ACTIVE_STATUSES,
};
