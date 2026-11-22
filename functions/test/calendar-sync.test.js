// Run with: cd functions && node --test test/calendar-sync.test.js
const test = require("node:test");
const assert = require("node:assert");
const P = require("../src/calendar/providers");
const { contentHash, decidePush } = require("../src/calendarSync");

const jsonRes = (status, body) => ({ ok: status < 400, status, text: async () => (body === null ? "" : JSON.stringify(body)) });

test("google: maps timed event, guest and Meet link", () => {
  const m = P.mapGoogleEvent({
    id: "g1", updated: "2026-11-01T10:00:00Z", summary: "Demo", hangoutLink: "https://meet.google.com/x",
    start: { dateTime: "2026-11-05T10:00:00+05:30" }, end: { dateTime: "2026-11-05T10:30:00+05:30" },
    attendees: [{ email: "me@x.com", self: true }, { email: "Lead@Y.com", displayName: "Lead" }],
  });
  assert.equal(m.external_id, "g1");
  assert.equal(m.fields.start_time, "2026-11-05T04:30:00.000Z");
  assert.equal(m.fields.contact_email, "lead@y.com");
  assert.equal(m.fields.type, "meeting");
});

test("google: all-day end date is exclusive; cancelled maps to status only", () => {
  const m = P.mapGoogleEvent({ id: "g2", summary: "Off", start: { date: "2026-11-05" }, end: { date: "2026-11-06" } });
  assert.equal(m.fields.end_time, "2026-11-05T23:59:59.999Z");
  const c = P.mapGoogleEvent({ id: "g3", status: "cancelled" });
  assert.equal(c.cancelled, true);
  assert.deepEqual(c.fields, { status: "cancelled" });
});

test("google: appointment -> event carries CRM id for de-dup", () => {
  const ev = P.appointmentToGoogleEvent({ id: "A1", title: "T", start_time: "2026-11-05T04:30:00.000Z", contact_email: "a@b.com" });
  assert.equal(ev.extendedProperties.private.nirantar_appointment_id, "A1");
  assert.equal(ev.end.dateTime, "2026-11-05T05:30:00.000Z"); // default 1h
  assert.equal(ev.attendees[0].email, "a@b.com");
});

test("calcom: maps booking, cancelled and attendee", () => {
  const m = P.mapCalcomBooking({ uid: "u1", title: "Intro", status: "accepted", start: "2026-11-05T10:00:00Z", end: "2026-11-05T10:15:00Z", meetingUrl: "https://cal.com/video/u1", attendees: [{ name: "Ann", email: "ANN@z.com" }] });
  assert.equal(m.fields.contact_email, "ann@z.com");
  assert.equal(m.fields.type, "meeting");
  assert.equal(P.mapCalcomBooking({ uid: "u2", status: "cancelled" }).cancelled, true);
});

test("calendly: maps event + invitee; id from uri", () => {
  const m = P.mapCalendlyEvent(
    { uri: "https://api.calendly.com/scheduled_events/E1", name: "30 Min", status: "active", start_time: "2026-11-05T10:00:00Z", end_time: "2026-11-05T10:30:00Z", location: { type: "zoom", join_url: "https://zoom.us/j/1" } },
    { name: "Bob", email: "bob@q.com" }
  );
  assert.equal(m.external_id, "E1");
  assert.equal(m.fields.contact_name, "Bob");
  assert.equal(m.fields.location, "https://zoom.us/j/1");
});

test("calendly pull: paginates and fetches invitees", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes("/scheduled_events?")) return jsonRes(200, { collection: [{ uri: "https://api.calendly.com/scheduled_events/E1", status: "active" }], pagination: { next_page: null } });
    return jsonRes(200, { collection: [{ email: "b@q.com", name: "B" }] });
  };
  const { events } = await P.calendly.pull({ apiKey: "k", userUri: "https://api.calendly.com/users/U", fetchImpl });
  assert.equal(events.length, 1);
  assert.equal(events[0].invitee.email, "b@q.com");
  assert.ok(calls[0].includes("user="));
});

test("google pull: 410 surfaces as code gone; 401 as auth", async () => {
  await assert.rejects(P.google.pull({ token: "t", syncToken: "s", fetchImpl: async () => jsonRes(410, { error: { message: "gone" } }) }), (e) => e.code === "gone");
  await assert.rejects(P.google.pull({ token: "t", fetchImpl: async () => jsonRes(401, { error: { message: "no" } }) }), (e) => e.code === "auth");
});

test("google remove: 404 is treated as already deleted", async () => {
  await P.google.remove({ token: "t", externalId: "x", fetchImpl: async () => jsonRes(404, { error: { message: "nf" } }) });
});

test("contentHash ignores irrelevant fields and timezone formatting", () => {
  const a = { title: "A", start_time: "2026-11-05T04:30:00.000Z", end_time: "2026-11-05T05:00:00.000Z" };
  assert.equal(contentHash(a), contentHash({ ...a, start_time: "2026-11-05T10:00:00+05:30", contact_name: "zzz" }));
  assert.notEqual(contentHash(a), contentHash({ ...a, title: "B" }));
});

test("decidePush: create / update / skip-when-synced / read-only / delete", () => {
  const base = { title: "A", start_time: "2026-11-05T04:30:00.000Z", end_time: "2026-11-05T05:00:00.000Z", owner_uid: "u1", sub_account_id: "s" };
  assert.equal(decidePush(null, base).action, "create");
  assert.equal(decidePush(base, { ...base, external_id: "g", external_provider: "google", title: "B", sync_hash: contentHash(base) }).action, "update");
  const synced = { ...base, external_id: "g", external_provider: "google" };
  assert.equal(decidePush(synced, { ...synced, sync_hash: contentHash(synced) }).action, "none");
  assert.equal(decidePush(null, { ...base, source: "calendly", external_provider: "calendly" }).action, "none");
  assert.equal(decidePush(null, { ...base, sync_to_google: false }).action, "none");
  assert.equal(decidePush({ ...synced, external_connection_id: "c" }, null).action, "delete");
  assert.equal(decidePush(base, null).action, "none");
});

// ---------------------------------------------------------- GHL parity ---
const A = require("../src/calendar/availability");

test("outlook: maps event, Show-as-Free, all-day exclusive end, cancelled", () => {
  const m = P.mapOutlookEvent({
    id: "o1", subject: "Call", lastModifiedDateTime: "2026-11-01T00:00:00Z", showAs: "free",
    start: { dateTime: "2026-11-05T10:00:00.0000000", timeZone: "UTC" }, end: { dateTime: "2026-11-05T10:30:00.0000000", timeZone: "UTC" },
    attendees: [{ type: "required", emailAddress: { address: "Lead@X.com", name: "Lead" } }],
    onlineMeeting: { joinUrl: "https://teams.microsoft.com/l/1" },
  });
  assert.equal(m.fields.start_time, "2026-11-05T10:00:00.000Z");
  assert.equal(m.fields.busy, false);
  assert.equal(m.fields.contact_email, "lead@x.com");
  assert.equal(m.fields.type, "meeting");
  const ad = P.mapOutlookEvent({ id: "o2", isAllDay: true, start: { dateTime: "2026-11-05T00:00:00.0000000" }, end: { dateTime: "2026-11-06T00:00:00.0000000" } });
  assert.equal(ad.fields.end_time, "2026-11-05T23:59:59.999Z");
  assert.equal(ad.fields.all_day, true);
  assert.equal(P.mapOutlookEvent({ id: "o3", isCancelled: true }).cancelled, true);
});

test("google: transparency=transparent is Free; resource rooms are not guests", () => {
  const m = P.mapGoogleEvent({
    id: "g9", summary: "x", transparency: "transparent", start: { date: "2026-11-05" }, end: { date: "2026-11-06" },
    attendees: [{ email: "room@resource.calendar.google.com", resource: true }, { email: "a@b.com" }],
  });
  assert.equal(m.fields.busy, false);
  assert.equal(m.fields.all_day, true);
  assert.deepEqual(m.guests.map((g) => g.email), ["a@b.com"]);
});

test("google listCalendars + outlook listCalendars", async () => {
  const g = await P.google.listCalendars({ token: "t", fetchImpl: async () => jsonRes(200, { items: [{ id: "primary@x.com", summary: "Me", primary: true, accessRole: "owner" }, { id: "team", summary: "Team", accessRole: "reader" }] }) });
  assert.equal(g[0].writable, true);
  assert.equal(g[1].writable, false);
  const o = await P.outlook.listCalendars({ token: "t", fetchImpl: async () => jsonRes(200, { value: [{ id: "c1", name: "Calendar", isDefaultCalendar: true, canEdit: true }] }) });
  assert.equal(o[0].primary, true);
});

test("outlook push body uses UTC; decidePush accepts outlook, ignores calendly", () => {
  const b = P.appointmentToOutlookEvent({ title: "T", start_time: "2026-11-05T04:30:00.000Z", end_time: "2026-11-05T05:00:00.000Z", contact_email: "a@b.com" });
  assert.equal(b.start.dateTime, "2026-11-05T04:30:00.000");
  assert.equal(b.start.timeZone, "UTC");
  const base = { title: "A", start_time: "2026-11-05T04:30:00.000Z", end_time: "2026-11-05T05:00:00.000Z", owner_uid: "u1" };
  assert.equal(decidePush(null, { ...base, external_provider: "outlook", external_id: "o1" }).action, "update");
  assert.equal(decidePush({ ...base, external_provider: "outlook", external_id: "o1", external_connection_id: "c" }, null).action, "delete");
});

test("availability: hours, timezone, buffers, notice, busy, free events do not block", () => {
  const cfg = { timezone: "Asia/Kolkata", duration_minutes: 30, buffer_after: 15, min_notice_minutes: 0, max_days_ahead: 3650,
    hours: { thu: [{ start: "10:00", end: "12:00" }] } };
  const now = Date.parse("2026-11-01T00:00:00Z");
  const range = { from: "2026-11-05", to: "2026-11-05" }; // a Thursday
  const open = A.computeSlots(cfg, { members: ["u1"], range, now });
  assert.equal(open.length, 4);
  assert.equal(open[0].start, "2026-11-05T04:30:00.000Z"); // 10:00 IST
  // busy 10:30-11:00 IST blocks 10:30, and 10:00 because its 15 min after-buffer runs into it; 11:00 is free
  const busy = { u1: [{ start: Date.parse("2026-11-05T05:00:00Z"), end: Date.parse("2026-11-05T05:30:00Z") }] };
  const slots = A.computeSlots(cfg, { members: ["u1"], range, now, busy });
  assert.deepEqual(slots.map((s) => s.start.slice(11, 16)), ["05:30", "06:00"]);
  // Free events (busy:false) never reach the engine
  assert.equal(A.busyFromAppointments([{ start_time: "2026-11-05T05:00:00Z", end_time: "2026-11-05T05:30:00Z", busy: false }]).length, 0);
  assert.equal(A.busyFromAppointments([{ start_time: "2026-11-05T05:00:00Z", status: "cancelled" }]).length, 0);
  assert.equal(A.busyFromAppointments([{ start_time: "2026-11-05T00:00:00Z", end_time: "2026-11-05T23:59:00Z", all_day: true }], { allDayBlocks: false }).length, 0);
});

test("availability: min notice, daily limit, round robin and collective", () => {
  const cfg = { timezone: "UTC", duration_minutes: 60, min_notice_minutes: 120, max_days_ahead: 3650, max_per_day: 1, hours: { fri: [{ start: "09:00", end: "12:00" }] } };
  const now = Date.parse("2026-11-06T08:00:00Z"); // Friday 08:00 UTC
  const range = { from: "2026-11-06", to: "2026-11-06" };
  assert.deepEqual(A.computeSlots(cfg, { members: ["u1"], range, now }).map((s) => s.start.slice(11, 16)), ["10:00", "11:00"]); // 09:00 inside notice
  assert.equal(A.computeSlots(cfg, { members: ["u1"], range, now, booked: { u1: { "2026-11-06": 1 } } }).length, 0);
  const busy = { u1: [{ start: Date.parse("2026-11-06T10:00:00Z"), end: Date.parse("2026-11-06T11:00:00Z") }], u2: [] };
  const rr = A.computeSlots({ ...cfg, max_per_day: 0 }, { members: ["u1", "u2"], range, now, busy });
  assert.deepEqual(rr[0].members, ["u2"]); // u1 busy at 10:00, round robin still offers it via u2
  const col = A.computeSlots({ ...cfg, max_per_day: 0, mode: "collective" }, { members: ["u1", "u2"], range, now, busy });
  assert.deepEqual(col.map((s) => s.start.slice(11, 16)), ["11:00"]); // both must be free
  assert.equal(A.pickMember(["b", "a"], { a: 3, b: 1 }), "b");
  assert.equal(A.pickMember(["b", "a"], {}), "a");
});

test("availability: DST-safe zone conversion", () => {
  // New York 09:00 on 2026-03-08 is EST (UTC-5) before the 02:00 spring-forward, 2026-03-09 is EDT (UTC-4)
  assert.equal(new Date(A.zonedToUtc(2026, 3, 8, 9, 0, "America/New_York")).toISOString(), "2026-03-08T13:00:00.000Z");
  assert.equal(new Date(A.zonedToUtc(2026, 3, 9, 9, 0, "America/New_York")).toISOString(), "2026-03-09T13:00:00.000Z");
});

test("presets: PRESET_CALENDARS definitions are valid and generate slots", () => {
  const { PRESET_CALENDARS } = require("../src/calendarBooking");
  assert.ok(PRESET_CALENDARS["15-min-discovery"]);
  assert.ok(PRESET_CALENDARS["30-min-demo"]);
  assert.ok(PRESET_CALENDARS["45-min-strategy"]);
  assert.ok(PRESET_CALENDARS["vip-consultation"]);

  const preset = PRESET_CALENDARS["30-min-demo"];
  assert.equal(preset.duration_minutes, 30);
  assert.equal(preset.slot_interval_minutes, 30);

  const now = Date.parse("2026-11-06T08:00:00Z");
  const slots = A.computeSlots(
    {
      ...preset,
      timezone: "UTC",
      hours: { fri: [{ start: "09:00", end: "11:00" }] }
    },
    { members: ["u1"], range: { from: "2026-11-06", to: "2026-11-06" }, now }
  );
  // min_notice is 120m (so earliest is 10:00). 10:00 to 11:00 with 30m dur + 10m buffer after gives 1 slot at 10:00
  assert.ok(slots.length > 0);
  assert.equal(slots[0].start, "2026-11-06T10:00:00.000Z");
});

// docs/audit/CALENDARS_SWEEP_2026-11-22.md (C8): an all-day Google event is that day in the calendar's own zone.
test("google: all-day events are anchored to the calendar's time zone, not UTC midnight", async () => {
  const m = P.mapGoogleEvent({ id: "g9", summary: "Diwali", start: { date: "2026-11-25" }, end: { date: "2026-11-26" } }, { timeZone: "Asia/Kolkata" });
  assert.equal(m.fields.start_time, "2026-11-24T18:30:00.000Z"); // 00:00 IST
  assert.equal(m.fields.end_time, "2026-11-25T18:29:59.999Z"); // 23:59:59.999 IST
  assert.equal(m.fields.all_day, true);
  // Without a zone (older callers) it stays UTC midnight.
  assert.equal(P.mapGoogleEvent({ id: "g8", start: { date: "2026-11-25" }, end: { date: "2026-11-26" } }).fields.start_time, "2026-11-25T00:00:00.000Z");
  // pull hands back the calendar's zone (Google sends it with every events page).
  const fetchImpl = async () => jsonRes(200, { timeZone: "Asia/Kolkata", items: [], nextSyncToken: "s" });
  const pulled = await P.google.pull({ token: "t", fetchImpl });
  assert.equal(pulled.timeZone, "Asia/Kolkata");
});
