/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/calendar/providers.js on 2026-11-29.
 * Pure logic shared with the Firebase calendars, so both compute slots / tokens / messages identically.
 * Update by copying the file again; do not edit the logic here. */
/**
 * Calendar provider adapters.
 *
 * Every provider is reduced to the same two shapes:
 *
 *   - an "external event" is mapped into the CRM's Appointment fields
 *     (title, description, location, start_time, end_time, type, status,
 *     contact_email, contact_name) plus identity fields the sync engine uses
 *     for de-duplication (external_id, external_updated, external_url).
 *   - Google Calendar (two-way) additionally maps an Appointment back into a
 *     Google event body.
 *
 * Capabilities per provider:
 *   google    pull + push (create / update / delete), incremental via syncToken
 *   calcom    pull only  (bookings made on your Cal.com page land in the CRM)
 *   calendly  pull only  (scheduled events + invitee made on Calendly land in the CRM)
 *
 * All network functions take an injectable `fetchImpl` so they can be unit
 * tested without hitting the real APIs.
 */

const { zonedToUtc, isValidTimeZone } = require("./availability.cjs"); // VPS: path

const GOOGLE_API = "https://www.googleapis.com/calendar/v3";
const CALCOM_API = "https://api.cal.com/v2";
const CALENDLY_API = "https://api.calendly.com";

class ProviderError extends Error {
  constructor(message, { status, code } = {}) {
    super(message);
    this.name = "ProviderError";
    this.status = status;
    this.code = code; // "auth" | "gone" | "rate_limited" | "provider"
  }
}

async function request(fetchImpl, url, { method = "GET", token, headers = {}, body } = {}) {
  const res = await fetchImpl(url, {
    method,
    headers: {
      Accept: "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const text = await res.text();
  let json = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    const msg = json?.error?.message || json?.message || json?.error || `HTTP ${res.status}`;
    const code =
      res.status === 401 || res.status === 403 ? "auth" : res.status === 410 ? "gone" : res.status === 429 ? "rate_limited" : "provider";
    throw new ProviderError(typeof msg === "string" ? msg : JSON.stringify(msg), { status: res.status, code });
  }
  return json;
}

function isoOrNull(v) {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// ---------------------------------------------------------------- Google ---

/**
 * Google all-day events use { date: "YYYY-MM-DD" } with an EXCLUSIVE end date. The date is a day in the calendar's
 * own zone (events.list sends it as `timeZone`): an IST holiday runs 00:00-24:00 IST. Without a zone it falls back
 * to UTC midnight (which put Indian all-day events at 5:30 AM and blocked 5:30 AM to 5:30 AM the next day).
 */
function googleTime(t, { isEnd = false, timeZone } = {}) {
  if (!t) return null;
  if (t.dateTime) return isoOrNull(t.dateTime);
  if (t.date) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t.date);
    const midnight = m && isValidTimeZone(timeZone)
      ? zonedToUtc(Number(m[1]), Number(m[2]), Number(m[3]), 0, 0, timeZone)
      : new Date(`${t.date}T00:00:00.000Z`).getTime();
    if (!Number.isFinite(midnight)) return null;
    // exclusive end -> last millisecond of the previous day
    return new Date(isEnd ? midnight - 1 : midnight).toISOString();
  }
  return null;
}

function mapGoogleEvent(ev, { timeZone } = {}) {
  if (!ev || !ev.id) return null;
  const cancelled = ev.status === "cancelled";
  const attendees = Array.isArray(ev.attendees) ? ev.attendees : [];
  const guests = attendees
    .filter((a) => a && a.email && !a.self && !a.resource && !/@resource\.calendar\.google\.com$/i.test(a.email))
    .map((a) => ({ email: String(a.email).toLowerCase(), name: a.displayName || "" }));
  const guest = guests[0] || null;
  const hasMeet = Boolean(ev.hangoutLink) || Boolean(ev.conferenceData?.entryPoints?.length);
  return {
    external_id: ev.id,
    external_updated: ev.updated || null,
    external_url: ev.htmlLink || null,
    cancelled,
    guests,
    fields: cancelled
      ? { status: "cancelled" }
      : {
          title: ev.summary || "(No title)",
          description: ev.description || "",
          location: ev.location || (hasMeet ? "Google Meet" : ""),
          start_time: googleTime(ev.start, { timeZone }),
          end_time: googleTime(ev.end, { isEnd: true, timeZone }) || googleTime(ev.start, { timeZone }),
          type: hasMeet ? "meeting" : ev.location ? "in_person" : "other",
          status: "scheduled",
          contact_email: guest ? guest.email : "",
          contact_name: guest ? guest.name : "",
          meeting_url: ev.hangoutLink || "",
          busy: ev.transparency !== "transparent", // Google "Free" events do not block availability
          all_day: Boolean(ev.start && ev.start.date),
        },
  };
}

function appointmentToGoogleEvent(appt) {
  const start = isoOrNull(appt.start_time);
  const end = isoOrNull(appt.end_time) || (start ? new Date(new Date(start).getTime() + 3600000).toISOString() : null);
  const body = {
    summary: appt.title || "Appointment",
    description: appt.description || "",
    location: appt.location || "",
    start: { dateTime: start },
    end: { dateTime: end },
    // Lets us recognise events that originated in the CRM.
    extendedProperties: { private: { nirantar_appointment_id: String(appt.id || "") } },
  };
  if (appt.status === "cancelled") body.status = "cancelled";
  const attendees = [];
  if (appt.contact_email) attendees.push({ email: appt.contact_email, displayName: appt.contact_name || undefined });
  if (Array.isArray(appt.guests)) {
    for (const g of appt.guests) {
      if (typeof g === "string" && g.trim() && g !== appt.contact_email) {
        attendees.push({ email: g.trim() });
      }
    }
  }
  if (attendees.length > 0) body.attendees = attendees;
  return body;
}

const google = {
  id: "google",
  label: "Google Calendar",
  twoWay: true,

  /** All calendars the user can see. Needs the calendar.calendarlist.readonly scope. */
  async listCalendars({ token, fetchImpl = fetch }) {
    const out = [];
    let pageToken;
    do {
      const q = new URLSearchParams({ maxResults: "250", minAccessRole: "reader" });
      if (pageToken) q.set("pageToken", pageToken);
      const page = await request(fetchImpl, `${GOOGLE_API}/users/me/calendarList?${q}`, { token });
      for (const c of page.items || []) {
        out.push({
          id: c.id,
          name: c.summaryOverride || c.summary || c.id,
          primary: Boolean(c.primary),
          writable: c.accessRole === "owner" || c.accessRole === "writer",
          color: c.backgroundColor || null,
        });
      }
      pageToken = page.nextPageToken;
    } while (pageToken);
    return out;
  },

  /**
   * Incremental pull. Returns { events, nextSyncToken, timeZone } (timeZone = the calendar's own zone, which dates of
   * all-day events are in: pass it to map). Throws code "gone" if the token is stale.
   */
  async pull({ token, syncToken, timeMin, timeMax, fetchImpl = fetch, calendarId = "primary" }) {
    const events = [];
    let pageToken;
    let nextSyncToken = null;
    let timeZone = null;
    do {
      const q = new URLSearchParams({ singleEvents: "true", maxResults: "250", showDeleted: "true" });
      if (syncToken) q.set("syncToken", syncToken);
      else {
        if (timeMin) q.set("timeMin", timeMin);
        if (timeMax) q.set("timeMax", timeMax);
      }
      if (pageToken) q.set("pageToken", pageToken);
      const page = await request(fetchImpl, `${GOOGLE_API}/calendars/${encodeURIComponent(calendarId)}/events?${q}`, { token });
      events.push(...(page.items || []));
      pageToken = page.nextPageToken;
      nextSyncToken = page.nextSyncToken || nextSyncToken;
      timeZone = page.timeZone || timeZone;
    } while (pageToken);
    return { events, nextSyncToken, timeZone };
  },

  async create({ token, appointment, fetchImpl = fetch, calendarId = "primary" }) {
    const body = appointmentToGoogleEvent(appointment);
    // Booking calendars with Google Meet as their video provider get a Meet link generated with the event.
    const wantsMeet = appointment.conference_provider === "google_meet" && !appointment.meeting_url;
    if (wantsMeet) {
      body.conferenceData = {
        createRequest: { requestId: `nirantar-${String(appointment.id || Date.now())}`.slice(0, 60), conferenceSolutionKey: { type: "hangoutsMeet" } },
      };
    }
    const qs = wantsMeet ? "?conferenceDataVersion=1&sendUpdates=none" : "";
    const ev = await request(fetchImpl, `${GOOGLE_API}/calendars/${encodeURIComponent(calendarId)}/events${qs}`, {
      method: "POST",
      token,
      body,
    });
    const meetingUrl = ev.hangoutLink || ev.conferenceData?.entryPoints?.find((p) => p.entryPointType === "video")?.uri || null;
    return { external_id: ev.id, external_updated: ev.updated, external_url: ev.htmlLink || null, meeting_url: meetingUrl };
  },

  async update({ token, externalId, appointment, fetchImpl = fetch, calendarId = "primary" }) {
    const ev = await request(
      fetchImpl,
      `${GOOGLE_API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(externalId)}`,
      { method: "PATCH", token, body: appointmentToGoogleEvent(appointment) }
    );
    return { external_id: ev.id, external_updated: ev.updated, external_url: ev.htmlLink || null };
  },

  async remove({ token, externalId, fetchImpl = fetch, calendarId = "primary" }) {
    try {
      await request(fetchImpl, `${GOOGLE_API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(externalId)}`, {
        method: "DELETE",
        token,
      });
    } catch (err) {
      // already gone is fine
      if (err.status !== 404 && err.status !== 410) throw err;
    }
  },

  map: mapGoogleEvent,
};


// --------------------------------------------------------------- Outlook ---

const GRAPH = "https://graph.microsoft.com/v1.0";
const GRAPH_UTC = { Prefer: 'outlook.timezone="UTC"' };
const graphIso = (dt) => (dt ? isoOrNull(/[zZ]|[+-]\d\d:\d\d$/.test(dt) ? dt : `${dt}Z`) : null);

function mapOutlookEvent(ev) {
  if (!ev || !ev.id) return null;
  const cancelled = ev.isCancelled === true;
  const guests = (ev.attendees || [])
    .filter((a) => a?.emailAddress?.address && a.type !== "resource")
    .map((a) => ({ email: String(a.emailAddress.address).toLowerCase(), name: a.emailAddress.name || "" }));
  const joinUrl = ev.onlineMeeting?.joinUrl || ev.onlineMeetingUrl || "";
  const allDay = ev.isAllDay === true;
  let end = graphIso(ev.end?.dateTime);
  if (allDay && end) end = new Date(new Date(end).getTime() - 1).toISOString(); // exclusive end
  return {
    external_id: ev.id,
    external_updated: ev.lastModifiedDateTime || null,
    external_url: ev.webLink || null,
    cancelled,
    guests,
    fields: cancelled
      ? { status: "cancelled" }
      : {
          title: ev.subject || "(No title)",
          description: ev.bodyPreview || "",
          location: ev.location?.displayName || joinUrl || "",
          start_time: graphIso(ev.start?.dateTime),
          end_time: end || graphIso(ev.start?.dateTime),
          type: joinUrl ? "meeting" : ev.location?.displayName ? "in_person" : "other",
          status: "scheduled",
          contact_email: guests[0]?.email || "",
          contact_name: guests[0]?.name || "",
          meeting_url: joinUrl,
          busy: ev.showAs !== "free", // Outlook "Show as: Free" does not block availability
          all_day: allDay,
        },
  };
}

function appointmentToOutlookEvent(appt) {
  const start = isoOrNull(appt.start_time);
  const end = isoOrNull(appt.end_time) || (start ? new Date(new Date(start).getTime() + 3600000).toISOString() : null);
  const body = {
    subject: appt.title || "Appointment",
    body: { contentType: "text", content: appt.description || "" },
    start: { dateTime: start ? start.replace("Z", "") : null, timeZone: "UTC" },
    end: { dateTime: end ? end.replace("Z", "") : null, timeZone: "UTC" },
    location: { displayName: appt.location || "" },
  };
  const attendees = [];
  if (appt.contact_email) {
    attendees.push({ emailAddress: { address: appt.contact_email, name: appt.contact_name || appt.contact_email }, type: "required" });
  }
  if (Array.isArray(appt.guests)) {
    for (const g of appt.guests) {
      if (typeof g === "string" && g.trim() && g !== appt.contact_email) {
        attendees.push({ emailAddress: { address: g.trim(), name: g.trim() }, type: "optional" });
      }
    }
  }
  if (attendees.length > 0) body.attendees = attendees;
  return body;
}

const outlook = {
  id: "outlook",
  label: "Outlook / Microsoft 365",
  twoWay: true,

  async listCalendars({ token, fetchImpl = fetch }) {
    const out = [];
    let next = `${GRAPH}/me/calendars?$top=100`;
    while (next) {
      const page = await request(fetchImpl, next, { token });
      for (const c of page.value || []) {
        out.push({ id: c.id, name: c.name || c.id, primary: c.isDefaultCalendar === true, writable: c.canEdit !== false, color: c.hexColor || null });
      }
      next = page["@odata.nextLink"] || null;
    }
    return out;
  },

  /** Graph calendarView has no tombstones, so this is a full window pull; the engine reconciles deletions. */
  async pull({ token, calendarId, timeMin, timeMax, fetchImpl = fetch }) {
    const cal = calendarId && calendarId !== "primary" ? `/me/calendars/${encodeURIComponent(calendarId)}` : "/me/calendar";
    const q = new URLSearchParams({ startDateTime: timeMin, endDateTime: timeMax, $top: "100" });
    let next = `${GRAPH}${cal}/calendarView?${q}`;
    const events = [];
    let pages = 0;
    while (next && pages < 30) {
      const page = await request(fetchImpl, next, { token, headers: GRAPH_UTC });
      events.push(...(page.value || []));
      next = page["@odata.nextLink"] || null;
      pages += 1;
    }
    return { events, nextSyncToken: null, complete: !next };
  },

  async create({ token, appointment, fetchImpl = fetch, calendarId }) {
    const cal = calendarId && calendarId !== "primary" ? `/me/calendars/${encodeURIComponent(calendarId)}` : "/me/calendar";
    const body = appointmentToOutlookEvent(appointment);
    // Booking calendars with Microsoft Teams as their video provider: Graph creates the Teams meeting with the event
    // (work / school Microsoft 365 accounts; personal Outlook.com accounts simply get no join link).
    if (appointment.conference_provider === "teams" && !appointment.meeting_url) {
      body.isOnlineMeeting = true;
      body.onlineMeetingProvider = "teamsForBusiness";
    }
    const ev = await request(fetchImpl, `${GRAPH}${cal}/events`, { method: "POST", token, headers: GRAPH_UTC, body });
    return { external_id: ev.id, external_updated: ev.lastModifiedDateTime, external_url: ev.webLink || null, meeting_url: ev.onlineMeeting?.joinUrl || null };
  },

  async update({ token, externalId, appointment, fetchImpl = fetch }) {
    const ev = await request(fetchImpl, `${GRAPH}/me/events/${encodeURIComponent(externalId)}`, {
      method: "PATCH",
      token,
      headers: GRAPH_UTC,
      body: appointmentToOutlookEvent(appointment),
    });
    return { external_id: ev.id, external_updated: ev.lastModifiedDateTime, external_url: ev.webLink || null };
  },

  async remove({ token, externalId, fetchImpl = fetch }) {
    try {
      await request(fetchImpl, `${GRAPH}/me/events/${encodeURIComponent(externalId)}`, { method: "DELETE", token });
    } catch (err) {
      if (err.status !== 404 && err.status !== 410) throw err;
    }
  },

  map: mapOutlookEvent,
};

// --------------------------------------------------------------- Cal.com ---

function mapCalcomBooking(b) {
  if (!b || (!b.uid && !b.id)) return null;
  const attendee = Array.isArray(b.attendees) && b.attendees.length ? b.attendees[0] : null;
  const status = String(b.status || "").toLowerCase();
  const cancelled = status === "cancelled" || status === "rejected";
  const url = b.meetingUrl || (typeof b.location === "string" && /^https?:\/\//.test(b.location) ? b.location : "");
  return {
    external_id: String(b.uid || b.id),
    external_updated: b.updatedAt || null,
    external_url: null,
    cancelled,
    fields: cancelled
      ? { status: "cancelled" }
      : {
          title: b.title || "Cal.com booking",
          description: b.description || "",
          location: url || (typeof b.location === "string" ? b.location : ""),
          start_time: isoOrNull(b.start || b.startTime),
          end_time: isoOrNull(b.end || b.endTime),
          type: url ? "meeting" : "other",
          status: status === "pending" || status === "unconfirmed" ? "scheduled" : "scheduled",
          contact_email: attendee?.email ? String(attendee.email).toLowerCase() : "",
          contact_name: attendee?.name || "",
          meeting_url: url,
        },
  };
}

const calcom = {
  id: "calcom",
  label: "Cal.com",
  twoWay: false,

  /** Validates the API key and returns the account's email/username. */
  async identify({ apiKey, fetchImpl = fetch }) {
    const me = await request(fetchImpl, `${CALCOM_API}/me`, {
      token: apiKey,
      headers: { "cal-api-version": "2024-08-13" },
    });
    const d = me?.data || {};
    return { email: String(d.email || "").toLowerCase(), displayName: d.name || d.username || "" };
  },

  async pull({ apiKey, timeMin, timeMax, fetchImpl = fetch }) {
    const events = [];
    const take = 100;
    for (let skip = 0; skip < 1000; skip += take) {
      const q = new URLSearchParams({ take: String(take), skip: String(skip), sortStart: "asc" });
      if (timeMin) q.set("afterStart", timeMin);
      if (timeMax) q.set("beforeEnd", timeMax);
      const page = await request(fetchImpl, `${CALCOM_API}/bookings?${q}`, {
        token: apiKey,
        headers: { "cal-api-version": "2024-08-13" },
      });
      const rows = Array.isArray(page?.data) ? page.data : [];
      events.push(...rows);
      if (rows.length < take) break;
    }
    return { events };
  },

  map: mapCalcomBooking,
};

// -------------------------------------------------------------- Calendly ---

function mapCalendlyEvent(ev, invitee) {
  if (!ev || !ev.uri) return null;
  const id = String(ev.uri).split("/").pop();
  const cancelled = ev.status === "canceled" || invitee?.status === "canceled";
  const loc = ev.location || {};
  const url = loc.join_url || (typeof loc.location === "string" && /^https?:\/\//.test(loc.location) ? loc.location : "");
  const phone = loc.type === "outbound_call" || loc.type === "inbound_call";
  return {
    external_id: id,
    external_updated: ev.updated_at || null,
    external_url: null,
    cancelled,
    fields: cancelled
      ? { status: "cancelled" }
      : {
          title: ev.name || "Calendly meeting",
          description: "",
          location: url || (typeof loc.location === "string" ? loc.location : ""),
          start_time: isoOrNull(ev.start_time),
          end_time: isoOrNull(ev.end_time),
          type: phone ? "call" : url ? "meeting" : loc.type === "physical" ? "in_person" : "other",
          status: "scheduled",
          contact_email: invitee?.email ? String(invitee.email).toLowerCase() : "",
          contact_name: invitee?.name || "",
          meeting_url: url,
        },
  };
}

const calendly = {
  id: "calendly",
  label: "Calendly",
  twoWay: false,

  /** Validates the personal access token; returns identity + the user URI needed for listing. */
  async identify({ apiKey, fetchImpl = fetch }) {
    const me = await request(fetchImpl, `${CALENDLY_API}/users/me`, { token: apiKey });
    const r = me?.resource || {};
    return { email: String(r.email || "").toLowerCase(), displayName: r.name || "", userUri: r.uri || "" };
  },

  async pull({ apiKey, userUri, timeMin, timeMax, fetchImpl = fetch, maxInviteeLookups = 150 }) {
    const out = [];
    let next = `${CALENDLY_API}/scheduled_events?${new URLSearchParams({
      user: userUri,
      count: "100",
      sort: "start_time:asc",
      ...(timeMin ? { min_start_time: timeMin } : {}),
      ...(timeMax ? { max_start_time: timeMax } : {}),
    })}`;
    let pages = 0;
    while (next && pages < 10) {
      const page = await request(fetchImpl, next, { token: apiKey });
      for (const ev of page.collection || []) out.push(ev);
      next = page.pagination?.next_page || null;
      pages += 1;
    }
    // Invitee (the lead) lives on a sub-resource: one call per event, capped.
    let lookups = 0;
    const events = [];
    for (const ev of out) {
      let invitee = null;
      if (ev.status !== "canceled" && lookups < maxInviteeLookups) {
        lookups += 1;
        try {
          const inv = await request(fetchImpl, `${ev.uri}/invitees?count=1`, { token: apiKey });
          invitee = inv.collection?.[0] || null;
        } catch (err) {
          if (err.code === "auth") throw err; // a real auth problem should surface
        }
      }
      events.push({ event: ev, invitee });
    }
    return { events };
  },

  map: (row) => mapCalendlyEvent(row.event, row.invitee),
};

const PROVIDERS = { google, outlook, calcom, calendly };

module.exports = {
  PROVIDERS,
  ProviderError,
  google,
  outlook,
  calcom,
  calendly,
  // exported for tests
  mapGoogleEvent,
  mapCalcomBooking,
  mapCalendlyEvent,
  mapOutlookEvent,
  appointmentToOutlookEvent,
  appointmentToGoogleEvent,
  googleTime,
};
