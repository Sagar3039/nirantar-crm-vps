/**
 * Booking calendars: availability engine (member schedules, overrides, seats, round robin),
 * pure helpers (schedule conversion, intake answers, manage tokens, reminders, .ics) and the
 * public booking / self-service callables end to end on an in-memory Firestore.
 * Run with: cd functions && node --test test/calendars-booking.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

// ---------------------------------------------------------------- fake Firestore (merge + ranges) ----
const store = new Map();
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
function deepMerge(a, b) {
  const out = isObj(a) ? clone(a) : {};
  for (const [k, v] of Object.entries(b)) out[k] = isObj(v) && isObj(out[k]) ? deepMerge(out[k], v) : clone(v);
  return out;
}
function applyDotted(cur, upd) {
  const out = clone(cur);
  for (const [k, v] of Object.entries(upd)) {
    const parts = k.split(".");
    let t = out;
    for (let i = 0; i < parts.length - 1; i++) t = t[parts[i]] = isObj(t[parts[i]]) ? t[parts[i]] : {};
    t[parts[parts.length - 1]] = clone(v);
  }
  return out;
}
let auto = 0;
function ref(coll, id) {
  const key = `${coll}/${id}`;
  return {
    id,
    async get() { return { id, exists: store.has(key), data: () => clone(store.get(key)) }; },
    async set(data, opts) { store.set(key, opts?.merge && store.has(key) ? deepMerge(store.get(key), data) : clone(data)); },
    async update(upd) { if (!store.has(key)) throw new Error("not found"); store.set(key, applyDotted(store.get(key), upd)); },
  };
}
function q(coll, filters = [], lim = Infinity) {
  return {
    where: (f, op, v) => q(coll, [...filters, [f, op, v]], lim),
    limit: (n) => q(coll, filters, n),
    async get() {
      const docs = [];
      for (const [key, data] of store) {
        if (!key.startsWith(`${coll}/`)) continue;
        const ok = filters.every(([f, op, v]) => {
          const x = data[f];
          if (op === "==") return x === v;
          if (op === ">=") return x != null && x >= v;
          if (op === "<=") return x != null && x <= v;
          return false;
        });
        if (ok) docs.push({ id: key.slice(coll.length + 1), data: () => clone(data) });
      }
      const d = docs.slice(0, lim);
      return { docs: d, empty: !d.length, size: d.length, forEach: (fn) => d.forEach(fn) };
    },
  };
}
const fakeDb = {
  collection: (coll) => ({
    doc: (id) => ref(coll, id === undefined ? `auto${++auto}` : id),
    where: (...a) => q(coll).where(...a),
    async add(data) { const id = `auto${++auto}`; store.set(`${coll}/${id}`, clone(data)); return { id }; },
  }),
  async getAll(...refs) { return Promise.all(refs.map((r) => r.get())); },
  async runTransaction(fn) { return fn({ get: (r) => r.get(), set: (r, d, o) => r.set(d, o), update: (r, u) => r.update(u) }); },
};
function stub(rel, exports_) {
  const abs = require.resolve(path.join(__dirname, rel));
  require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exports_ };
}
const sent = { email: [], sms: [], pushes: [] };
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });
stub("../src/mailbox.js", { MAILBOX_SECRETS: [] });
stub("../src/email.js", { sendEmailInternal: async (m) => { if (sent.failEmail) throw new Error("SendGrid: Maximum credits exceeded"); sent.email.push(m); return { ok: true }; } });
stub("../src/twilioMessaging.js", { deliverSms: async (acc, m) => { sent.sms.push({ acc, ...m }); return { sid: "SM1" }; } });
stub("../src/calendarSync.js", {
  OAUTH_PROVIDERS: new Set(["google", "outlook"]),
  connectionId: (u, a, p) => `${u}_${a}_${p}`,
  loadConnection: async () => null,
  getAccessToken: async () => "t",
  readCalendarIds: () => ["primary"],
  findContactByEmail: async (acc, email) => {
    const s = await fakeDb.collection("Contact").where("sub_account_id", "==", acc).where("email", "==", email).get();
    return s.empty ? null : { id: s.docs[0].id, ...s.docs[0].data() };
  },
  pushAppointment: async (event) => { sent.pushes.push(event.params.docId); },
});

const A = require("../src/calendar/availability");
const core = require("../src/calendar/bookingCore");
const booking = require("../src/calendarBooking");
const { runReminderSweep } = require("../src/calendar/reminders");

// ---------------------------------------------------------------- pure: schedules ----
test("schedule docs from the Availability tab convert to engine hours (12h -> 24h, overrides, zone)", () => {
  assert.equal(core.parseScheduleTimezone("GMT-05:00 America/New_York (EST)"), "America/New_York");
  assert.equal(core.parseScheduleTimezone("GMT+05:30 Asia/Kolkata (IST)"), "Asia/Kolkata");
  assert.equal(core.parseScheduleTimezone("GMT+00:00 UTC (UTC)"), "UTC");
  assert.equal(core.to24h("08:30 AM"), "08:30");
  assert.equal(core.to24h("12:00 PM"), "12:00");
  assert.equal(core.to24h("12:00 AM"), "00:00");
  assert.equal(core.to24h("05:00 PM"), "17:00");
  const eng = core.scheduleDocToEngine({
    timezone: "GMT+05:30 Asia/Kolkata (IST)",
    weekly_hours: { Mon: { enabled: true, slots: [{ start: "09:00 AM", end: "01:00 PM" }, { start: "02:00 PM", end: "06:00 PM" }] }, Tue: { enabled: false, slots: [{ start: "09:00 AM", end: "05:00 PM" }] } },
    date_specific_hours: [{ date: "2026-12-25", unavailable: true }, { date: "2026-12-24", unavailable: false, startTime: "10:00 AM", endTime: "12:00 PM" }],
  });
  assert.equal(eng.timezone, "Asia/Kolkata");
  assert.deepEqual(eng.hours.mon, [{ start: "09:00", end: "13:00" }, { start: "14:00", end: "18:00" }]);
  assert.deepEqual(eng.hours.tue, []);
  assert.deepEqual(eng.overrides["2026-12-25"], []);
  assert.deepEqual(eng.overrides["2026-12-24"], [{ start: "10:00", end: "12:00" }]);
});

// ---------------------------------------------------------------- engine ----
const NOW = Date.parse("2026-11-30T00:00:00Z"); // Monday 2026-11-30
const day = { from: "2026-12-01", to: "2026-12-01" }; // Tuesday

test("engine: each member's own schedule + zone; round robin = union, collective = intersection", () => {
  const cfg = {
    timezone: "UTC", duration_minutes: 60, min_notice_minutes: 0,
    memberSchedules: {
      a: { timezone: "UTC", hours: { tue: [{ start: "09:00", end: "12:00" }] } },
      b: { timezone: "Asia/Kolkata", hours: { tue: [{ start: "16:30", end: "18:30" }] } }, // 11:00-13:00 UTC
    },
  };
  const rr = A.computeSlots(cfg, { members: ["a", "b"], range: day, now: NOW });
  assert.deepEqual(rr.map((s) => s.start.slice(11, 16)), ["09:00", "10:00", "11:00", "12:00"]);
  assert.deepEqual(rr.find((s) => s.start.includes("T11:00")).members.sort(), ["a", "b"]);
  const col = A.computeSlots({ ...cfg, mode: "collective" }, { members: ["a", "b"], range: day, now: NOW });
  assert.deepEqual(col.map((s) => s.start.slice(11, 16)), ["11:00"]);
});

test("engine: date overrides replace or block a day; busy + buffers remove slots", () => {
  const sched = { timezone: "UTC", hours: { tue: [{ start: "09:00", end: "12:00" }] }, overrides: { "2026-12-01": [{ start: "14:00", end: "16:00" }] } };
  const cfg = { timezone: "UTC", duration_minutes: 30, min_notice_minutes: 0, buffer_after: 15, memberSchedules: { a: sched } };
  let s = A.computeSlots(cfg, { members: ["a"], range: day, now: NOW });
  assert.deepEqual(s.map((x) => x.start.slice(11, 16)), ["14:00", "14:30", "15:00", "15:30"]);
  s = A.computeSlots(cfg, { members: ["a"], range: day, now: NOW, busy: { a: [{ start: Date.parse("2026-12-01T15:00:00Z"), end: Date.parse("2026-12-01T15:30:00Z") }] } });
  assert.deepEqual(s.map((x) => x.start.slice(11, 16)), ["14:00", "15:30"]); // 14:30 slot + 15m buffer hits 15:00
  const blocked = A.computeSlots({ ...cfg, memberSchedules: { a: { ...sched, overrides: { "2026-12-01": [] } } } }, { members: ["a"], range: day, now: NOW });
  assert.equal(blocked.length, 0);
});

test("engine: seats per slot and equal distribution", () => {
  const cfg = { timezone: "UTC", duration_minutes: 60, min_notice_minutes: 0, hours: { tue: [{ start: "09:00", end: "11:00" }] }, seats_per_slot: 3 };
  const s = A.computeSlots(cfg, { members: ["a"], range: day, now: NOW, seatsTaken: { "2026-12-01T09:00:00.000Z": 3, "2026-12-01T10:00:00.000Z": 1 } });
  assert.deepEqual(s.map((x) => [x.start.slice(11, 16), x.seats_left]), [["10:00", 2]]);

  const rr = { timezone: "UTC", duration_minutes: 60, min_notice_minutes: 0, round_robin_strategy: "equal_distribution",
    memberSchedules: { a: { timezone: "UTC", hours: { tue: [{ start: "09:00", end: "10:00" }] } }, b: { timezone: "UTC", hours: { tue: [{ start: "10:00", end: "11:00" }] } } } };
  const eq = A.computeSlots(rr, { members: ["a", "b"], range: day, now: NOW, recentCounts: { a: 3, b: 1 } });
  assert.deepEqual(eq.map((x) => [x.start.slice(11, 16), x.members]), [["10:00", ["b"]]]);
  const fallback = A.computeSlots(rr, { members: ["a", "b"], range: day, now: NOW, recentCounts: { a: 3, b: 1 }, busy: { b: [{ start: Date.parse("2026-12-01T10:00:00Z"), end: Date.parse("2026-12-01T11:00:00Z") }] } });
  assert.deepEqual(fallback.map((x) => x.start.slice(11, 16)), ["09:00"]); // b has nothing -> everyone
  assert.equal(A.pickMember(["a", "b"], { a: 0, b: 5 }, { strategy: "availability", priorities: { b: 9, a: 1 } }), "b");
  assert.equal(A.pickMember(["a", "b"], { a: 0, b: 5 }, { strategy: "equal_distribution", priorities: { b: 9, a: 1 } }), "a");
});

// ---------------------------------------------------------------- pure: form, tokens, reminders, ics ----
test("intake answers: required, types, select options, consent and contact field mapping", () => {
  const fields = core.normalizeFormFields([
    { id: "company", label: "Company", required: true, map_to: "cf123" },
    { id: "size", label: "Team size", type: "select", options: ["1-10", "11-50"] },
    { id: "agree", label: "Agree", type: "checkbox" },
    { label: "" },
  ]);
  assert.equal(fields.length, 3);
  let r = core.validateAnswers(fields, { size: "1-10" });
  assert.match(r.errors[0], /Company/);
  r = core.validateAnswers(fields, { company: "Acme", size: "999", extra: "x" });
  assert.match(r.errors[0], /options/);
  r = core.validateAnswers(fields, { company: "Acme", size: "11-50", agree: true }, { consentRequired: true, consentGiven: false });
  assert.match(r.errors[0], /consent/);
  r = core.validateAnswers(fields, { company: "Acme", size: "11-50", agree: "true", extra: "x" });
  assert.deepEqual(r, { answers: { company: "Acme", size: "11-50", agree: true }, errors: [] });
  assert.deepEqual(core.contactFieldPatch(fields, r.answers), { "custom_fields.cf123": "Acme" });
});

test("manage tokens: deterministic, verified against the stored hash, tamper-proof", () => {
  const t = core.signManageToken("k".repeat(32), "appt1", "nonce1");
  assert.equal(t, core.signManageToken("k".repeat(32), "appt1", "nonce1"));
  assert.equal(core.parseManageToken(t).appointmentId, "appt1");
  const h = core.hashToken(t);
  assert.ok(core.tokenMatches(t, h));
  assert.ok(!core.tokenMatches(`${t.slice(0, -1)}${t.endsWith("A") ? "B" : "A"}`, h));
  assert.ok(!core.tokenMatches(core.signManageToken("x".repeat(32), "appt1", "nonce1"), h));
  assert.equal(core.parseManageToken("../etc"), null);
});

test("reminders: due offsets skip ones before the booking, sent ones and cancelled appointments", () => {
  const start = Date.parse("2026-12-02T10:00:00Z");
  const appt = { start_time: new Date(start).toISOString(), created_at: "2026-11-25T00:00:00Z", status: "scheduled", reminders_sent: {} };
  assert.deepEqual(core.dueReminderOffsets(appt, [1440, 60], start - 1440 * 60000 + 1000), [1440]);
  assert.deepEqual(core.dueReminderOffsets({ ...appt, reminders_sent: { 1440: "x" } }, [1440, 60], start - 30 * 60000), [60]);
  assert.deepEqual(core.dueReminderOffsets(appt, [1440, 60], start - 30 * 60000), [60]); // both due -> only the closest
  assert.deepEqual(core.dueReminderOffsets({ ...appt, created_at: new Date(start - 120 * 60000).toISOString() }, [1440, 60], start - 1300 * 60000), []);
  assert.deepEqual(core.dueReminderOffsets({ ...appt, status: "cancelled" }, [60], start - 30 * 60000), []);
});

test(".ics output has the event fields escaped", () => {
  const ics = core.buildIcs({ uid: "a1", start: "2026-12-01T10:00:00.000Z", end: "2026-12-01T10:30:00.000Z", title: "Demo, call; now", location: "Room 1", now: 0 });
  assert.match(ics, /DTSTART:20261201T100000Z/);
  assert.match(ics, /SUMMARY:Demo\\, call\\; now/);
  assert.match(ics, /BEGIN:VEVENT[\s\S]*END:VCALENDAR/);
});

// ---------------------------------------------------------------- end to end ----
const iso = (d) => d.toISOString().slice(0, 10);
const target = new Date(Date.now() + 3 * 86400000);
const TARGET_DAY = iso(target);
const ALL_DAYS = Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((k) => [k, [{ start: "09:00", end: "12:00" }]]));
const req = (data, ip = "1.1.1.1") => ({ data, rawRequest: { headers: { "x-forwarded-for": ip, origin: "http://localhost:5173" } } });

function seed() {
  store.clear();
  sent.email.length = 0; sent.sms.length = 0; sent.pushes.length = 0;
  store.set("SubAccount/s1", { name: "Acme Dental", agency_id: "ag1", timezone: "UTC" });
  store.set("Users/u1", { email: "host@acme.com", display_name: "Hana Host", assigned_subaccounts: ["s1"] });
  store.set("BookingCalendar/cal1", {
    sub_account_id: "s1", name: "Consult", slug: "consult", active: true, calendar_type: "personal",
    members: [{ uid: "u1" }], availability_source: "custom", timezone: "UTC", hours: ALL_DAYS,
    duration_minutes: 60, min_notice_minutes: 0, max_days_ahead: 30,
    form_fields: [{ id: "company", label: "Company", required: true, map_to: "cfCompany" }],
    consent: { enabled: true, required: true, text: "OK to text me" },
    reminders: { email_enabled: true, sms_enabled: true, offsets_minutes: [1440, 60] },
  });
  store.set("BookingCalendar/off", { sub_account_id: "s1", name: "Old", slug: "old", active: false, members: [{ uid: "u1" }] });
}
const bookingData = (start, extra = {}) => ({
  accountId: "s1", slug: "consult", start, consent: true,
  contact: { name: "Lee Lead", email: "lee@x.com", phone: "+15550001111", answers: { company: "Initech" } }, ...extra,
});

test("public: unknown slugs, other accounts and inactive calendars are not found (nothing invented)", async () => {
  seed();
  for (const data of [{ accountId: "s1", slug: "30-min-demo" }, { accountId: "s2", slug: "consult" }, { accountId: "s1", slug: "old" }, { accountId: "default", slug: "anything" }]) {
    await assert.rejects(booking.getPublicBookingCalendar.run(req(data)), (e) => e.code === "not-found");
  }
  await assert.rejects(booking.createPublicBooking.run(req(bookingData(`${TARGET_DAY}T09:00:00.000Z`, { slug: "30-min-demo" }))), (e) => e.code === "not-found");
  assert.equal([...store.keys()].filter((k) => k.startsWith("Contact/") || k.startsWith("Appointment/")).length, 0);
  const meta = await booking.getPublicBookingCalendar.run(req({ accountId: "s1", slug: "consult" }));
  assert.equal(meta.name, "Consult");
  assert.equal(meta.host.name, "Hana Host");
  assert.deepEqual(meta.form_fields.map((f) => f.id), ["company"]);
  assert.equal(meta.consent.text, "OK to text me");
});

test("public: a Meet / Teams link is only promised when a member has that calendar connected", async () => {
  seed();
  const meta = () => booking.getPublicBookingCalendar.run(req({ accountId: "s1", slug: "consult" }));
  const setProvider = (p) => store.set("BookingCalendar/cal1", { ...store.get("BookingCalendar/cal1"), conference_provider: p });
  // New sub-account: Google Meet chosen, nobody connected Google Calendar -> no link is promised.
  setProvider("google_meet");
  assert.equal((await meta()).conference_provider, "none");
  // A connection of the member in ANOTHER sub-account does not count.
  store.set("CalendarConnections/u1_s2_google", { provider: "google", status: "connected" });
  assert.equal((await meta()).conference_provider, "none");
  // The member's Google Calendar here: the Meet link is promised.
  store.set("CalendarConnections/u1_s1_google", { provider: "google", status: "connected" });
  assert.equal((await meta()).conference_provider, "google_meet");
  // ...but not while that connection needs to be reconnected.
  store.set("CalendarConnections/u1_s1_google", { provider: "google", status: "needs_reauth" });
  assert.equal((await meta()).conference_provider, "none");
  // Teams needs the Outlook connection, not Google's.
  setProvider("teams");
  store.set("CalendarConnections/u1_s1_google", { provider: "google", status: "connected" });
  assert.equal((await meta()).conference_provider, "none");
  store.set("CalendarConnections/u1_s1_outlook", { provider: "outlook", status: "connected" });
  assert.equal((await meta()).conference_provider, "teams");
  // No video provider: unchanged.
  setProvider("none");
  assert.equal((await meta()).conference_provider, "none");
});

test("public: a calendar group slug lists the group's active calendars (calendar slugs win)", async () => {
  seed();
  store.set("CalendarGroup/g1", { sub_account_id: "s1", name: "Dental Team", slug: "team", description: "Pick a service" });
  store.set("BookingCalendar/cal1", { ...store.get("BookingCalendar/cal1"), group: "g1" });
  store.set("BookingCalendar/off", { ...store.get("BookingCalendar/off"), group: "g1" });
  const g = await booking.getPublicBookingCalendar.run(req({ accountId: "s1", slug: "team" }));
  assert.equal(g.kind, "group");
  assert.equal(g.name, "Dental Team");
  assert.deepEqual(g.calendars.map((c) => c.slug), ["consult"]); // inactive "old" is left out
  // another account cannot open it, and an empty group is not a page
  await assert.rejects(booking.getPublicBookingCalendar.run(req({ accountId: "s2", slug: "team" })), (e) => e.code === "not-found");
  store.set("CalendarGroup/g2", { sub_account_id: "s1", name: "Empty", slug: "empty" });
  await assert.rejects(booking.getPublicBookingCalendar.run(req({ accountId: "s1", slug: "empty" })), (e) => e.code === "not-found");
  // a calendar with the same slug wins
  store.set("CalendarGroup/g3", { sub_account_id: "s1", name: "Clash", slug: "consult" });
  const meta = await booking.getPublicBookingCalendar.run(req({ accountId: "s1", slug: "consult" }));
  assert.equal(meta.kind, undefined);
  assert.equal(meta.name, "Consult");
});

test("public: when the confirmation email fails the booking still succeeds and says the email was not sent", async () => {
  seed();
  sent.email.length = 0;
  const av = await booking.getPublicBookingAvailability.run(req({ accountId: "s1", slug: "consult", from: TARGET_DAY, to: TARGET_DAY }));
  sent.failEmail = true;
  try {
    const res = await booking.createPublicBooking.run(req(bookingData(av.slots[0].start)));
    assert.ok(res.success && res.appointment_id);
    assert.equal(res.confirmation_email_sent, false);
    assert.equal(store.get(`Appointment/${res.appointment_id}`).notifications.confirmation.email, false);
  } finally {
    sent.failEmail = false;
  }
});

test("public: book -> contact + mapped field + appointment + token; slot then taken; manage, reschedule, cancel", async () => {
  seed();
  const av = await booking.getPublicBookingAvailability.run(req({ accountId: "s1", slug: "consult", from: TARGET_DAY, to: TARGET_DAY }));
  assert.deepEqual(av.slots.map((s) => s.start.slice(11, 16)), ["09:00", "10:00", "11:00"]);

  await assert.rejects(booking.createPublicBooking.run(req(bookingData(av.slots[0].start, { consent: false }))), /consent/);
  const res = await booking.createPublicBooking.run(req(bookingData(av.slots[0].start)));
  assert.ok(res.success && res.manage_token);
  assert.equal(res.confirmation_email_sent, true);
  const appt = store.get(`Appointment/${res.appointment_id}`);
  assert.equal(appt.owner_uid, "u1");
  assert.equal(appt.answers.company, "Initech");
  assert.equal(appt.sync_to_google, true);
  assert.equal(appt.manage_token_hash, core.hashToken(res.manage_token));
  assert.equal(appt.manage_base_url, "http://localhost:5173");
  const contact = [...store.entries()].find(([k]) => k.startsWith("Contact/"))[1];
  assert.equal(contact.custom_fields.cfCompany, "Initech");
  assert.ok(sent.email.some((m) => [].concat(m.to).includes("lee@x.com") && m.text.includes(`/appointment/${encodeURIComponent(res.manage_token)}`)));
  const hostMail = sent.email.find((m) => m.to === "host@acme.com");
  assert.ok(hostMail, "assigned user notified");
  assert.ok(hostMail.text.includes("Email: lee@x.com") && hostMail.text.includes("/account/s1/calendars") && !hostMail.text.includes("/appointment/"));
  for (const m of sent.email) assert.deepEqual([m.category, m.disableTracking, m.subAccountId, m.senderName, Boolean(m.text)], ["booking", true, "s1", "Acme Dental", true]);
  assert.equal(sent.sms.length, 1);
  assert.deepEqual(sent.pushes, [res.appointment_id]);

  await assert.rejects(booking.createPublicBooking.run(req(bookingData(av.slots[0].start), "2.2.2.2")), /no longer available/);

  const view = await booking.getAppointmentByToken.run(req({ token: res.manage_token }));
  assert.equal(view.can_reschedule, true);
  await assert.rejects(booking.getAppointmentByToken.run(req({ token: `${res.appointment_id}.${"A".repeat(32)}` })), (e) => e.code === "not-found");

  const ra = await booking.getRescheduleAvailability.run(req({ token: res.manage_token, from: TARGET_DAY, to: TARGET_DAY }));
  assert.deepEqual(ra.slots.map((s) => s.start.slice(11, 16)), ["09:00", "10:00", "11:00"]); // own slot is free for itself
  const moved = await booking.rescheduleAppointment.run(req({ token: res.manage_token, start: ra.slots[2].start }));
  assert.equal(moved.status, "rescheduled");
  assert.equal(store.get(`Appointment/${res.appointment_id}`).start_time, ra.slots[2].start);
  assert.deepEqual(store.get(`Appointment/${res.appointment_id}`).reminders_sent, {});

  const cancelled = await booking.cancelAppointment.run(req({ token: res.manage_token, reason: "Sick" }));
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.can_cancel, false);
  assert.equal(store.get(`Appointment/${res.appointment_id}`).cancel_reason, "Sick");
  assert.ok([...store.values()].some((v) => v.title === "Cancelled: Consult"));
});

test("public: bookings are rate limited per connection", async () => {
  seed();
  const av = await booking.getPublicBookingAvailability.run(req({ accountId: "s1", slug: "consult", from: TARGET_DAY, to: TARGET_DAY }, "9.9.9.9"));
  let lastErr = null;
  for (let i = 0; i < 6; i++) {
    try {
      await booking.createPublicBooking.run(req(bookingData(av.slots[0].start, { contact: { name: "X", email: `x${i}@x.com`, answers: { company: "C" } } }), "9.9.9.9"));
    } catch (e) {
      lastErr = e;
    }
  }
  assert.equal(lastErr?.code, "resource-exhausted");
});

test("reminders: sweep sends a due reminder once (idempotent) and respects DND", async () => {
  seed();
  const start = new Date(Date.now() + 50 * 60000).toISOString(); // 50 min out -> the 60-min reminder is due
  const nonce = "n1";
  const token = await booking.manageTokenFor("ap1", nonce);
  store.set("Contact/c1", { sub_account_id: "s1", email: "c@x.com", dnd_settings: { sms: true } });
  store.set("Appointment/ap1", {
    sub_account_id: "s1", booking_calendar_id: "cal1", owner_uid: "u1", status: "scheduled", start_time: start, end_time: start,
    created_at: new Date(Date.now() - 3 * 86400000).toISOString(), contact_id: "c1", contact_name: "C", contact_email: "c@x.com", contact_phone: "+15550002222",
    manage_nonce: nonce, manage_token_hash: core.hashToken(token), manage_base_url: "https://app.example", reminders_sent: {},
  });
  const first = await runReminderSweep();
  assert.equal(first.sent, 1);
  assert.equal(sent.email.length, 1);
  assert.equal(sent.sms.length, 0, "SMS DND respected");
  assert.match(sent.email[0].text, /https:\/\/app\.example\/appointment\//);
  assert.ok(store.get("Appointment/ap1").reminders_sent["60"]);
  const second = await runReminderSweep();
  assert.equal(second.sent, 0);
  assert.equal(sent.email.length, 1);
});

/** Books the first free time with two guests; returns the manage token. */
async function bookWithGuests(contact = {}) {
  const av = await booking.getPublicBookingAvailability.run(req({ accountId: "s1", slug: "consult", from: TARGET_DAY, to: TARGET_DAY }));
  return booking.createPublicBooking.run(req(bookingData(av.slots[0].start, {
    contact: { name: "Lee Lead", email: "lee@x.com", phone: "+15550001111", answers: { company: "Secret Corp" }, guests: ["G1@x.com", "g2@x.com", "g1@x.com", "lee@x.com", "nonsense"], ...contact },
  }), `7.7.7.${Math.floor(Math.random() * 250)}`));
}

test("guests: one email each, nobody sees another address, no answers, no contact details, no manage link", async () => {
  seed();
  const res = await bookWithGuests();
  const guestMails = () => sent.email.filter((m) => ["g1@x.com", "g2@x.com"].includes(m.to));
  assert.deepEqual(guestMails().map((m) => m.to).sort(), ["g1@x.com", "g2@x.com"]);
  assert.ok(sent.email.every((m) => typeof m.to === "string"), "never one email to several people");
  for (const m of guestMails()) {
    const all = `${m.subject}${m.text}${m.html}${Buffer.from(m.attachments[0].data).toString("utf8")}`;
    assert.match(m.subject, /^Invitation: Consult on /);
    for (const secret of ["/appointment/", res.manage_token, "Secret Corp", "+15550001111", "lee@x.com", m.to === "g1@x.com" ? "g2@x.com" : "g1@x.com"]) assert.ok(!all.includes(secret), secret);
    assert.ok(m.text.includes("Lee Lead added you as a guest"));
  }
  const booker = sent.email.find((m) => m.to === "lee@x.com");
  assert.ok(booker.text.includes("/appointment/") && booker.text.includes("Secret Corp") && !/g1@x.com|g2@x.com/.test(booker.text + booker.html));
  assert.equal(store.get(`Appointment/${res.appointment_id}`).notifications.confirmation.guests, 2);

  sent.email.length = 0;
  await booking.cancelAppointment.run(req({ token: res.manage_token, reason: "Private reason" }, "8.8.8.8"));
  assert.deepEqual(guestMails().map((m) => m.subject.slice(0, 19)), ["Cancelled: Consult ", "Cancelled: Consult "]);
  assert.ok(guestMails().every((m) => !m.text.includes("Private reason")));
  assert.ok(sent.email.find((m) => m.to === "host@acme.com").text.includes("Private reason"));
});

test("guests: a name typed by a stranger can't carry a link to other people; too many guest bookings a day email the booker only", async () => {
  seed();
  await bookWithGuests({ name: "Prize https://evil.test/win now" });
  const g = sent.email.find((m) => m.to === "g1@x.com");
  assert.ok(!/evil\.test/.test(g.subject + g.text + g.html) && g.text.includes("Prize now added you"));

  seed();
  store.set(`RateLimits/pub_guest_mail_s1_${Math.floor(Date.now() / 86400000)}`, { count: 100 });
  const res = await bookWithGuests();
  assert.equal(res.confirmation_email_sent, true);
  assert.deepEqual(sent.email.map((m) => m.to).sort(), ["host@acme.com", "lee@x.com"]);
});

test("a booking's emails: an unsubscribe does not stop them; hosts need their switch on and still be on the team", async () => {
  seed();
  store.set("Contact/cl", { sub_account_id: "s1", email: "lee@x.com", first_name: "Lee", dnd_settings: { email: true, all: true } });
  store.set("Users/u1", { ...store.get("Users/u1"), assigned_subaccounts: ["other"] });
  const res = await bookWithGuests();
  assert.equal(res.confirmation_email_sent, true, "they booked it themselves");
  assert.ok(!sent.email.some((m) => m.to === "host@acme.com"), "removed from the workspace: no customer details any more");

  const apptOf = (source, dnd) => {
    sent.email.length = 0;
    store.set("Contact/cl", { sub_account_id: "s1", email: "lee@x.com", dnd_settings: dnd });
    store.set("Appointment/rem", {
      ...store.get(`Appointment/${res.appointment_id}`), source, contact_id: "cl", guests: ["g1@x.com"], reminders_sent: {}, sms_consent: false,
      start_time: new Date(Date.now() + 50 * 60000).toISOString(), created_at: new Date(Date.now() - 3 * 86400000).toISOString(),
    });
  };
  apptOf("booking", { email: true });
  await runReminderSweep();
  assert.deepEqual(sent.email.map((m) => m.to).sort(), ["g1@x.com", "lee@x.com"], "the reminder and the guest's own copy");
  assert.ok(sent.email.find((m) => m.to === "lee@x.com").text.includes("/appointment/") && !sent.email.find((m) => m.to === "g1@x.com").text.includes("/appointment/"));
  apptOf("booking", { all: true });
  await runReminderSweep();
  assert.deepEqual(sent.email.map((m) => m.to), ["g1@x.com"], "booked by the team for someone who wants no contact at all");

  seed();
  store.set("Users/u1", { ...store.get("Users/u1"), notifications: { appointment_booked: false } });
  await bookWithGuests();
  assert.ok(!sent.email.some((m) => m.to === "host@acme.com"));
});

test("slot lock: a time held by a live appointment can't be claimed twice; cancelled or moved holders free it", async () => {
  const cfg = { id: "lockcal", sub_account_id: "accL", seats_per_slot: 1 };
  const start = "2027-01-05T10:00:00.000Z";
  const write = (id) => (tx) => tx.set(fakeDb.collection("Appointment").doc(id), { sub_account_id: "accL", start_time: start, status: "scheduled" });
  await booking.claimSlotAndWrite({ cfg, hostUids: ["h1"], startIso: start, apptId: "L1" }, write("L1"));
  await assert.rejects(booking.claimSlotAndWrite({ cfg, hostUids: ["h1"], startIso: start, apptId: "L2" }, write("L2")), /just booked/);
  assert.equal(store.has("Appointment/L2"), false, "the losing booking is not saved");
  // Another host at the same time is fine.
  await booking.claimSlotAndWrite({ cfg, hostUids: ["h2"], startIso: start, apptId: "L3" }, write("L3"));
  // Cancelled: the slot is free again without any clean-up.
  await fakeDb.collection("Appointment").doc("L1").update({ status: "cancelled" });
  await booking.claimSlotAndWrite({ cfg, hostUids: ["h1"], startIso: start, apptId: "L4" }, write("L4"));
  // Moved to another time: free again too.
  await fakeDb.collection("Appointment").doc("L4").update({ start_time: "2027-01-05T11:00:00.000Z" });
  await booking.claimSlotAndWrite({ cfg, hostUids: ["h1"], startIso: start, apptId: "L5" }, write("L5"));
  // Re-claiming for the same appointment (a reschedule back) is not a conflict with itself.
  await booking.claimSlotAndWrite({ cfg, hostUids: ["h1"], startIso: start, apptId: "L5" }, () => {});
});

test("slot lock: class calendars fill up to their seats", async () => {
  const cfg = { id: "classcal", sub_account_id: "accL", seats_per_slot: 2 };
  const start = "2027-01-06T10:00:00.000Z";
  const write = (id) => (tx) => tx.set(fakeDb.collection("Appointment").doc(id), { sub_account_id: "accL", start_time: start, status: "scheduled" });
  await booking.claimSlotAndWrite({ cfg, hostUids: ["h1"], startIso: start, apptId: "S1" }, write("S1"));
  await booking.claimSlotAndWrite({ cfg, hostUids: ["h1"], startIso: start, apptId: "S2" }, write("S2"));
  await assert.rejects(booking.claimSlotAndWrite({ cfg, hostUids: ["h1"], startIso: start, apptId: "S3" }, write("S3")), /just booked/);
});

// ---------------------------------------------------------------- calendars sweep 2026-11-22 ----
// docs/audit/CALENDARS_SWEEP_2026-11-22.md: each test names the finding it pins.

test("sweep C3: a calendar and sub-account with no time zone use IST (the product's home zone), not UTC", () => {
  const cfg = core.normalizeCalendar({ calendar_type: "personal", hours: { mon: [{ start: "09:00", end: "17:00" }] } }, {});
  assert.equal(cfg.timezone, "Asia/Kolkata");
  // An explicit zone (calendar, then sub-account) still wins.
  assert.equal(core.normalizeCalendar({ timezone: "Europe/London" }, { accountTimezone: "Asia/Dubai" }).timezone, "Europe/London");
  assert.equal(core.normalizeCalendar({}, { accountTimezone: "Asia/Dubai" }).timezone, "Asia/Dubai");
  assert.equal(core.normalizeCalendar({ timezone: "UTC" }, { accountTimezone: "Asia/Dubai" }).account_timezone, "Asia/Dubai");
});

test("sweep C3: a member with no saved schedule gets 8-5 in the sub-account's zone (IST when it has none)", async () => {
  seed();
  store.set("SubAccount/s1", { name: "Acme Dental", agency_id: "ag1", timezone: "Asia/Dubai" });
  store.set("BookingCalendar/team", {
    sub_account_id: "s1", name: "Team", slug: "team-cal", active: true, calendar_type: "personal",
    members: [{ uid: "u1" }], availability_source: "members", timezone: "UTC", duration_minutes: 60, min_notice_minutes: 0, max_days_ahead: 30,
  });
  // A weekday a few days out.
  let d = new Date(Date.now() + 3 * 86400000);
  while ([0, 6].includes(d.getUTCDay())) d = new Date(d.getTime() + 86400000);
  const DAY_ = iso(d);
  let av = await booking.getPublicBookingAvailability.run(req({ accountId: "s1", slug: "team-cal", from: DAY_, to: DAY_ }));
  // 08:00-17:00 Dubai (UTC+4) = 04:00-13:00 UTC: the member's default hours follow the sub-account, not the calendar's "UTC".
  assert.equal(av.slots[0].start, `${DAY_}T04:00:00.000Z`);
  assert.equal(av.slots[av.slots.length - 1].start, `${DAY_}T12:00:00.000Z`);
  store.set("SubAccount/s1", { name: "Acme Dental", agency_id: "ag1" });
  store.set("BookingCalendar/team", { ...store.get("BookingCalendar/team"), timezone: "" });
  av = await booking.getPublicBookingAvailability.run(req({ accountId: "s1", slug: "team-cal", from: DAY_, to: DAY_ }));
  assert.equal(av.slots[0].start, `${DAY_}T02:30:00.000Z`); // 08:00 IST
});

test("sweep C9: confirmation and reminder times are written the Indian way for Indian zones", () => {
  const when = core.formatWhen("2026-11-25T13:00:00.000Z", "Asia/Kolkata");
  assert.match(when, /25 November 2026/);
  assert.match(when, /IST/);
  assert.doesNotMatch(when, /GMT\+5:30/);
  assert.match(core.formatWhen("2026-11-25T13:00:00.000Z", "Asia/Calcutta"), /IST/);
  assert.match(core.formatWhen("2026-11-25T13:00:00.000Z", "America/New_York"), /November 25, 2026/);
});

test("sweep C7: the reschedule page only claims an updated confirmation was emailed when it was", async () => {
  seed();
  store.set("CalendarPreferences/s1", { sub_account_id: "s1", widget: { time_format: "13:30", week_starts_on: "Monday" } });
  const av = await booking.getPublicBookingAvailability.run(req({ accountId: "s1", slug: "consult", from: TARGET_DAY, to: TARGET_DAY }));
  const res = await booking.createPublicBooking.run(req(bookingData(av.slots[0].start), "5.5.5.5"));
  const view = await booking.getAppointmentByToken.run(req({ token: res.manage_token }));
  // The reschedule picker gets the calendar's booking window and the booking widget's formats.
  assert.equal(view.max_days_ahead, 30);
  assert.deepEqual(view.widget, { time_format: "13:30", week_starts_on: "Monday" });
  sent.failEmail = true;
  try {
    const moved = await booking.rescheduleAppointment.run(req({ token: res.manage_token, start: av.slots[1].start }, "3.3.3.3"));
    assert.equal(moved.status, "rescheduled");
    assert.equal(moved.confirmation_email_sent, false);
  } finally {
    sent.failEmail = false;
  }
  const again = await booking.rescheduleAppointment.run(req({ token: res.manage_token, start: av.slots[2].start }, "4.4.4.4"));
  assert.equal(again.confirmation_email_sent, true);
});

test("sweep C10: reminder emails go out under the business's name, like the confirmation", async () => {
  seed();
  const start = new Date(Date.now() + 50 * 60000).toISOString();
  const token = await booking.manageTokenFor("ap9", "n9");
  store.set("Appointment/ap9", {
    sub_account_id: "s1", booking_calendar_id: "cal1", owner_uid: "u1", status: "scheduled", start_time: start, end_time: start,
    created_at: new Date(Date.now() - 3 * 86400000).toISOString(), contact_name: "C", contact_email: "c9@x.com",
    manage_nonce: "n9", manage_token_hash: core.hashToken(token), reminders_sent: {},
  });
  await runReminderSweep();
  const mail = sent.email.find((m) => m.to === "c9@x.com");
  assert.ok(mail);
  assert.equal(mail.senderName, "Acme Dental");
});
