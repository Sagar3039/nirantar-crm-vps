/**
 * Power dialer (src/conversations/powerDialer.js) on a real PostgreSQL: who may use it, who is left out of a session,
 * one contact to one tab, calling hours / recent call checks, outcomes on the call record, call back tasks, resume.
 * No call is ever placed: the test writes the call records the voice webhook would write.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth, USERS, SUBS } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import * as repo from "../src/conversations/repo.js";
import { callBlock, cleanSettings, insideHours, localTime, zoneFor } from "../src/conversations/powerDialer.js";

const staff = (extra = {}) => ({ status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], ...extra });
const PEOPLE = ["cap", "many", "race", "two", "hours", "recent", "out", "flow", "pause", "gone"];
for (const p of PEOPLE) USERS[`pd_${p}`] = staff({ full_name: `Agent ${p}`, email: `${p}@example.test` });
USERS.noCalls = staff({ permissions: { conversations: { make_calls: false } } });
USERS.onlyMine = staff({ restrict_assigned_data: true });
USERS.s3 = staff({ assigned_subaccounts: ["S1", "S3"] });
SUBS.S3 = { id: "S3", agency_id: "A1" };

let db;
let app;
let clock = new Date("2026-12-10T12:00:00Z"); // 17:30 in India, 07:00 in New York, 12:00 UTC
before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  await db.pool.query("UPDATE sub_accounts SET timezone = 'UTC'");
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: "test-secret", corsOrigins: [], restrictAssignedContacts: true, dialerNow: () => clock } });
  await app.ready();
});
after(async () => {
  await app?.close();
  await db?.stop();
});

const call = (method, url, uid, body, acc = "S1") => app.inject({ method, url: `/v1/accounts/${acc}/dialer-sessions${url}`, headers: auth(uid), ...(body !== undefined ? { payload: body } : {}) });
const ok = async (method, url, uid, body, code = 200) => {
  const r = await call(method, url, uid, body);
  assert.equal(r.statusCode, code, `${method} ${url} as ${uid}: ${r.body}`);
  return r.json();
};
let n = 0;
const contact = async (extra = {}) => {
  n += 1;
  const c = { id: `pd${n}`, sub_account_id: "S1", first_name: `C${n}`, phone: `+1555${String(1000000 + n)}`, ...extra };
  for (const k of ["dnd_settings", "address"]) if (c[k]) c[k] = JSON.stringify(c[k]);
  const cols = Object.keys(c);
  await db.pool.query(`INSERT INTO contacts (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")})`, Object.values(c));
  return c;
};
const contacts = (k) => Promise.all(Array.from({ length: k }, () => contact()));
const make = async (uid, rows, extra = {}) => (await ok("POST", "", uid, { contact_ids: rows.map((r) => r.id), settings: { hours_from: "00:00", hours_to: "23:59" }, ...extra }, 201)).session;
const start = (uid, s) => ok("PATCH", `/${s.id}`, uid, { status: "active" });
const next = (uid, s, tab = "t1", extra = {}) => call("POST", `/${s.id}/next`, uid, { tab, ...extra });
const dial = (uid, s, item, extra = {}) => call("POST", `/${s.id}/items/${item.id}/dial`, uid, { tab: "t1", attempt: item.attempts, ...extra });
const outcome = (uid, s, item, body, tab = "t1") => call("POST", `/${s.id}/items/${item.id}/outcome`, uid, { tab, ...body });
const sid = (k) => `CA${String(k).padStart(32, "0")}`;
const callRecord = (k, uid, c, extra = {}) => repo.insertActivity(db.pool, { id: `call_${sid(k)}`, sub_account_id: "S1", contact_id: c.id, type: "call", direction: "outbound", status: "initiated", from_number: "+15550009999", to_number: c.phone, provider_sid: sid(k), sender_id: uid, data: {}, ...extra });

describe("rules", () => {
  test("calling hours in the contact's own time zone, else the sub-account's", () => {
    assert.equal(zoneFor({ address: { timezone: "Asia/Kolkata" } }, "UTC"), "Asia/Kolkata");
    assert.equal(zoneFor({ address: { timezone: "Not/AZone" } }, "America/New_York"), "America/New_York");
    assert.equal(zoneFor({}, ""), "UTC");
    const at = new Date("2026-12-10T12:00:00Z");
    assert.equal(localTime(at, "America/New_York"), "07:00");
    const h = { hours_from: "08:00", hours_to: "21:00" };
    assert.equal(insideHours(at, "America/New_York", h), false);
    assert.equal(insideHours(at, "Asia/Kolkata", h), true);
    assert.equal(insideHours(new Date("2026-12-10T08:00:00Z"), "UTC", h), true, "from is included");
    assert.equal(insideHours(new Date("2026-12-10T21:00:00Z"), "UTC", h), false, "to is not");
    assert.equal(localTime(new Date("2026-12-10T00:05:00Z"), "UTC"), "00:05", "midnight is 00, not 24");
  });
  test("settings keep inside their limits", () => {
    assert.equal(cleanSettings({ countdown: 0 }).countdown, 3);
    assert.equal(cleanSettings({ recent_hours: 99999 }).recent_hours, 720);
    assert.equal(cleanSettings({ auto_next: false }).auto_next, false);
    for (const bad of [{ hours_from: "22:00" }, { hours_to: "25:00" }, { hours_from: "x" }]) assert.throws(() => cleanSettings(bad), /calling hours/);
  });
  test("who can't be called", () => {
    assert.equal(callBlock(null), "deleted");
    assert.equal(callBlock({ phone: "12" }), "no_phone");
    assert.equal(callBlock({ phone: "+15551234567", dnd: true }), "dnd");
    assert.equal(callBlock({ phone: "+15551234567", dnd_settings: { calls: true } }), "dnd");
    assert.equal(callBlock({ phone: "+15551234567", dnd_settings: { sms: true } }), null);
    assert.equal(callBlock({ phone: "+15551234567", assigned_to: "x" }, "me"), "not_visible");
  });
});

describe("who may use it", () => {
  test("needs Make calls; viewers and strangers are refused", async () => {
    const c = await contact();
    for (const uid of ["noCalls", "viewer", "scopedViewer", "outsider", "unassigned", "suspended"]) {
      assert.equal((await call("GET", "", uid)).statusCode, 403, uid);
      assert.equal((await call("POST", "", uid, { contact_ids: [c.id] })).statusCode, 403, uid);
    }
  });
  test("a session is its owner's: colleagues don't see it, admins may look but not call; other sub-accounts never", async () => {
    const s = await make("s3", [await contact()]);
    assert.equal((await call("GET", `/${s.id}`, "pd_cap")).statusCode, 404);
    assert.equal((await call("PATCH", `/${s.id}`, "pd_cap", { status: "active" })).statusCode, 404);
    assert.equal((await call("GET", `/${s.id}`, "s3", undefined, "S3")).statusCode, 404, "same person, other sub-account");
    assert.equal((await ok("GET", `/${s.id}`, "subAdmin")).session.id, s.id);
    assert.equal((await call("PATCH", `/${s.id}`, "subAdmin", { status: "active" })).statusCode, 403);
    assert.equal((await next("subAdmin", s)).statusCode, 403);
    assert.equal((await ok("GET", "", "subAdmin")).sessions.length, 0);
    assert.ok((await ok("GET", "?all=1", "subAdmin")).sessions.some((x) => x.id === s.id));
    assert.ok(!(await ok("GET", "?all=1", "pd_cap")).sessions.some((x) => x.id === s.id), "all=1 is for admins");
  });
});

describe("making a session", () => {
  test("leaves out and counts: no phone, Do Not Disturb, deleted, same number, twice, another sub-account's", async () => {
    const good = await contact();
    const noPhone = await contact({ phone: null });
    const dnd = await contact({ dnd_settings: { calls: true } });
    const dndAll = await contact({ dnd: true });
    const deleted = await contact({ deleted_at: new Date() });
    const same = await contact({ phone: good.phone.replace("+1", "") });
    const foreign = await contact({ sub_account_id: "S2" });
    const r = await ok("POST", "", "pd_out", { contact_ids: [good, noPhone, dnd, dndAll, deleted, same, foreign, good].map((c) => c.id) }, 201);
    assert.deepEqual(r.excluded, { deleted: 2, no_phone: 1, dnd: 2, duplicate: 1 });
    assert.equal(r.session.total, 1);
    const one = await ok("GET", `/${r.session.id}`, "pd_out");
    assert.deepEqual(one.items.map((i) => i.contact_id), [good.id]);
    const none = await call("POST", "", "pd_out", { contact_ids: [noPhone.id, dnd.id] });
    assert.equal(none.statusCode, 412);
    assert.deepEqual(none.json().error.details.excluded, { no_phone: 1, dnd: 1 });
    for (const body of [{}, { contact_ids: [] }, { contact_ids: [good.id], spec: {} }]) assert.equal((await call("POST", "", "pd_out", body)).statusCode, 400);
  });
  test("a person limited to assigned data gets only their own contacts, from a list of ids or a filter", async () => {
    const mine = await contact({ assigned_to: "onlyMine", tags: ["pdvis"] });
    const other = await contact({ assigned_to: "staff", tags: ["pdvis"] });
    const r = await ok("POST", "", "onlyMine", { contact_ids: [mine.id, other.id] }, 201);
    assert.deepEqual([r.session.total, r.excluded], [1, { not_visible: 1 }]);
    assert.equal((await ok("POST", "", "onlyMine", { spec: { tag: "pdvis" } }, 201)).session.total, 1);
  });
  test("a tag, or a saved smart list; a list that is gone is refused", async () => {
    await contact({ tags: ["Hot Lead"], status: "lead" });
    await contact({ tags: ["hot lead"], phone: null });
    const r = await ok("POST", "", "pd_many", { spec: { tag: "hot lead" } }, 201);
    assert.deepEqual([r.session.total, r.excluded.no_phone], [1, 1]);
    await db.pool.query("INSERT INTO account_records (collection, id, sub_account_id, doc) VALUES ('SmartList', 'SL1', 'S1', $1)", [JSON.stringify({ name: "Hot", filters: { match: "all", groups: [{ match: "all", conditions: [{ field: "tags", operator: "has_any", value: ["hot lead"] }] }] } })]);
    assert.equal((await ok("POST", "", "pd_many", { spec: { listId: "SL1" } }, 201)).session.total, 1);
    assert.equal((await call("POST", "", "pd_many", { spec: { listId: "nope" } })).statusCode, 404);
  });
  test("at most 500 contacts, and it says there were more", async () => {
    await db.pool.query("INSERT INTO contacts (id, sub_account_id, first_name, phone, tags) SELECT 'bulk' || g, 'S1', 'B', '+1777' || (1000000 + g), '{pdcap}' FROM generate_series(1, 510) g");
    const r = await ok("POST", "", "pd_cap", { spec: { tag: "pdcap" } }, 201);
    assert.deepEqual([r.session.total, r.more], [500, true]);
  });
});

describe("never twice", () => {
  test("two tabs asking at the same time: one gets the contact, the other is told", async () => {
    const s = await make("pd_race", await contacts(3));
    await start("pd_race", s);
    const rs = await Promise.all(["t1", "t2", "t3", "t4"].map((tab) => next("pd_race", s, tab)));
    assert.deepEqual(rs.map((r) => r.statusCode).sort(), [200, 409, 409, 409]);
    const { rows } = await db.pool.query("SELECT count(*)::int AS n FROM power_dialer_items WHERE session_id = $1 AND status = 'calling'", [s.id]);
    assert.equal(rows[0].n, 1);
  });
  test("a doubled Call click is one call; another tab can't call or save until it takes over", async () => {
    const s = await make("pd_two", await contacts(2));
    await start("pd_two", s);
    const { current } = (await next("pd_two", s)).json();
    const rs = await Promise.all([1, 2, 3].map(() => dial("pd_two", s, current)));
    assert.deepEqual(rs.map((r) => r.statusCode).sort(), [200, 409, 409]);
    assert.equal((await next("pd_two", s)).json().current.attempts, 1, "a reload of the same tab gets the same contact back, marked as called");
    const t2 = { ...current, attempts: 1 };
    assert.equal((await dial("pd_two", s, t2, { tab: "t2" })).statusCode, 409);
    assert.equal((await outcome("pd_two", s, t2, { disposition: "Busy" }, "t2")).statusCode, 409);
    assert.equal((await next("pd_two", s, "t2", { take_over: true })).json().current.id, current.id);
    assert.equal((await outcome("pd_two", s, t2, { disposition: "Busy" }, "t1")).statusCode, 409, "the first tab lost it");
    assert.equal((await outcome("pd_two", s, t2, { disposition: "Busy" }, "t2")).statusCode, 200);
    assert.equal((await outcome("pd_two", s, t2, { disposition: "Busy" }, "t2")).statusCode, 409, "saved once");
  });
  test("two sessions of one person: one contact in hand at a time", async () => {
    const a = await make("pd_gone", await contacts(1));
    const b = await make("pd_gone", await contacts(1));
    await start("pd_gone", a);
    await start("pd_gone", b);
    const rs = await Promise.all([next("pd_gone", a, "t1"), next("pd_gone", b, "t2")]);
    assert.deepEqual(rs.map((r) => r.statusCode).sort(), [200, 409]);
    await ok("PATCH", `/${a.id}`, "pd_gone", { status: "finished" });
    await ok("PATCH", `/${b.id}`, "pd_gone", { status: "finished" });
    const c = await make("pd_gone", await contacts(1));
    await start("pd_gone", c);
    assert.equal((await next("pd_gone", c)).statusCode, 200, "ended sessions hold nothing");
  });
});

describe("checks just before the call", () => {
  test("outside the calling hours: asks; confirmed: goes ahead", async () => {
    const ny = await contact({ address: { timezone: "America/New_York" } });
    const s = await make("pd_hours", [ny], { settings: {} });
    await start("pd_hours", s);
    const { current } = (await next("pd_hours", s)).json();
    const r = (await dial("pd_hours", s, current)).json();
    assert.deepEqual([r.ok, r.reason, r.local_time, r.timezone], [false, "hours", "07:00", "America/New_York"]);
    assert.equal(r.current.attempts, 0);
    clock = new Date("2026-12-10T14:00:00Z");
    const go = (await dial("pd_hours", s, current)).json();
    clock = new Date("2026-12-10T12:00:00Z");
    assert.deepEqual([go.ok, go.number], [true, ny.phone], "09:00 in New York");
    await outcome("pd_hours", s, current, { skip: true });
    const s2 = await make("pd_hours", [await contact({ address: { timezone: "America/New_York" } })], { settings: {} });
    await start("pd_hours", s2);
    const two = (await next("pd_hours", s2)).json().current;
    assert.equal((await dial("pd_hours", s2, two, { confirm: ["hours"] })).json().ok, true);
  });
  test("called in the last hours by anybody: asks; a call long ago does not", async () => {
    const [a, b] = await contacts(2);
    await callRecord(101, "staff", a, { created_at: "2026-12-10T10:00:00.000Z" });
    await callRecord(102, "staff", b, { created_at: "2026-12-08T10:00:00.000Z" });
    const s = await make("pd_recent", [a, b]);
    await start("pd_recent", s);
    const one = (await next("pd_recent", s)).json().current;
    const r = (await dial("pd_recent", s, one)).json();
    assert.deepEqual([r.ok, r.reason, r.called_at], [false, "recent", "2026-12-10T10:00:00.000Z"]);
    assert.equal((await dial("pd_recent", s, one, { confirm: ["recent"] })).json().ok, true);
    assert.equal((await dial("pd_recent", s, { ...one, attempts: 1 })).json().ok, true, "Call again does not ask");
    await outcome("pd_recent", s, one, { disposition: "No Answer" });
    const two = (await next("pd_recent", s)).json().current;
    assert.equal((await dial("pd_recent", s, two)).json().ok, true);
  });
  test("Do Not Disturb, deleted or no phone since the session was made: left out, never called", async () => {
    const [a, b, c, d] = await contacts(4);
    const s = await make("pd_pause", [a, b, c, d]);
    await start("pd_pause", s);
    const one = (await next("pd_pause", s)).json().current;
    await db.pool.query(`UPDATE contacts SET dnd_settings = '{"calls": true}' WHERE id = $1`, [a.id]);
    await db.pool.query("UPDATE contacts SET deleted_at = now() WHERE id = $1", [b.id]);
    await db.pool.query("UPDATE contacts SET phone = NULL WHERE id = $1", [c.id]);
    const r = (await dial("pd_pause", s, one)).json();
    assert.deepEqual([r.ok, r.reason, r.skipped, r.current], [false, "dnd", true, null]);
    const st = (await next("pd_pause", s)).json();
    assert.equal(st.current.contact.id, d.id);
    assert.deepEqual(st.items.map((i) => i.skip_reason), ["dnd", "deleted", "no_phone", null]);
    // paused before the call: the contact goes back in line
    await ok("PATCH", `/${s.id}`, "pd_pause", { status: "paused" });
    assert.equal((await next("pd_pause", s)).statusCode, 412, "paused: nothing is given out");
    await start("pd_pause", s);
    assert.equal((await next("pd_pause", s)).json().current.contact.id, d.id);
  });
});

describe("outcomes", () => {
  test("saved on the call record the dialer's log uses; skip; call back task; the session ends by itself", async () => {
    const uid = "pd_flow";
    const [a, b, c] = await contacts(3);
    const s = await make(uid, [a, b, c], { name: "Morning calls", script: "Hi {{contact.first_name}}" });
    await start(uid, s);
    let cur = (await next(uid, s)).json().current;
    assert.equal(cur.contact.first_name, a.first_name);
    assert.equal((await dial(uid, s, cur)).json().ok, true);
    await callRecord(201, uid, a, { created_at: new Date().toISOString() });
    assert.equal((await outcome(uid, s, cur, {})).statusCode, 400, "an outcome is needed");
    let r = (await outcome(uid, s, cur, { disposition: "Interested", note: "Send prices" })).json();
    assert.equal(r.logged, true, "found without the CallSid (the page was reloaded)");
    let act = (await db.pool.query("SELECT * FROM activities WHERE id = $1", [`call_${sid(201)}`])).rows[0];
    assert.deepEqual([act.data.disposition, act.data.notes, act.status], ["Interested", "Send prices", "initiated"]);

    cur = (await next(uid, s)).json().current;
    await dial(uid, s, cur);
    await callRecord(202, uid, b, { created_at: new Date().toISOString() });
    await callRecord(203, "staff", b, { created_at: new Date().toISOString() });
    r = (await outcome(uid, s, cur, { disposition: "Call Back", note: "After lunch", callback_at: "2026-12-11T15:30:00Z", call_sid: sid(203) })).json();
    act = (await db.pool.query("SELECT * FROM activities WHERE id = $1", [`call_${sid(203)}`])).rows[0];
    assert.equal(act.data.disposition, undefined, "another person's call is never changed");
    act = (await db.pool.query("SELECT * FROM activities WHERE id = $1", [`call_${sid(202)}`])).rows[0];
    assert.equal(act.data.disposition, "Call Back");
    const task = (await db.pool.query("SELECT * FROM activities WHERE type = 'task' AND contact_id = $1", [b.id])).rows[0];
    assert.equal(task.title, `Call back ${b.first_name}`);
    assert.equal(task.due_at.toISOString(), "2026-12-11T15:30:00.000Z");
    assert.equal(task.data.assignee_id, uid);

    cur = (await next(uid, s)).json().current;
    r = (await outcome(uid, s, cur, { skip: true, note: "Later" })).json();
    assert.equal(r.logged, false);
    assert.equal((await db.pool.query("SELECT body FROM activities WHERE type = 'note' AND contact_id = $1", [c.id])).rows[0].body, "Later", "not called: the note is on the contact");
    assert.deepEqual([r.session.status, r.session.done, r.session.skipped, r.session.waiting], ["finished", 2, 1, 0]);
    assert.ok(r.session.finished_at);
    const mine = (await ok("GET", "", uid)).sessions[0];
    assert.deepEqual([mine.name, mine.total, mine.done], ["Morning calls", 3, 2]);
  });
  test("ended early and opened again: it goes on with who is left", async () => {
    const uid = "pd_cap";
    const s = await make(uid, await contacts(2));
    await start(uid, s);
    const cur = (await next(uid, s)).json().current;
    await dial(uid, s, cur);
    const end = await ok("PATCH", `/${s.id}`, uid, { status: "finished" });
    assert.deepEqual([end.session.done, end.session.waiting, end.current], [1, 1, null], "called without an outcome counts as done");
    const again = await start(uid, s);
    assert.equal(again.session.finished_at, null);
    assert.notEqual((await next(uid, s)).json().current.id, cur.id);
  });
  test("a contact or sub-account deleted for good takes its rows along", async () => {
    const [a, b] = await contacts(2);
    const s = await make("pd_out", [a, b]);
    await db.pool.query("DELETE FROM contacts WHERE id = $1", [a.id]);
    assert.equal((await ok("GET", `/${s.id}`, "pd_out")).items.length, 1);
    const { purgeSubAccount } = await import("../src/billing/purge.js");
    await contact({ id: "pdS9", sub_account_id: "S9" });
    await db.pool.query("INSERT INTO power_dialer_sessions (id, sub_account_id, owner_id) VALUES ('ps9', 'S9', 'x')");
    await db.pool.query("INSERT INTO power_dialer_items (id, session_id, sub_account_id, owner_id, contact_id, seq) VALUES ('pi9', 'ps9', 'S9', 'x', 'pdS9', 1)");
    assert.equal((await purgeSubAccount(db.pool, "S9")).complete, true);
    for (const t of ["power_dialer_sessions", "power_dialer_items"]) assert.equal((await db.pool.query(`SELECT 1 FROM ${t} WHERE sub_account_id = 'S9'`)).rows.length, 0, t);
  });
});
