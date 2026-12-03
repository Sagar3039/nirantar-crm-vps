/**
 * The VPS API for calendars (server/src/calendars), used only for sub-accounts the flag moves
 * (calendarsApiModel.calendarsBackendFor). Same Firebase sign-in and the same live stream as contacts
 * (contactsApi.subscribeAccount): the stream says which appointment / calendar changed and the list is read again.
 * The public booking pages and /appointment/:token links call the public routes without a sign-in.
 *
 * Firestore-shaped helpers for the calendar screens (AccountCalendars, Settings > Calendars, the calendar editor):
 *   calList(accountId, coll, filters)   calGet(accountId, coll, id)   calAdd / calUpdate / calDelete
 *   calGetSchedule / calSetSchedule (CalendarSchedule)   calGetPreferences / calSetPreferences (CalendarPreferences)
 *   calWatchAppointments(accountId, onData, onError) (onSnapshot of the sub-account's appointments)
 */
import { pgRequest as request, subscribeAccount } from "@/lib/contactsApi";
import { apiError, apiUrl } from "@/lib/contactsApiModel";
import { APPOINTMENT_ENTITIES, COLLECTION_ROUTES, publicAppointmentPath, publicBookingPath, tokenBackend, writeBody } from "@/lib/calendarsApiModel";
import { backendEnv } from "./backendEnv.js";

// One backend switch for every module (src/lib/backendEnv.js): the runtime list served by the API.
const env = backendEnv;
const BASE = env.VITE_CRM_API_URL || "";
// Every sub-account is on the VPS (Firebase is sign-in only): calendars and appointments always use this API.
export const usesPgCalendars = (accountId) => Boolean(accountId);
export const pgTokenBackend = () => tokenBackend(env);

const enc = encodeURIComponent;
const acc = (accountId) => `/v1/accounts/${enc(accountId)}`;

function route(coll) {
  const r = COLLECTION_ROUTES[coll];
  if (!r) throw new Error(`${coll} is not served by the calendars API.`);
  return r;
}

/** Every appointment of the sub-account (pages of 2,000), optionally in a time range. */
export async function pgListAppointments(accountId, query = {}) {
  const out = [];
  let cursor = null;
  do {
    const r = await request("GET", `${acc(accountId)}/appointments`, { query: { ...query, limit: 2000, cursor } });
    out.push(...(r.appointments || []));
    cursor = r.nextCursor;
  } while (cursor && out.length < 50000);
  return out;
}

export async function calList(accountId, coll, filters = {}) {
  const r = route(coll);
  if (coll === "Appointment") return pgListAppointments(accountId, filters.contact_id ? { contact_id: filters.contact_id } : {});
  const res = await request("GET", `${acc(accountId)}/${r.path}`, { query: filters.slug ? { slug: filters.slug } : {} });
  return res[r.many] || [];
}

export async function calGet(accountId, coll, id) {
  const r = route(coll);
  try {
    return (await request("GET", `${acc(accountId)}/${r.path}/${enc(id)}`))[r.one] || null;
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
}

export async function calAdd(accountId, coll, data) {
  const r = route(coll);
  const path = coll === "Appointment" && (data?.type === "blocked" || data?.status === "blocked") ? "blocked-times" : r.path;
  const res = await request("POST", `${acc(accountId)}/${path}`, { body: writeBody(data) });
  return res[r.one] || res.blocked_time;
}

export async function calUpdate(accountId, coll, id, data) {
  const r = route(coll);
  return (await request("PATCH", `${acc(accountId)}/${r.path}/${enc(id)}`, { body: writeBody(data) }))[r.one];
}

export const calDelete = (accountId, coll, id) => request("DELETE", `${acc(accountId)}/${route(coll).path}/${enc(id)}`);

export async function calGetSchedule(accountId, userId) {
  return (await request("GET", `${acc(accountId)}/calendar-schedules/${enc(userId)}`)).schedule || null;
}
export async function calSetSchedule(accountId, userId, data) {
  return (await request("PUT", `${acc(accountId)}/calendar-schedules/${enc(userId)}`, { body: writeBody(data) })).schedule;
}
export async function calGetPreferences(accountId) {
  return (await request("GET", `${acc(accountId)}/calendar-preferences`)).preferences || null;
}
export async function calSetPreferences(accountId, data) {
  return (await request("PATCH", `${acc(accountId)}/calendar-preferences`, { body: writeBody(data) })).preferences;
}

/** onSnapshot(query(Appointment, sub_account_id == accountId)) on PostgreSQL. -> unsubscribe */
export function calWatchAppointments(accountId, onData, onError = () => {}) {
  let alive = true;
  let timer = null;
  const load = () => pgListAppointments(accountId).then((list) => alive && onData(list)).catch((err) => alive && onError(err));
  load();
  const off = subscribeAccount(accountId, (ev) => {
    if (ev.type !== "resync" && !APPOINTMENT_ENTITIES.has(ev.entity_type)) return;
    clearTimeout(timer);
    timer = setTimeout(load, 250);
  });
  return () => { alive = false; clearTimeout(timer); off(); };
}

/* ---- availability, staff bookings, connections (calendarSyncApi.js callables) ----------------------------------- */

export const pgBookingAvailability = (accountId, calendarId, from, to) => request("POST", `${acc(accountId)}/calendars/${enc(calendarId)}/availability`, { body: { from, to } });
export const pgCreateBooking = (accountId, calendarId, start, contact, notes) => request("POST", `${acc(accountId)}/calendars/${enc(calendarId)}/bookings`, { body: { start, contact, notes } });
export const pgListConnections = (accountId, userId) => request("GET", `${acc(accountId)}/calendar-connections`, { query: userId ? { userId } : {} });
export const pgStartOAuth = (accountId, provider, returnUrl) => request("POST", `${acc(accountId)}/calendar-connections/oauth`, { body: { provider, returnUrl } });
export const pgConnectApiKey = (accountId, provider, apiKey) => request("POST", `${acc(accountId)}/calendar-connections/api-key`, { body: { provider, apiKey } });
export const pgSyncNow = (accountId, provider) => request("POST", `${acc(accountId)}/calendar-connections/sync`, { body: provider ? { provider } : {} });
export const pgProviderCalendars = (accountId, provider) => request("GET", `${acc(accountId)}/calendar-connections/${enc(provider)}/calendars`);
export const pgUpdateConnection = (accountId, provider, settings) => request("PATCH", `${acc(accountId)}/calendar-connections/${enc(provider)}`, { body: settings });
export const pgDisconnect = (accountId, provider) => request("DELETE", `${acc(accountId)}/calendar-connections/${enc(provider)}`);

/* ---- public (no sign-in) ---------------------------------------------------------------------------------------- */

async function publicCall(method, path, { query, body } = {}) {
  const res = await fetch(apiUrl(BASE, path, query), {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw apiError(res.status, data);
  return data;
}

export const pubCalendar = (accountId, slug) => publicCall("GET", publicBookingPath(accountId, slug));
export const pubSlots = (accountId, slug, from, to) => publicCall("GET", publicBookingPath(accountId, slug, "/slots"), { query: { from, to } });
export const pubBook = (accountId, slug, payload) => publicCall("POST", publicBookingPath(accountId, slug, "/book"), { body: payload });
export const pubAppointment = (token) => publicCall("GET", publicAppointmentPath(token));
export const pubRescheduleSlots = (token, from, to) => publicCall("GET", publicAppointmentPath(token, "/slots"), { query: { from, to } });
export const pubReschedule = (token, start) => publicCall("POST", publicAppointmentPath(token, "/reschedule"), { body: { start } });
export const pubCancel = (token, reason) => publicCall("POST", publicAppointmentPath(token, "/cancel"), { body: { reason } });
