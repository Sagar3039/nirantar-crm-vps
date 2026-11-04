/**
 * Booking calendars: availability + booking on top of the synced calendars.
 *
 *  getBookingAvailability  open slots for a BookingCalendar (working hours minus busy time).
 *                          Busy time = every member appointment, including events synced from
 *                          Google / Outlook that are marked Busy (Free events never block).
 *  createBooking           books a slot: re-checks it against the connected calendars LIVE (not just the
 *                          15-minute-old import), picks a team member (round robin / collective), creates
 *                          or matches the contact and writes the Appointment, which the push trigger then
 *                          mirrors to the member's Google / Outlook calendar.
 */
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { db } = require("./lib/admin");
const { requirePermission } = require("./lib/guard");
const cal = require("./calendarSync");
const { PROVIDERS } = require("./calendar/providers");
const { computeSlots, pickMember, busyFromAppointments } = require("./calendar/availability");
const mailbox = require("./mailbox");

const DAY = 86400000;
const dateStr = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? String(v) : null);

async function loadBookingCalendar(accountId, id) {
  if (!id || typeof id !== "string") throw new HttpsError("invalid-argument", "calendarId is required.");
  const snap = await db.collection("BookingCalendar").doc(id).get();
  if (!snap.exists || snap.data().sub_account_id !== accountId) throw new HttpsError("not-found", "Booking calendar not found.");
  const c = { id: snap.id, ...snap.data() };
  if (c.active === false) throw new HttpsError("failed-precondition", "This calendar is not accepting bookings.");
  const members = (Array.isArray(c.members) ? c.members : []).filter((m) => m && m.uid);
  if (!members.length) throw new HttpsError("failed-precondition", "This calendar has no team members.");
  return { cfg: c, members };
}

/** Member appointments (CRM + synced) that could overlap [fromMs, toMs]. */
async function memberAppointments(accountId, member, fromMs, toMs) {
  const snap = await db.collection("Appointment").where("sub_account_id", "==", accountId).get();
  const a = [];
  for (const d of snap.docs) {
    const x = d.data();
    const mine = x.owner_uid === member.uid || (member.email && String(x.assigned_to || "").toLowerCase() === String(member.email).toLowerCase());
    if (!mine || !x.start_time) continue;
    const s = new Date(x.start_time).getTime();
    const e = new Date(x.end_time || x.start_time).getTime();
    if (e < fromMs || s > toMs) continue;
    a.push({ id: d.id, ...x });
  }
  return a;
}

/** Live check straight against the member's connected calendars (catches events newer than the last poll). */
async function liveBusy(accountId, member, fromMs, toMs) {
  const intervals = [];
  for (const provider of cal.OAUTH_PROVIDERS) {
    const conn = await cal.loadConnection(cal.connectionId(member.uid, accountId, provider));
    if (!conn || conn.status !== "connected") continue;
    try {
      const token = await cal.getAccessToken(conn);
      for (const calendarId of cal.readCalendarIds(conn)) {
        const { events } = await PROVIDERS[provider].pull({ token, calendarId, timeMin: new Date(fromMs).toISOString(), timeMax: new Date(toMs).toISOString() });
        for (const raw of events) {
          const m = PROVIDERS[provider].map(raw);
          if (!m || m.cancelled || m.fields.busy === false) continue;
          if (m.fields.all_day && conn.all_day_blocks === false) continue;
          intervals.push({ start: new Date(m.fields.start_time).getTime(), end: new Date(m.fields.end_time).getTime() });
        }
      }
    } catch (err) {
      console.warn(`[booking] live busy check failed for ${member.uid}/${provider}:`, err.message); // fall back to imported data
    }
  }
  return intervals;
}

async function gather(accountId, cfg, members, fromMs, toMs, { live = false } = {}) {
  const busy = {};
  const booked = {};
  for (const m of members) {
    const appts = await memberAppointments(accountId, m, fromMs - DAY, toMs + DAY);
    busy[m.uid] = busyFromAppointments(appts, { allDayBlocks: true });
    booked[m.uid] = {};
    for (const a of appts) {
      if (a.status === "cancelled" || a.booking_calendar_id !== cfg.id) continue;
      const key = new Date(a.start_time).toLocaleDateString("en-CA", { timeZone: cfg.timezone || "UTC" });
      booked[m.uid][key] = (booked[m.uid][key] || 0) + 1;
    }
    if (live) busy[m.uid].push(...(await liveBusy(accountId, m, fromMs - DAY, toMs + DAY)));
  }
  return { busy, booked };
}

const getBookingAvailability = onCall({ secrets: mailbox.MAILBOX_SECRETS, timeoutSeconds: 120 }, async (request) => {
  const caller = await requirePermission(request, request.data?.accountId, "calendars", "view");
  const from = dateStr(request.data?.from);
  const to = dateStr(request.data?.to);
  if (!from || !to || to < from) throw new HttpsError("invalid-argument", "from / to must be YYYY-MM-DD dates (to >= from).");
  if (new Date(to) - new Date(from) > 62 * DAY) throw new HttpsError("invalid-argument", "Range is limited to 62 days.");
  const { cfg, members } = await loadBookingCalendar(caller.accountId, request.data?.calendarId);
  const fromMs = new Date(`${from}T00:00:00Z`).getTime();
  const toMs = new Date(`${to}T23:59:59Z`).getTime();
  const { busy, booked } = await gather(caller.accountId, cfg, members, fromMs, toMs);
  const slots = computeSlots(cfg, { members: members.map((m) => m.uid), busy, booked, range: { from, to } });
  return { timezone: cfg.timezone || "UTC", duration_minutes: cfg.duration_minutes || 30, slots: slots.map((s) => ({ start: s.start, end: s.end })) };
});

const createBooking = onCall({ secrets: mailbox.MAILBOX_SECRETS, timeoutSeconds: 120 }, async (request) => {
  const caller = await requirePermission(request, request.data?.accountId, "calendars", "edit");
  const { cfg, members } = await loadBookingCalendar(caller.accountId, request.data?.calendarId);
  const start = new Date(request.data?.start);
  if (Number.isNaN(start.getTime())) throw new HttpsError("invalid-argument", "start must be an ISO date-time.");
  const c = request.data?.contact || {};
  const email = String(c.email || "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpsError("invalid-argument", "A valid contact email is required.");

  const day = start.toLocaleDateString("en-CA", { timeZone: cfg.timezone || "UTC" });
  const fromMs = start.getTime() - DAY, toMs = start.getTime() + DAY;
  const { busy, booked } = await gather(caller.accountId, cfg, members, fromMs, toMs, { live: true });
  const slots = computeSlots(cfg, { members: members.map((m) => m.uid), busy, booked, range: { from: day, to: day } });
  const slot = slots.find((s) => new Date(s.start).getTime() === start.getTime());
  if (!slot) throw new HttpsError("failed-precondition", "That time is no longer available. Please pick another slot.");

  // Round robin: fewest bookings in the last 30 days among members who are free.
  const recent = {};
  const since = Date.now() - 30 * DAY;
  const past = await db.collection("Appointment").where("sub_account_id", "==", caller.accountId).where("booking_calendar_id", "==", cfg.id).get();
  past.forEach((d) => {
    const a = d.data();
    if (a.status !== "cancelled" && new Date(a.created_at || 0).getTime() >= since) recent[a.owner_uid] = (recent[a.owner_uid] || 0) + 1;
  });
  const ownerUid = cfg.mode === "collective" ? members[0].uid : pickMember(slot.members, recent);
  const owner = members.find((m) => m.uid === ownerUid);

  let contact = await cal.findContactByEmail(caller.accountId, email);
  if (!contact) {
    const [first, ...rest] = String(c.name || "").trim().split(/\s+/).filter(Boolean);
    const ref = await db.collection("Contact").add({
      first_name: first || email.split("@")[0],
      last_name: rest.join(" "),
      email,
      phone: String(c.phone || "").slice(0, 40),
      status: "lead",
      source: "Booking calendar",
      sub_account_id: caller.accountId,
      created_date: new Date().toISOString(),
    });
    contact = { id: ref.id, first_name: first || email.split("@")[0], last_name: rest.join(" "), email };
  }

  const now = new Date().toISOString();
  const ref = await db.collection("Appointment").add({
    title: `${cfg.name || "Booking"} - ${`${contact.first_name || ""} ${contact.last_name || ""}`.trim() || email}`,
    description: String(request.data?.notes || "").slice(0, 2000),
    location: cfg.location || "",
    start_time: slot.start,
    end_time: slot.end,
    type: cfg.appointment_type || "meeting",
    status: "scheduled",
    contact_id: contact.id,
    contact_name: `${contact.first_name || ""} ${contact.last_name || ""}`.trim(),
    contact_email: email,
    assigned_to: owner.email || "",
    owner_uid: owner.uid,
    source: "booking",
    booking_calendar_id: cfg.id,
    sub_account_id: caller.accountId,
    busy: true,
    created_at: now,
    updated_at: now,
  });
  return { success: true, appointment_id: ref.id, start: slot.start, end: slot.end, assigned_to: owner.email || owner.uid };
});

module.exports = { getBookingAvailability, createBooking };
