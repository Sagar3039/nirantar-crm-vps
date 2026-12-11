/**
 * Booking calendars on PostgreSQL: port of functions/src/calendarBooking.js (availability + booking + appointment
 * self-service by signed token). The decisions (slots, round robin, seats, buffers, notice, window, daily limits, time
 * zones, form answers, tokens, messages) are the vendored Firebase code (./model.js); this file only reads and writes
 * PostgreSQL instead of Firestore.
 *
 * Double booking: Firebase claimed one BookingSlotLock document per host and start time. Here a booking, a
 * reschedule and a staff edit take a transaction-scoped advisory lock per host of the calendar (and per calendar for
 * seated class / service calendars), in a fixed order (no deadlocks), and then compute the slots AGAIN inside the
 * transaction from committed rows. Two people pressing Book for the same time at the same moment are serialised: the
 * second one sees the first appointment and gets "That time is no longer available". The check is stronger than
 * Firebase's (any overlap with buffers, the daily limit and seats count, not just the same start time).
 *
 *   createCalendarContext({ pool, config, services, live?, pushNow?, log? }) -> cc
 *   loadBookingCalendar(cc, db, accountId, idOrSlug, { allowInactive }) -> { cfg, members, subAccount, resolvedAccountId }
 *   slotsFor(db, cfg, members, from, to, { excludeId, liveBusy, counts })
 *   performBooking(cc, loaded, input, { actor }) -> the Firebase createPublicBooking / createBooking result
 *   publicCalendar / publicSlots / publicBook / byToken / rescheduleSlots / reschedule / cancel   (public routes)
 */
import { randomBytes } from "node:crypto";
import { withTx } from "../db/tx.js";
import { InputError, parseContactInput } from "../lib/contactModel.js";
import { newId } from "../lib/ids.js";
import { getSubAccountDoc } from "../repo/tenancy.js";
import { insertContact, updateContact } from "../repo/contacts.js";
import { availability, core, calendarDoc, appointmentDoc, DAY, ACTIVE_STATUSES } from "./model.js";
import * as repo from "./repo.js";
import { notifyAppointment } from "./notify.js";

const { computeSlots, pickMember, busyFromAppointments, dayKeyIn, isValidTimeZone } = availability;

export class CalendarError extends InputError {
  constructor(statusCode, code, message) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

const NOT_FOUND_MSG = "This booking calendar doesn't exist or is no longer taking bookings.";
const GUEST_BOOKINGS_PER_DAY = 100;
const dateStr = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? String(v) : null);
const notFound = () => new CalendarError(404, "not-found", NOT_FOUND_MSG);
const precondition = (m) => new CalendarError(412, "failed-precondition", m);

/** calendarBooking.UI_DEFAULT_SCHEDULE: Mon-Fri 8 AM - 5 PM in the sub-account's zone (IST when it has none). */
export const UI_DEFAULT_SCHEDULE = {
  timezone: "GMT+05:30 Asia/Kolkata (IST)",
  weekly_hours: {
    Sun: { enabled: false, slots: [] },
    Mon: { enabled: true, slots: [{ start: "08:00 AM", end: "05:00 PM" }] },
    Tue: { enabled: true, slots: [{ start: "08:00 AM", end: "05:00 PM" }] },
    Wed: { enabled: true, slots: [{ start: "08:00 AM", end: "05:00 PM" }] },
    Thu: { enabled: true, slots: [{ start: "08:00 AM", end: "05:00 PM" }] },
    Fri: { enabled: true, slots: [{ start: "08:00 AM", end: "05:00 PM" }] },
    Sat: { enabled: false, slots: [] },
  },
  date_specific_hours: [],
};

export function createCalendarContext({ pool, config, services, live = null, pushNow = null, log = () => {} }) {
  return { pool, config, services, live, pushNow, log, keyCache: null };
}

/** HMAC key for manage links: APPOINTMENT_LINK_SECRET, else CalendarSecrets/manage_links in PostgreSQL. */
export async function signingKey(cc) {
  if (cc.keyCache) return cc.keyCache;
  if (cc.config.linkSecret && cc.config.linkSecret.length >= 16) return (cc.keyCache = cc.config.linkSecret);
  cc.keyCache = await repo.signingKeyFromDb(cc.pool, randomBytes(32).toString("hex"));
  return cc.keyCache;
}

export async function manageTokenFor(cc, apptId, nonce) {
  if (!nonce) return null;
  return core.signManageToken(await signingKey(cc), apptId, nonce);
}

export const manageUrlFor = (baseUrl, token) => (baseUrl && token ? `${baseUrl}/appointment/${encodeURIComponent(token)}` : "");

/** The caller's own origin when it is ours (or localhost), else the app's origin. */
export function appBaseUrl(cc, origin) {
  const o = String(origin || "").replace(/\/$/, "");
  if (o && (cc.config.ownOrigins.includes(o) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o))) return o;
  return cc.config.appOrigin || o || "";
}

export async function hitLimit(db, bucket, key, limit, windowMs, message) {
  const r = await repo.hitWindow(db, bucket, key, limit, windowMs);
  if (!r.ok) throw new CalendarError(429, "resource-exhausted", message || "Too many requests. Please wait a few minutes and try again.");
}

/* ---- loading a calendar ----------------------------------------------------------------------------------------- */

/** A person's name as visitors may see it: someone who never gave a name is stored under their email address, which stays private. */
export const publicName = (name) => (String(name || "").includes("@") ? "" : String(name || ""));

async function hydrateMembers(db, members) {
  const docs = await repo.usersByIds(db, members.map((m) => m.uid));
  return members.map((m) => {
    const d = docs[m.uid];
    const given = publicName(m.name); // a calendar made before the person had a name kept their email address instead
    if (!d || (m.email && given)) return m;
    return {
      ...m,
      email: m.email || String(d.email || "").toLowerCase(),
      name: given || d.display_name || d.full_name || d.name || `${d.first_name || ""} ${d.last_name || ""}`.trim() || d.email || "Host",
      avatar_url: d.photo_url || d.avatar_url || null,
    };
  });
}

/** A real BookingCalendar by id or slug. Unknown / other-account / inactive -> not-found (nothing is invented). */
export async function loadBookingCalendar(cc, db, accountId, idOrSlug, { allowInactive = false } = {}) {
  const target = String(idOrSlug || "").trim();
  if (!target || target.length > 200 || /[/\s]/.test(target)) throw new InputError("calendarId or slug is required.");
  const acc = String(accountId || "").trim();
  if (acc.length > 200 || acc.includes("/")) throw notFound();
  const row = await repo.findCalendar(db, acc || null, target);
  if (!row) throw notFound();
  const raw = calendarDoc(row);
  if (raw.active === false && !allowInactive) throw notFound();
  const subAccount = await getSubAccountDoc(db, raw.sub_account_id);
  if (!subAccount || subAccount.status === "deleted" || subAccount.deleted === true) throw notFound();

  const cfg = core.normalizeCalendar(raw, { accountTimezone: subAccount.timezone });
  if (!raw.availability_source && Object.values(cfg.hours).some((w) => w.length)) cfg.availability_source = "custom";
  let members = cfg.members;
  if (!members.length) {
    const fallbackUid = raw.owner_uid || raw.created_by || subAccount.owner_uid;
    if (fallbackUid) members = [{ uid: fallbackUid, email: "", name: "", priority: 5 }];
  }
  if (cfg.calendar_type === "personal") members = members.slice(0, 1);
  if (!members.length) throw precondition("This calendar has no team member assigned yet, so it can't take bookings.");
  members = await hydrateMembers(db, members);
  return { cfg, members, subAccount, resolvedAccountId: raw.sub_account_id };
}

/** Per-member engine schedules (unless the calendar uses its own custom hours). */
export async function loadMemberSchedules(db, accountId, cfg, members) {
  if (cfg.availability_source === "custom") return null;
  const rows = await repo.getSchedules(db, accountId, [...members.map((m) => m.uid), "default"]);
  const fallback = rows[rows.length - 1]?.doc || { ...UI_DEFAULT_SCHEDULE, timezone: cfg.account_timezone || UI_DEFAULT_SCHEDULE.timezone };
  const out = {};
  members.forEach((m, i) => {
    out[m.uid] = core.scheduleDocToEngine(rows[i]?.doc || fallback, cfg.timezone);
  });
  return out;
}

const belongsTo = (appt, member) =>
  appt.owner_uid === member.uid ||
  (Array.isArray(appt.member_uids) && appt.member_uids.includes(member.uid)) ||
  (member.email && String(appt.assigned_to || "").toLowerCase() === member.email);

/** busy / booked-per-day / seats taken for the engine (calendarBooking.gather). `liveBusy` = { uid: [{start,end}] } from connected calendars. */
async function gather(db, accountId, cfg, members, fromMs, toMs, { excludeId = null, liveBusy = null } = {}) {
  const appts = (await repo.accountAppointments(db, accountId, fromMs - DAY, toMs + DAY)).filter((a) => a.id !== excludeId);
  const seated = cfg.seats_per_slot > 1;
  const seatsTaken = {};
  if (seated) {
    for (const a of appts) {
      if (a.booking_calendar_id === cfg.id && a.status !== "cancelled") {
        const k = new Date(a.start_time).toISOString();
        seatsTaken[k] = (seatsTaken[k] || 0) + 1;
      }
    }
  }
  const busy = {};
  const booked = {};
  for (const m of members) {
    const mine = appts.filter((a) => belongsTo(a, m));
    const blocking = seated ? mine.filter((a) => a.booking_calendar_id !== cfg.id) : mine;
    busy[m.uid] = busyFromAppointments(blocking, { allDayBlocks: true });
    if (seated) {
      for (const a of mine) {
        if (a.booking_calendar_id === cfg.id && a.status !== "cancelled") {
          const s = new Date(a.start_time).getTime();
          busy[m.uid].push({ start: s, end: new Date(a.end_time || a.start_time).getTime(), sessionStart: s });
        }
      }
    }
    booked[m.uid] = {};
    for (const a of mine) {
      if (a.status === "cancelled" || a.booking_calendar_id !== cfg.id) continue;
      const key = dayKeyIn(new Date(a.start_time).getTime(), cfg.timezone);
      booked[m.uid][key] = (booked[m.uid][key] || 0) + 1;
    }
    if (liveBusy?.[m.uid]) busy[m.uid].push(...liveBusy[m.uid]);
  }
  return { busy, booked, seatsTaken };
}

/** The window [from, to] (YYYY-MM-DD in the calendar zone) widened by a day each side, in ms. */
export function windowMs(from, to) {
  const [fy, fm, fd] = from.split("-").map(Number);
  const [ty, tm, td] = to.split("-").map(Number);
  return { fromMs: Date.UTC(fy, fm - 1, fd) - DAY, toMs: Date.UTC(ty, tm - 1, td) + 2 * DAY };
}

/** Runs the engine over [from, to] (calendarBooking.slotsFor). */
export async function slotsFor(db, cfg, members, from, to, { excludeId = null, liveBusy = null, counts = null, now = Date.now() } = {}) {
  const accountId = cfg.sub_account_id;
  const { fromMs, toMs } = windowMs(from, to);
  const seated = cfg.seats_per_slot > 1;
  const rr = cfg.mode === "round_robin" && members.length > 1 && cfg.round_robin_strategy === "equal_distribution";
  const [schedules, { busy, booked, seatsTaken }, recentRead] = await Promise.all([
    loadMemberSchedules(db, accountId, cfg, members),
    gather(db, accountId, cfg, members, fromMs, toMs, { excludeId, liveBusy }),
    !counts && rr ? repo.recentCounts(db, accountId, cfg.id, now) : null,
  ]);
  const recent = counts || (rr ? recentRead : null);
  const engineCfg = { ...cfg, memberSchedules: schedules || undefined };
  let slots;
  if (!seated) {
    slots = computeSlots(engineCfg, { members: members.map((m) => m.uid), busy, booked, range: { from, to }, recentCounts: rr ? recent : null, now });
  } else {
    const plain = {};
    for (const [uid, list] of Object.entries(busy)) plain[uid] = list.filter((b) => b.sessionStart === undefined);
    slots = computeSlots(engineCfg, { members: members.map((m) => m.uid), busy: plain, booked, seatsTaken, range: { from, to }, now }).filter((s) => {
      const st = new Date(s.start).getTime();
      const en = new Date(s.end).getTime();
      return s.members.some((uid) => !(busy[uid] || []).some((b) => b.sessionStart !== undefined && b.sessionStart !== st && b.start < en + cfg.buffer_after * 60000 && st - cfg.buffer_before * 60000 < b.end));
    });
  }
  return { slots, recent: recent || {} };
}

export function validRange(data) {
  const from = dateStr(data?.from);
  const to = dateStr(data?.to);
  if (!from || !to || to < from) throw new InputError("from / to must be YYYY-MM-DD dates (to >= from).");
  if (new Date(to) - new Date(from) > 62 * DAY) throw new InputError("Range is limited to 62 days.");
  return { from, to };
}

/**
 * Transaction-scoped locks for the hosts of `uids` (and the calendar when it is seated), always in the same order.
 * Exported for the staff appointment writes, which lock their owner the same way.
 */
export async function lockHosts(tx, accountId, uids, seatedCalendarId = null) {
  const keys = [...new Set(uids.filter(Boolean).map((u) => `cal_host:${accountId}:${u}`))];
  if (seatedCalendarId) keys.push(`cal_seat:${accountId}:${seatedCalendarId}`);
  keys.sort();
  for (const k of keys) await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [k]);
}

/** Busy time straight from the members' connected calendars (only with calendar sync on). */
async function liveBusyFor(cc, accountId, members, from, to, excludeId) {
  if (!cc.live) return null;
  const { fromMs, toMs } = windowMs(from, to);
  try {
    return await cc.live(accountId, members, fromMs - DAY, toMs + DAY, { excludeId });
  } catch (err) {
    cc.log(`[calendars] live busy check failed: ${err.message}`);
    return null;
  }
}

/* ---- booking ---------------------------------------------------------------------------------------------------- */

export function bookingInput(data) {
  const c = data?.contact || {};
  const name = String(c.name || "").trim().slice(0, 120);
  const email = String(c.email || "").trim().toLowerCase().slice(0, 200);
  const phone = String(c.phone || "").trim().slice(0, 40);
  if (!name) throw new InputError("Your name is required.");
  if (!core.EMAIL_RE.test(email)) throw new InputError("A valid email is required.");
  if (phone && !/^[+()\d\s.-]{5,40}$/.test(phone)) throw new InputError("Enter a valid phone number.");
  const guests = (Array.isArray(c.guests) ? c.guests : []).map((g) => String(g).trim().toLowerCase()).filter((g) => core.EMAIL_RE.test(g)).slice(0, 10);
  return {
    start: data?.start, name, email, phone,
    notes: String(data?.notes || c.notes || "").trim(),
    guests,
    answers: c.answers && typeof c.answers === "object" ? c.answers : data?.answers,
    consent: data?.consent === true || c.consent === true,
    timezone: String(data?.timezone || "").slice(0, 60),
  };
}

/**
 * Shared booking path for public and in-app bookings (calendarBooking.performBooking).
 * input: { start, name, email, phone, notes, guests, answers, consent, timezone, source, baseUrl, createdBy }
 */
export async function performBooking(cc, { cfg, members, subAccount, resolvedAccountId }, input, { actor = { type: "system" }, now = Date.now() } = {}) {
  const accountId = resolvedAccountId;
  const start = new Date(input.start);
  if (Number.isNaN(start.getTime())) throw new InputError("start must be an ISO date-time.");
  const { answers, errors } = core.validateAnswers(cfg.form_fields, input.answers, {
    consentRequired: cfg.consent.enabled && cfg.consent.required && input.source === "public_booking",
    consentGiven: input.consent === true,
  });
  if (errors.length) throw new InputError(errors[0]);
  const day = dayKeyIn(start.getTime(), cfg.timezone);
  const [liveBusy, key] = await Promise.all([liveBusyFor(cc, accountId, members, day, day, null), signingKey(cc)]);
  const fieldPatch = core.contactFieldPatch(cfg.form_fields, answers);
  const nonce = randomBytes(16).toString("hex");
  const apptId = newId();
  const token = core.signManageToken(key, apptId, nonce);
  const nowIso = new Date(now).toISOString();

  const { appt, owner, contactRow } = await withTx(cc.pool, actor, async (tx) => {
    await lockHosts(tx, accountId, members.map((m) => m.uid), cfg.seats_per_slot > 1 ? cfg.id : null);
    const { slots, recent } = await slotsFor(tx, cfg, members, day, day, { liveBusy, now });
    const slot = slots.find((s) => new Date(s.start).getTime() === start.getTime());
    if (!slot) throw precondition("That time is no longer available. Please pick another time.");
    const priorities = Object.fromEntries(members.map((m) => [m.uid, m.priority]));
    const ownerUid = cfg.mode === "collective" ? members[0].uid : pickMember(slot.members, recent, { strategy: cfg.round_robin_strategy, priorities });
    const host = members.find((m) => m.uid === ownerUid) || members[0];

    // Contact: match by email, else create (only once the time is known to be free).
    let contact = await repo.findContactByEmail(tx, accountId, input.email);
    if (!contact) {
      const [first, ...rest] = input.name.split(/\s+/).filter(Boolean);
      const custom = {};
      for (const [k, v] of Object.entries(fieldPatch)) custom[k.replace(/^custom_fields\./, "")] = v;
      contact = await insertContact(tx, {
        accountId, agencyId: subAccount?.agency_id || null, actorUid: input.createdBy || null, source: input.source === "public_booking" ? "booking_page" : "booking",
        input: parseContactInput({
          first_name: first || input.email.split("@")[0], last_name: rest.join(" "), email: input.email, phone: input.phone.slice(0, 40) || null,
          status: "lead", source: input.source === "public_booking" ? "Booking page" : "Booking calendar", ...(Object.keys(custom).length ? { custom_fields: custom } : {}),
        }),
      });
    } else {
      const patch = { ...fieldPatch };
      if (input.phone && !contact.phone) patch.phone = input.phone.slice(0, 40);
      if (Object.keys(patch).length) {
        contact = (await updateContact(tx, { accountId, id: contact.id, actorUid: input.createdBy || null, source: "booking", input: parseContactInput(patch) })) || contact;
      }
    }

    const contactName = input.name || `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || input.email;
    const columns = {
      title: `${cfg.name || "Appointment"} with ${contactName}`,
      description: input.notes.slice(0, 2000),
      location: cfg.location || "",
      start_time: slot.start,
      end_time: slot.end,
      type: cfg.appointment_type === "phone" ? "call" : cfg.appointment_type === "in_person" ? "in_person" : "meeting",
      status: "scheduled",
      contact_id: contact.id,
      contact_name: contactName,
      contact_email: input.email,
      contact_phone: input.phone,
      assigned_to: host.email || "",
      owner_uid: host.uid,
      member_uids: cfg.mode === "collective" ? members.map((m) => m.uid) : [host.uid],
      source: input.source,
      booking_calendar_id: cfg.id,
      timezone: isValidTimeZone(input.timezone) ? input.timezone : cfg.timezone,
      busy: true,
      manage_nonce: nonce,
      manage_token_hash: core.hashToken(token),
      manage_base_url: input.baseUrl || "",
      reminders_sent: {},
    };
    const extra = {
      duration_minutes: cfg.duration_minutes,
      calendar_title: cfg.name || "",
      calendar_slug: cfg.slug || "",
      conference_provider: cfg.conference_provider,
      guests: input.guests,
      answers,
      consent: cfg.consent.enabled ? { given: input.consent === true, text: cfg.consent.text, at: nowIso } : null,
      sms_consent: cfg.consent.enabled ? input.consent === true : null,
      // With calendar sync on, pushNow creates the provider event once (with the Meet / Teams link) and turns sync on.
      sync_to_google: !cc.pushNow,
    };
    const row = await repo.insertAppointment(tx, { accountId, agencyId: subAccount?.agency_id || null, uid: input.createdBy || null, columns, extra, id: apptId });
    await repo.addActivity(tx, accountId, contact.id, {
      type: "meeting", title: `Booked: ${cfg.name || "Appointment"}`,
      description: `${core.formatWhen(slot.start, cfg.timezone)} with ${host.name || host.email || "the team"}${input.source === "public_booking" ? " (booking page)" : ""}.`,
      appointment_id: apptId, status: "scheduled", contact_name: contactName,
    }, { uid: input.createdBy || null });
    return { appt: appointmentDoc(row), owner: host, contactRow: contact };
  });

  // A Meet / Teams link is made with the provider event (calendar sync); the confirmation then carries it.
  const synced = cc.pushNow ? await cc.pushNow(appt).catch(() => appt) : appt;
  const manageUrl = manageUrlFor(input.baseUrl, token);
  const guests = !input.guests.length || input.source !== "public_booking"
    || (await repo.hitWindow(cc.pool, "pub_guest_mail", accountId, GUEST_BOOKINGS_PER_DAY, DAY)).ok;
  const sent = await notifyAppointment(cc, "confirmation", { appt: synced, cfg, owner, members, subAccount, contact: contactRow, manageUrl, guests });
  return {
    success: true,
    appointment_id: appt.id,
    confirmation_email_sent: Boolean(sent?.email),
    title: appt.title,
    calendar_name: cfg.name,
    start: appt.start_time,
    end: appt.end_time,
    duration_minutes: cfg.duration_minutes,
    location: synced.meeting_url ? "" : appt.location,
    meeting_url: synced.meeting_url || "",
    host_name: publicName(owner.name),
    manage_token: token,
    contact: { name: appt.contact_name, email: input.email, phone: input.phone },
  };
}

/* ---- public calendar view --------------------------------------------------------------------------------------- */

const CONFERENCE_CONNECTION = { google_meet: "google", teams: "outlook" };
const BROKEN_CONNECTION = new Set(["needs_reauth", "error", "disconnected"]);

/** The video provider the booking page may promise: only with a working connection of a member (no empty promises). */
export async function promisedConferenceProvider(db, cfg, members) {
  const provider = CONFERENCE_CONNECTION[cfg?.conference_provider];
  if (!provider) return cfg?.conference_provider || "none";
  const uids = [...new Set((members || []).map((m) => m?.uid).filter(Boolean))].slice(0, 20);
  const { rows } = await db.query("SELECT status FROM calendar_connections WHERE sub_account_id = $1 AND provider = $2 AND uid = ANY($3::text[])", [cfg.sub_account_id, provider, uids]);
  return rows.some((r) => !BROKEN_CONNECTION.has(r.status)) ? cfg.conference_provider : "none";
}

export function publicCalendarView(cfg, members, subAccount) {
  const host = members[0] || {};
  return {
    id: cfg.id,
    name: cfg.name || cfg.title || "Appointment",
    slug: cfg.slug || cfg.id,
    description: cfg.description || "",
    calendar_type: cfg.calendar_type,
    duration_minutes: cfg.duration_minutes,
    slot_interval_minutes: cfg.slot_interval_minutes,
    location: cfg.location || "",
    appointment_type: cfg.appointment_type || "meeting",
    conference_provider: cfg.conference_provider,
    timezone: cfg.timezone,
    min_notice_minutes: cfg.min_notice_minutes,
    max_days_ahead: cfg.max_days_ahead,
    seats_per_slot: cfg.seats_per_slot,
    form_fields: core.publicFormFields(cfg),
    consent: cfg.consent.enabled ? { text: cfg.consent.text, required: cfg.consent.required } : null,
    sub_account_id: cfg.sub_account_id,
    business: { id: cfg.sub_account_id, name: subAccount?.name || subAccount?.business_name || "", logo_url: subAccount?.logo_url || subAccount?.logo || null, website: subAccount?.website || "" },
    host: {
      name: cfg.calendar_type === "personal" || cfg.calendar_type === "collective" ? publicName(host.name) : subAccount?.name || subAccount?.business_name || "Our team",
      team: cfg.calendar_type === "collective" ? members.map((m) => publicName(m.name)).filter(Boolean) : undefined,
      avatar_url: cfg.calendar_type === "personal" ? host.avatar_url || null : null,
    },
  };
}

/** Calendar group booking page: the group's active calendars (a calendar slug always wins over a group slug). */
export async function loadPublicGroup(db, accountId, idOrSlug) {
  const acc = String(accountId || "").trim();
  const target = String(idOrSlug || "").trim();
  if (!acc || !target || acc.length > 200 || target.length > 200 || /[/\s]/.test(acc + target)) return null;
  const group = await repo.findGroup(db, acc, target);
  if (!group || group.active === false) return null;
  const subAccount = await getSubAccountDoc(db, acc);
  if (!subAccount || subAccount.status === "deleted" || subAccount.deleted === true) return null;
  const calendars = (await repo.listCalendars(db, acc, { groupId: group.id }))
    .map(calendarDoc)
    .filter((c) => c.active !== false)
    .map((c) => ({ id: c.id, slug: c.slug || c.id, name: c.name || c.title || "Appointment", description: c.description || "", duration_minutes: Number(c.duration_minutes) || 30 }))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (!calendars.length) return null;
  return {
    kind: "group", id: group.id, name: group.name || "Book a time", slug: group.slug || group.id, description: group.doc?.description || "", sub_account_id: acc,
    business: { id: acc, name: subAccount.name || subAccount.business_name || "", logo_url: subAccount.logo_url || subAccount.logo || null, website: subAccount.website || "" },
    calendars,
  };
}

async function widgetPrefs(db, accountId) {
  const row = accountId ? await repo.getPreferences(db, accountId) : null;
  const widget = row?.doc?.widget || {};
  return { time_format: widget.time_format || "1:30 PM", week_starts_on: widget.week_starts_on || "Sunday" };
}

/* ---- the public endpoints (each one a Firebase callable) -------------------------------------------------------- */

/** getPublicBookingCalendar */
export async function publicCalendar(cc, { accountId, slug, ip }) {
  await hitLimit(cc.pool, "pub_cal_meta", ip, 120, 10 * 60000);
  let loaded;
  try {
    loaded = await loadBookingCalendar(cc, cc.pool, accountId, slug);
  } catch (err) {
    if (err?.code !== "not-found") throw err;
    const group = await loadPublicGroup(cc.pool, accountId, slug);
    if (group) return group;
    throw err;
  }
  const { cfg, members, subAccount } = loaded;
  const [widget, conferenceProvider] = await Promise.all([widgetPrefs(cc.pool, cfg.sub_account_id), promisedConferenceProvider(cc.pool, cfg, members)]);
  return { ...publicCalendarView(cfg, members, subAccount), conference_provider: conferenceProvider, widget };
}

/** getPublicBookingAvailability */
export async function publicSlots(cc, { accountId, slug, from, to, ip }) {
  await hitLimit(cc.pool, "pub_cal_avail", ip, 120, 10 * 60000);
  const range = validRange({ from, to });
  const { cfg, members } = await loadBookingCalendar(cc, cc.pool, accountId, slug);
  const { slots } = await slotsFor(cc.pool, cfg, members, range.from, range.to);
  return { timezone: cfg.timezone, duration_minutes: cfg.duration_minutes, slots: slots.map((s) => ({ start: s.start, end: s.end, ...(s.seats_left ? { seats_left: s.seats_left } : {}) })) };
}

/** createPublicBooking */
export async function publicBook(cc, { accountId, slug, data, ip, origin }) {
  if (data?.warmup === true) return { ok: true };
  const tooMany = "Too many booking attempts from this connection. Please wait a few minutes and try again.";
  const input = bookingInput(data);
  await hitLimit(cc.pool, "pub_book_ip10m", ip, 5, 10 * 60000, tooMany);
  await hitLimit(cc.pool, "pub_book_ipday", ip, 20, DAY, tooMany);
  const loaded = await loadBookingCalendar(cc, cc.pool, accountId, slug);
  const acc = loaded.resolvedAccountId;
  await hitLimit(cc.pool, "pub_book_acct", acc, 300, DAY, "This calendar is receiving too many bookings right now. Please try again later.");
  if ((await repo.openBookingsOf(cc.pool, acc, loaded.cfg.id, input.email)) >= 3) {
    throw precondition("You already have upcoming bookings on this calendar. Use the link in your confirmation email to reschedule or cancel one.");
  }
  return performBooking(cc, loaded, { ...input, source: "public_booking", baseUrl: appBaseUrl(cc, origin) }, { actor: { type: "public_booking", id: loaded.cfg.id, source: "booking_page" } });
}

/** Token -> appointment row. Every failure is the same not-found (no oracle). */
async function loadByToken(db, token) {
  const parsed = core.parseManageToken(token);
  const gone = new CalendarError(404, "not-found", "This appointment link is invalid or has expired.");
  if (!parsed) throw gone;
  const row = await repo.getAppointment(db, null, parsed.appointmentId);
  if (!row || !core.tokenMatches(token, row.manage_token_hash)) throw gone;
  return appointmentDoc(row);
}

async function calendarForAppointment(cc, appt) {
  try {
    return await loadBookingCalendar(cc, cc.pool, appt.sub_account_id, appt.booking_calendar_id, { allowInactive: true });
  } catch {
    return null;
  }
}

export function publicAppointmentView(appt, loaded, now = Date.now()) {
  const cfg = loaded?.cfg;
  const start = new Date(appt.start_time).getTime();
  const upcoming = ACTIVE_STATUSES.has(appt.status || "scheduled") && start > now;
  const noticeOk = !cfg || start - now >= cfg.min_notice_minutes * 60000;
  return {
    id: appt.id,
    title: appt.title,
    calendar_name: cfg?.name || appt.calendar_title || "Appointment",
    calendar_id: appt.booking_calendar_id || null,
    status: appt.status || "scheduled",
    start: appt.start_time,
    end: appt.end_time,
    timezone: appt.timezone || cfg?.timezone || "UTC",
    calendar_timezone: cfg?.timezone || "UTC",
    duration_minutes: appt.duration_minutes || cfg?.duration_minutes || 30,
    location: appt.meeting_url ? "" : appt.location || "",
    meeting_url: appt.meeting_url || "",
    contact_name: appt.contact_name || "",
    host_name: publicName(loaded?.members?.find((m) => m.uid === appt.owner_uid)?.name),
    business: { name: loaded?.subAccount?.name || loaded?.subAccount?.business_name || "", logo_url: loaded?.subAccount?.logo_url || null },
    cancel_reason: appt.cancel_reason || "",
    can_reschedule: Boolean(loaded && upcoming && noticeOk && cfg.allow_reschedule && loaded.cfg.active !== false),
    can_cancel: Boolean(upcoming && (!cfg || cfg.allow_cancel)),
    max_days_ahead: cfg?.max_days_ahead || 60,
  };
}

/** getAppointmentByToken */
export async function byToken(cc, { token, ip }) {
  await hitLimit(cc.pool, "pub_appt_get", ip, 60, 10 * 60000);
  const appt = await loadByToken(cc.pool, token);
  const [loaded, widget] = await Promise.all([calendarForAppointment(cc, appt), widgetPrefs(cc.pool, appt.sub_account_id)]);
  return { ...publicAppointmentView(appt, loaded), widget };
}

/** getRescheduleAvailability */
export async function rescheduleSlots(cc, { token, from, to, ip }) {
  await hitLimit(cc.pool, "pub_appt_avail", ip, 120, 10 * 60000);
  const range = validRange({ from, to });
  const appt = await loadByToken(cc.pool, token);
  const loaded = await calendarForAppointment(cc, appt);
  if (!loaded) throw precondition("This appointment can no longer be rescheduled online. Please contact us.");
  const { slots } = await slotsFor(cc.pool, loaded.cfg, loaded.members, range.from, range.to, { excludeId: appt.id });
  return { timezone: loaded.cfg.timezone, duration_minutes: loaded.cfg.duration_minutes, slots: slots.map((s) => ({ start: s.start, end: s.end })) };
}

/** rescheduleAppointment (by the contact) */
export async function reschedule(cc, { token, start: startRaw, ip, origin }, { now = Date.now() } = {}) {
  await hitLimit(cc.pool, "pub_appt_change", ip, 10, 10 * 60000);
  const appt = await loadByToken(cc.pool, token);
  const loaded = await calendarForAppointment(cc, appt);
  const view = publicAppointmentView(appt, loaded, now);
  if (!view.can_reschedule) throw precondition("This appointment can't be rescheduled online anymore. Please contact us.");
  if ((appt.reschedule_count || 0) >= 10) throw precondition("This appointment has been rescheduled too many times. Please contact us.");
  const { cfg, members, subAccount, resolvedAccountId } = loaded;
  const start = new Date(startRaw);
  if (Number.isNaN(start.getTime())) throw new InputError("start must be an ISO date-time.");
  const day = dayKeyIn(start.getTime(), cfg.timezone);
  const liveBusy = await liveBusyFor(cc, resolvedAccountId, members, day, day, appt.id);
  const nowIso = new Date(now).toISOString();

  const { updated, owner } = await withTx(cc.pool, { type: "contact", id: appt.contact_id || null, source: "appointment_link" }, async (tx) => {
    await lockHosts(tx, resolvedAccountId, members.map((m) => m.uid), cfg.seats_per_slot > 1 ? cfg.id : null);
    const cur = await repo.getAppointment(tx, resolvedAccountId, appt.id, { forUpdate: true });
    if (!cur || cur.manage_token_hash !== appt.manage_token_hash) throw new CalendarError(404, "not-found", "This appointment link is invalid or has expired.");
    const { slots, recent } = await slotsFor(tx, cfg, members, day, day, { excludeId: appt.id, liveBusy, now });
    const slot = slots.find((s) => new Date(s.start).getTime() === start.getTime());
    if (!slot) throw precondition("That time is no longer available. Please pick another time.");
    const priorities = Object.fromEntries(members.map((m) => [m.uid, m.priority]));
    const ownerUid = cfg.mode === "collective" ? members[0].uid : slot.members.includes(appt.owner_uid) ? appt.owner_uid : pickMember(slot.members, recent, { strategy: cfg.round_robin_strategy, priorities });
    const host = members.find((m) => m.uid === ownerUid) || members[0];
    const columns = {
      start_time: slot.start, end_time: slot.end, status: "rescheduled", owner_uid: host.uid, assigned_to: host.email || "",
      member_uids: cfg.mode === "collective" ? members.map((m) => m.uid) : [host.uid], reschedule_count: (cur.reschedule_count || 0) + 1, reminders_sent: {},
    };
    const extra = { previous_start_time: appt.start_time, rescheduled_at: nowIso };
    // Host changed: the old provider event belonged to the old host's calendar; the sync makes a fresh one.
    if (host.uid !== appt.owner_uid) {
      Object.assign(columns, { external_id: null, external_connection_id: null, external_calendar_id: null, external_provider: null, sync_hash: null, meeting_url: null });
      if (appt.external_id) extra.removed_external = { provider: appt.external_provider, id: appt.external_id, connection_id: appt.external_connection_id, calendar_id: appt.external_calendar_id || null };
    }
    const row = await repo.updateAppointment(tx, resolvedAccountId, appt.id, { columns, extra });
    await repo.addActivity(tx, resolvedAccountId, appt.contact_id, {
      type: "meeting", title: `Rescheduled: ${cfg.name || "Appointment"}`,
      description: `Moved from ${core.formatWhen(appt.start_time, cfg.timezone)} to ${core.formatWhen(slot.start, cfg.timezone)} by the contact.`,
      appointment_id: appt.id, status: "rescheduled", contact_name: appt.contact_name || "",
    });
    return { updated: appointmentDoc(row), owner: host };
  });

  const contact = appt.contact_id ? (await cc.pool.query("SELECT * FROM contacts WHERE sub_account_id = $1 AND id = $2", [resolvedAccountId, appt.contact_id])).rows[0] : null;
  const manageUrl = manageUrlFor(appt.manage_base_url || appBaseUrl(cc, origin), token);
  const sent = await notifyAppointment(cc, "rescheduled", { appt: updated, cfg, owner, members, subAccount, contact, manageUrl });
  return { success: true, ...publicAppointmentView(updated, loaded, now), confirmation_email_sent: Boolean(sent?.email) };
}

/**
 * A move or a cancel made by the team (Calendars page drag, edit dialog, status menu): the contact, guests and hosts get
 * the same "rescheduled" / "cancelled" notices as when the contact uses the link (a fresh manage link included).
 * Only for appointments of a booking calendar; blocked time and plain calendar entries send nothing. -> sent | null
 */
export async function notifyStaffChange(cc, kind, appt, { origin = null, reason = "" } = {}) {
  if (!appt?.booking_calendar_id || appt.type === "blocked" || appt.status === "blocked") return null;
  const loaded = await calendarForAppointment(cc, appt);
  if (!loaded) return null;
  const contact = appt.contact_id ? (await cc.pool.query("SELECT * FROM contacts WHERE sub_account_id = $1 AND id = $2", [appt.sub_account_id, appt.contact_id])).rows[0] : null;
  const owner = loaded.members.find((m) => m.uid === appt.owner_uid) || loaded.members[0];
  let manageUrl = "";
  if (kind === "rescheduled" && appt.manage_nonce) {
    const token = await manageTokenFor(cc, appt.id, appt.manage_nonce).catch(() => null);
    manageUrl = manageUrlFor(appt.manage_base_url || appBaseUrl(cc, origin), token);
  }
  return notifyAppointment(cc, kind, { appt, cfg: loaded.cfg, owner, members: loaded.members, subAccount: loaded.subAccount, contact, manageUrl, reason });
}

/** cancelAppointment (by the contact) */
export async function cancel(cc, { token, reason: rawReason, ip }, { now = Date.now() } = {}) {
  await hitLimit(cc.pool, "pub_appt_change", ip, 10, 10 * 60000);
  const appt = await loadByToken(cc.pool, token);
  const loaded = await calendarForAppointment(cc, appt);
  const view = publicAppointmentView(appt, loaded, now);
  if (!view.can_cancel) throw precondition("This appointment can't be cancelled online. Please contact us.");
  const reason = String(rawReason || "").trim().slice(0, 1000);
  const nowIso = new Date(now).toISOString();
  const updated = await withTx(cc.pool, { type: "contact", id: appt.contact_id || null, source: "appointment_link" }, async (tx) => {
    const row = await repo.updateAppointment(tx, appt.sub_account_id, appt.id, { columns: { status: "cancelled" }, extra: { cancel_reason: reason, cancelled_at: nowIso, cancelled_by: "contact" } });
    await repo.addActivity(tx, appt.sub_account_id, appt.contact_id, {
      type: "meeting", title: `Cancelled: ${loaded?.cfg?.name || appt.calendar_title || "Appointment"}`,
      description: `Cancelled by the contact${reason ? `: ${reason}` : "."}`, appointment_id: appt.id, status: "cancelled", contact_name: appt.contact_name || "",
    });
    return appointmentDoc(row);
  });
  if (loaded) {
    const contact = appt.contact_id ? (await cc.pool.query("SELECT * FROM contacts WHERE sub_account_id = $1 AND id = $2", [appt.sub_account_id, appt.contact_id])).rows[0] : null;
    const owner = loaded.members.find((m) => m.uid === appt.owner_uid) || loaded.members[0];
    await notifyAppointment(cc, "cancelled", { appt: updated, cfg: loaded.cfg, owner, members: loaded.members, subAccount: loaded.subAccount, contact, reason });
  }
  return { success: true, ...publicAppointmentView(updated, loaded, now) };
}
