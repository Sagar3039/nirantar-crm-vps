/**
 * Calendars API. Staff routes live in the authenticated /v1 scope of src/app.js (permission module "calendars",
 * functions/src/lib/guard.js aliases: view_appointments, book_appointments, cancel_appointments = delete, which needs an
 * explicit grant); the public booking pages and the appointment self-service links have no sign-in.
 *
 * Staff (Firestore collection -> route):
 *   BookingCalendar      GET, POST /accounts/:a/calendars (?slug=), GET, PATCH (If-Match), DELETE /accounts/:a/calendars/:id
 *                        POST /accounts/:a/calendars/:id/availability { from, to }     getBookingAvailability
 *                        POST /accounts/:a/calendars/:id/bookings { start, contact, notes }  createBooking
 *   CalendarGroup        GET, POST /accounts/:a/calendar-groups, PATCH, DELETE /accounts/:a/calendar-groups/:id
 *   CalendarSchedule     GET /accounts/:a/calendar-schedules, GET, PUT /accounts/:a/calendar-schedules/:userId ("default")
 *   CalendarPreferences  GET, PATCH /accounts/:a/calendar-preferences
 *   Appointment          GET /accounts/:a/appointments (from, to, contact_id, calendar_id, owner, status, type=blocked|appointments, cursor)
 *                        POST, GET, PATCH (If-Match), DELETE /accounts/:a/appointments/:id
 *                        GET, POST /accounts/:a/blocked-times (Appointment with type "blocked")
 *                        GET /accounts/:a/contacts/:id/appointments
 *   CalendarConnections  GET /accounts/:a/calendar-connections, POST .../oauth { provider, returnUrl }, POST .../api-key,
 *                        POST .../sync, GET .../:provider/calendars, PATCH .../:provider, DELETE .../:provider
 * Public:
 *   GET  /v1/public/booking/:accountId/:slug                 getPublicBookingCalendar (or the group page); accountId "_" = unknown
 *   GET  /v1/public/booking/:accountId/:slug/slots?from&to   getPublicBookingAvailability
 *   POST /v1/public/booking/:accountId/:slug/book            createPublicBooking ({ warmup: true } answers at once)
 *   GET  /v1/public/appointments/:token                      getAppointmentByToken
 *   GET  /v1/public/appointments/:token/slots?from&to        getRescheduleAvailability
 *   POST /v1/public/appointments/:token/reschedule { start } rescheduleAppointment
 *   POST /v1/public/appointments/:token/cancel { reason }    cancelAppointment
 *   GET  /v1/calendar-oauth/callback                         Google / Microsoft redirect (register this URL in both apps)
 */
import { createHash } from "node:crypto";
import { withTx } from "../db/tx.js";
import { InputError } from "../lib/contactModel.js";
import { isId } from "../lib/ids.js";
import { HOUR, clientIp, failures, hit } from "../lib/rateLimit.js";
import { CALENDAR_COLUMNS, GROUP_COLUMNS, calendarDoc, groupDoc, scheduleDoc, preferencesDoc, staffAppointmentDoc, appointmentDoc, parseAppointmentInput, parseDocInput, iso } from "./model.js";
import * as repo from "./repo.js";
import * as booking from "./booking.js";

const VIEW = { module: "calendars", action: "view" };
const CREATE = { module: "calendars", action: "create" };
const EDIT = { module: "calendars", action: "edit" };
const DELETE = { module: "calendars", action: "delete" };
const expected = (req) => (req.headers["if-match"] ? Number(String(req.headers["if-match"]).replace(/\W/g, "")) : null);
const ipKey = (req) => createHash("sha256").update(clientIp(req)).digest("hex").slice(0, 24);

/* ---- staff ------------------------------------------------------------------------------------------------------ */

export function calendarRoutes(api, { calendars, guard, HttpError }) {
  const { pool, cc, sync } = calendars;
  const tx = (ctx, fn) => withTx(pool, ctx.actor, fn);
  const missing = (what) => new HttpError(404, "not-found", `${what} not found.`);
  const conflict = () => new HttpError(409, "conflict", "Someone else changed this first. Reload and try again.");
  const agencyOf = (ctx) => ctx.subAccount?.agency_id || null;

  /* booking calendars */
  api.get("/accounts/:accountId/calendars", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const rows = await repo.listCalendars(pool, ctx.accountId, { slug: req.query?.slug ? String(req.query.slug).slice(0, 200) : null });
    return { calendars: rows.map(calendarDoc) };
  });

  api.post("/accounts/:accountId/calendars", async (req, reply) => {
    const ctx = await guard(req, req.params.accountId, CREATE);
    const { columns, doc } = parseDocInput(req.body, { columnMap: CALENDAR_COLUMNS, what: "calendar" });
    const row = await tx(ctx, async (db) => {
      if (columns.slug && (await repo.listCalendars(db, ctx.accountId, { slug: columns.slug })).length) throw new HttpError(409, "already-exists", "Another calendar already uses this link.");
      return repo.insertCalendar(db, { accountId: ctx.accountId, agencyId: agencyOf(ctx), uid: ctx.uid, columns, doc });
    });
    return reply.code(201).send({ calendar: calendarDoc(row) });
  });

  api.get("/accounts/:accountId/calendars/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const row = isId(req.params.id) ? await repo.getCalendar(pool, ctx.accountId, req.params.id) : null;
    if (!row) throw missing("Calendar");
    return { calendar: calendarDoc(row) };
  });

  api.patch("/accounts/:accountId/calendars/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, EDIT);
    if (!isId(req.params.id)) throw missing("Calendar");
    const { columns, doc } = parseDocInput(req.body, { columnMap: CALENDAR_COLUMNS, what: "calendar" });
    const row = await tx(ctx, async (db) => {
      const cur = await repo.getCalendar(db, ctx.accountId, req.params.id, { forUpdate: true });
      if (!cur) throw missing("Calendar");
      if (columns.slug && columns.slug.toLowerCase() !== String(cur.slug || "").toLowerCase()
        && (await repo.listCalendars(db, ctx.accountId, { slug: columns.slug })).some((c) => c.id !== cur.id)) {
        throw new HttpError(409, "already-exists", "Another calendar already uses this link.");
      }
      const out = await repo.updateCalendar(db, ctx.accountId, cur.id, { columns, doc, uid: ctx.uid, expectedVersion: expected(req) });
      if (!out) throw conflict();
      return out;
    });
    return { calendar: calendarDoc(row) };
  });

  api.delete("/accounts/:accountId/calendars/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, DELETE);
    const ok = isId(req.params.id) && (await tx(ctx, (db) => repo.deleteCalendar(db, ctx.accountId, req.params.id)));
    if (!ok) throw missing("Calendar");
    return { ok: true };
  });

  api.post("/accounts/:accountId/calendars/:id/availability", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const range = booking.validRange(req.body);
    const { cfg, members } = await booking.loadBookingCalendar(cc, pool, ctx.accountId, req.params.id, { allowInactive: true });
    const { slots } = await booking.slotsFor(pool, cfg, members, range.from, range.to);
    return { timezone: cfg.timezone, duration_minutes: cfg.duration_minutes, slots: slots.map((s) => ({ start: s.start, end: s.end, members: s.members })) };
  });

  api.post("/accounts/:accountId/calendars/:id/bookings", async (req, reply) => {
    const ctx = await guard(req, req.params.accountId, EDIT);
    const loaded = await booking.loadBookingCalendar(cc, pool, ctx.accountId, req.params.id, { allowInactive: true });
    const data = { ...(req.body || {}), contact: { ...(req.body?.contact || {}) } };
    if (!data.contact.name) data.contact.name = String(data.contact.email || "").split("@")[0];
    const input = booking.bookingInput(data);
    const out = await booking.performBooking(cc, loaded, { ...input, source: "booking", baseUrl: booking.appBaseUrl(cc, req.headers.origin), createdBy: ctx.uid }, { actor: ctx.actor });
    return reply.code(201).send(out);
  });

  /* groups */
  api.get("/accounts/:accountId/calendar-groups", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    return { groups: (await repo.listGroups(pool, ctx.accountId)).map(groupDoc) };
  });
  api.post("/accounts/:accountId/calendar-groups", async (req, reply) => {
    const ctx = await guard(req, req.params.accountId, CREATE);
    const { columns, doc } = parseDocInput(req.body, { columnMap: GROUP_COLUMNS, what: "group" });
    const row = await tx(ctx, (db) => repo.insertGroup(db, { accountId: ctx.accountId, agencyId: agencyOf(ctx), columns, doc }));
    return reply.code(201).send({ group: groupDoc(row) });
  });
  api.patch("/accounts/:accountId/calendar-groups/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, EDIT);
    const { columns, doc } = parseDocInput(req.body, { columnMap: GROUP_COLUMNS, what: "group" });
    const row = isId(req.params.id) ? await tx(ctx, (db) => repo.updateGroup(db, ctx.accountId, req.params.id, { columns, doc, expectedVersion: expected(req) })) : null;
    if (!row) throw missing("Group");
    return { group: groupDoc(row) };
  });
  api.delete("/accounts/:accountId/calendar-groups/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, DELETE);
    const ok = isId(req.params.id) && (await tx(ctx, (db) => repo.deleteGroup(db, ctx.accountId, req.params.id)));
    if (!ok) throw missing("Group");
    return { ok: true };
  });

  /* schedules (Settings > Calendars > Availability) and preferences */
  api.get("/accounts/:accountId/calendar-schedules", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    return { schedules: (await repo.listSchedules(pool, ctx.accountId)).map(scheduleDoc) };
  });
  api.get("/accounts/:accountId/calendar-schedules/:userId", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    if (!isId(req.params.userId)) throw missing("Schedule");
    const [row] = await repo.getSchedules(pool, ctx.accountId, [req.params.userId]);
    return { schedule: scheduleDoc(row) };
  });
  api.put("/accounts/:accountId/calendar-schedules/:userId", async (req) => {
    const ctx = await guard(req, req.params.accountId, EDIT);
    if (!isId(req.params.userId)) throw new InputError("userId is not valid.");
    const { doc } = parseDocInput(req.body, { what: "schedule" });
    const row = await tx(ctx, (db) => repo.upsertSchedule(db, ctx.accountId, req.params.userId, { ...doc, sub_account_id: ctx.accountId }));
    return { schedule: scheduleDoc(row) };
  });
  api.get("/accounts/:accountId/calendar-preferences", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    return { preferences: preferencesDoc(await repo.getPreferences(pool, ctx.accountId)) || { id: ctx.accountId, sub_account_id: ctx.accountId } };
  });
  api.patch("/accounts/:accountId/calendar-preferences", async (req) => {
    const ctx = await guard(req, req.params.accountId, EDIT);
    const { doc } = parseDocInput(req.body, { what: "preferences" });
    const row = await tx(ctx, (db) => repo.upsertPreferences(db, ctx.accountId, doc));
    return { preferences: preferencesDoc(row) };
  });

  /* appointments and blocked time */
  const listQuery = (q = {}) => {
    const t = (v) => (v ? iso(String(v)) : null);
    if ((q.from && !t(q.from)) || (q.to && !t(q.to))) throw new InputError("from / to must be ISO dates.");
    return {
      from: t(q.from), to: t(q.to), contactId: q.contact_id && isId(String(q.contact_id)) ? String(q.contact_id) : null,
      calendarId: q.calendar_id && isId(String(q.calendar_id)) ? String(q.calendar_id) : null, ownerUid: q.owner && isId(String(q.owner)) ? String(q.owner) : null,
      status: q.status ? String(q.status).slice(0, 200) : null, blocked: q.type === "blocked" ? true : q.type === "appointments" ? false : null,
      limit: q.limit, cursor: q.cursor || null,
    };
  };

  api.get("/accounts/:accountId/appointments", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const r = await repo.listAppointments(pool, ctx.accountId, listQuery(req.query));
    return { appointments: r.rows.map(staffAppointmentDoc), nextCursor: r.nextCursor };
  });
  api.get("/accounts/:accountId/blocked-times", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const r = await repo.listAppointments(pool, ctx.accountId, { ...listQuery(req.query), blocked: true });
    return { blocked_times: r.rows.map(staffAppointmentDoc), nextCursor: r.nextCursor };
  });
  api.get("/accounts/:accountId/contacts/:contactId/appointments", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    if (!isId(req.params.contactId)) throw missing("Contact");
    const r = await repo.listAppointments(pool, ctx.accountId, { contactId: req.params.contactId, limit: 500 });
    return { appointments: r.rows.map(staffAppointmentDoc) };
  });

  /** The contact / calendar an appointment names must be the sub-account's own (no link to another tenant's record). */
  async function checkAppointmentRefs(db, accountId, columns) {
    if (columns.contact_id) {
      const { rows } = await db.query("SELECT 1 FROM contacts WHERE sub_account_id = $1 AND id = $2", [accountId, String(columns.contact_id)]);
      if (!rows.length) throw new InputError("That contact is not in this sub-account.");
    }
    if (columns.booking_calendar_id && !(await repo.getCalendar(db, accountId, String(columns.booking_calendar_id)))) {
      throw new InputError("That calendar is not in this sub-account.");
    }
  }

  async function createAppointment(req, reply, { blocked = false } = {}) {
    const ctx = await guard(req, req.params.accountId, CREATE);
    const body = blocked ? { title: "Blocked Off Time", ...(req.body || {}), type: "blocked", status: "blocked", busy: true } : req.body;
    const { columns, extra } = parseAppointmentInput(body);
    if (!columns.start_time) throw new InputError("start_time is required.");
    if (!columns.end_time) columns.end_time = new Date(Date.parse(columns.start_time) + (blocked ? 60 : 30) * 60000).toISOString();
    if (!("owner_uid" in columns)) columns.owner_uid = ctx.uid;
    const row = await tx(ctx, async (db) => {
      await checkAppointmentRefs(db, ctx.accountId, columns);
      await booking.lockHosts(db, ctx.accountId, [columns.owner_uid, ...(columns.member_uids || [])]);
      const r = await repo.insertAppointment(db, { accountId: ctx.accountId, agencyId: agencyOf(ctx), uid: ctx.uid, columns, extra });
      if (!blocked && r.contact_id && r.type !== "blocked") {
        await repo.addActivity(db, ctx.accountId, r.contact_id, {
          type: r.type === "call" ? "call" : "meeting", title: `Scheduled: ${r.title}`, description: `${r.description || "Appointment"} on ${iso(r.start_time)}`,
          appointment_id: r.id, status: "scheduled", contact_name: r.contact_name || "",
        }, { uid: ctx.uid });
      }
      return r;
    });
    return reply.code(201).send({ [blocked ? "blocked_time" : "appointment"]: staffAppointmentDoc(row) });
  }
  api.post("/accounts/:accountId/appointments", (req, reply) => createAppointment(req, reply));
  api.post("/accounts/:accountId/blocked-times", (req, reply) => createAppointment(req, reply, { blocked: true }));

  api.get("/accounts/:accountId/appointments/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const row = isId(req.params.id) ? await repo.getAppointment(pool, ctx.accountId, req.params.id) : null;
    if (!row) throw missing("Appointment");
    return { appointment: staffAppointmentDoc(row) };
  });

  api.patch("/accounts/:accountId/appointments/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, EDIT);
    if (!isId(req.params.id)) throw missing("Appointment");
    const { columns, extra, resetReminders } = parseAppointmentInput(req.body);
    let change = null;
    const row = await tx(ctx, async (db) => {
      const cur = await repo.getAppointment(db, ctx.accountId, req.params.id);
      if (!cur) throw missing("Appointment");
      await checkAppointmentRefs(db, ctx.accountId, columns);
      await booking.lockHosts(db, ctx.accountId, [cur.owner_uid, ...(cur.member_uids || []), columns.owner_uid, ...(columns.member_uids || [])]);
      // a new start without an end keeps the length
      if (columns.start_time && !columns.end_time && cur.start_time && cur.end_time) {
        columns.end_time = new Date(Date.parse(columns.start_time) + (new Date(cur.end_time).getTime() - new Date(cur.start_time).getTime())).toISOString();
      }
      const start = columns.start_time ?? iso(cur.start_time);
      const end = columns.end_time ?? iso(cur.end_time);
      if (start && end && end < start) throw new InputError("end_time must be after start_time.");
      // A move is a reschedule: a new reschedule count (the reminder / notice keys carry it, so the reminders of the new
      // time are sent again instead of being taken for duplicates) and fresh reminders.
      const moved = Boolean(columns.start_time) && Date.parse(columns.start_time) !== new Date(cur.start_time).getTime();
      if (moved) {
        columns.reschedule_count = (cur.reschedule_count || 0) + 1;
        extra.previous_start_time = iso(cur.start_time);
        extra.rescheduled_at = new Date().toISOString();
      }
      const wasActive = !["cancelled", "canceled"].includes(String(cur.status || "").toLowerCase());
      const cancelled = wasActive && ["cancelled", "canceled"].includes(String(columns.status || "").toLowerCase());
      if (cancelled) Object.assign(extra, { cancelled_at: new Date().toISOString(), cancelled_by: ctx.uid });
      const out = await repo.updateAppointment(db, ctx.accountId, cur.id, { columns, extra, uid: ctx.uid, expectedVersion: expected(req), resetReminders: resetReminders || moved });
      if (!out) throw conflict();
      if (cancelled) change = "cancelled";
      else if (moved && wasActive) change = "rescheduled";
      return out;
    });
    // The contact hears about it like a change made with their own link (unless the dialog said not to: notify false).
    if (change && req.body?.notify !== false) {
      await booking.notifyStaffChange(cc, change, appointmentDoc(row), { origin: req.headers.origin, reason: String(req.body?.cancel_reason || "").slice(0, 1000) })
        .catch((err) => req.log?.warn?.(`appointment ${row.id} ${change} notice not sent: ${err.message}`));
    }
    return { appointment: staffAppointmentDoc(row) };
  });

  api.delete("/accounts/:accountId/appointments/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, DELETE);
    const row = isId(req.params.id) ? await tx(ctx, (db) => repo.deleteAppointment(db, ctx.accountId, req.params.id)) : null;
    if (!row) throw missing("Appointment");
    return { ok: true };
  });

  /* calendar connections (Google / Outlook / Cal.com / Calendly) */
  const providerOf = (v) => String(v || "").trim().toLowerCase();
  api.get("/accounts/:accountId/calendar-connections", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const asAdmin = ["admin", "owner", "agency_owner", "platform_admin", "sub_account_admin"].includes(ctx.profile?.role);
    const uid = asAdmin && req.query?.userId && isId(String(req.query.userId)) ? String(req.query.userId) : ctx.uid;
    return sync.listConnections({ uid, accountId: ctx.accountId });
  });
  api.post("/accounts/:accountId/calendar-connections/oauth", async (req) => {
    const ctx = await guard(req, req.params.accountId, EDIT);
    return sync.startOAuth({ uid: ctx.uid, accountId: ctx.accountId, provider: providerOf(req.body?.provider || "google"), returnUrl: req.body?.returnUrl });
  });
  api.post("/accounts/:accountId/calendar-connections/api-key", async (req) => {
    const ctx = await guard(req, req.params.accountId, EDIT);
    return sync.connectApiKey({ uid: ctx.uid, accountId: ctx.accountId, provider: providerOf(req.body?.provider), apiKey: req.body?.apiKey });
  });
  api.post("/accounts/:accountId/calendar-connections/sync", async (req) => {
    const ctx = await guard(req, req.params.accountId, EDIT);
    return sync.syncNow({ uid: ctx.uid, accountId: ctx.accountId, provider: req.body?.provider ? providerOf(req.body.provider) : null });
  });
  api.get("/accounts/:accountId/calendar-connections/:provider/calendars", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    return sync.listProviderCalendars({ uid: ctx.uid, accountId: ctx.accountId, provider: providerOf(req.params.provider) });
  });
  api.patch("/accounts/:accountId/calendar-connections/:provider", async (req) => {
    const ctx = await guard(req, req.params.accountId, EDIT);
    return sync.updateSettings({ uid: ctx.uid, accountId: ctx.accountId, provider: providerOf(req.params.provider), data: req.body || {} });
  });
  api.delete("/accounts/:accountId/calendar-connections/:provider", async (req) => {
    const ctx = await guard(req, req.params.accountId, EDIT);
    return sync.disconnect({ uid: ctx.uid, accountId: ctx.accountId, provider: providerOf(req.params.provider) });
  });
}

/* ---- public ----------------------------------------------------------------------------------------------------- */

/** An address that sent this many invalid appointment links in an hour is refused on every link until the hour ends. */
export const BAD_APPOINTMENT_LINKS_PER_HOUR = 20;

export function calendarPublicRoutes(app, { calendars }) {
  const { cc, sync } = calendars;
  const acc = (v) => (v === "_" ? null : v);
  const noStore = (reply) => reply.header("cache-control", "no-store");
  /** Appointment-link routes: lockout after repeated invalid links from one address (links are signed; this stops scans). */
  const withLink = (fn) => async (req, reply) => {
    noStore(reply);
    const ip = ipKey(req);
    if ((await failures(cc.pool, "appt_link_bad", ip, { windowMs: HOUR })) >= BAD_APPOINTMENT_LINKS_PER_HOUR) {
      throw new booking.CalendarError(429, "resource-exhausted", "Too many invalid appointment links from here. Try again in an hour.");
    }
    try {
      return await fn(req, ip);
    } catch (err) {
      if (err instanceof booking.CalendarError && err.statusCode === 404) {
        await hit(cc.pool, "appt_link_bad", ip, BAD_APPOINTMENT_LINKS_PER_HOUR, { windowMs: HOUR });
      }
      throw err;
    }
  };

  app.get("/v1/public/booking/:accountId/:slug", async (req, reply) => {
    noStore(reply);
    return booking.publicCalendar(cc, { accountId: acc(req.params.accountId), slug: req.params.slug, ip: ipKey(req) });
  });
  app.get("/v1/public/booking/:accountId/:slug/slots", async (req, reply) => {
    noStore(reply);
    return booking.publicSlots(cc, { accountId: acc(req.params.accountId), slug: req.params.slug, from: req.query?.from, to: req.query?.to, ip: ipKey(req) });
  });
  app.post("/v1/public/booking/:accountId/:slug/book", async (req, reply) => {
    noStore(reply);
    return booking.publicBook(cc, { accountId: acc(req.params.accountId), slug: req.params.slug, data: req.body || {}, ip: ipKey(req), origin: req.headers.origin });
  });
  app.get("/v1/public/appointments/:token", withLink((req, ip) => booking.byToken(cc, { token: req.params.token, ip })));
  app.get("/v1/public/appointments/:token/slots", withLink((req, ip) =>
    booking.rescheduleSlots(cc, { token: req.params.token, from: req.query?.from, to: req.query?.to, ip })));
  app.post("/v1/public/appointments/:token/reschedule", withLink((req, ip) =>
    booking.reschedule(cc, { token: req.params.token, start: req.body?.start, ip, origin: req.headers.origin })));
  app.post("/v1/public/appointments/:token/cancel", withLink((req, ip) =>
    booking.cancel(cc, { token: req.params.token, reason: req.body?.reason, ip })));
  app.get("/v1/calendar-oauth/callback", async (req, reply) => {
    const { status, html } = await sync.oauthCallback(req.query || {});
    return reply.code(status).header("cache-control", "no-store").type("text/html; charset=utf-8").send(html);
  });
}
