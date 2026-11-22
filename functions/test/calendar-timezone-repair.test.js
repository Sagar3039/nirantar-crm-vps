/**
 * One-off repair of calendar time zones left on the old US default (src/calendar/timezoneRepair.js,
 * scripts/repairCalendarTimezones.js). docs/audit/CALENDARS_SWEEP_2026-11-22.md, finding C2.
 * Run with: cd functions && node --test test/calendar-timezone-repair.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const R = require("../src/calendar/timezoneRepair");

// Minimal Firestore: equality where (dotted paths), doc get / update (dotted keys).
function fakeDb(seed) {
  const store = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  const at = (obj, path) => path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
  const db = {
    store,
    collection: (coll) => ({
      where: (field, op, value) => ({
        async get() {
          const docs = [...store.entries()]
            .filter(([k, v]) => k.startsWith(`${coll}/`) && op === "==" && at(v, field) === value)
            .map(([k, v]) => ({ id: k.slice(coll.length + 1), data: () => JSON.parse(JSON.stringify(v)) }));
          return { docs };
        },
      }),
      doc: (id) => ({
        async get() { const v = store.get(`${coll}/${id}`); return { exists: v !== undefined, data: () => v }; },
        async update(patch) {
          const cur = store.get(`${coll}/${id}`);
          for (const [k, v] of Object.entries(patch)) {
            const parts = k.split(".");
            let t = cur;
            for (const p of parts.slice(0, -1)) t = t[p] ||= {};
            t[parts[parts.length - 1]] = v;
          }
        },
      }),
    }),
  };
  return db;
}

const OLD = R.OLD_DEFAULT_LABEL;
const BEFORE = "2026-11-10T10:00:00.000Z";
const AFTER = "2026-11-21T12:00:00.000Z";

function seed() {
  return fakeDb({
    "SubAccount/in_tz": { timezone: "Asia/Kolkata", country: "United States" }, // BasicDetails defaulted the country
    "SubAccount/in_country": { country: "India" },
    "SubAccount/in_dial": { phone_country_code: "+91" },
    "SubAccount/us": { timezone: "America/New_York", country: "India" },
    "SubAccount/unknown": {},
    // Availability schedules
    "CalendarSchedule/in_tz_u1": { sub_account_id: "in_tz", timezone: OLD, updated_at: BEFORE },
    "CalendarSchedule/in_country_u1": { sub_account_id: "in_country", timezone: OLD, updated_at: BEFORE },
    "CalendarSchedule/in_dial_u1": { sub_account_id: "in_dial", timezone: OLD }, // never stamped: oldest builds
    "CalendarSchedule/in_tz_late": { sub_account_id: "in_tz", timezone: OLD, updated_at: AFTER }, // saved after the fix: a choice
    "CalendarSchedule/in_tz_kept": { sub_account_id: "in_tz", timezone: OLD, updated_at: BEFORE, timezone_confirmed: true },
    "CalendarSchedule/us_u1": { sub_account_id: "us", timezone: OLD, updated_at: BEFORE }, // a US sub-account
    "CalendarSchedule/unknown_u1": { sub_account_id: "unknown", timezone: OLD, updated_at: BEFORE },
    "CalendarSchedule/in_tz_typed": { sub_account_id: "in_tz", timezone: "America/New_York", updated_at: BEFORE }, // not the default label
    "CalendarSchedule/in_tz_ist": { sub_account_id: "in_tz", timezone: "GMT+05:30 Asia/Kolkata (IST)", updated_at: BEFORE },
    // Calendar custom hours
    "BookingCalendar/cal_custom": { sub_account_id: "in_tz", availability_source: "custom", timezone: "America/New_York", custom_schedule: { timezone: OLD, weekly_hours: {} }, updated_at: AFTER },
    "BookingCalendar/cal_members": { sub_account_id: "in_country", availability_source: "members", timezone: "Asia/Kolkata", custom_schedule: { timezone: OLD }, updated_at: BEFORE },
    "BookingCalendar/cal_us": { sub_account_id: "us", availability_source: "custom", timezone: "America/New_York", custom_schedule: { timezone: OLD } },
  });
}

test("India signal: an IST sub-account counts whatever its country says; an explicit other zone never does", () => {
  assert.equal(R.indiaSignal({ timezone: "Asia/Calcutta" }), "timezone");
  assert.equal(R.indiaSignal({ timezone: "Asia/Kolkata", country: "United States" }), "timezone");
  assert.equal(R.indiaSignal({ country: "India" }), "country");
  assert.equal(R.indiaSignal({ phone_country_code: "91" }), "dial_code");
  assert.equal(R.indiaSignal({ timezone: "America/New_York", country: "India" }), "");
  assert.equal(R.indiaSignal({}), "");
  assert.equal(R.indiaSignal(null), "");
});

test("plan: only the old default label, in Indian sub-accounts, unconfirmed and saved before the cutoff", async () => {
  const db = seed();
  const now = Date.parse("2026-11-23T00:00:00.000Z");
  const plan = await R.planRepairs(db, { now });
  const by = Object.fromEntries(plan.map((p) => [`${p.collection}/${p.id}`, p]));
  const repaired = plan.filter((p) => p.action === "repair").map((p) => `${p.collection}/${p.id}`).sort();
  assert.deepEqual(repaired, [
    "BookingCalendar/cal_custom",
    "BookingCalendar/cal_members",
    "CalendarSchedule/in_country_u1",
    "CalendarSchedule/in_dial_u1",
    "CalendarSchedule/in_tz_u1",
  ]);
  assert.equal(by["CalendarSchedule/in_tz_late"].why, "saved after the default changed (a choice)");
  assert.equal(by["CalendarSchedule/in_tz_kept"].why, "confirmed in the app");
  assert.equal(by["CalendarSchedule/us_u1"].why, "sub-account is not in India");
  assert.equal(by["CalendarSchedule/unknown_u1"].why, "sub-account is not in India");
  assert.equal(by["BookingCalendar/cal_us"].why, "sub-account is not in India");
  assert.equal(by["CalendarSchedule/in_tz_typed"], undefined, "other New York spellings are not even read");
  assert.equal(by["CalendarSchedule/in_tz_u1"].signal, "timezone");
  // A custom-hours calendar also gets its IANA zone fixed; a members calendar keeps its own.
  assert.equal(by["BookingCalendar/cal_custom"].patch.timezone, "Asia/Kolkata");
  assert.equal(by["BookingCalendar/cal_members"].patch.timezone, undefined);
});

test("dry run writes nothing; apply stamps timezone_repair; re-running finds nothing more", async () => {
  const db = seed();
  const now = Date.parse("2026-11-23T00:00:00.000Z");
  const before = JSON.stringify([...db.store]);
  const plan = await R.planRepairs(db, { now });
  assert.equal(JSON.stringify([...db.store]), before, "planning is read-only");
  assert.equal(await R.applyRepairs(db, plan), 5);
  const s = db.store.get("CalendarSchedule/in_tz_u1");
  assert.equal(s.timezone, R.IST_LABEL);
  assert.deepEqual(s.timezone_repair, { from: R.OLD_DEFAULT_LABEL, to: R.IST_LABEL, at: "2026-11-23T00:00:00.000Z", by: R.REPAIR_BY });
  const c = db.store.get("BookingCalendar/cal_custom");
  assert.equal(c.custom_schedule.timezone, R.IST_LABEL);
  assert.deepEqual(c.custom_schedule.weekly_hours, {}, "the rest of the custom schedule is kept");
  assert.equal(c.timezone, "Asia/Kolkata");
  assert.equal(db.store.get("CalendarSchedule/in_tz_late").timezone, R.OLD_DEFAULT_LABEL, "a later save is left alone");
  const again = await R.planRepairs(db, { now: now + 1000 });
  assert.equal(again.filter((p) => p.action === "repair").length, 0);
});

test("revert undoes untouched repairs only", async () => {
  const db = seed();
  const now = Date.parse("2026-11-23T00:00:00.000Z");
  await R.applyRepairs(db, await R.planRepairs(db, { now }));
  // Someone acknowledged one in the app, and changed another's zone by hand.
  db.store.get("CalendarSchedule/in_country_u1").timezone_repair.acknowledged_at = "2026-11-24T00:00:00.000Z";
  db.store.get("CalendarSchedule/in_dial_u1").timezone = "GMT+04:00 Asia/Dubai (GST)";
  const plan = await R.planReverts(db);
  const reverted = plan.filter((p) => p.action === "revert").map((p) => `${p.collection}/${p.id}`).sort();
  assert.deepEqual(reverted, ["BookingCalendar/cal_custom", "BookingCalendar/cal_members", "CalendarSchedule/in_tz_u1"]);
  await R.applyReverts(db, plan);
  assert.equal(db.store.get("CalendarSchedule/in_tz_u1").timezone, R.OLD_DEFAULT_LABEL);
  assert.equal(db.store.get("CalendarSchedule/in_tz_u1").timezone_repair, null);
  assert.equal(db.store.get("BookingCalendar/cal_custom").timezone, "America/New_York");
  assert.equal(db.store.get("CalendarSchedule/in_dial_u1").timezone, "GMT+04:00 Asia/Dubai (GST)");
});
