/**
 * Importer: the calendars step (lib/calendars.mjs) on a REAL PostgreSQL with SYNTHETIC fixtures only.
 * Run: node --test migration/importer/test/
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startPg } from "../../../server/test/helpers/pg.js";
import { runLoad } from "../load.mjs";
import { appointmentDoc, calendarDoc } from "../../../server/src/calendars/model.js";

const T0 = "2026-10-01T10:00:00.000Z";
const rec = (coll, id, data) => ({ path: `${coll}/${id}`, id, createTime: T0, updateTime: T0, data });

function fixtures() {
  return {
    SubAccount: [rec("SubAccount", "S1", { name: "Alpha", agency_id: "A1", timezone: "Asia/Kolkata" }), rec("SubAccount", "S2", { name: "Beta", agency_id: "A2" })],
    BookingCalendar: [
      rec("BookingCalendar", "cal1", { sub_account_id: "S1", name: "Intro", slug: "intro", group: "g1", members: [{ uid: "u1" }], duration_minutes: 30, reminders: { offsets_minutes: [60] }, created_at: T0 }),
      rec("BookingCalendar", "cal2", { sub_account_id: "S1", title: "Old style", active: false, slug: "has space" }),
      rec("BookingCalendar", "calX", { name: "No scope" }),
    ],
    CalendarGroup: [rec("CalendarGroup", "g1", { sub_account_id: "S1", name: "Sales", slug: "sales", description: "All sales" })],
    CalendarSchedule: [
      rec("CalendarSchedule", "S1_u1", { sub_account_id: "S1", staff_id: "u1", timezone: "Asia/Kolkata", weekly_hours: { Mon: { enabled: true, slots: [{ start: "09:00 AM", end: "05:00 PM" }] } } }),
      rec("CalendarSchedule", "S2_u1", { sub_account_id: "S1", staff_id: "u1" }),
    ],
    CalendarPreferences: [rec("CalendarPreferences", "S1", { sub_account_id: "S1", widget: { time_format: "13:30" } })],
    Appointment: [
      rec("Appointment", "ap1", { sub_account_id: "S1", title: "Intro with Asha", start_time: "2026-12-01T03:30:00.000Z", end_time: "2026-12-01T04:00:00.000Z", status: "scheduled",
        booking_calendar_id: "cal1", owner_uid: "u1", member_uids: ["u1"], assigned_to: "U1@Example.test", contact_id: "k1", contact_email: "Asha@Example.test",
        manage_token_hash: "ab".repeat(32), manage_nonce: "n1", reminders_sent: { 1440: T0 }, answers: { q1: "x" }, guests: ["g@example.test"], created_at: T0, updated_at: T0 }),
      rec("Appointment", "ap2", { sub_account_id: "S1", title: "Blocked Off Time", type: "blocked", status: "blocked", busy: true, start_time: "2026-12-02T05:00:00.000Z", end_time: "2026-12-02T06:00:00.000Z" }),
      rec("Appointment", "ap3", { sub_account_id: "S1", title: "Synced", start_time: "not a date", end_time: "2026-12-02T06:00:00.000Z", external_provider: "google", external_id: "ev1", sync_hash: "h" }),
      rec("Appointment", "ap4", { sub_account_id: "GONE", title: "Orphan", start_time: T0 }),
    ],
    CalendarConnections: [rec("CalendarConnections", "u1_S1_google", { sub_account_id: "S1", uid: "u1", provider: "google", email: "U1@example.test", status: "connected", refresh_token_enc: "v1:secret", access_token_enc: "v1:secret2", sync_tokens: { primary: "x" } })],
    CalendarSecrets: [rec("CalendarSecrets", "manage_links", { key: "f".repeat(64), created_at: T0 })],
  };
}

function writeExport(dir, data) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [key, rows] of Object.entries(data)) {
    const body = rows.map((r) => JSON.stringify(r) + "\n").join("");
    fs.writeFileSync(path.join(dir, `${key}.ndjson`), body);
    fs.writeFileSync(path.join(dir, `${key}.checkpoint.json`), JSON.stringify({ key, docs: rows.length, bytes: Buffer.byteLength(body), done: true }));
  }
}

let pg;
let tmp;
let dir;
const quiet = { log: () => {} };
before(async () => {
  pg = await startPg();
  process.env.IMPORTER_CAL_URL = pg.url;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "importer-cal-"));
  dir = path.join(tmp, "firestore", "2026-01-01T00-00-00");
  writeExport(dir, fixtures());
});
after(async () => {
  await pg?.stop();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

test("calendars step: every collection mapped, rejects counted, no outbox, no tokens, idempotent", async () => {
  const dry = await runLoad({ export: dir, dryRun: true, only: "calendars" }, quiet);
  assert.equal(dry.collections.Appointment.accepted, 3);
  assert.equal(dry.collections.Appointment.rejected["sub-account not in the SubAccount export"], 1);

  const r = await runLoad({ export: dir, databaseUrlEnv: "IMPORTER_CAL_URL", only: "calendars" }, quiet);
  assert.equal(r.outboxEventsWritten, 0);
  assert.deepEqual([r.collections.BookingCalendar.inserted, r.collections.BookingCalendar.rejected["missing sub_account_id"]], [2, 1]);
  assert.equal(r.collections.CalendarSchedule.rejected["id is not <sub_account_id>_<user>"], 1);
  const db = pg.pool;
  const cal = calendarDoc((await db.query("SELECT * FROM booking_calendars WHERE id = 'cal1'")).rows[0]);
  assert.deepEqual([cal.name, cal.slug, cal.group, cal.duration_minutes, cal.members[0].uid, cal.created_at], ["Intro", "intro", "g1", 30, "u1", T0]);
  const old = calendarDoc((await db.query("SELECT * FROM booking_calendars WHERE id = 'cal2'")).rows[0]);
  assert.deepEqual([old.name, old.active, old.title], ["Old style", false, "Old style"]);
  const ap1 = appointmentDoc((await db.query("SELECT * FROM appointments WHERE id = 'ap1'")).rows[0]);
  assert.deepEqual([ap1.start_time, ap1.assigned_to, ap1.contact_email, ap1.manage_nonce, ap1.reminders_sent["1440"], ap1.answers.q1, ap1.guests[0]],
    ["2026-12-01T03:30:00.000Z", "u1@example.test", "asha@example.test", "n1", T0, "x", "g@example.test"]);
  const ap2 = (await db.query("SELECT * FROM appointments WHERE id = 'ap2'")).rows[0];
  assert.deepEqual([ap2.type, ap2.status, ap2.busy], ["blocked", "blocked", true]);
  const ap3 = (await db.query("SELECT * FROM appointments WHERE id = 'ap3'")).rows[0];
  assert.equal(ap3.start_time, null);
  assert.equal(ap3.extra.start_time_raw, "not a date");
  assert.equal((await db.query("SELECT doc FROM calendar_preferences WHERE id = 'S1'")).rows[0].doc.widget.time_format, "13:30");
  assert.equal((await db.query("SELECT user_id FROM calendar_schedules")).rows[0].user_id, "u1");
  const [conn] = (await db.query("SELECT * FROM calendar_connections")).rows;
  assert.deepEqual([conn.status, conn.email, conn.refresh_token_enc, conn.access_token_enc], ["needs_reauth", "u1@example.test", null, null]);
  assert.ok(!JSON.stringify(conn).includes("secret"), "no Firebase token copied");
  assert.equal((await db.query("SELECT value FROM calendar_secrets WHERE id = 'manage_links'")).rows[0].value, "f".repeat(64));

  // re-run: nothing changes; a reconnected VPS connection is never overwritten
  await db.query("UPDATE calendar_connections SET status = 'connected', last_error = NULL");
  const again = await runLoad({ export: dir, databaseUrlEnv: "IMPORTER_CAL_URL", only: "calendars" }, quiet);
  for (const k of ["BookingCalendar", "Appointment", "CalendarSchedule", "CalendarConnections"]) assert.deepEqual([again.collections[k].inserted, again.collections[k].updated], [0, 0], k);
  assert.equal((await db.query("SELECT status FROM calendar_connections")).rows[0].status, "connected");
  assert.equal(again.collections.CalendarSecrets.note, "already loaded");
});
