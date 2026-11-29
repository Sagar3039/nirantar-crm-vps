/**
 * Which backend serves a sub-account's calendars (BookingCalendar, CalendarGroup, CalendarSchedule,
 * CalendarPreferences, Appointment, CalendarConnections, the public booking pages), and the pure helpers of the
 * VPS client. Pure: no Firebase, no "@/" imports (Node tests load it). The HTTP client is src/lib/calendarsApi.js.
 *
 * Feature flag (build-time, Vite env), like the contacts one (src/lib/contactsApiModel.js):
 *   VITE_CALENDARS_BACKEND      "firestore" (default) | "postgres"
 *   VITE_CALENDARS_PG_ACCOUNTS  optional comma list of sub-account ids moved to PostgreSQL; empty = every one
 *   VITE_CRM_API_URL            the VPS API
 * A sub-account's calendars move with its contacts (bookings create / match contacts on the server).
 */

export function calendarsBackendFor(accountId, env = {}) {
  const mode = String(env.VITE_CALENDARS_BACKEND || "firestore").trim().toLowerCase();
  if (mode !== "postgres" || !env.VITE_CRM_API_URL) return "firestore";
  const only = String(env.VITE_CALENDARS_PG_ACCOUNTS || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!only.length) return "postgres";
  return accountId && only.includes(accountId) ? "postgres" : "firestore";
}

/**
 * /appointment/:token links carry no sub-account: "postgres" when every sub-account is on the VPS, "both" when only
 * some are (try the VPS, then Firebase when the VPS does not know the link), "firestore" otherwise.
 */
export function tokenBackend(env = {}) {
  const mode = String(env.VITE_CALENDARS_BACKEND || "firestore").trim().toLowerCase();
  if (mode !== "postgres" || !env.VITE_CRM_API_URL) return "firestore";
  return String(env.VITE_CALENDARS_PG_ACCOUNTS || "").split(",").some((s) => s.trim()) ? "both" : "postgres";
}

/** The staff route of a Firestore collection the calendar screens read / write. */
export const COLLECTION_ROUTES = {
  BookingCalendar: { path: "calendars", one: "calendar", many: "calendars" },
  CalendarGroup: { path: "calendar-groups", one: "group", many: "groups" },
  Appointment: { path: "appointments", one: "appointment", many: "appointments" },
};

/** Fields the server keeps itself: never sent back in a write (the API ignores them anyway). */
const SERVER_KEYS = new Set(["id", "sub_account_id", "agency_id", "version", "created_at", "updated_at", "created_by", "updated_by",
  "manage_token_hash", "manage_nonce", "manage_base_url", "sync_hash", "external_provider", "external_id", "external_connection_id",
  "external_calendar_id", "external_updated", "last_synced_at", "reminder_log", "notifications"]);
export function writeBody(fields = {}) {
  const out = {};
  for (const [k, v] of Object.entries(fields)) if (!SERVER_KEYS.has(k) && v !== undefined) out[k] = v;
  return out;
}

/** Stream events that mean "read the appointments again". */
export const APPOINTMENT_ENTITIES = new Set(["appointment"]);
export const SETTINGS_ENTITIES = new Set(["booking_calendar", "calendar_group", "calendar_schedule", "calendar_preferences"]);

/** "_" stands for "no sub-account in the link" in the public booking routes. */
export const publicBookingPath = (accountId, slug, tail = "") => `/v1/public/booking/${encodeURIComponent(accountId || "_")}/${encodeURIComponent(slug)}${tail}`;
export const publicAppointmentPath = (token, tail = "") => `/v1/public/appointments/${encodeURIComponent(token)}${tail}`;
