/**
 * Booking calendars: availability + booking on top of the synced calendars.
 *
 *  getPublicBookingCalendar     Public calendar metadata, branding, intake questions
 *  getPublicBookingAvailability Public open slots for a BookingCalendar
 *  createPublicBooking          Public booking (rate limited): live conflict check, contact match/create,
 *                               appointment + manage token, activity, mapped custom fields,
 *                               confirmation to the contact and notification to the assigned user
 *  getBookingAvailability       Authenticated availability check for CRM users
 *  createBooking                Authenticated booking creation for CRM users
 *
 *  Appointment self-service (public, token based; exported through functions/src/wave/calendars.js):
 *  getAppointmentByToken        Booking details for /appointment/:token
 *  getRescheduleAvailability    Open slots for moving that booking (ignores the booking itself)
 *  rescheduleAppointment        Moves the booking (same availability engine)
 *  cancelAppointment            Cancels the booking with a reason
 *
 * Availability = for every member: their schedule (CalendarSchedule weekly hours + date overrides + time zone,
 * or the calendar's own custom hours) minus their appointments (CRM + Google/Outlook synced, busy only),
 * with buffers, minimum notice, booking window, slot interval, daily limits and seats applied.
 * Unknown slugs and inactive calendars are "not found": nothing is invented for them.
 */
const crypto = require("crypto");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { db } = require("./lib/admin");
const { requirePermission } = require("./lib/guard");
const appUrls = require("./lib/appUrls");
// calendarSync (Google / Outlook sync) is loaded when a booking needs it: it brings the Firestore-trigger SDK, which the
// public calendar page never uses (cold starts).
let calendarSync = null;
const cal = () => (calendarSync ||= require("./calendarSync"));
const { PROVIDERS } = require("./calendar/providers");
const { computeSlots, pickMember, busyFromAppointments, dayKeyIn, isValidTimeZone } = require("./calendar/availability");
const core = require("./calendar/bookingCore");
const mailbox = require("./mailbox");
const { brandOf } = require("./lib/emailLayout");
const { wantsEmail, canSeeWorkspace } = require("./lib/notifyEmail");
const { contactRefuses, logNotSent } = require("./lib/transactionalEmail");

const DAY = 86400000;
const GUEST_BOOKINGS_PER_DAY = 100;
const dateStr = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? String(v) : null);
const NOT_FOUND_MSG = "This booking calendar doesn't exist or is no longer taking bookings.";

/**
 * Templates the settings UI offers when creating a calendar. They are NEVER served as a calendar on their own:
 * a booking page only exists for a real BookingCalendar document.
 */
const PRESET_CALENDARS = {
  "15-min-discovery": {
    name: "15-Minute Intro Discovery", slug: "15-min-discovery",
    description: "Quick introduction call to qualify new leads and understand pain points.",
    duration_minutes: 15, slot_interval_minutes: 15, appointment_type: "phone", location: "Phone Call",
    buffer_before: 0, buffer_after: 5, min_notice_minutes: 60, max_days_ahead: 30, mode: "round_robin",
  },
  "30-min-demo": {
    name: "30-Minute Product Demo", slug: "30-min-demo",
    description: "Product demonstration and Q&A.",
    duration_minutes: 30, slot_interval_minutes: 30, appointment_type: "video", location: "Google Meet / Video Call",
    buffer_before: 5, buffer_after: 10, min_notice_minutes: 120, max_days_ahead: 30, mode: "round_robin",
  },
  "45-min-strategy": {
    name: "45-Minute Strategy Consulting", slug: "45-min-strategy",
    description: "In-depth consultation for onboarding, custom automations, and pipelines.",
    duration_minutes: 45, slot_interval_minutes: 45, appointment_type: "video", location: "Google Meet / Video Call",
    buffer_before: 5, buffer_after: 15, min_notice_minutes: 180, max_days_ahead: 45, mode: "round_robin",
  },
  "vip-consultation": {
    name: "VIP Executive Consultation", slug: "vip-consultation",
    description: "Dedicated 1-on-1 strategy meeting.",
    duration_minutes: 60, slot_interval_minutes: 60, appointment_type: "in_person", location: "Office",
    buffer_before: 15, buffer_after: 15, min_notice_minutes: 240, max_days_ahead: 60, mode: "round_robin",
  },
};

/**
 * Same default the Availability tab shows before a member saves a schedule (Mon–Fri 8:00 AM–5:00 PM). Its zone is
 * the sub-account's own (loadMemberSchedules), and IST only when the sub-account has none: India first, the product
 * targets Indian agencies. A member who saves a schedule overrides all of it.
 */
const UI_DEFAULT_SCHEDULE = {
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

// ------------------------------------------------------------ helpers ----

/** Fixed-window counter in RateLimits; throws resource-exhausted past `limit` hits per window. */
async function hitLimit(bucket, key, limit, windowMs, message) {
  const win = Math.floor(Date.now() / windowMs);
  const ref = db.collection("RateLimits").doc(`${bucket}_${key}_${win}`.slice(0, 1400));
  const count = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const next = (snap.exists ? snap.data().count || 0 : 0) + 1;
    tx.set(ref, { count: next, bucket, updated_at: new Date().toISOString(), expires_at: new Date((win + 1) * windowMs + DAY).toISOString() }, { merge: true });
    return next;
  });
  if (count > limit) throw new HttpsError("resource-exhausted", message || "Too many requests. Please wait a few minutes and try again.");
}

/** HMAC key for manage links: env APPOINTMENT_LINK_SECRET, else a random key generated once and kept server-side. */
let signingKeyCache = null;
async function signingKey() {
  if (signingKeyCache) return signingKeyCache;
  const env = String(process.env.APPOINTMENT_LINK_SECRET || "").trim();
  if (env.length >= 16) return (signingKeyCache = env);
  const ref = db.collection("CalendarSecrets").doc("manage_links");
  signingKeyCache = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists && snap.data().key) return snap.data().key;
    const key = crypto.randomBytes(32).toString("hex");
    tx.set(ref, { key, created_at: new Date().toISOString() });
    return key;
  });
  return signingKeyCache;
}

/** Public base URL for links in messages: the caller's own origin when it is ours, else the app's origin (lib/appUrls.js). */
function appBaseUrl(request) {
  const fallback = appUrls.appOrigin();
  const origin = String(request?.rawRequest?.headers?.origin || "").replace(/\/$/, "");
  if (!origin) return fallback;
  const allowed = appUrls.ownWebOrigins().includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  return allowed ? origin : fallback;
}

async function loadSubAccountDoc(accountId) {
  if (!accountId) return null;
  const snap = await db.collection("SubAccount").doc(accountId).get();
  return snap.exists ? { id: snap.id, ...snap.data() } : null;
}

/** Fills member email/name from Users when a calendar stored only uids. */
async function hydrateMembers(members) {
  return Promise.all(
    members.map(async (m) => {
      if (m.email && m.name) return m;
      try {
        const u = await db.collection("Users").doc(m.uid).get();
        if (!u.exists) return m;
        const d = u.data();
        return {
          ...m,
          email: m.email || String(d.email || "").toLowerCase(),
          name: m.name || d.display_name || d.full_name || d.name || `${d.first_name || ""} ${d.last_name || ""}`.trim() || d.email || "Host",
          avatar_url: d.photo_url || d.avatar_url || null,
        };
      } catch {
        return m;
      }
    })
  );
}

/**
 * Loads a real BookingCalendar by doc id or slug. Unknown / other-account / inactive calendars -> not-found.
 * Returns { cfg (normalised), members, subAccount, resolvedAccountId }.
 */
async function loadBookingCalendar(accountId, idOrSlug, { allowInactive = false } = {}) {
  const target = String(idOrSlug || "").trim();
  if (!target || target.length > 200 || /[/\s]/.test(target)) throw new HttpsError("invalid-argument", "calendarId or slug is required.");
  const acc = String(accountId || "").trim();
  if (acc.length > 200 || acc.includes("/")) throw new HttpsError("not-found", NOT_FOUND_MSG);

  let raw = null;
  // With the account known (booking links carry it), the id lookup, the slug lookup and the sub-account are read
  // together: the visitor waits for these on every page load.
  const [byId, bySlug, subPrefetch] = await Promise.all([
    db.collection("BookingCalendar").doc(target).get(),
    acc ? db.collection("BookingCalendar").where("sub_account_id", "==", acc).where("slug", "==", target).limit(1).get() : null,
    acc ? loadSubAccountDoc(acc).catch(() => null) : null,
  ]);
  if (byId.exists && (!acc || byId.data().sub_account_id === acc)) raw = { id: byId.id, ...byId.data() };
  if (!raw && bySlug && !bySlug.empty) raw = { id: bySlug.docs[0].id, ...bySlug.docs[0].data() };
  if (!raw && !acc) {
    const s = await db.collection("BookingCalendar").where("slug", "==", target).limit(2).get();
    if (s.size === 1) raw = { id: s.docs[0].id, ...s.docs[0].data() }; // ambiguous global slugs are not resolved
  }
  if (!raw || !raw.sub_account_id) throw new HttpsError("not-found", NOT_FOUND_MSG);
  if (raw.active === false && !allowInactive) throw new HttpsError("not-found", NOT_FOUND_MSG);

  const resolvedAccountId = raw.sub_account_id;
  const subAccount = subPrefetch && resolvedAccountId === acc ? subPrefetch : await loadSubAccountDoc(resolvedAccountId);
  if (!subAccount || subAccount.status === "deleted" || subAccount.deleted === true) throw new HttpsError("not-found", NOT_FOUND_MSG);

  const cfg = core.normalizeCalendar(raw, { accountTimezone: subAccount.timezone });
  // Legacy calendars saved before availability_source existed: if they carry their own hours, those are the hours.
  if (!raw.availability_source && Object.values(cfg.hours).some((w) => w.length)) cfg.availability_source = "custom";

  let members = cfg.members;
  if (!members.length) {
    const fallbackUid = raw.owner_uid || raw.created_by || subAccount.owner_uid;
    if (fallbackUid) members = [{ uid: fallbackUid, email: "", name: "", priority: 5 }];
  }
  if (cfg.calendar_type === "personal") members = members.slice(0, 1);
  if (!members.length) throw new HttpsError("failed-precondition", "This calendar has no team member assigned yet, so it can't take bookings.");
  members = await hydrateMembers(members);
  return { cfg, members, subAccount, resolvedAccountId };
}

/** Per-member engine schedules (unless the calendar uses its own custom hours). */
async function loadMemberSchedules(accountId, cfg, members) {
  if (cfg.availability_source === "custom") return null;
  const refs = [...members.map((m) => db.collection("CalendarSchedule").doc(`${accountId}_${m.uid}`)), db.collection("CalendarSchedule").doc(`${accountId}_default`)];
  const snaps = await db.getAll(...refs);
  // Nobody saved hours for this member (nor an account default): Mon-Fri 8-5 in the sub-account's zone. It was IST
  // for everyone (and US Eastern before that), whatever zone the sub-account is in.
  const fallbackDoc = snaps[snaps.length - 1].exists
    ? snaps[snaps.length - 1].data()
    : { ...UI_DEFAULT_SCHEDULE, timezone: cfg.account_timezone || UI_DEFAULT_SCHEDULE.timezone };
  const out = {};
  members.forEach((m, i) => {
    const docData = snaps[i].exists ? snaps[i].data() : fallbackDoc;
    out[m.uid] = core.scheduleDocToEngine(docData, cfg.timezone);
  });
  return out;
}

/** Account appointments overlapping [fromMs, toMs] (range query when the index exists, else a filtered scan). */
async function accountAppointments(accountId, fromMs, toMs) {
  const fromIso = new Date(fromMs - DAY).toISOString();
  const toIso = new Date(toMs).toISOString();
  let docs;
  try {
    const snap = await db.collection("Appointment").where("sub_account_id", "==", accountId).where("start_time", ">=", fromIso).where("start_time", "<=", toIso).get();
    docs = snap.docs;
  } catch (err) {
    console.warn("[booking] range query unavailable (missing index?), scanning:", err.message);
    docs = (await db.collection("Appointment").where("sub_account_id", "==", accountId).get()).docs;
  }
  const out = [];
  for (const d of docs) {
    const x = d.data();
    if (!x.start_time) continue;
    const s = new Date(x.start_time).getTime();
    const e = new Date(x.end_time || x.start_time).getTime();
    if (!Number.isFinite(s) || e < fromMs || s > toMs) continue;
    out.push({ id: d.id, ...x });
  }
  return out;
}

const belongsTo = (appt, member) =>
  appt.owner_uid === member.uid ||
  (Array.isArray(appt.member_uids) && appt.member_uids.includes(member.uid)) ||
  (member.email && String(appt.assigned_to || "").toLowerCase() === member.email);

/** Live check straight against the member's connected calendars (catches events newer than the last poll). */
async function liveBusy(accountId, member, fromMs, toMs, ownExternalIds = new Set()) {
  // Every connected provider and calendar is asked at once (the visitor's booking waits for the slowest, not the sum).
  const perProvider = await Promise.all([...cal().OAUTH_PROVIDERS].map(async (provider) => {
    const conn = await cal().loadConnection(cal().connectionId(member.uid, accountId, provider));
    if (!conn || conn.status !== "connected") return [];
    try {
      const token = await cal().getAccessToken(conn);
      const perCalendar = await Promise.all([...cal().readCalendarIds(conn)].map(async (calendarId) => {
        let events;
        let timeZone;
        try {
          ({ events, timeZone } = await PROVIDERS[provider].pull({ token, calendarId, timeMin: new Date(fromMs).toISOString(), timeMax: new Date(toMs).toISOString() }));
        } catch (err) {
          console.warn(`[booking] live busy check failed for ${member.uid}/${provider}/${calendarId}:`, err.message);
          return []; // the member's other calendars still count
        }
        const intervals = [];
        for (const raw of events) {
          const m = PROVIDERS[provider].map(raw, { timeZone }); // all-day events = that day in the calendar's zone
          if (!m || m.cancelled || m.fields.busy === false) continue;
          if (m.fields.all_day && conn.all_day_blocks === false) continue;
          // Our own pushed events are already counted as CRM appointments (or are the one being rescheduled).
          // Google carries our id in extendedProperties; Outlook events are matched by the stored external_id.
          if (raw?.extendedProperties?.private?.nirantar_appointment_id) continue;
          if (m.external_id && ownExternalIds.has(String(m.external_id))) continue;
          intervals.push({ start: new Date(m.fields.start_time).getTime(), end: new Date(m.fields.end_time).getTime() });
        }
        return intervals;
      }));
      return perCalendar.flat();
    } catch (err) {
      console.warn(`[booking] live busy check failed for ${member.uid}/${provider}:`, err.message);
      return [];
    }
  }));
  return perProvider.flat();
}

/** busy / booked-per-day / seats taken for the engine. `excludeId` = the appointment being rescheduled. */
async function gather(accountId, cfg, members, fromMs, toMs, { live = false, excludeId = null } = {}) {
  const all = await accountAppointments(accountId, fromMs - DAY, toMs + DAY);
  const ownExternalIds = new Set(all.filter((a) => a.external_id).map((a) => String(a.external_id)));
  const appts = all.filter((a) => a.id !== excludeId);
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
    // In a class/service calendar the session itself is shared: other seats of the same slot don't block it.
    const blocking = seated ? mine.filter((a) => a.booking_calendar_id !== cfg.id) : mine;
    busy[m.uid] = busyFromAppointments(blocking, { allDayBlocks: true });
    if (seated) {
      // Different start times of the same calendar still block (one session at a time).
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
  }
  if (live) {
    // Every member's connected calendars at once.
    const lives = await Promise.all(members.map((m) => liveBusy(accountId, m, fromMs - DAY, toMs + DAY, ownExternalIds)));
    members.forEach((m, i) => busy[m.uid].push(...lives[i]));
  }
  return { busy, booked, seatsTaken };
}

async function recentCounts(accountId, cfg) {
  const out = {};
  const since = Date.now() - 30 * DAY;
  try {
    const past = await db.collection("Appointment").where("sub_account_id", "==", accountId).where("booking_calendar_id", "==", cfg.id).get();
    past.forEach((d) => {
      const a = d.data();
      if (a.status !== "cancelled" && new Date(a.created_at || 0).getTime() >= since && a.owner_uid) out[a.owner_uid] = (out[a.owner_uid] || 0) + 1;
    });
  } catch (err) {
    console.warn("[booking] could not count recent appointments:", err.message);
  }
  return out;
}

/** Runs the engine over [from, to] (YYYY-MM-DD in the calendar zone). */
async function slotsFor(accountId, cfg, members, from, to, { live = false, excludeId = null, counts = null } = {}) {
  const [fy, fm, fd] = from.split("-").map(Number);
  const [ty, tm, td] = to.split("-").map(Number);
  const fromMs = Date.UTC(fy, fm - 1, fd) - DAY;
  const toMs = Date.UTC(ty, tm - 1, td) + 2 * DAY;
  const seated = cfg.seats_per_slot > 1;
  const rr = cfg.mode === "round_robin" && members.length > 1 && cfg.round_robin_strategy === "equal_distribution";
  // Schedules, existing appointments (+ live calendars) and round-robin counts are independent reads: all at once.
  const [schedules, { busy, booked, seatsTaken }, recentRead] = await Promise.all([
    loadMemberSchedules(accountId, cfg, members),
    gather(accountId, cfg, members, fromMs, toMs, { live, excludeId }),
    !counts && rr ? recentCounts(accountId, cfg) : null,
  ]);
  const recent = counts || (rr ? recentRead : null);
  const engineCfg = { ...cfg, memberSchedules: schedules || undefined };
  let slots;
  if (!seated) {
    slots = computeSlots(engineCfg, { members: members.map((m) => m.uid), busy, booked, range: { from, to }, recentCounts: rr ? recent : null });
  } else {
    // Seated: compute with session intervals removed, then drop slots that collide with a *different* session start.
    const plain = {};
    for (const [uid, list] of Object.entries(busy)) plain[uid] = list.filter((b) => b.sessionStart === undefined);
    // booked: the daily limit (max_per_day) applies to seated calendars too.
    slots = computeSlots(engineCfg, { members: members.map((m) => m.uid), busy: plain, booked, seatsTaken, range: { from, to } }).filter((s) => {
      const st = new Date(s.start).getTime();
      const en = new Date(s.end).getTime();
      return s.members.some((uid) => !(busy[uid] || []).some((b) => b.sessionStart !== undefined && b.sessionStart !== st && b.start < en + cfg.buffer_after * 60000 && st - cfg.buffer_before * 60000 < b.end));
    });
  }
  return { slots, recent: recent || {} };
}

function validRange(data) {
  const from = dateStr(data?.from);
  const to = dateStr(data?.to);
  if (!from || !to || to < from) throw new HttpsError("invalid-argument", "from / to must be YYYY-MM-DD dates (to >= from).");
  if (new Date(to) - new Date(from) > 62 * DAY) throw new HttpsError("invalid-argument", "Range is limited to 62 days.");
  return { from, to };
}

/**
 * The video provider the booking page may promise. A Google Meet / Teams link is only made when the booked person has
 * that calendar connected (calendar/providers.js creates it with the event), so with no working connection for any
 * member the page promises no link ("none"). Before, a new sub-account's first calendar said "Google Meet (link sent
 * after booking)" and no link ever came (new-client journey, 2026-11-26).
 */
const CONFERENCE_CONNECTION = { google_meet: "google", teams: "outlook" };
const BROKEN_CONNECTION = new Set(["needs_reauth", "error", "disconnected"]);
async function promisedConferenceProvider(cfg, members) {
  const provider = CONFERENCE_CONNECTION[cfg?.conference_provider];
  if (!provider) return cfg?.conference_provider || "none";
  const uids = [...new Set((members || []).map((m) => m?.uid).filter(Boolean))].slice(0, 20);
  const snaps = await Promise.all(uids.map((uid) => db.collection("CalendarConnections").doc(`${uid}_${cfg.sub_account_id}_${provider}`).get().catch(() => null)));
  return snaps.some((s) => s?.exists && !BROKEN_CONNECTION.has(s.data()?.status)) ? cfg.conference_provider : "none";
}

function publicCalendarView(cfg, members, subAccount) {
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
    business: {
      id: cfg.sub_account_id,
      name: subAccount?.name || subAccount?.business_name || "",
      logo_url: subAccount?.logo_url || subAccount?.logo || null,
      website: subAccount?.website || "",
    },
    host: {
      name: cfg.calendar_type === "personal" || cfg.calendar_type === "collective" ? host.name || "" : subAccount?.name || subAccount?.business_name || "Our team",
      team: cfg.calendar_type === "collective" ? members.map((m) => m.name).filter(Boolean) : undefined,
      avatar_url: cfg.calendar_type === "personal" ? host.avatar_url || null : null,
    },
  };
}

/**
 * Calendar group booking page (GHL "group link"): /book/:accountId/:groupSlug lists the group's
 * active calendars; the visitor picks one and books it on that calendar's own page. A calendar
 * slug always wins over a group slug, so this only runs when no calendar matched.
 */
async function loadPublicGroup(accountId, idOrSlug) {
  const acc = String(accountId || "").trim();
  const target = String(idOrSlug || "").trim();
  if (!acc || !target || acc.length > 200 || target.length > 200 || /[/\s]/.test(acc + target)) return null;
  let group = null;
  const byId = await db.collection("CalendarGroup").doc(target).get();
  if (byId.exists && byId.data().sub_account_id === acc) group = { id: byId.id, ...byId.data() };
  if (!group) {
    const s = await db.collection("CalendarGroup").where("sub_account_id", "==", acc).where("slug", "==", target).limit(1).get();
    if (!s.empty) group = { id: s.docs[0].id, ...s.docs[0].data() };
  }
  if (!group || group.active === false) return null;
  const subAccount = await loadSubAccountDoc(acc);
  if (!subAccount || subAccount.status === "deleted" || subAccount.deleted === true) return null;
  const snap = await db.collection("BookingCalendar").where("sub_account_id", "==", acc).where("group", "==", group.id).get();
  const calendars = snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((c) => c.active !== false)
    .map((c) => ({
      id: c.id,
      slug: c.slug || c.id,
      name: c.name || c.title || "Appointment",
      description: c.description || "",
      duration_minutes: Number(c.duration_minutes) || 30,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (!calendars.length) return null;
  return {
    kind: "group",
    id: group.id,
    name: group.name || "Book a time",
    slug: group.slug || group.id,
    description: group.description || "",
    sub_account_id: acc,
    business: {
      id: acc,
      name: subAccount.name || subAccount.business_name || "",
      logo_url: subAccount.logo_url || subAccount.logo || null,
      website: subAccount.website || "",
    },
    calendars,
  };
}

const isDnd = (contact, channel) => Boolean(contact?.dnd_settings?.all || contact?.dnd_settings?.[channel]);
/** A booking's emails go out even after an unsubscribe; "Do Not Disturb on all channels" holds unless they booked it themselves. */
const refusesEmail = (contact, appt) => contactRefuses(contact, { asked: appt?.source === "public_booking" });

/** Links in a booking's emails work as given: the manage link is a key to the booking, so it never passes a click tracker. */
async function sendEmailSafe(payload, tag) {
  try {
    const { sendEmailInternal } = require("./email");
    await sendEmailInternal({ category: "booking", disableTracking: true, ...payload });
    return true;
  } catch (err) {
    logNotSent(`booking ${tag}`, err);
    return false;
  }
}

async function sendSmsSafe(accountId, to, message, tag) {
  try {
    const { deliverSms } = require("./twilioMessaging");
    await deliverSms(accountId, { to, message });
    return true;
  } catch (err) {
    console.warn(`[booking] ${tag} SMS not sent:`, err.message);
    return false;
  }
}

/** The calendar invite attached to a booking's emails, so it can be added, moved or removed in any calendar app. */
function inviteFile({ kind, appt, apptId, cfg, businessName, manageUrl = "" }) {
  if (!apptId || !appt.start_time || !appt.end_time) return undefined;
  const ics = core.buildIcs({
    uid: apptId, start: appt.start_time, end: appt.end_time, title: appt.title || cfg.name || "Appointment",
    description: [appt.meeting_url ? `Join: ${appt.meeting_url}` : "", manageUrl ? `Reschedule or cancel: ${manageUrl}` : ""].filter(Boolean).join("\n"),
    location: appt.meeting_url || appt.location || "", url: manageUrl || "", organizerName: businessName,
    status: kind === "cancelled" ? "CANCELLED" : "CONFIRMED", sequence: Number(appt.reschedule_count) || 0,
  });
  return [{ data: Buffer.from(ics, "utf8"), filename: "invite.ics", content_type: "text/calendar" }];
}

/**
 * The people the booker added: one email each (nobody sees another guest's address), without the booker's answers,
 * contact details or manage link. Returns how many went out.
 */
async function emailGuests(kind, { appt, apptId, cfg, owner, subAccount, offsetMin }) {
  const guests = core.guestAddresses(appt);
  if (!guests.length) return 0;
  const businessName = subAccount?.name || subAccount?.business_name || "";
  const msg = core.renderAppointmentMessage(`guest_${kind}`, {
    calendarName: cfg.name || appt.calendar_title || "Appointment", businessName, contactName: appt.contact_name, hostName: owner?.name || "",
    when: core.formatWhen(appt.start_time, appt.timezone || cfg.timezone), location: appt.meeting_url ? "" : appt.location, meetingUrl: appt.meeting_url || "",
    offsetMin, brand: brandOf(subAccount),
  });
  // The event's own title names the booker; a guest's invite says only what the event is.
  const attachments = kind === "reminder" ? undefined : inviteFile({ kind, appt: { ...appt, title: cfg.name || appt.calendar_title || "Appointment" }, apptId, cfg, businessName });
  const sent = await Promise.all(guests.map((to) => sendEmailSafe({ to, subject: msg.subject, text: msg.text, html: msg.html, subAccountId: cfg.sub_account_id, senderName: businessName || undefined, attachments }, `guest ${kind}`)));
  return sent.filter(Boolean).length;
}

/** The hosts who get an email: still on the team of this workspace, with their switch for appointments on. */
async function hostAddresses(hosts, accountId, subAccount) {
  const docs = await Promise.all(hosts.map((m) => (m?.uid ? db.collection("Users").doc(m.uid).get().catch(() => null) : null)));
  const out = docs.filter((d) => d?.exists).map((d) => ({ ...d.data(), uid: d.id }))
    .filter((u) => wantsEmail(u, "appointment_booked") && canSeeWorkspace(u, accountId, subAccount || {}))
    .map((u) => String(u.email).trim().toLowerCase());
  return [...new Set(out)];
}

function answersForMessage(cfg, answers) {
  return cfg.form_fields
    .filter((f) => answers?.[f.id] !== undefined && answers[f.id] !== "")
    .map((f) => ({ label: f.label, value: f.type === "checkbox" ? (answers[f.id] ? "Yes" : "No") : String(answers[f.id]) }));
}

/**
 * Tells everyone about a booking event: the person who booked (email, text), their guests, the hosts.
 * kind: "confirmation" | "rescheduled" | "cancelled". A failed email never fails the booking.
 */
async function notifyAppointment(kind, { appt, apptId, cfg, owner, members, subAccount, contact, manageUrl, reason, guests = true }) {
  const businessName = subAccount?.name || subAccount?.business_name || "";
  const tz = appt.timezone || cfg.timezone;
  const base = {
    calendarName: cfg.name || appt.title,
    businessName,
    contactName: appt.contact_name,
    hostName: owner?.name || "",
    when: core.formatWhen(appt.start_time, tz),
    location: appt.meeting_url ? "" : appt.location,
    meetingUrl: appt.meeting_url || "",
    manageUrl,
    reason,
    answers: answersForMessage(cfg, appt.answers),
    brand: brandOf(subAccount),
  };
  const msg = core.renderAppointmentMessage(kind, base);
  const sent = { email: false, sms: false, host: false, guests: 0 };
  // Everyone's messages go out together: the booking page waits for them, and one slow provider call shouldn't add to
  // the others.
  const jobs = [];
  if (appt.contact_email && !refusesEmail(contact, appt)) {
    const attachments = inviteFile({ kind, appt, apptId, cfg, businessName, manageUrl });
    jobs.push(sendEmailSafe({ to: appt.contact_email, subject: msg.subject, text: msg.text, html: msg.html, subAccountId: cfg.sub_account_id, senderName: businessName || undefined, attachments }, kind).then((ok) => { sent.email = ok; }));
  }
  if (guests) jobs.push(emailGuests(kind, { appt, apptId, cfg, owner, subAccount }).then((n) => { sent.guests = n; }));
  if (cfg.reminders.sms_enabled && appt.contact_phone && !isDnd(contact, "sms") && appt.sms_consent !== false) {
    jobs.push(sendSmsSafe(cfg.sub_account_id, appt.contact_phone, msg.sms, kind).then((ok) => { sent.sms = ok; }));
  }
  if (cfg.notify_assigned_user) {
    const hostKind = kind === "confirmation" ? "host_new" : `host_${kind}`;
    const hostMsg = core.renderAppointmentMessage(hostKind, {
      ...base, when: core.formatWhen(appt.start_time, cfg.timezone), contactEmail: appt.contact_email, contactPhone: appt.contact_phone,
      calendarUrl: appUrls.appUrl(`/account/${cfg.sub_account_id}/calendars`),
    });
    // Each host's My Staff > Notification Settings (email + "appointment booked") applies too.
    jobs.push(hostAddresses((cfg.mode === "collective" ? members : [owner]).filter(Boolean), cfg.sub_account_id, subAccount)
      .then((list) => Promise.all(list.map((to) => sendEmailSafe({ to, subject: hostMsg.subject, text: hostMsg.text, html: hostMsg.html, subAccountId: cfg.sub_account_id, senderName: businessName || undefined }, `host ${kind}`))))
      .then((all) => { sent.host = all.some(Boolean); }));
  }
  await Promise.all(jobs);
  if (apptId) {
    await db.collection("Appointment").doc(apptId).set({ notifications: { [kind]: { ...sent, at: new Date().toISOString() } } }, { merge: true }).catch(() => {});
  }
  return sent;
}

/** Creates the provider event right away (so the Meet/Teams link is in the confirmation), then hands sync back to the trigger. */
async function pushNow(apptId, appt) {
  try {
    await cal().pushAppointment({ data: { before: null, after: { exists: true, data: () => ({ ...appt, sync_to_google: true }) } }, params: { docId: apptId } });
  } catch (err) {
    console.warn("[booking] immediate calendar push failed:", err.message);
  }
  // Read what the push stored (meeting link) and re-enable normal two-way sync, together. contentHash is unchanged,
  // so the trigger won't push a duplicate event.
  const [snap] = await Promise.all([
    db.collection("Appointment").doc(apptId).get(),
    db.collection("Appointment").doc(apptId).set({ sync_to_google: true }, { merge: true }),
  ]);
  const after = snap.data() || {};
  return { ...appt, ...after, sync_to_google: true };
}

const manageUrlFor = (baseUrl, token) => (baseUrl && token ? `${baseUrl}/appointment/${encodeURIComponent(token)}` : "");

async function manageTokenFor(apptId, nonce) {
  if (!nonce) return null;
  return core.signManageToken(await signingKey(), apptId, nonce);
}

/**
 * Shared booking path for public and in-app bookings.
 * input: { start, name, email, phone, notes, guests, answers, consent, timezone, source, baseUrl, createdBy }
 */
/**
 * Claims a slot atomically, so two people booking the same time at the same moment can't both get it (the slot
 * check above runs outside any transaction). One lock doc per host and start time (per calendar and start time
 * for class/service calendars, up to its seats). A lock held by an appointment that was since cancelled or moved
 * no longer counts, so cancelling needs no clean-up. `write(tx)` saves the appointment in the same transaction.
 */
async function claimSlotAndWrite({ cfg, hostUids, startIso, apptId }, write) {
  const ms = new Date(startIso).getTime();
  const seated = cfg.seats_per_slot > 1;
  const keys = seated ? [`cal_${cfg.id}_${ms}`] : hostUids.map((uid) => `uid_${uid}_${ms}`);
  const capacity = seated ? cfg.seats_per_slot : 1;
  await db.runTransaction(async (tx) => {
    const lockRefs = keys.map((k) => db.collection("BookingSlotLock").doc(k));
    const locks = await Promise.all(lockRefs.map((r) => tx.get(r)));
    const holderIds = locks.map((l) => (l.exists && Array.isArray(l.data().holders) ? l.data().holders.filter((h) => h !== apptId) : []));
    const uniqueIds = Array.from(new Set(holderIds.flat()));
    const holders = uniqueIds.length ? await Promise.all(uniqueIds.map((id) => tx.get(db.collection("Appointment").doc(id)))) : [];
    const stillHere = new Set(holders.filter((h) => h.exists && h.data().status !== "cancelled" && new Date(h.data().start_time).getTime() === ms).map((h) => h.id));
    const active = holderIds.map((ids) => ids.filter((id) => stillHere.has(id)));
    if (active.some((ids) => ids.length >= capacity)) {
      throw new HttpsError("failed-precondition", "That time was just booked by someone else. Please pick another time.");
    }
    lockRefs.forEach((ref, i) => tx.set(ref, { holders: [...active[i], apptId], start_time: startIso, sub_account_id: cfg.sub_account_id || null, updated_at: new Date().toISOString() }));
    write(tx);
  });
}

async function performBooking({ cfg, members, subAccount, accountId }, input) {
  const start = new Date(input.start);
  if (Number.isNaN(start.getTime())) throw new HttpsError("invalid-argument", "start must be an ISO date-time.");
  const { answers, errors } = core.validateAnswers(cfg.form_fields, input.answers, {
    consentRequired: cfg.consent.enabled && cfg.consent.required && input.source === "public_booking",
    consentGiven: input.consent === true,
  });
  if (errors.length) throw new HttpsError("invalid-argument", errors[0]);

  const day = dayKeyIn(start.getTime(), cfg.timezone);
  const email = input.email;
  const name = input.name;
  // The slot check, the contact lookup and the manage-link key are independent: read them together (the visitor waits).
  const [{ slots, recent }, found] = await Promise.all([
    slotsFor(accountId, cfg, members, day, day, { live: true }),
    cal().findContactByEmail(accountId, email).catch(() => null),
    signingKey().catch(() => null), // warms the cache manageTokenFor uses below
  ]);
  const slot = slots.find((s) => new Date(s.start).getTime() === start.getTime());
  if (!slot) throw new HttpsError("failed-precondition", "That time is no longer available. Please pick another time.");

  const priorities = Object.fromEntries(members.map((m) => [m.uid, m.priority]));
  const ownerUid = cfg.mode === "collective" ? members[0].uid : pickMember(slot.members, recent, { strategy: cfg.round_robin_strategy, priorities });
  const owner = members.find((m) => m.uid === ownerUid) || members[0];

  // Contact: match by email, else create (only once the time is known to be free).
  let contact = found;
  const now = new Date().toISOString();
  const fieldPatch = core.contactFieldPatch(cfg.form_fields, answers);
  if (!contact) {
    const [first, ...rest] = name.split(/\s+/).filter(Boolean);
    const custom = {};
    for (const [k, v] of Object.entries(fieldPatch)) custom[k.replace(/^custom_fields\./, "")] = v;
    const ref = await db.collection("Contact").add({
      first_name: first || email.split("@")[0],
      last_name: rest.join(" "),
      email,
      phone: input.phone.slice(0, 40),
      status: "lead",
      source: input.source === "public_booking" ? "Booking page" : "Booking calendar",
      sub_account_id: accountId,
      ...(subAccount?.agency_id ? { agency_id: subAccount.agency_id } : {}),
      ...(Object.keys(custom).length ? { custom_fields: custom } : {}),
      created_date: now,
      updated_date: now,
    });
    contact = { id: ref.id, first_name: first || email.split("@")[0], last_name: rest.join(" "), email, phone: input.phone };
  } else {
    const patch = { ...fieldPatch };
    if (input.phone && !contact.phone) patch.phone = input.phone.slice(0, 40);
    if (Object.keys(patch).length) await db.collection("Contact").doc(contact.id).update({ ...patch, updated_date: now }).catch((e) => console.warn("[booking] contact update:", e.message));
  }

  const nonce = crypto.randomBytes(16).toString("hex");
  const apptRef = db.collection("Appointment").doc();
  const token = await manageTokenFor(apptRef.id, nonce);
  const contactName = name || `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || email;
  const appt = {
    title: `${cfg.name || "Appointment"} with ${contactName}`,
    description: input.notes.slice(0, 2000),
    location: cfg.location || "",
    start_time: slot.start,
    end_time: slot.end,
    duration_minutes: cfg.duration_minutes,
    type: cfg.appointment_type === "phone" ? "call" : cfg.appointment_type === "in_person" ? "in_person" : "meeting",
    status: "scheduled",
    contact_id: contact.id,
    contact_name: contactName,
    contact_email: email,
    contact_phone: input.phone,
    assigned_to: owner.email || "",
    owner_uid: owner.uid,
    member_uids: cfg.mode === "collective" ? members.map((m) => m.uid) : [owner.uid],
    source: input.source,
    booking_calendar_id: cfg.id,
    calendar_title: cfg.name || "",
    calendar_slug: cfg.slug || "",
    conference_provider: cfg.conference_provider,
    timezone: isValidTimeZone(input.timezone) ? input.timezone : cfg.timezone,
    sub_account_id: accountId,
    ...(subAccount?.agency_id ? { agency_id: subAccount.agency_id } : {}),
    busy: true,
    guests: input.guests,
    answers,
    consent: cfg.consent.enabled ? { given: input.consent === true, text: cfg.consent.text, at: now } : null,
    sms_consent: cfg.consent.enabled ? input.consent === true : null,
    manage_nonce: nonce,
    manage_token_hash: core.hashToken(token),
    manage_base_url: input.baseUrl || "",
    reminders_sent: {},
    // Written with sync off; pushNow creates the provider event once (with the Meet / Teams link) and turns sync on.
    sync_to_google: false,
    created_by: input.createdBy || null,
    created_at: now,
    updated_at: now,
  };
  await claimSlotAndWrite({ cfg, hostUids: appt.member_uids, startIso: slot.start, apptId: apptRef.id }, (tx) => tx.set(apptRef, appt));
  // The calendar push (meeting link for the confirmation) and the timeline entry don't depend on each other.
  const [synced] = await Promise.all([
    pushNow(apptRef.id, appt),
    db.collection("Activity").add({
      sub_account_id: accountId,
      contact_id: contact.id,
      contact_name: contactName,
      type: "meeting",
      title: `Booked: ${cfg.name || "Appointment"}`,
      description: `${core.formatWhen(slot.start, cfg.timezone)} with ${owner.name || owner.email || "the team"}${input.source === "public_booking" ? " (booking page)" : ""}.`,
      appointment_id: apptRef.id,
      status: "scheduled",
      created_at: now,
      created_date: now,
    }).catch((e) => console.warn("[booking] activity:", e.message)),
  ]);

  const manageUrl = manageUrlFor(input.baseUrl, token);
  // Guest addresses on a public page are whatever a visitor typed: an account's calendars email guests for so many
  // bookings a day, then only the booker.
  const guests = !input.guests.length || input.source !== "public_booking"
    || await hitLimit("pub_guest_mail", accountId, GUEST_BOOKINGS_PER_DAY, DAY).then(() => true, () => false);
  const sent = await notifyAppointment("confirmation", { appt: synced, apptId: apptRef.id, cfg, owner, members, subAccount, contact, manageUrl, guests });

  return {
    success: true,
    appointment_id: apptRef.id,
    // The booking page only says "a confirmation was sent" when it really was.
    confirmation_email_sent: Boolean(sent?.email),
    title: appt.title,
    calendar_name: cfg.name,
    start: slot.start,
    end: slot.end,
    duration_minutes: cfg.duration_minutes,
    location: synced.meeting_url ? "" : appt.location,
    meeting_url: synced.meeting_url || "",
    host_name: owner.name || "",
    manage_token: token,
    contact: { name: contactName, email, phone: input.phone },
  };
}

function bookingInput(data) {
  const c = data?.contact || {};
  const name = String(c.name || "").trim().slice(0, 120);
  const email = String(c.email || "").trim().toLowerCase().slice(0, 200);
  const phone = String(c.phone || "").trim().slice(0, 40);
  if (!name) throw new HttpsError("invalid-argument", "Your name is required.");
  if (!core.EMAIL_RE.test(email)) throw new HttpsError("invalid-argument", "A valid email is required.");
  if (phone && !/^[+()\d\s.-]{5,40}$/.test(phone)) throw new HttpsError("invalid-argument", "Enter a valid phone number.");
  const guests = (Array.isArray(c.guests) ? c.guests : []).map((g) => String(g).trim().toLowerCase()).filter((g) => core.EMAIL_RE.test(g)).slice(0, 10);
  return {
    start: data?.start,
    name,
    email,
    phone,
    notes: String(data?.notes || c.notes || "").trim(),
    guests,
    answers: c.answers && typeof c.answers === "object" ? c.answers : data?.answers,
    consent: data?.consent === true || c.consent === true,
    timezone: String(data?.timezone || "").slice(0, 60),
  };
}

// =========================================================================
// PUBLIC CALENDAR ENDPOINTS (unauthenticated: leads, clients & guests)
// =========================================================================

/** A booking-page "warm up" call: the page sends it on load so the booking function is started by the time it's needed. */
const isWarmup = (request) => request.data?.warmup === true;

const getPublicBookingCalendar = onCall({ timeoutSeconds: 30 }, async (request) => {
  // The rate-limit counter, the calendar and the calendar preferences are read together (each is a round trip the
  // visitor waits for). A refused rate limit still answers "too many requests"; nothing is written by the reads.
  const acc = String(request.data?.accountId || "").trim();
  const prefsFor = (id) => (id && !id.includes("/") && id.length <= 200 ? db.collection("CalendarPreferences").doc(id).get().catch(() => null) : Promise.resolve(null));
  const [, attempt, prefsGuess] = await Promise.all([
    hitLimit("pub_cal_meta", core.clientKey(request), 120, 10 * 60000),
    loadBookingCalendar(request.data?.accountId, request.data?.calendarId || request.data?.slug).then((v) => ({ v }), (err) => ({ err })),
    prefsFor(acc),
  ]);
  if (attempt.err) {
    const err = attempt.err;
    if (err?.code !== "not-found") throw err;
    const group = await loadPublicGroup(request.data?.accountId, request.data?.calendarId || request.data?.slug);
    if (group) return group;
    throw err;
  }
  const { cfg, members, subAccount } = attempt.v;
  const prefs = cfg.sub_account_id === acc ? prefsGuess : await prefsFor(cfg.sub_account_id);
  const widget = prefs?.exists ? prefs.data().widget || {} : {};
  const conferenceProvider = await promisedConferenceProvider(cfg, members);
  return {
    ...publicCalendarView(cfg, members, subAccount),
    conference_provider: conferenceProvider,
    widget: { time_format: widget.time_format || "1:30 PM", week_starts_on: widget.week_starts_on || "Sunday" },
  };
});

const getPublicBookingAvailability = onCall({ timeoutSeconds: 60 }, async (request) => {
  await hitLimit("pub_cal_avail", core.clientKey(request), 120, 10 * 60000);
  const { from, to } = validRange(request.data);
  const { cfg, members, resolvedAccountId } = await loadBookingCalendar(request.data?.accountId, request.data?.calendarId || request.data?.slug);
  const { slots } = await slotsFor(resolvedAccountId, cfg, members, from, to);
  return {
    timezone: cfg.timezone,
    duration_minutes: cfg.duration_minutes,
    slots: slots.map((s) => ({ start: s.start, end: s.end, ...(s.seats_left ? { seats_left: s.seats_left } : {}) })),
  };
});

const createPublicBooking = onCall({ secrets: mailbox.MAILBOX_SECRETS, timeoutSeconds: 120 }, async (request) => {
  // The booking page calls this with { warmup: true } while the visitor picks a time, so the instance is already
  // running when they press Book (no rate limit spent, nothing read or written).
  if (isWarmup(request)) return { ok: true };
  const ip = core.clientKey(request);
  const tooMany = "Too many booking attempts from this connection. Please wait a few minutes and try again.";
  const input = bookingInput(request.data);
  // Both per-connection limits and the calendar are read together; then the per-calendar limit with the open bookings.
  const [, , loaded] = await Promise.all([
    hitLimit("pub_book_ip10m", ip, 5, 10 * 60000, tooMany),
    hitLimit("pub_book_ipday", ip, 20, DAY, tooMany),
    loadBookingCalendar(request.data?.accountId, request.data?.calendarId || request.data?.slug),
  ]);
  const accountId = loaded.resolvedAccountId;

  // Cap open future bookings per contact email on one calendar.
  const [, existing] = await Promise.all([
    hitLimit("pub_book_acct", accountId, 300, DAY, "This calendar is receiving too many bookings right now. Please try again later."),
    db.collection("Appointment").where("sub_account_id", "==", accountId).where("contact_email", "==", input.email).get(),
  ]);
  const open = existing.docs.filter((d) => {
    const a = d.data();
    return a.booking_calendar_id === loaded.cfg.id && core.ACTIVE_STATUSES.has(a.status || "scheduled") && new Date(a.start_time).getTime() > Date.now();
  });
  if (open.length >= 3) throw new HttpsError("failed-precondition", "You already have upcoming bookings on this calendar. Use the link in your confirmation email to reschedule or cancel one.");

  return performBooking({ ...loaded, accountId }, { ...input, source: "public_booking", baseUrl: appBaseUrl(request) });
});

// =========================================================================
// AUTHENTICATED ENDPOINTS (internal CRM calendar view)
// =========================================================================

const getBookingAvailability = onCall({ secrets: mailbox.MAILBOX_SECRETS, timeoutSeconds: 120 }, async (request) => {
  const caller = await requirePermission(request, request.data?.accountId, "calendars", "view");
  const { from, to } = validRange(request.data);
  const { cfg, members } = await loadBookingCalendar(caller.accountId, request.data?.calendarId, { allowInactive: true });
  const { slots } = await slotsFor(caller.accountId, cfg, members, from, to);
  return { timezone: cfg.timezone, duration_minutes: cfg.duration_minutes, slots: slots.map((s) => ({ start: s.start, end: s.end, members: s.members })) };
});

const createBooking = onCall({ secrets: mailbox.MAILBOX_SECRETS, timeoutSeconds: 120 }, async (request) => {
  const caller = await requirePermission(request, request.data?.accountId, "calendars", "edit");
  const loaded = await loadBookingCalendar(caller.accountId, request.data?.calendarId, { allowInactive: true });
  const data = { ...request.data, contact: { ...(request.data?.contact || {}) } };
  if (!data.contact.name) data.contact.name = String(data.contact.email || "").split("@")[0];
  const input = bookingInput(data);
  return performBooking({ ...loaded, accountId: caller.accountId }, { ...input, source: "booking", baseUrl: appBaseUrl(request), createdBy: caller.uid });
});

// =========================================================================
// APPOINTMENT SELF-SERVICE (public, signed token)
// =========================================================================

/** Token -> { appt, apptId, token }. Every failure is the same not-found (no oracle). */
async function loadByToken(token) {
  const parsed = core.parseManageToken(token);
  const gone = new HttpsError("not-found", "This appointment link is invalid or has expired.");
  if (!parsed) throw gone;
  const snap = await db.collection("Appointment").doc(parsed.appointmentId).get();
  if (!snap.exists) throw gone;
  const appt = snap.data();
  if (!core.tokenMatches(token, appt.manage_token_hash)) throw gone;
  return { appt, apptId: snap.id };
}

async function calendarForAppointment(appt) {
  try {
    return await loadBookingCalendar(appt.sub_account_id, appt.booking_calendar_id, { allowInactive: true });
  } catch {
    return null;
  }
}

function publicAppointmentView(appt, apptId, loaded) {
  const cfg = loaded?.cfg;
  const start = new Date(appt.start_time).getTime();
  const upcoming = core.ACTIVE_STATUSES.has(appt.status || "scheduled") && start > Date.now();
  const noticeOk = !cfg || start - Date.now() >= cfg.min_notice_minutes * 60000;
  return {
    id: apptId,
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
    host_name: loaded?.members?.find((m) => m.uid === appt.owner_uid)?.name || "",
    business: { name: loaded?.subAccount?.name || loaded?.subAccount?.business_name || "", logo_url: loaded?.subAccount?.logo_url || null },
    cancel_reason: appt.cancel_reason || "",
    can_reschedule: Boolean(loaded && upcoming && noticeOk && cfg.allow_reschedule && loaded.cfg.active !== false),
    can_cancel: Boolean(upcoming && (!cfg || cfg.allow_cancel)),
    // The reschedule picker offers the same booking window as the booking page (it was always 60 days).
    max_days_ahead: cfg?.max_days_ahead || 60,
  };
}

/** Booking widget formats (Settings > Calendars > Preferences) for the self-service page, as on the booking page. */
async function widgetPrefs(accountId) {
  const snap = accountId ? await db.collection("CalendarPreferences").doc(accountId).get().catch(() => null) : null;
  const widget = snap?.exists ? snap.data().widget || {} : {};
  return { time_format: widget.time_format || "1:30 PM", week_starts_on: widget.week_starts_on || "Sunday" };
}

const getAppointmentByToken = onCall({ timeoutSeconds: 30 }, async (request) => {
  await hitLimit("pub_appt_get", core.clientKey(request), 60, 10 * 60000);
  const { appt, apptId } = await loadByToken(request.data?.token);
  const [loaded, widget] = await Promise.all([calendarForAppointment(appt), widgetPrefs(appt.sub_account_id)]);
  return { ...publicAppointmentView(appt, apptId, loaded), widget };
});

const getRescheduleAvailability = onCall({ timeoutSeconds: 60 }, async (request) => {
  await hitLimit("pub_appt_avail", core.clientKey(request), 120, 10 * 60000);
  const { from, to } = validRange(request.data);
  const { appt, apptId } = await loadByToken(request.data?.token);
  const loaded = await calendarForAppointment(appt);
  if (!loaded) throw new HttpsError("failed-precondition", "This appointment can no longer be rescheduled online. Please contact us.");
  const { slots } = await slotsFor(loaded.resolvedAccountId, loaded.cfg, loaded.members, from, to, { excludeId: apptId });
  return { timezone: loaded.cfg.timezone, duration_minutes: loaded.cfg.duration_minutes, slots: slots.map((s) => ({ start: s.start, end: s.end })) };
});

const rescheduleAppointment = onCall({ secrets: mailbox.MAILBOX_SECRETS, timeoutSeconds: 120 }, async (request) => {
  await hitLimit("pub_appt_change", core.clientKey(request), 10, 10 * 60000);
  const { appt, apptId } = await loadByToken(request.data?.token);
  const loaded = await calendarForAppointment(appt);
  const view = publicAppointmentView(appt, apptId, loaded);
  if (!view.can_reschedule) throw new HttpsError("failed-precondition", "This appointment can't be rescheduled online anymore. Please contact us.");
  if ((appt.reschedule_count || 0) >= 10) throw new HttpsError("failed-precondition", "This appointment has been rescheduled too many times. Please contact us.");
  const { cfg, members, subAccount, resolvedAccountId } = loaded;

  const start = new Date(request.data?.start);
  if (Number.isNaN(start.getTime())) throw new HttpsError("invalid-argument", "start must be an ISO date-time.");
  const day = dayKeyIn(start.getTime(), cfg.timezone);
  const { slots, recent } = await slotsFor(resolvedAccountId, cfg, members, day, day, { live: true, excludeId: apptId });
  const slot = slots.find((s) => new Date(s.start).getTime() === start.getTime());
  if (!slot) throw new HttpsError("failed-precondition", "That time is no longer available. Please pick another time.");

  // Keep the same host when they're free; otherwise round robin again.
  const priorities = Object.fromEntries(members.map((m) => [m.uid, m.priority]));
  const ownerUid = cfg.mode === "collective" ? members[0].uid : slot.members.includes(appt.owner_uid) ? appt.owner_uid : pickMember(slot.members, recent, { strategy: cfg.round_robin_strategy, priorities });
  const owner = members.find((m) => m.uid === ownerUid) || members[0];
  const now = new Date().toISOString();
  const patch = {
    start_time: slot.start,
    end_time: slot.end,
    status: "rescheduled",
    owner_uid: owner.uid,
    assigned_to: owner.email || "",
    member_uids: cfg.mode === "collective" ? members.map((m) => m.uid) : [owner.uid],
    previous_start_time: appt.start_time,
    rescheduled_at: now,
    reschedule_count: (appt.reschedule_count || 0) + 1,
    reminders_sent: {},
    updated_at: now,
  };
  // Host changed: the old provider event belongs to the old host's calendar; let the trigger create a fresh one.
  if (owner.uid !== appt.owner_uid) {
    if (appt.external_id && appt.external_connection_id && cal().OAUTH_PROVIDERS.has(appt.external_provider)) {
      try {
        const conn = await cal().loadConnection(appt.external_connection_id);
        if (conn) await PROVIDERS[conn.provider].remove({ token: await cal().getAccessToken(conn), externalId: appt.external_id, calendarId: appt.external_calendar_id || undefined });
      } catch (err) {
        console.warn("[booking] could not remove the old host's calendar event:", err.message);
      }
    }
    Object.assign(patch, { external_id: null, external_connection_id: null, external_calendar_id: null, external_provider: null, sync_hash: null, meeting_url: null });
  }
  // update (not merge) so reminders_sent is reset to {}; the slot is claimed in the same transaction.
  await claimSlotAndWrite({ cfg, hostUids: patch.member_uids, startIso: slot.start, apptId }, (tx) => tx.update(db.collection("Appointment").doc(apptId), patch));
  const updated = { ...appt, ...patch };

  await db.collection("Activity").add({
    sub_account_id: resolvedAccountId,
    contact_id: appt.contact_id || null,
    contact_name: appt.contact_name || "",
    type: "meeting",
    title: `Rescheduled: ${cfg.name || "Appointment"}`,
    description: `Moved from ${core.formatWhen(appt.start_time, cfg.timezone)} to ${core.formatWhen(slot.start, cfg.timezone)} by the contact.`,
    appointment_id: apptId,
    status: "rescheduled",
    created_at: now,
    created_date: now,
  }).catch(() => {});

  const contact = appt.contact_id ? (await db.collection("Contact").doc(appt.contact_id).get()).data() : null;
  const token = await manageTokenFor(apptId, appt.manage_nonce);
  const sent = await notifyAppointment("rescheduled", { appt: updated, apptId, cfg, owner, members, subAccount, contact, manageUrl: manageUrlFor(appt.manage_base_url || appBaseUrl(request), token) });
  // The page only says "we sent you an updated confirmation" when the email really went out.
  return { success: true, ...publicAppointmentView(updated, apptId, loaded), confirmation_email_sent: Boolean(sent?.email) };
});

const cancelAppointment = onCall({ secrets: mailbox.MAILBOX_SECRETS, timeoutSeconds: 60 }, async (request) => {
  await hitLimit("pub_appt_change", core.clientKey(request), 10, 10 * 60000);
  const { appt, apptId } = await loadByToken(request.data?.token);
  const loaded = await calendarForAppointment(appt);
  const view = publicAppointmentView(appt, apptId, loaded);
  if (!view.can_cancel) throw new HttpsError("failed-precondition", "This appointment can't be cancelled online. Please contact us.");
  const reason = String(request.data?.reason || "").trim().slice(0, 1000);
  const now = new Date().toISOString();
  const patch = { status: "cancelled", cancel_reason: reason, cancelled_at: now, cancelled_by: "contact", updated_at: now };
  await db.collection("Appointment").doc(apptId).set(patch, { merge: true });
  const updated = { ...appt, ...patch };

  await db.collection("Activity").add({
    sub_account_id: appt.sub_account_id,
    contact_id: appt.contact_id || null,
    contact_name: appt.contact_name || "",
    type: "meeting",
    title: `Cancelled: ${loaded?.cfg?.name || appt.calendar_title || "Appointment"}`,
    description: `Cancelled by the contact${reason ? `: ${reason}` : "."}`,
    appointment_id: apptId,
    status: "cancelled",
    created_at: now,
    created_date: now,
  }).catch(() => {});

  if (loaded) {
    const contact = appt.contact_id ? (await db.collection("Contact").doc(appt.contact_id).get()).data() : null;
    const owner = loaded.members.find((m) => m.uid === appt.owner_uid) || loaded.members[0];
    await notifyAppointment("cancelled", { appt: updated, apptId, cfg: loaded.cfg, owner, members: loaded.members, subAccount: loaded.subAccount, contact, reason });
  }
  return { success: true, ...publicAppointmentView(updated, apptId, loaded) };
});

module.exports = {
  getBookingAvailability,
  createBooking,
  getPublicBookingCalendar,
  getPublicBookingAvailability,
  createPublicBooking,
  getAppointmentByToken,
  getRescheduleAvailability,
  rescheduleAppointment,
  cancelAppointment,
  // shared with calendar/reminders.js + tests
  loadBookingCalendar,
  manageTokenFor,
  manageUrlFor,
  appBaseUrl,
  isDnd,
  refusesEmail,
  sendEmailSafe,
  sendSmsSafe,
  emailGuests,
  answersForMessage,
  claimSlotAndWrite,
  PRESET_CALENDARS,
  UI_DEFAULT_SCHEDULE,
};
