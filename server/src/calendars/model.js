/**
 * Calendars: the pure parts. The availability engine, the booking helpers (calendar normalisation, intake form,
 * signed manage tokens, reminders, messages, .ics) and the provider adapters are the Firebase files, vendored
 * unchanged into ./vendor (only require paths differ), so slots, tokens and messages are computed identically:
 *   availability  functions/src/calendar/availability.js   computeSlots, pickMember, busyFromAppointments, time zones
 *   core          functions/src/calendar/bookingCore.js    normalizeCalendar, validateAnswers, tokens, reminders, messages
 *   providers     functions/src/calendar/providers.js      Google / Outlook / Cal.com / Calendly adapters
 * Re-copy those files when the Firebase version changes.
 *
 * Rows <-> Firestore-shaped documents (the browser and the engine read the document shape):
 *   appointmentDoc(row)      appointments row (or its outbox JSON) -> Appointment document, ISO times
 *   calendarDoc(row)         booking_calendars row -> BookingCalendar document (`group` = group_id)
 *   groupDoc / scheduleDoc / preferencesDoc
 *   parseAppointmentInput    browser body -> { columns, extra, resetReminders } (server-only keys refused)
 *   parseDocInput            settings document body -> { columns, doc } for the settings tables
 */
import { createRequire } from "node:module";
import { InputError } from "../lib/contactModel.js";
import { isId } from "../lib/ids.js";

const require = createRequire(import.meta.url);
export const availability = require("./vendor/availability.cjs");
export const core = require("./vendor/bookingCore.cjs");
export const providers = require("./vendor/providers.cjs");
export const emailLayout = require("./vendor/emailLayout.cjs");

export const DAY = 86400000;
export const ACTIVE_STATUSES = core.ACTIVE_STATUSES;

/** Date | ISO string | Postgres JSON time ("2026-11-25T10:00:00+00:00") -> "2026-11-25T10:00:00.000Z" (or null). */
export function iso(v) {
  if (v === null || v === undefined || v === "") return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const MAX_DOC_BYTES = 200 * 1024;

function text(v, key, max = 500) {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string" && typeof v !== "number") throw new InputError(`${key} must be text.`);
  const s = String(v).trim();
  return s === "" ? null : s.slice(0, max);
}
const longText = (v, key) => text(v, key, 8000);
function idText(v, key) {
  const s = text(v, key, 128);
  if (s !== null && !isId(s)) throw new InputError(`${key} is not a valid id.`);
  return s;
}
function bool(v) {
  return v === true || v === "true";
}
function boolOrNull(v) {
  return v === null || v === undefined ? null : bool(v);
}
function time(v, key) {
  if (v === null || v === undefined || v === "") return null;
  const t = iso(v);
  if (!t) throw new InputError(`${key} must be an ISO date-time.`);
  return t;
}
function textList(v, key) {
  if (v === null || v === undefined) return [];
  if (!Array.isArray(v)) throw new InputError(`${key} must be a list.`);
  return [...new Set(v.map((x) => String(x).trim()).filter(Boolean))].slice(0, 50);
}
function int(v, key) {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new InputError(`${key} must be a number.`);
  return Math.max(0, Math.round(n));
}
const lower = (v, key) => {
  const s = text(v, key, 320);
  return s === null ? null : s.toLowerCase();
};

/* ---- appointments ----------------------------------------------------------------------------------------------- */

/** Appointment fields that have a column, with their parser. */
export const APPOINTMENT_FIELDS = {
  booking_calendar_id: idText, calendar_id: (v, k) => text(v, k, 200), title: (v, k) => text(v, k, 500) ?? "", description: longText,
  location: (v, k) => text(v, k, 1000), type: (v, k) => text(v, k, 40), status: (v, k) => text(v, k, 40) ?? "scheduled",
  start_time: time, end_time: time, all_day: bool, busy: boolOrNull, timezone: (v, k) => text(v, k, 60), owner_uid: idText,
  member_uids: textList, assigned_to: lower, contact_id: idText, contact_name: (v, k) => text(v, k, 200), contact_email: lower,
  contact_phone: (v, k) => text(v, k, 40), source: (v, k) => text(v, k, 60), meeting_url: (v, k) => text(v, k, 2000),
  reschedule_count: int, automation_skip: bool,
};
/** Written by the server only (booking, tokens, sync, reminders): a browser body that names them is ignored for them. */
export const APPOINTMENT_SERVER_KEYS = new Set([
  "id", "sub_account_id", "agency_id", "version", "created_at", "updated_at", "created_by", "updated_by",
  "manage_token_hash", "manage_nonce", "manage_base_url", "sync_hash", "external_provider", "external_id",
  "external_connection_id", "external_calendar_id", "external_updated", "last_synced_at", "reminder_log", "notifications",
  "updated_by_at", "updated_by_name", "updated_by_ref", "updated_by_source",
]);
const APPOINTMENT_COLUMNS = [
  ...Object.keys(APPOINTMENT_FIELDS), "manage_token_hash", "manage_nonce", "manage_base_url", "reminders_sent", "external_provider",
  "external_id", "external_connection_id", "external_calendar_id", "external_updated", "sync_hash", "last_synced_at",
];
const TIME_COLUMNS = new Set(["start_time", "end_time", "last_synced_at", "created_at", "updated_at"]);

/**
 * Browser body -> { columns, extra, resetReminders }. Server-only keys are dropped silently (the app sends whole
 * documents back); `reminders_sent: {}` (calendarModel.movedFields after a move) is the only reminder write allowed.
 */
export function parseAppointmentInput(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new InputError("The appointment must be an object.");
  const columns = {};
  const extra = {};
  let resetReminders = false;
  for (const [key, value] of Object.entries(body)) {
    if (APPOINTMENT_SERVER_KEYS.has(key)) continue;
    if (key === "reminders_sent") {
      if (value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0) resetReminders = true;
      continue;
    }
    if (APPOINTMENT_FIELDS[key]) columns[key] = APPOINTMENT_FIELDS[key](value, key);
    else if (FIELD_NAME.test(key)) extra[key] = value === undefined ? null : value;
    else throw new InputError(`${key} is not a valid field name.`);
  }
  if (Buffer.byteLength(JSON.stringify(extra)) > MAX_DOC_BYTES) throw new InputError("The appointment is too large.");
  if (columns.start_time && columns.end_time && columns.end_time < columns.start_time) throw new InputError("end_time must be after start_time.");
  return { columns, extra, resetReminders };
}

/** An appointments row (pg row or the outbox's to_jsonb copy) -> the Appointment document. */
export function appointmentDoc(row) {
  if (!row) return null;
  const extra = row.extra && typeof row.extra === "object" ? row.extra : {};
  const out = { ...extra, id: row.id, sub_account_id: row.sub_account_id };
  if (row.agency_id) out.agency_id = row.agency_id;
  for (const c of APPOINTMENT_COLUMNS) {
    if (!(c in row)) continue;
    const v = row[c];
    if (TIME_COLUMNS.has(c)) out[c] = iso(v);
    else if (v !== null && v !== undefined) out[c] = v;
    else if (["contact_id", "booking_calendar_id", "owner_uid"].includes(c)) out[c] = null;
  }
  out.created_at = iso(row.created_at);
  out.updated_at = iso(row.updated_at);
  if (row.created_by) out.created_by = row.created_by;
  if (row.updated_by) out.updated_by = row.updated_by;
  if (row.version !== undefined) out.version = row.version;
  return out;
}

/** What the CRM screens get: the document without the manage-link secrets (the Firestore rules let them be read; the API does not). */
export function staffAppointmentDoc(row) {
  const d = appointmentDoc(row);
  if (!d) return null;
  delete d.manage_token_hash;
  delete d.manage_nonce;
  delete d.sync_hash;
  return d;
}

/** Appointment document (any shape the app or Firestore used) -> columns + extra, for the importer and internal writes. */
export function appointmentRowFrom(doc) {
  const columns = {};
  const extra = {};
  for (const [k, v] of Object.entries(doc || {})) {
    if (["id", "sub_account_id", "agency_id", "version", "created_at", "updated_at", "created_by", "updated_by"].includes(k)) continue;
    if (APPOINTMENT_COLUMNS.includes(k)) columns[k] = v;
    else extra[k] = v;
  }
  return { columns, extra };
}

/* ---- settings documents ----------------------------------------------------------------------------------------- */

/**
 * BookingCalendar / CalendarGroup / CalendarSchedule / CalendarPreferences body -> { columns, doc }.
 * `columnsOf(key, value)` returns [column, value] for keys that have a column (they are kept in `doc` too when
 * `keepInDoc` is set, so the document comes back exactly as written).
 */
export function parseDocInput(body, { columnMap = {}, what = "document" } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new InputError(`The ${what} must be an object.`);
  const columns = {};
  const doc = {};
  for (const [key, value] of Object.entries(body)) {
    if (["id", "sub_account_id", "agency_id", "version", "created_at", "updated_at", "created_by", "updated_by"].includes(key)) continue;
    if (!FIELD_NAME.test(key)) throw new InputError(`${key} is not a valid field name.`);
    if (columnMap[key]) {
      const [col, parse] = columnMap[key];
      columns[col] = parse(value, key);
      if (col !== key) continue; // e.g. `group` lives only in group_id
    }
    doc[key] = value === undefined ? null : value;
  }
  if (Buffer.byteLength(JSON.stringify(doc)) > MAX_DOC_BYTES) throw new InputError(`The ${what} is too large.`);
  return { columns, doc };
}

const slugText = (v, k) => {
  const s = text(v, k, 200);
  if (s !== null && /[/\s]/.test(s)) throw new InputError("slug cannot contain spaces or slashes.");
  return s;
};
export const CALENDAR_COLUMNS = {
  name: ["name", (v, k) => text(v, k, 200) ?? ""], slug: ["slug", slugText], active: ["active", (v) => v !== false],
  calendar_type: ["calendar_type", (v, k) => text(v, k, 40)], group: ["group_id", idText], owner_uid: ["owner_uid", idText],
};
export const GROUP_COLUMNS = { name: ["name", (v, k) => text(v, k, 200) ?? ""], slug: ["slug", slugText], active: ["active", (v) => v !== false] };

const time2 = (r) => ({ created_at: iso(r.created_at), updated_at: iso(r.updated_at) });

export function calendarDoc(row) {
  if (!row) return null;
  const out = { ...(row.doc || {}), id: row.id, sub_account_id: row.sub_account_id };
  if (row.agency_id) out.agency_id = row.agency_id;
  if (row.name) out.name = row.name;
  if (row.slug) out.slug = row.slug;
  out.active = row.active !== false;
  if (row.calendar_type) out.calendar_type = row.calendar_type;
  out.group = row.group_id || (out.group ? out.group : "");
  if (row.owner_uid) out.owner_uid = row.owner_uid;
  if (row.created_by) out.created_by = row.created_by;
  Object.assign(out, time2(row), { version: row.version });
  return out;
}

export function groupDoc(row) {
  if (!row) return null;
  const out = { ...(row.doc || {}), id: row.id, sub_account_id: row.sub_account_id, name: row.name, active: row.active !== false };
  if (row.slug) out.slug = row.slug;
  if (row.agency_id) out.agency_id = row.agency_id;
  return Object.assign(out, time2(row), { version: row.version });
}

export function scheduleDoc(row) {
  if (!row) return null;
  return { ...(row.doc || {}), id: row.id, sub_account_id: row.sub_account_id, staff_id: row.doc?.staff_id ?? row.user_id, ...time2(row), version: row.version };
}

export function preferencesDoc(row) {
  if (!row) return null;
  return { ...(row.doc || {}), id: row.id, sub_account_id: row.sub_account_id, updated_at: iso(row.updated_at), version: row.version };
}

export const scheduleId = (accountId, userId) => `${accountId}_${userId}`;
