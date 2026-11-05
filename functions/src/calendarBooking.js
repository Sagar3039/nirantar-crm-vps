/**
 * Booking calendars: availability + booking on top of the synced calendars.
 *
 *  getPublicBookingCalendar     Public calendar metadata, branding & host details
 *  getPublicBookingAvailability Public open slots for a BookingCalendar (working hours minus busy time)
 *  createPublicBooking          Public booking creation with conflict check, contact creation,
 *                               appointment storage, activity log & email confirmation
 *  getBookingAvailability       Authenticated availability check for CRM users
 *  createBooking                Authenticated booking creation for CRM users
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

const DEFAULT_HOURS = {
  mon: [{ start: "09:00", end: "17:00" }],
  tue: [{ start: "09:00", end: "17:00" }],
  wed: [{ start: "09:00", end: "17:00" }],
  thu: [{ start: "09:00", end: "17:00" }],
  fri: [{ start: "09:00", end: "17:00" }],
  sat: [],
  sun: []
};

const PRESET_CALENDARS = {
  "15-min-discovery": {
    name: "15-Minute Intro Discovery",
    slug: "15-min-discovery",
    description: "Quick introduction call to qualify new leads and understand pain points.",
    duration_minutes: 15,
    slot_interval_minutes: 15,
    appointment_type: "phone",
    location: "Phone Call",
    buffer_before: 0,
    buffer_after: 5,
    min_notice_minutes: 60,
    max_days_ahead: 30,
    mode: "round_robin"
  },
  "30-min-demo": {
    name: "30-Minute Product Demo",
    slug: "30-min-demo",
    description: "Comprehensive product demonstration of Nirantar CRM features.",
    duration_minutes: 30,
    slot_interval_minutes: 30,
    appointment_type: "video",
    location: "Google Meet / Video Call",
    buffer_before: 5,
    buffer_after: 10,
    min_notice_minutes: 120,
    max_days_ahead: 30,
    mode: "round_robin"
  },
  "45-min-strategy": {
    name: "45-Minute Strategy Consulting",
    slug: "45-min-strategy",
    description: "In-depth consultation for onboarding, custom automations, and pipelines.",
    duration_minutes: 45,
    slot_interval_minutes: 45,
    appointment_type: "video",
    location: "Google Meet / Video Call",
    buffer_before: 5,
    buffer_after: 15,
    min_notice_minutes: 180,
    max_days_ahead: 45,
    mode: "round_robin"
  },
  "vip-consultation": {
    name: "VIP Executive Consultation",
    slug: "vip-consultation",
    description: "Dedicated 1-on-1 strategy meeting for enterprise clients.",
    duration_minutes: 60,
    slot_interval_minutes: 60,
    appointment_type: "in_person",
    location: "Executive Suite / Video",
    buffer_before: 15,
    buffer_after: 15,
    min_notice_minutes: 240,
    max_days_ahead: 60,
    mode: "round_robin"
  }
};

/**
 * Loads booking calendar configuration.
 * Resolves by docId, or by slug under accountId, or by preset template with fallback to subaccount owner/members.
 */
async function loadBookingCalendar(accountId, idOrSlug) {
  const targetId = String(idOrSlug || "").trim();
  if (!targetId) throw new HttpsError("invalid-argument", "calendarId or slug is required.");

  let c = null;

  // 1. Try loading by docId directly from BookingCalendar collection
  try {
    const snap = await db.collection("BookingCalendar").doc(targetId).get();
    if (snap.exists && (!accountId || snap.data().sub_account_id === accountId)) {
      c = { id: snap.id, ...snap.data() };
    }
  } catch (err) {
    console.warn("[loadBookingCalendar] Error checking docId:", err.message);
  }

  // 2. Try loading by slug for this accountId
  if (!c && accountId) {
    try {
      const slugSnap = await db.collection("BookingCalendar")
        .where("sub_account_id", "==", accountId)
        .where("slug", "==", targetId)
        .limit(1)
        .get();
      if (!slugSnap.empty) {
        c = { id: slugSnap.docs[0].id, ...slugSnap.docs[0].data() };
      }
    } catch (err) {
      console.warn("[loadBookingCalendar] Error checking slug:", err.message);
    }
  }

  // 3. Try finding any BookingCalendar with this slug if accountId not provided
  if (!c && !accountId) {
    try {
      const anySlugSnap = await db.collection("BookingCalendar")
        .where("slug", "==", targetId)
        .limit(1)
        .get();
      if (!anySlugSnap.empty) {
        c = { id: anySlugSnap.docs[0].id, ...anySlugSnap.docs[0].data() };
        accountId = c.sub_account_id;
      }
    } catch (err) {
      console.warn("[loadBookingCalendar] Error checking global slug:", err.message);
    }
  }

  // Fetch subaccount details to provide fallback and business branding
  let subAccount = null;
  if (accountId) {
    try {
      const subSnap = await db.collection("SubAccount").doc(accountId).get();
      if (subSnap.exists) {
        subAccount = { id: subSnap.id, ...subSnap.data() };
      }
    } catch (err) {
      console.warn("[loadBookingCalendar] Error fetching subaccount:", err.message);
    }
  }

  // 4. Fallback to preset or standard template if not found in Firestore
  if (!c) {
    const preset = PRESET_CALENDARS[targetId] || {
      name: targetId.replace(/[-_]+/g, " ").replace(/\b\w/g, (l) => l.toUpperCase()),
      slug: targetId,
      description: "Schedule an appointment with our team.",
      duration_minutes: 30,
      slot_interval_minutes: 30,
      appointment_type: "meeting",
      location: "Google Meet / Video Call",
      mode: "round_robin"
    };

    c = {
      id: targetId,
      sub_account_id: accountId || "default",
      active: true,
      timezone: subAccount?.timezone || "UTC",
      hours: DEFAULT_HOURS,
      buffer_before: 0,
      buffer_after: 10,
      min_notice_minutes: 60,
      max_days_ahead: 60,
      ...preset
    };
  }

  if (c.active === false) {
    throw new HttpsError("failed-precondition", "This calendar is currently not accepting bookings.");
  }

  // Ensure hours are populated
  if (!c.hours || typeof c.hours !== "object" || Object.keys(c.hours).length === 0) {
    c.hours = DEFAULT_HOURS;
  }

  // Resolve members: if not defined in cfg, find from SubAccount / Users
  let members = (Array.isArray(c.members) ? c.members : []).filter((m) => m && (m.uid || m.id));
  if (!members.length && accountId) {
    try {
      // Find users associated with this sub-account
      const usersSnap = await db.collection("Users")
        .where("assigned_subaccounts", "array-contains", accountId)
        .limit(5)
        .get();

      if (!usersSnap.empty) {
        members = usersSnap.docs.map((d) => {
          const u = d.data();
          return {
            uid: d.id,
            email: u.email || "",
            name: u.display_name || u.name || `${u.first_name || ""} ${u.last_name || ""}`.trim() || "Host"
          };
        });
      }
    } catch (err) {
      console.warn("[loadBookingCalendar] Error querying users:", err.message);
    }
  }

  // Ultimate fallback member to ensure booking engine always operates smoothly
  if (!members.length) {
    const ownerUid = subAccount?.owner_uid || accountId || "host_default";
    const ownerEmail = subAccount?.owner_email || subAccount?.email || "host@nirantarcrm.com";
    const ownerName = subAccount?.name || subAccount?.business_name || "Team Host";
    members = [{ uid: ownerUid, email: ownerEmail, name: ownerName }];
  }

  return { cfg: c, members, subAccount, resolvedAccountId: accountId || c.sub_account_id };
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
      console.warn(`[booking] live busy check failed for ${member.uid}/${provider}:`, err.message);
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

// =========================================================================
// PUBLIC CALENDAR ENDPOINTS (Unauthenticated: for leads, clients & guests)
// =========================================================================

/**
 * Retrieves public metadata for a booking calendar including branding, duration & meeting info.
 */
const getPublicBookingCalendar = onCall({ timeoutSeconds: 30 }, async (request) => {
  const accountId = String(request.data?.accountId || "").trim();
  const idOrSlug = String(request.data?.calendarId || request.data?.slug || "").trim();
  if (!idOrSlug) throw new HttpsError("invalid-argument", "calendarId or slug is required.");

  const { cfg, members, subAccount, resolvedAccountId } = await loadBookingCalendar(accountId, idOrSlug);

  return {
    id: cfg.id,
    name: cfg.name,
    slug: cfg.slug || idOrSlug,
    description: cfg.description || "",
    duration_minutes: cfg.duration_minutes || 30,
    slot_interval_minutes: cfg.slot_interval_minutes || cfg.duration_minutes || 30,
    location: cfg.location || "Video Meeting",
    appointment_type: cfg.appointment_type || "meeting",
    timezone: cfg.timezone || subAccount?.timezone || "UTC",
    buffer_before: cfg.buffer_before || 0,
    buffer_after: cfg.buffer_after || 0,
    min_notice_minutes: cfg.min_notice_minutes || 60,
    max_days_ahead: cfg.max_days_ahead || 60,
    sub_account_id: resolvedAccountId,
    business: {
      id: resolvedAccountId,
      name: subAccount?.name || subAccount?.business_name || "Nirantar CRM",
      logo_url: subAccount?.logo_url || subAccount?.logo || null,
      phone: subAccount?.phone || "",
      email: subAccount?.email || "",
      website: subAccount?.website || ""
    },
    host: {
      name: members[0]?.name || subAccount?.name || "Calendar Host",
      email: members[0]?.email || subAccount?.email || "",
      avatar_url: members[0]?.avatar_url || null
    }
  };
});

/**
 * Computes public available booking slots across a date range.
 */
const getPublicBookingAvailability = onCall({ timeoutSeconds: 60 }, async (request) => {
  const accountId = String(request.data?.accountId || "").trim();
  const idOrSlug = String(request.data?.calendarId || request.data?.slug || "").trim();
  if (!idOrSlug) throw new HttpsError("invalid-argument", "calendarId or slug is required.");

  const from = dateStr(request.data?.from);
  const to = dateStr(request.data?.to);
  if (!from || !to || to < from) throw new HttpsError("invalid-argument", "from / to must be YYYY-MM-DD dates (to >= from).");
  if (new Date(to) - new Date(from) > 62 * DAY) throw new HttpsError("invalid-argument", "Range is limited to 62 days.");

  const { cfg, members, resolvedAccountId } = await loadBookingCalendar(accountId, idOrSlug);
  const fromMs = new Date(`${from}T00:00:00Z`).getTime();
  const toMs = new Date(`${to}T23:59:59Z`).getTime();
  const { busy, booked } = await gather(resolvedAccountId, cfg, members, fromMs, toMs);
  const slots = computeSlots(cfg, { members: members.map((m) => m.uid), busy, booked, range: { from, to } });

  return {
    timezone: cfg.timezone || "UTC",
    duration_minutes: cfg.duration_minutes || 30,
    slots: slots.map((s) => ({ start: s.start, end: s.end }))
  };
});

/**
 * Creates a public booking: performs live conflict check, creates/matches Contact,
 * creates Appointment, writes Activity log, and sends email confirmation.
 */
const createPublicBooking = onCall({ secrets: mailbox.MAILBOX_SECRETS, timeoutSeconds: 120 }, async (request) => {
  const accountId = String(request.data?.accountId || "").trim();
  const idOrSlug = String(request.data?.calendarId || request.data?.slug || "").trim();
  if (!idOrSlug) throw new HttpsError("invalid-argument", "calendarId or slug is required.");

  const start = new Date(request.data?.start);
  if (Number.isNaN(start.getTime())) throw new HttpsError("invalid-argument", "start must be an ISO date-time.");

  const c = request.data?.contact || {};
  const name = String(c.name || "").trim();
  const email = String(c.email || "").trim().toLowerCase();
  const phone = String(c.phone || "").trim();
  const notes = String(request.data?.notes || c.notes || "").trim();
  const guests = Array.isArray(c.guests) ? c.guests.filter((g) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(g)) : [];
  const answers = c.answers && typeof c.answers === "object" ? c.answers : {};

  if (!name) throw new HttpsError("invalid-argument", "Your name is required.");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpsError("invalid-argument", "A valid email is required.");

  const { cfg, members, subAccount, resolvedAccountId } = await loadBookingCalendar(accountId, idOrSlug);

  const day = start.toLocaleDateString("en-CA", { timeZone: cfg.timezone || "UTC" });
  const fromMs = start.getTime() - DAY, toMs = start.getTime() + DAY;
  const { busy, booked } = await gather(resolvedAccountId, cfg, members, fromMs, toMs, { live: true });
  const slots = computeSlots(cfg, { members: members.map((m) => m.uid), busy, booked, range: { from: day, to: day } });
  const slot = slots.find((s) => new Date(s.start).getTime() === start.getTime());
  if (!slot) throw new HttpsError("failed-precondition", "That time slot is no longer available. Please select another time.");

  // Round robin member selection
  const recent = {};
  const since = Date.now() - 30 * DAY;
  try {
    const past = await db.collection("Appointment").where("sub_account_id", "==", resolvedAccountId).where("booking_calendar_id", "==", cfg.id).get();
    past.forEach((d) => {
      const a = d.data();
      if (a.status !== "cancelled" && new Date(a.created_at || 0).getTime() >= since) recent[a.owner_uid] = (recent[a.owner_uid] || 0) + 1;
    });
  } catch (err) {
    console.warn("[createPublicBooking] Error counting past appointments:", err.message);
  }

  const ownerUid = cfg.mode === "collective" ? members[0].uid : pickMember(slot.members, recent);
  const owner = members.find((m) => m.uid === ownerUid) || members[0];

  // Match or create Contact record
  let contact = null;
  try {
    contact = await cal.findContactByEmail(resolvedAccountId, email);
  } catch (err) {
    console.warn("[createPublicBooking] Error checking contact:", err.message);
  }

  if (!contact) {
    const [first, ...rest] = name.split(/\s+/).filter(Boolean);
    const ref = await db.collection("Contact").add({
      first_name: first || email.split("@")[0],
      last_name: rest.join(" "),
      email,
      phone: phone.slice(0, 40),
      status: "lead",
      source: "Public Booking",
      sub_account_id: resolvedAccountId,
      created_date: new Date().toISOString(),
      updated_date: new Date().toISOString()
    });
    contact = { id: ref.id, first_name: first || email.split("@")[0], last_name: rest.join(" "), email, phone };
  } else if (phone && !contact.phone) {
    await db.collection("Contact").doc(contact.id).update({ phone: phone.slice(0, 40) }).catch(() => {});
  }

  const now = new Date().toISOString();
  const apptTitle = `${cfg.name || "Meeting"} with ${name}`;
  const apptPayload = {
    title: apptTitle,
    description: notes.slice(0, 2000),
    location: cfg.location || "Video Call",
    start_time: slot.start,
    end_time: slot.end,
    duration_minutes: cfg.duration_minutes || 30,
    type: cfg.appointment_type || "meeting",
    status: "scheduled",
    contact_id: contact.id,
    contact_name: name,
    contact_email: email,
    contact_phone: phone,
    assigned_to: owner.email || "",
    owner_uid: owner.uid,
    source: "public_booking",
    booking_calendar_id: cfg.id,
    sub_account_id: resolvedAccountId,
    busy: true,
    guests,
    answers,
    created_at: now,
    updated_at: now
  };
  const apptRef = await db.collection("Appointment").add(apptPayload);

  // Activity log for contact timeline
  await db.collection("Activity").add({
    sub_account_id: resolvedAccountId,
    contact_id: contact.id,
    type: cfg.appointment_type === "phone" ? "call" : "meeting",
    title: `Booked: ${cfg.name || "Appointment"}`,
    description: `Scheduled for ${new Date(slot.start).toLocaleString()} with ${owner.name || owner.email || "team"}.`,
    created_at: now
  }).catch((e) => console.warn("[createPublicBooking] Activity log notice:", e.message));

  // Send confirmation email
  try {
    const { sendEmailInternal } = require("./email");
    const subName = subAccount?.name || subAccount?.business_name || "Our Team";
    const dateFormatted = new Date(slot.start).toLocaleString("en-US", {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short"
    });

    await sendEmailInternal({
      to: email,
      subject: `Confirmed: ${cfg.name || "Appointment"} on ${dateFormatted}`,
      text: `Hi ${name},\n\nYour appointment "${cfg.name || "Meeting"}" has been confirmed for ${dateFormatted}.\n\nLocation: ${cfg.location || "Video Call"}\nWith: ${owner.name || subName}\n\nWe look forward to meeting with you!`,
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px; background: #ffffff;">
          <h2 style="color: #0f172a; margin-top: 0;">Appointment Confirmed!</h2>
          <p style="color: #475569; font-size: 15px;">Hi <b>${name}</b>,</p>
          <p style="color: #475569; font-size: 15px;">Your meeting has been scheduled with <b>${owner.name || subName}</b>.</p>
          <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px; margin: 20px 0;">
            <p style="margin: 0 0 8px 0; font-size: 15px; color: #0f172a;"><b>Event:</b> ${cfg.name || "Meeting"}</p>
            <p style="margin: 0 0 8px 0; font-size: 15px; color: #0f172a;"><b>Date & Time:</b> ${dateFormatted}</p>
            <p style="margin: 0 0 8px 0; font-size: 15px; color: #0f172a;"><b>Duration:</b> ${cfg.duration_minutes || 30} minutes</p>
            <p style="margin: 0; font-size: 15px; color: #0f172a;"><b>Location / Format:</b> ${cfg.location || "Video Call"}</p>
          </div>
          <p style="color: #64748b; font-size: 13px; margin-top: 24px;">Need to reschedule or have questions? Simply reply to this email.</p>
        </div>
      `,
      subAccountId: resolvedAccountId
    }).catch((err) => console.warn("[createPublicBooking] Confirmation email send notice:", err.message));
  } catch (err) {
    console.warn("[createPublicBooking] Email error:", err.message);
  }

  return {
    success: true,
    appointment_id: apptRef.id,
    title: apptTitle,
    calendar_name: cfg.name,
    start: slot.start,
    end: slot.end,
    duration_minutes: cfg.duration_minutes || 30,
    location: cfg.location || "Video Call",
    assigned_to: owner.email || owner.uid,
    host_name: owner.name || owner.email || "Host",
    contact: {
      name,
      email,
      phone
    }
  };
});

// =========================================================================
// AUTHENTICATED ENDPOINTS (For internal CRM calendar view)
// =========================================================================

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

module.exports = {
  getBookingAvailability,
  createBooking,
  getPublicBookingCalendar,
  getPublicBookingAvailability,
  createPublicBooking,
  loadBookingCalendar,
  PRESET_CALENDARS
};
