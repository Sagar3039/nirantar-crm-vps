/**
 * Calendars on a real PostgreSQL: time zones (Asia/Kolkata, DST zones), booking calendars, public booking and the
 * signed manage-link flows, double-booking prevention under concurrency (personal, round robin, seats), reminders,
 * staff appointments and blocked time, workflow events, the public REST API, and Google / Outlook sync with a fake
 * provider (no real calendar is ever contacted).
 */
import { test, before, after, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth, USERS } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { upsertUserDoc } from "../src/repo/tenancy.js";
import { buildApp } from "../src/app.js";
import { createWorker } from "../src/events/worker.js";
import { eventsFromOutbox, sources } from "../src/workflows/sources.js";
import { calendarsConfig } from "../src/calendars/config.js";
import { createCalendars } from "../src/calendars/index.js";
import { availability, core, parseAppointmentInput, appointmentDoc } from "../src/calendars/model.js";
import { runReminderSweep } from "../src/calendars/reminders.js";
import { contentHash, decidePush } from "../src/calendars/sync.js";

Object.assign(USERS, {
  calStaff: { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], email: "cal.staff@example.test", first_name: "Cal" },
  calStaff2: { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], email: "cal.two@example.test", first_name: "Tara" },
  calStaff3: { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], email: "cal.three@example.test", first_name: "Uma" },
  calNoCancel: { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], permissions: { calendars: { cancel_appointments: false } } },
  calCancel: { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], permissions: { calendars: { cancel_appointments: true } } },
  calOff: { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], permissions: { calendars: { enabled: false } } },
});

const DAY = 86400000;
const KEY = randomBytes(32).toString("hex");
const sent = { email: [], sms: [] };
const services = {
  email: { idempotent: true, async send(m) { sent.email.push(m); return { id: `e${sent.email.length}`, provider: "fake" }; } },
  sms: { idempotent: true, async send(m) { sent.sms.push(m); return { id: `s${sent.sms.length}`, status: "sent" }; } },
};
const calConfig = (extra = {}) => ({
  ...calendarsConfig({ APPOINTMENT_LINK_SECRET: "test-link-secret-0123456789", APP_ORIGIN: "https://app.example.test", CALENDAR_REMINDERS_ACCOUNTS: "*", CREDENTIALS_KEY: KEY, PUBLIC_API_URL: "https://api.example.test/api" }),
  ...extra,
});

let db;
let app;
const config = { logger: false, streamSecret: "test-secret", corsOrigins: ["https://app.example.test"], calendarServices: services, calendars: calConfig() };

before(async () => {
  db = await startPg({ utf8: true });
  await seedTenancy(db.pool);
  for (const uid of ["calStaff", "calStaff2", "calStaff3"]) await upsertUserDoc(db.pool, uid, USERS[uid]);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
  await app.ready();
});
after(async () => {
  await app?.close();
  await db?.stop();
});
beforeEach(() => { sent.email.length = 0; sent.sms.length = 0; });

let ipSeq = 0;
const call = (method, url, uid = "agencyOwner", body, headers = {}) => app.inject({ method, url, headers: { ...(uid ? auth(uid) : {}), ...headers }, ...(body !== undefined ? { payload: body } : {}) });
const ok = async (method, url, body, uid = "agencyOwner", code = 200) => {
  const r = await call(method, url, uid, body);
  assert.equal(r.statusCode, code, r.body);
  return r.json();
};
/** A public call from its own address (the per-address booking limit is 5 per 10 minutes). */
const pub = (method, url, body, ip = `10.0.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`) => app.inject({ method, url, headers: { "x-forwarded-for": ip, origin: "https://app.example.test" }, ...(body !== undefined ? { payload: body } : {}) });
const q = (sql, vals) => db.pool.query(sql, vals).then((r) => r.rows);

/** A weekday date at least `days` ahead (YYYY-MM-DD; the weekday of a date string is the same in every zone). */
function weekday(days, dow = 1) {
  let d = new Date(Date.now() + days * DAY);
  while (d.getUTCDay() !== dow) d = new Date(d.getTime() + DAY);
  return d.toISOString().slice(0, 10);
}
const hours = (start, end) => Object.fromEntries(["Mon", "Tue", "Wed", "Thu", "Fri"].map((d) => [d, { enabled: true, slots: [{ start, end }] }]));

async function calendar(body) {
  return (await ok("POST", "/v1/accounts/S1/calendars", {
    duration_minutes: 30, min_notice_minutes: 0, max_days_ahead: 120, availability_source: "custom",
    custom_schedule: { timezone: "Asia/Kolkata", weekly_hours: hours("09:00 AM", "12:00 PM") }, ...body,
  }, "agencyOwner", 201)).calendar;
}
const booker = (n, extra = {}) => ({ contact: { name: `Guest ${n}`, email: `guest${n}.${randomBytes(3).toString("hex")}@example.test`, phone: "+91 98765 43210", ...extra } });

/* ---- pure: time zones ------------------------------------------------------------------------------------------- */

describe("availability engine and time zones (vendored Firebase engine)", () => {
  const now = Date.parse("2026-01-01T00:00:00Z");
  const cfg = (tz, extra = {}) => ({ timezone: tz, hours: { mon: [{ start: "09:00", end: "10:00" }], tue: [{ start: "09:00", end: "10:00" }], sun: [{ start: "01:00", end: "04:00" }] }, duration_minutes: 30, min_notice_minutes: 0, max_days_ahead: 400, ...extra });
  const slots = (c, from, to = from) => availability.computeSlots(c, { members: ["u"], range: { from, to }, now }).map((s) => s.start);

  test("Asia/Kolkata (+05:30, no DST): 9 AM IST is 03:30 UTC all year", () => {
    assert.deepEqual(slots(cfg("Asia/Kolkata"), "2026-03-09"), ["2026-03-09T03:30:00.000Z", "2026-03-09T04:00:00.000Z"]);
    assert.deepEqual(slots(cfg("Asia/Kolkata"), "2026-11-02"), ["2026-11-02T03:30:00.000Z", "2026-11-02T04:00:00.000Z"]);
  });

  test("America/New_York across both DST switches (2026-03-08, 2026-11-01)", () => {
    assert.deepEqual(slots(cfg("America/New_York"), "2026-03-02"), ["2026-03-02T14:00:00.000Z", "2026-03-02T14:30:00.000Z"], "EST: UTC-5");
    assert.deepEqual(slots(cfg("America/New_York"), "2026-03-09"), ["2026-03-09T13:00:00.000Z", "2026-03-09T13:30:00.000Z"], "EDT: UTC-4");
    assert.deepEqual(slots(cfg("America/New_York"), "2026-10-27"), ["2026-10-27T13:00:00.000Z", "2026-10-27T13:30:00.000Z"]);
    assert.deepEqual(slots(cfg("America/New_York"), "2026-11-02"), ["2026-11-02T14:00:00.000Z", "2026-11-02T14:30:00.000Z"]);
    // The spring-forward night: 01:00-04:00 local has no 02:xx; every slot is real, once, in order.
    const night = slots(cfg("America/New_York"), "2026-03-08");
    assert.equal(new Set(night).size, night.length);
    assert.deepEqual([...night].sort(), night);
    assert.ok(night.includes("2026-03-08T06:00:00.000Z") && night.includes("2026-03-08T07:00:00.000Z"), night.join());
    // The fall-back night: 01:00-01:59 happens twice; the engine offers each wall-clock slot once.
    const back = slots(cfg("America/New_York"), "2026-11-01");
    assert.equal(new Set(back).size, back.length);
  });

  test("Europe/London (BST) and Australia/Sydney (southern DST)", () => {
    assert.deepEqual(slots(cfg("Europe/London"), "2026-01-05")[0], "2026-01-05T09:00:00.000Z");
    assert.deepEqual(slots(cfg("Europe/London"), "2026-06-01")[0], "2026-06-01T08:00:00.000Z");
    assert.deepEqual(slots(cfg("Australia/Sydney"), "2026-01-05")[0], "2026-01-04T22:00:00.000Z", "AEDT +11");
    assert.deepEqual(slots(cfg("Australia/Sydney"), "2026-06-01")[0], "2026-05-31T23:00:00.000Z", "AEST +10");
  });

  test("a member's own schedule in another zone; date overrides; buffers", () => {
    const sched = core.scheduleDocToEngine({ timezone: "GMT-05:00 America/New_York (EST)", weekly_hours: { Mon: { enabled: true, slots: [{ start: "09:00 AM", end: "10:00 AM" }] } }, date_specific_hours: [{ date: "2026-03-16", unavailable: true }] });
    const c = { ...cfg("Asia/Kolkata"), memberSchedules: { u: sched } };
    assert.deepEqual(slots(c, "2026-03-09"), ["2026-03-09T13:00:00.000Z", "2026-03-09T13:30:00.000Z"]);
    assert.deepEqual(slots(c, "2026-03-16"), [], "override blocks the day");
    const busy = { u: [{ start: Date.parse("2026-03-09T13:40:00Z"), end: Date.parse("2026-03-09T13:50:00Z") }] };
    assert.deepEqual(availability.computeSlots({ ...c, buffer_after: 0 }, { members: ["u"], busy, range: { from: "2026-03-09", to: "2026-03-09" }, now }).map((s) => s.start), ["2026-03-09T13:00:00.000Z"]);
  });

  test("tokens: signed, only the hash matches, tampering fails", () => {
    const t = core.signManageToken("k".repeat(20), "appt1", "nonce");
    assert.equal(core.parseManageToken(t).appointmentId, "appt1");
    assert.ok(core.tokenMatches(t, core.hashToken(t)));
    assert.ok(!core.tokenMatches(`${t.slice(0, -2)}xx`, core.hashToken(t)));
    assert.equal(core.parseManageToken("nope"), null);
  });

  test("appointment input: server-only keys are dropped, reminders can only be reset", () => {
    const p = parseAppointmentInput({ title: "x", start_time: "2026-03-09T13:00:00Z", manage_token_hash: "h", external_id: "e", reminders_sent: {}, colour: "red" });
    assert.deepEqual(Object.keys(p.columns).sort(), ["start_time", "title"]);
    assert.deepEqual(p.extra, { colour: "red" });
    assert.equal(p.resetReminders, true);
    assert.throws(() => parseAppointmentInput({ start_time: "2026-03-09T13:00:00Z", end_time: "2026-03-09T12:00:00Z" }), /after/);
    assert.throws(() => parseAppointmentInput({ start_time: "soon" }), /ISO/);
  });
});

/* ---- staff routes ----------------------------------------------------------------------------------------------- */

describe("booking calendars, groups, schedules, preferences (staff)", () => {
  test("CRUD with the calendars permissions (view / book / cancel_appointments)", async () => {
    const c = await calendar({ name: "Intro", slug: "intro-call", members: [{ uid: "calStaff" }], calendar_type: "personal" });
    assert.equal(c.slug, "intro-call");
    assert.equal(c.active, true);
    assert.equal((await call("POST", "/v1/accounts/S1/calendars", "agencyOwner", { name: "Dup", slug: "INTRO-CALL" })).statusCode, 409, "slug unique per sub-account");
    assert.equal((await call("POST", "/v1/accounts/S1/calendars", "viewer", { name: "x" })).statusCode, 403, "viewers read only");
    assert.equal((await call("POST", "/v1/accounts/S1/calendars", "calOff", { name: "x" })).statusCode, 403, "module off");
    assert.equal((await call("GET", "/v1/accounts/S1/calendars", "viewer")).statusCode, 200);
    assert.equal((await call("GET", "/v1/accounts/S1/calendars", "outsider")).statusCode, 403);
    assert.deepEqual((await ok("GET", "/v1/accounts/S1/calendars?slug=intro-call")).calendars.map((x) => x.id), [c.id]);
    const p = await call("PATCH", `/v1/accounts/S1/calendars/${c.id}`, "staff", { description: "Hi" }, { "if-match": String(c.version) });
    assert.equal(p.statusCode, 200, p.body);
    assert.equal(p.json().calendar.description, "Hi");
    assert.equal((await call("PATCH", `/v1/accounts/S1/calendars/${c.id}`, "staff", { description: "late" }, { "if-match": String(c.version) })).statusCode, 409, "stale version");
    const tmp = await calendar({ name: "Temp" });
    assert.equal((await call("DELETE", `/v1/accounts/S1/calendars/${tmp.id}`, "staff")).statusCode, 403, "delete needs an explicit grant");
    assert.equal((await call("DELETE", `/v1/accounts/S1/calendars/${tmp.id}`, "calNoCancel")).statusCode, 403);
    assert.equal((await call("DELETE", `/v1/accounts/S1/calendars/${tmp.id}`, "calCancel")).statusCode, 200);
    const ev = await q("SELECT topic FROM outbox WHERE entity_type = 'booking_calendar' AND entity_id = $1 ORDER BY id", [tmp.id]);
    assert.deepEqual(ev.map((e) => e.topic), ["booking_calendar.created", "booking_calendar.purged"]);
  });

  test("groups, schedules and preferences merge like setDoc(merge)", async () => {
    const g = (await ok("POST", "/v1/accounts/S1/calendar-groups", { name: "Sales", slug: "sales" }, "agencyOwner", 201)).group;
    const c = await calendar({ name: "Grouped", slug: "grouped", group: g.id, members: [{ uid: "calStaff" }] });
    assert.equal(c.group, g.id);
    await ok("DELETE", `/v1/accounts/S1/calendar-groups/${g.id}`, undefined, "calCancel");
    assert.equal((await ok("GET", `/v1/accounts/S1/calendars/${c.id}`)).calendar.group, "", "calendars leave the deleted group");
    await ok("PUT", "/v1/accounts/S1/calendar-schedules/calStaff", { timezone: "Asia/Kolkata", weekly_hours: hours("10:00 AM", "11:00 AM") }, "staff");
    const s = (await ok("PUT", "/v1/accounts/S1/calendar-schedules/calStaff", { date_specific_hours: [] }, "staff")).schedule;
    assert.equal(s.timezone, "Asia/Kolkata", "merged");
    assert.equal(s.id, "S1_calStaff");
    await ok("PATCH", "/v1/accounts/S1/calendar-preferences", { widget: { time_format: "13:30" } });
    const pr = (await ok("PATCH", "/v1/accounts/S1/calendar-preferences", { appointment_views: [{ id: "v1", name: "Mine" }] })).preferences;
    assert.equal(pr.widget.time_format, "13:30");
    assert.equal(pr.appointment_views.length, 1);
  });
});

/* ---- public booking and the manage link ------------------------------------------------------------------------- */

describe("public booking and appointment self-service", () => {
  let cal;
  let day;
  before(async () => {
    cal = await calendar({ name: "Consult", slug: "consult", members: [{ uid: "calStaff" }], calendar_type: "personal",
      form_fields: [{ id: "q1", label: "Company", type: "text", required: true, map_to: "company_size" }], reminders: { email_enabled: true, sms_enabled: true, offsets_minutes: [1440, 60] } });
    day = weekday(6);
  });

  test("page, slots in the calendar's zone (IST), booking, contact, activity, outbox, confirmation", async () => {
    const page = (await pub("GET", "/v1/public/booking/S1/consult")).json();
    assert.equal(page.name, "Consult");
    assert.equal(page.timezone, "Asia/Kolkata");
    assert.equal(page.form_fields[0].id, "q1");
    assert.equal(page.widget.time_format, "13:30");
    assert.ok(!("members" in page) && !JSON.stringify(page).includes("cal.staff@"), "no member emails on the public page");
    assert.equal((await pub("GET", "/v1/public/booking/S1/nope")).statusCode, 404);
    assert.equal((await pub("GET", "/v1/public/booking/S2/consult")).statusCode, 404, "slug of another sub-account");

    const slots = (await pub("GET", `/v1/public/booking/S1/consult/slots?from=${day}&to=${day}`)).json();
    assert.equal(slots.timezone, "Asia/Kolkata");
    assert.equal(slots.slots[0].start, `${day}T03:30:00.000Z`, "09:00 IST");
    assert.equal(slots.slots.length, 6);

    const missing = await pub("POST", "/v1/public/booking/S1/consult/book", { start: slots.slots[0].start, ...booker(1) });
    assert.equal(missing.statusCode, 400);
    assert.match(missing.json().error.message, /Company/);
    const b = booker(1, { answers: { q1: "Acme" } });
    const r = await pub("POST", "/v1/public/booking/S1/consult/book", { start: slots.slots[0].start, timezone: "Europe/Berlin", ...b });
    assert.equal(r.statusCode, 200, r.body);
    const out = r.json();
    assert.equal(out.success, true);
    assert.equal(out.host_name, "Cal");
    assert.equal(out.confirmation_email_sent, true);
    assert.match(out.manage_token, new RegExp(`^${out.appointment_id}\\.`));

    const [a] = await q("SELECT * FROM appointments WHERE id = $1", [out.appointment_id]);
    assert.equal(a.owner_uid, "calStaff");
    assert.equal(a.timezone, "Europe/Berlin");
    assert.equal(a.manage_token_hash, core.hashToken(out.manage_token), "only the hash is stored");
    assert.ok(!JSON.stringify(a).includes(out.manage_token));
    const [contact] = await q("SELECT * FROM contacts WHERE id = $1", [a.contact_id]);
    assert.equal(contact.email, b.contact.email);
    assert.equal(contact.source, "Booking page");
    assert.equal(contact.custom_fields.company_size, "Acme", "mapped answer");
    const acts = await q("SELECT type, data FROM contact_activities WHERE contact_id = $1", [a.contact_id]);
    assert.deepEqual(acts.map((x) => x.data.title), ["Booked: Consult"]);
    const toContact = sent.email.find((m) => m.to === b.contact.email);
    assert.match(toContact.subject, /^Confirmed: Consult/);
    assert.ok(toContact.html.includes(`https://app.example.test/appointment/${encodeURIComponent(out.manage_token)}`), "manage link in the confirmation");
    assert.ok(sent.email.some((m) => m.to === "cal.staff@example.test" && /^New booking/.test(m.subject)), "host told");
    assert.equal(sent.sms.length, 1, "SMS confirmation (sms_enabled)");

    // the workflow engine sees "appointment created" with the calendar filter fields
    const [ob] = await q("SELECT * FROM outbox WHERE entity_type = 'appointment' AND entity_id = $1 AND topic = 'appointment.created'", [a.id]);
    const evs = eventsFromOutbox(ob);
    assert.equal(evs[0].type, "appointment_created");
    assert.equal(evs[0].payload.calendar_id, cal.id);
    assert.equal(evs[0].contactId, a.contact_id);
    assert.equal(ob.actor.type, "public_booking");
    // and loads the appointment for waits relative to it
    const loaded = await sources.loadRecord(db.pool, "S1", "Appointment", a.id);
    assert.equal(loaded.start_time, slots.slots[0].start);
    assert.equal((await sources.nextAppointmentOf(db.pool, "S1", a.contact_id)).id, a.id);

    // the booked slot is gone; the same email cannot book more than 3 open bookings
    const after1 = (await pub("GET", `/v1/public/booking/S1/consult/slots?from=${day}&to=${day}`)).json().slots;
    assert.ok(!after1.some((s) => s.start === slots.slots[0].start));
    for (const s of after1.slice(0, 2)) assert.equal((await pub("POST", "/v1/public/booking/S1/consult/book", { start: s.start, ...b })).statusCode, 200);
    const fourth = await pub("POST", "/v1/public/booking/S1/consult/book", { start: after1[2].start, ...b });
    assert.equal(fourth.statusCode, 412);
    assert.match(fourth.json().error.message, /already have upcoming bookings/);
  });

  test("manage link: view, reschedule slots, reschedule, cancel; bad tokens are all the same 404", async () => {
    const slots = (await pub("GET", `/v1/public/booking/S1/consult/slots?from=${weekday(8, 2)}&to=${weekday(8, 2)}`)).json().slots;
    const out = (await pub("POST", "/v1/public/booking/S1/consult/book", { start: slots[0].start, ...booker(2, { answers: { q1: "B" } }) })).json();
    const t = encodeURIComponent(out.manage_token);
    const view = (await pub("GET", `/v1/public/appointments/${t}`)).json();
    assert.deepEqual([view.status, view.can_reschedule, view.can_cancel, view.host_name, view.start], ["scheduled", true, true, "Cal", slots[0].start]);
    assert.ok(!("manage_token_hash" in view) && !("contact_email" in view));
    for (const bad of [`${out.appointment_id}.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`, "garbage", `nope.${out.manage_token.split(".")[1]}`]) {
      const r = await pub("GET", `/v1/public/appointments/${encodeURIComponent(bad)}`);
      assert.equal(r.statusCode, 404);
      assert.equal(r.json().error.message, "This appointment link is invalid or has expired.");
    }
    const rs = (await pub("GET", `/v1/public/appointments/${t}/slots?from=${weekday(8, 2)}&to=${weekday(8, 2)}`)).json().slots;
    assert.ok(rs.some((s) => s.start === slots[0].start), "its own time is free for itself");
    const moved = (await pub("POST", `/v1/public/appointments/${t}/reschedule`, { start: rs[3].start })).json();
    assert.deepEqual([moved.success, moved.status, moved.start], [true, "rescheduled", rs[3].start]);
    const [row] = await q("SELECT * FROM appointments WHERE id = $1", [out.appointment_id]);
    assert.equal(row.reschedule_count, 1);
    assert.deepEqual(row.reminders_sent, {});
    assert.equal(row.extra.previous_start_time, slots[0].start);
    const [ob] = await q("SELECT * FROM outbox WHERE entity_id = $1 AND topic = 'appointment.updated' ORDER BY id DESC LIMIT 1", [out.appointment_id]);
    assert.ok(sent.email.some((m) => /^Rescheduled/.test(m.subject)));
    assert.equal(eventsFromOutbox({ ...ob, before: (await q("SELECT before FROM outbox WHERE entity_id = $1 AND changed @> ARRAY['start_time'] ORDER BY id DESC LIMIT 1", [out.appointment_id]))[0].before }).find((e) => e.type === "appointment_status_changed")?.payload.status, "rescheduled");
    const taken = await pub("POST", `/v1/public/appointments/${t}/reschedule`, { start: "2020-01-01T00:00:00Z" });
    assert.equal(taken.statusCode, 412);

    const c = (await pub("POST", `/v1/public/appointments/${t}/cancel`, { reason: "Travel" })).json();
    assert.deepEqual([c.status, c.can_cancel, c.cancel_reason], ["cancelled", false, "Travel"]);
    assert.ok(sent.email.some((m) => /^Cancelled/.test(m.subject)));
    assert.equal((await pub("POST", `/v1/public/appointments/${t}/cancel`, {})).statusCode, 412, "already cancelled");
    assert.equal((await pub("POST", `/v1/public/appointments/${t}/reschedule`, { start: rs[4].start })).statusCode, 412);
    const titles = (await q("SELECT data->>'title' AS t FROM contact_activities WHERE data->>'appointment_id' = $1 ORDER BY created_at", [out.appointment_id])).map((x) => x.t);
    assert.deepEqual(titles, ["Booked: Consult", "Rescheduled: Consult", "Cancelled: Consult"]);
  });

  test("rate limits: 5 booking attempts per address per 10 minutes", async () => {
    let last;
    for (let i = 0; i < 6; i++) last = await pub("POST", "/v1/public/booking/S1/consult/book", { start: "2020-01-01T00:00:00Z", ...booker(90 + i) }, "192.0.2.77");
    assert.equal(last.statusCode, 429);
    assert.equal((await pub("POST", "/v1/public/booking/S1/consult/book", { warmup: true }, "192.0.2.77")).json().ok, true, "warm-up answers without counting");
  });
});

/* ---- concurrency ------------------------------------------------------------------------------------------------ */

describe("double booking under concurrency", () => {
  const race = async (slug, start, n) => {
    const rs = await Promise.all(Array.from({ length: n }, (_, i) => pub("POST", `/v1/public/booking/S1/${slug}/book`, { start, ...booker(`r${slug}${i}`) })));
    const okOnes = rs.filter((r) => r.statusCode === 200).map((r) => r.json());
    const refused = rs.filter((r) => r.statusCode === 412);
    assert.equal(okOnes.length + refused.length, n, rs.map((r) => r.body).join("\n"));
    for (const r of refused) assert.match(r.json().error.message, /no longer available/);
    return okOnes;
  };

  test("personal calendar: 10 people press Book for the same time, exactly one gets it", async () => {
    await calendar({ name: "Solo", slug: "solo", members: [{ uid: "calStaff2" }], calendar_type: "personal" });
    const day = weekday(9, 3);
    const won = await race("solo", `${day}T04:00:00.000Z`, 10);
    assert.equal(won.length, 1);
    const n = await q("SELECT count(*)::int AS n FROM appointments WHERE owner_uid = 'calStaff2' AND start_time = $1", [`${day}T04:00:00.000Z`]);
    assert.equal(n[0].n, 1);
  });

  test("round robin with two hosts: 10 at once -> two bookings, one per host; a third host's other calendar blocks too", async () => {
    await calendar({ name: "Team", slug: "team", members: [{ uid: "calStaff" }, { uid: "calStaff3" }], calendar_type: "round_robin" });
    const day = weekday(9, 4);
    const won = await race("team", `${day}T05:00:00.000Z`, 10);
    assert.equal(won.length, 2);
    const owners = (await q("SELECT owner_uid FROM appointments WHERE id = ANY($1::text[]) ORDER BY owner_uid", [won.map((w) => w.appointment_id)])).map((r) => r.owner_uid);
    assert.deepEqual(owners, ["calStaff", "calStaff3"]);
    // calStaff is now busy then on every calendar: the Consult page no longer offers that time
    const consult = (await pub("GET", `/v1/public/booking/S1/consult/slots?from=${day}&to=${day}`)).json().slots.map((s) => s.start);
    assert.ok(!consult.includes(`${day}T05:00:00.000Z`));
  });

  test("class calendar with 3 seats: 6 at once -> 3 seats taken, seats_left counts down", async () => {
    await calendar({ name: "Yoga", slug: "yoga", members: [{ uid: "calStaff2" }], calendar_type: "class", seats_per_slot: 3 });
    const day = weekday(10, 5);
    const before1 = (await pub("GET", `/v1/public/booking/S1/yoga/slots?from=${day}&to=${day}`)).json().slots[0];
    assert.equal(before1.seats_left, 3);
    const won = await race("yoga", before1.start, 6);
    assert.equal(won.length, 3);
    const after1 = (await pub("GET", `/v1/public/booking/S1/yoga/slots?from=${day}&to=${day}`)).json().slots;
    assert.ok(!after1.some((s) => s.start === before1.start), "full");
  });

  test("equal distribution: the host with fewer recent bookings gets the next one", async () => {
    const c = await calendar({ name: "Fair", slug: "fair", members: [{ uid: "calStaff2" }, { uid: "calStaff3" }], calendar_type: "round_robin", round_robin_strategy: "equal_distribution" });
    const day = weekday(20, 1); // [20,26]: never weekday(6)
    const s = (await pub("GET", `/v1/public/booking/S1/fair/slots?from=${day}&to=${day}`)).json().slots;
    const first = (await pub("POST", "/v1/public/booking/S1/fair/book", { start: s[0].start, ...booker("f1") })).json();
    const second = (await pub("POST", "/v1/public/booking/S1/fair/book", { start: s[2].start, ...booker("f2") })).json();
    const owners = (await q("SELECT owner_uid FROM appointments WHERE booking_calendar_id = $1 ORDER BY created_at", [c.id])).map((r) => r.owner_uid);
    assert.equal(new Set(owners).size, 2, `${first.host_name} then ${second.host_name}`);
  });
});

/* ---- staff appointments, blocked time, reminders, public API ---------------------------------------------------- */

describe("staff appointments, blocked time, reminders, public API", () => {
  test("appointments CRUD; blocked time removes slots; the contact gets a timeline entry", async () => {
    const c = await calendar({ name: "Desk", slug: "desk", members: [{ uid: "calStaff" }] });
    const day = weekday(16, 2); // [16,22] days: never the weekday(8, 2) booking day
    const k = (await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Asha", email: "asha.cal@example.test" }, "agencyOwner", 201)).contact;
    const a = (await ok("POST", "/v1/accounts/S1/appointments", { title: "Call Asha", contact_id: k.id, start_time: `${day}T03:30:00Z`, type: "call", owner_uid: "calStaff", manage_nonce: "x" }, "staff", 201)).appointment;
    assert.equal(a.end_time, `${day}T04:00:00.000Z`, "30 minutes by default");
    assert.ok(!("manage_nonce" in a));
    assert.equal((await q("SELECT count(*)::int AS n FROM contact_activities WHERE contact_id = $1 AND data->>'title' = 'Scheduled: Call Asha'", [k.id]))[0].n, 1);
    const blocked = (await ok("POST", "/v1/accounts/S1/blocked-times", { start_time: `${day}T05:00:00Z`, end_time: `${day}T06:30:00Z`, owner_uid: "calStaff" }, "staff", 201)).blocked_time;
    assert.deepEqual([blocked.type, blocked.status, blocked.title], ["blocked", "blocked", "Blocked Off Time"]);
    const free = (await ok("POST", `/v1/accounts/S1/calendars/${c.id}/availability`, { from: day, to: day }, "staff")).slots.map((s) => s.start);
    assert.deepEqual(free, [`${day}T04:00:00.000Z`, `${day}T04:30:00.000Z`], "09:00 booked, 10:30-12:00 blocked");
    assert.deepEqual((await ok("GET", `/v1/accounts/S1/blocked-times?from=${day}T00:00:00Z&to=${day}T23:59:00Z`)).blocked_times.map((x) => x.id), [blocked.id]);
    assert.deepEqual((await ok("GET", `/v1/accounts/S1/appointments?type=appointments&from=${day}T00:00:00Z&to=${day}T23:59:00Z`)).appointments.map((x) => x.id), [a.id]);
    const moved = (await ok("PATCH", `/v1/accounts/S1/appointments/${a.id}`, { start_time: `${day}T04:00:00Z`, end_time: `${day}T04:30:00Z`, reminders_sent: {}, previous_start_time: a.start_time }, "staff")).appointment;
    assert.equal(moved.start_time, `${day}T04:00:00.000Z`);
    assert.equal((await call("PATCH", `/v1/accounts/S1/appointments/${a.id}`, "viewer", { title: "x" })).statusCode, 403);
    const staffBook = await call("POST", `/v1/accounts/S1/calendars/${c.id}/bookings`, "staff", { start: `${day}T03:30:00.000Z`, contact: { email: "walkin@example.test" } });
    assert.equal(staffBook.statusCode, 201, staffBook.body);
    assert.equal((await call("DELETE", `/v1/accounts/S1/appointments/${a.id}`, "staff")).statusCode, 403);
    await ok("DELETE", `/v1/accounts/S1/appointments/${a.id}`, undefined, "calCancel");
    const [purged] = await q("SELECT * FROM outbox WHERE entity_id = $1 AND topic = 'appointment.purged'", [a.id]);
    assert.ok(purged, "a delete is an outbox event (workflow waits on it wake up)");
  });

  test("API across a DST switch: a New York member's hours on a calendar in IST (2027-03-14 spring forward)", async () => {
    const c = await calendar({ name: "NY", slug: "ny-desk", availability_source: "members", custom_schedule: null, max_days_ahead: 400, members: [{ uid: "calStaff3" }], timezone: "Asia/Kolkata" });
    await ok("PUT", "/v1/accounts/S1/calendar-schedules/calStaff3", { timezone: "GMT-05:00 America/New_York (EST)", weekly_hours: { Mon: { enabled: true, slots: [{ start: "09:00 AM", end: "10:00 AM" }] } } }, "agencyOwner");
    const at = async (d) => (await ok("POST", `/v1/accounts/S1/calendars/${c.id}/availability`, { from: d, to: d }, "staff")).slots.map((s) => s.start);
    assert.deepEqual(await at("2027-03-08"), ["2027-03-08T14:00:00.000Z", "2027-03-08T14:30:00.000Z"], "EST");
    assert.deepEqual(await at("2027-03-15"), ["2027-03-15T13:00:00.000Z", "2027-03-15T13:30:00.000Z"], "EDT");
    // the IST calendar day of 2027-03-16 (UTC+5:30) holds no New York Monday hours
    assert.deepEqual(await at("2027-03-16"), []);
  });

  test("reminders: the closest due offset once, older ones skipped, no double sends; off for other accounts", async () => {
    const day = weekday(17, 3); // [17,23]: never weekday(9, 3)
    const s = (await pub("GET", `/v1/public/booking/S1/consult/slots?from=${day}&to=${day}`)).json().slots;
    const b = (await pub("POST", "/v1/public/booking/S1/consult/book", { start: s[0].start, consent: true, ...booker("rem", { answers: { q1: "R" } }) })).json();
    const calendars = createCalendars({ pool: db.pool, config });
    const start = Date.parse(s[0].start);
    sent.email.length = 0;
    sent.sms.length = 0;
    const st = await runReminderSweep(calendars.cc, { now: start - 59 * 60000 });
    assert.ok(st.sent >= 1);
    const mine = sent.email.filter((m) => /^Reminder: Consult in 1 hour/.test(m.subject));
    assert.equal(mine.length, 1);
    assert.ok(mine[0].html.includes("/appointment/"), "manage link rebuilt from the nonce");
    assert.equal(sent.sms.filter((m) => /^Reminder/.test(m.message)).length, 1);
    const [row] = await q("SELECT reminders_sent, extra FROM appointments WHERE id = $1", [b.appointment_id]);
    assert.ok(row.reminders_sent["60"] && /^skipped:/.test(row.reminders_sent["1440"]));
    assert.equal(row.extra.reminder_log["60"].email, true);
    sent.email.length = 0;
    await runReminderSweep(calendars.cc, { now: start - 58 * 60000 });
    assert.equal(sent.email.filter((m) => /^Reminder/.test(m.subject)).length, 0, "claimed once");
    const off = createCalendars({ pool: db.pool, config: { ...config, calendars: calConfig({ remindersAccounts: new Set() }) } });
    assert.equal((await runReminderSweep(off.cc, { now: start - 59 * 60000 })).checked, 0);
  });

  test("staff move (drag) and staff cancel: the contact is told, the reschedule count moves, reminders are sent again for the new time", async () => {
    const day = weekday(24, 2);
    const s = (await pub("GET", `/v1/public/booking/S1/consult/slots?from=${day}&to=${day}`)).json().slots;
    const b = (await pub("POST", "/v1/public/booking/S1/consult/book", { start: s[0].start, consent: true, ...booker("mv", { answers: { q1: "R" } }) })).json();
    const calendars = createCalendars({ pool: db.pool, config });
    const start = Date.parse(s[0].start);
    await runReminderSweep(calendars.cc, { now: start - 59 * 60000 });
    assert.equal(sent.email.filter((m) => /^Reminder: Consult in 1 hour/.test(m.subject)).length, 1);
    sent.email.length = 0;
    sent.sms.length = 0;
    // the Calendars page drag: new start / end + reminders_sent {} (calendarModel.movedFields)
    const newStart = new Date(start + 2 * 3600000).toISOString();
    const moved = (await ok("PATCH", `/v1/accounts/S1/appointments/${b.appointment_id}`, { start_time: newStart, end_time: new Date(start + 2.5 * 3600000).toISOString(), reminders_sent: {} })).appointment;
    assert.equal(moved.reschedule_count, 1);
    assert.equal(moved.previous_start_time, new Date(start).toISOString());
    const toContact = (re) => sent.email.filter((m) => re.test(m.subject) && !/ with Guest/.test(m.subject)); // host copies say "with <contact>"
    const notice = toContact(/rescheduled/i);
    assert.equal(notice.length, 1, sent.email.map((m) => m.subject).join(" | "));
    assert.ok(notice[0].html.includes("/appointment/"), "with a fresh manage link");
    // the reminder before the NEW time goes out again (new key: the count is part of it)
    sent.email.length = 0;
    await runReminderSweep(calendars.cc, { now: Date.parse(newStart) - 59 * 60000 });
    assert.equal(sent.email.filter((m) => /^Reminder: Consult in 1 hour/.test(m.subject)).length, 1);
    // an edit that does not move it says nothing
    sent.email.length = 0;
    await ok("PATCH", `/v1/accounts/S1/appointments/${b.appointment_id}`, { notes: "Bring documents", status: "confirmed" });
    assert.equal(sent.email.length, 0);
    // "showed" / "no_show" / "invalid" are kept as written
    for (const st of ["showed", "no_show", "invalid"]) assert.equal((await ok("PATCH", `/v1/accounts/S1/appointments/${b.appointment_id}`, { status: st })).appointment.status, st);
    // the status menu's Cancelled: the contact gets the cancellation notice, once
    await ok("PATCH", `/v1/accounts/S1/appointments/${b.appointment_id}`, { status: "cancelled", cancel_reason: "Host is ill" });
    await ok("PATCH", `/v1/accounts/S1/appointments/${b.appointment_id}`, { status: "cancelled" });
    const cancels = toContact(/cancel/i);
    assert.ok(sent.email.some((m) => / with Guest/.test(m.subject) && /cancel/i.test(m.subject)), "the host is told too");
    assert.equal(cancels.length, 1, sent.email.map((m) => m.subject).join(" | "));
    // notify: false (the dialog's "don't tell the contact") is quiet
    const b2 = (await pub("POST", "/v1/public/booking/S1/consult/book", { start: s[1].start, consent: true, ...booker("mv2", { answers: { q1: "R" } }) })).json();
    sent.email.length = 0;
    await ok("PATCH", `/v1/accounts/S1/appointments/${b2.appointment_id}`, { start_time: new Date(Date.parse(s[1].start) + 3600000).toISOString(), notify: false });
    assert.equal(sent.email.length, 0);
  });

  test("public REST API: GET /v1/appointments by id cursor and by date range", async () => {
    const key = (await ok("POST", "/v1/agencies/A1/api-keys", { name: "Cal" }, "agencyOwner", 201)).key.key;
    const api = (url) => app.inject({ method: "GET", url, headers: { authorization: `Bearer ${key}`, "x-sub-account-id": "S1" } });
    const all = (await api("/v1/appointments?limit=100")).json();
    assert.ok(all.data.length >= 5);
    assert.ok(all.data.every((a) => !("manage_token_hash" in a) && !("manage_nonce" in a)));
    const from = new Date(Date.now()).toISOString();
    const p1 = (await api(`/v1/appointments?from=${from}&limit=2`)).json();
    assert.equal(p1.data.length, 2);
    const p2 = (await api(`/v1/appointments?from=${from}&limit=2&cursor=${encodeURIComponent(p1.next_cursor)}`)).json();
    assert.ok(Date.parse(p2.data[0].start_time) > Date.parse(p1.data[1].start_time));
    assert.equal((await api("/v1/appointments?from=yesterday")).json().error.code, "invalid_date");
  });
});

/* ---- Google / Outlook sync with a fake provider ----------------------------------------------------------------- */

describe("calendar sync (fake Google, nothing real is contacted)", () => {
  const calls = [];
  const events = [];
  function fakeFetch(url, opts = {}) {
    const u = String(url);
    calls.push({ url: u, method: opts.method || "GET", body: opts.body });
    const json = (status, body) => Promise.resolve({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });
    if (u.startsWith("https://oauth2.googleapis.com/token")) {
      const form = new URLSearchParams(opts.body);
      if (form.get("grant_type") === "authorization_code") return json(200, { access_token: "at-1", refresh_token: "rt-1", expires_in: 3600, scope: "openid email https://www.googleapis.com/auth/calendar.events" });
      return json(200, { access_token: "at-2", expires_in: 3600 });
    }
    if (u.startsWith("https://openidconnect.googleapis.com/v1/userinfo")) return json(200, { email: "Cal.Staff@Example.test", name: "Cal" });
    if (u.includes("/calendars/primary/events") && (opts.method || "GET") === "GET") return json(200, { items: events, nextSyncToken: "sync-1", timeZone: "Asia/Kolkata" });
    if (u.includes("/calendars/primary/events") && opts.method === "POST") return json(200, { id: `g-${calls.length}`, updated: "2026-11-29T00:00:00Z", htmlLink: "https://calendar.google.test/e", hangoutLink: "https://meet.google.test/abc" });
    if (u.includes("/calendars/primary/events/") && opts.method === "PATCH") return json(200, { id: u.split("/").pop(), updated: "2026-11-29T01:00:00Z" });
    return json(404, { error: { message: "unexpected" } });
  }
  const syncCfg = () => ({ ...config, calendars: calConfig({ syncEnabled: true, oauth: { google: { clientId: "cid", clientSecret: "csecret" }, outlook: { clientId: "", clientSecret: "" } }, redirectUri: "https://api.example.test/api/v1/calendar-oauth/callback" }) });

  test("pure: contentHash / decidePush (loop prevention, opt-out, read-only providers)", () => {
    const a = { id: "a", title: "T", start_time: "2026-12-01T10:00:00.000Z", end_time: "2026-12-01T10:30:00.000Z", owner_uid: "u", status: "scheduled" };
    assert.equal(decidePush(null, a).action, "create");
    assert.equal(decidePush(null, { ...a, sync_hash: contentHash(a) }).action, "none", "written by the sync itself");
    assert.equal(decidePush(null, { ...a, external_id: "x", sync_hash: "old" }).action, "update");
    assert.equal(decidePush(null, { ...a, sync_to_google: false }).action, "none");
    assert.equal(decidePush(null, { ...a, source: "calcom" }).action, "none");
    assert.equal(decidePush({ ...a, external_provider: "google", external_id: "x", external_connection_id: "c" }, null).action, "delete");
  });

  test("off by default: connect refuses, listing says not configured", async () => {
    const r = await call("POST", "/v1/accounts/S1/calendar-connections/oauth", "calStaff", { provider: "google", returnUrl: "https://app.example.test/x" });
    assert.equal(r.statusCode, 412);
    const l = (await ok("GET", "/v1/accounts/S1/calendar-connections", undefined, "calStaff"));
    assert.deepEqual([l.enabled, l.configured.google], [false, false]);
  });

  test("OAuth (PKCE, single-use state) -> sealed tokens -> pull -> push with Meet link -> no echo", async () => {
    const cals = createCalendars({ pool: db.pool, config: syncCfg(), fetchImpl: fakeFetch });
    const { sync } = cals;
    await assert.rejects(() => sync.startOAuth({ uid: "calStaff", accountId: "S1", provider: "google", returnUrl: "https://evil.test/x" }), /returnUrl/);
    const { url } = await sync.startOAuth({ uid: "calStaff", accountId: "S1", provider: "google", returnUrl: "https://app.example.test/account/S1/calendars" });
    const params = new URL(url).searchParams;
    assert.equal(params.get("code_challenge_method"), "S256");
    assert.equal(params.get("redirect_uri"), "https://api.example.test/api/v1/calendar-oauth/callback");
    const state = params.get("state");
    const guestId = (await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Known", email: "known.guest@example.test" }, "agencyOwner", 201)).contact.id;
    events.push(
      { id: "ev1", status: "confirmed", summary: "Coffee", start: { dateTime: "2026-12-07T05:00:00Z" }, end: { dateTime: "2026-12-07T05:30:00Z" }, attendees: [{ email: "known.guest@example.test" }], updated: "u1" },
      { id: "ev2", status: "confirmed", summary: "Lead chat", start: { dateTime: "2026-12-07T06:00:00Z" }, end: { dateTime: "2026-12-07T06:30:00Z" }, attendees: [{ email: "new.lead@gmail.com", displayName: "New Lead" }], updated: "u1" },
      { id: "ev3", status: "confirmed", summary: "Holiday", start: { date: "2026-12-08" }, end: { date: "2026-12-09" }, transparency: "transparent", updated: "u1" },
    );
    // events written before the connection existed are delivered now and queue nothing
    const worker = createWorker({ pool: db.pool, handlers: [sync.pushHandler] });
    while ((await worker.runOnce()) > 0);
    assert.equal((await q("SELECT count(*)::int AS n FROM calendar_push_queue"))[0].n, 0, "no connection, nothing queued");
    const cb = await sync.oauthCallback({ code: "the-code", state });
    assert.equal(cb.status, 200);
    assert.match(cb.html, /CALENDAR_OAUTH_SUCCESS/);
    assert.equal((await sync.oauthCallback({ code: "the-code", state })).html.includes("already used"), true, "state is single use");
    const [conn] = await q("SELECT * FROM calendar_connections WHERE id = 'calStaff_S1_google'");
    assert.equal(conn.email, "cal.staff@example.test");
    assert.ok(conn.refresh_token_enc.startsWith("v1.") && !conn.refresh_token_enc.includes("rt-1"), "sealed at rest");
    assert.equal(sync.box.open(conn.refresh_token_enc), "rt-1");
    assert.deepEqual(conn.sync_tokens, { primary: "sync-1" });
    const pulled = await q("SELECT * FROM appointments WHERE external_connection_id = 'calStaff_S1_google' ORDER BY external_id");
    assert.deepEqual(pulled.map((p) => p.external_id), ["ev1", "ev2", "ev3"]);
    assert.equal(pulled[0].contact_id, guestId, "invitee matched to the contact");
    const [lead] = await q("SELECT * FROM contacts WHERE email_key = 'new.lead@gmail.com'");
    assert.equal(pulled[1].contact_id, lead.id, "new invitee becomes a lead");
    assert.equal(pulled[2].busy, false, "Free events never block");
    assert.equal(pulled[2].start_time.toISOString(), "2026-12-07T18:30:00.000Z", "all-day = the day in the calendar's zone (IST)");
    // pulled rows are not pushed back
    while ((await worker.runOnce()) > 0);
    assert.equal((await q("SELECT count(*)::int AS n FROM calendar_push_queue"))[0].n, 0, "sync_hash stops the echo");
    // a CRM appointment of that host is pushed once and gets the Meet link
    const a = (await ok("POST", "/v1/accounts/S1/appointments", { title: "Demo", start_time: "2026-12-07T08:00:00Z", owner_uid: "calStaff", conference_provider: "google_meet" }, "calStaff", 201)).appointment;
    while ((await worker.runOnce()) > 0);
    assert.equal(await sync.drainPushQueue(), 1);
    const posts = calls.filter((c) => c.method === "POST" && c.url.includes("/events"));
    assert.equal(posts.length, 1);
    assert.equal(JSON.parse(posts[0].body).extendedProperties.private.nirantar_appointment_id, a.id);
    const [pushed] = await q("SELECT * FROM appointments WHERE id = $1", [a.id]);
    assert.equal(pushed.external_provider, "google");
    assert.equal(pushed.meeting_url, "https://meet.google.test/abc");
    assert.equal(pushed.sync_hash, contentHash(appointmentDoc(pushed)));
    while ((await worker.runOnce()) > 0);
    assert.equal(await sync.drainPushQueue(), 0, "the write-back is not pushed again");
    // an edit is an update (PATCH)
    await ok("PATCH", `/v1/accounts/S1/appointments/${a.id}`, { title: "Demo v2" }, "calStaff");
    while ((await worker.runOnce()) > 0);
    await sync.drainPushQueue();
    assert.equal(calls.filter((c) => c.method === "PATCH").length, 1);
    // live busy check for bookings counts the provider's own events but not ours
    events.push({ id: "ev4", status: "confirmed", summary: "Dentist (made after the last pull)", start: { dateTime: "2026-12-07T09:00:00Z" }, end: { dateTime: "2026-12-07T10:00:00Z" }, updated: "u2" });
    const busy = await sync.liveBusy("S1", [{ uid: "calStaff" }], Date.parse("2026-12-06T00:00:00Z"), Date.parse("2026-12-09T00:00:00Z"));
    assert.deepEqual(busy.calStaff, [{ start: Date.parse("2026-12-07T09:00:00Z"), end: Date.parse("2026-12-07T10:00:00Z") }], "imported / own events are already appointments; Free ones never block");
    const view = (await ok("GET", "/v1/accounts/S1/calendar-connections", undefined, "calStaff"));
    assert.equal(view.connections[0].email, "cal.staff@example.test");
    assert.ok(!JSON.stringify(view).includes("v1."), "no sealed token leaves the server");
    await sync.disconnect({ uid: "calStaff", accountId: "S1", provider: "google" });
    assert.ok(calls.some((c) => c.url.startsWith("https://oauth2.googleapis.com/revoke")));
    assert.equal((await q("SELECT count(*)::int AS n FROM calendar_connections"))[0].n, 0);
  });
});
