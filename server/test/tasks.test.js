/**
 * The Tasks tab on a real PostgreSQL (src/records/tasks.js, migration 999u_crm_tasks_due.sql, lib/taskModel.js):
 * server filters / sort / paging, bulk complete / reopen / delete, repeating tasks, due reminders to the assignee
 * (bell + e-mail), "Task due reminder" workflows, and the bell when a task is handed to someone else.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth, USERS } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { createWorker } from "../src/events/worker.js";
import { workflowHandlers } from "../src/workflows/handler.js";
import { runTaskDueSweep, todayIn } from "../src/records/tasks.js";
import { nextDueDate, nextRecurringTask, cleanTaskQuery } from "../src/lib/taskModel.js";

let db;
let app;
let worker;
before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: "s", corsOrigins: [] } });
  await app.ready();
  worker = createWorker({ pool: db.pool, handlers: workflowHandlers() });
});
after(async () => {
  await app?.close();
  await db?.stop();
});

const call = (method, url, uid = "agencyOwner", body) => app.inject({ method, url, headers: auth(uid), ...(body !== undefined ? { payload: body } : {}) });
const ok = async (method, url, body, uid = "agencyOwner", code = 200) => {
  const r = await call(method, url, uid, body);
  assert.equal(r.statusCode, code, r.body);
  return r.json();
};
const q = (sql, vals) => db.pool.query(sql, vals).then((r) => r.rows);
const pump = async () => { for (let n; (n = await worker.runOnce()) > 0;); };
const TZ = "UTC";
const today = todayIn(TZ);
const day = (n) => { const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const task = (fields) => ok("POST", "/v1/accounts/S1/activities", { activity: { type: "task", status: "pending", ...fields } }, "agencyOwner", 201).then((r) => r.activity);
const list = (query = {}) => ok("GET", `/v1/accounts/S1/tasks?${new URLSearchParams({ tz: TZ, today, ...query })}`);
const titles = (r) => r.tasks.map((t) => t.title);

describe("task model", () => {
  test("next due dates: days, weeks on chosen weekdays, months (end of month), years", () => {
    assert.equal(nextDueDate("2026-12-03", { repeat_interval: 2, repeat_unit: "days" }), "2026-12-05");
    // 2026-12-03 is a Thursday: Mon + Thu every week -> next Monday; Thursday listed only -> a week on
    assert.equal(nextDueDate("2026-12-03", { repeat_unit: "weeks", repeat_days: ["M", "T2"] }), "2026-12-07");
    assert.equal(nextDueDate("2026-12-01", { repeat_unit: "weeks", repeat_days: ["M", "T2"] }), "2026-12-03");
    assert.equal(nextDueDate("2026-12-03", { repeat_unit: "weeks", repeat_interval: 2, repeat_days: ["T2"] }), "2026-12-17");
    assert.equal(nextDueDate("2027-01-31", { repeat_unit: "months" }), "2027-02-28");
    assert.equal(nextDueDate("2028-02-29", { repeat_unit: "years" }), "2029-02-28");
  });
  test("a series ends on its date or count; a late completion catches up to today", () => {
    const base = { id: "t1", type: "task", title: "Call", is_recurring: true, due_date: "2026-12-01", recurring_config: { repeat_unit: "days", repeat_interval: 1, ends: "count", ends_count: 2 } };
    const n2 = nextRecurringTask(base);
    assert.equal(n2.due_date, "2026-12-02");
    assert.equal(n2.recurrence_index, 2);
    assert.equal(n2.recurrence_of, "t1");
    assert.equal(nextRecurringTask({ ...n2, id: "t2" }), null, "count reached");
    assert.equal(nextRecurringTask({ ...base, recurring_config: { repeat_unit: "days", ends: "date", ends_date: "2026-12-01" } }), null);
    assert.equal(nextRecurringTask({ ...base, recurring_config: { repeat_unit: "days" } }, { today: "2026-12-10" }).due_date, "2026-12-10");
    assert.equal(nextRecurringTask({ ...base, is_recurring: false }), null);
  });
  test("query cleaning", () => {
    assert.equal(cleanTaskQuery({ list: "bogus", sort: "x", limit: "9999" }).list, "all");
    assert.equal(cleanTaskQuery({ limit: "9999" }).limit, 500);
    assert.equal(cleanTaskQuery({ tz: "Not/AZone" }).tz, "UTC");
    assert.deepEqual(cleanTaskQuery({ assignee: "u1,unassigned" }).assignees, ["u1"]);
    assert.throws(() => cleanTaskQuery({ today: "12/03/2026" }));
  });
});

describe("Tasks tab API", () => {
  let c1;
  const ids = {};
  test("seed: tasks in every state, assignee field and link form", async () => {
    c1 = (await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Asha", last_name: "Rao" }, "agencyOwner", 201)).contact;
    ids.overdue = (await task({ title: "Overdue call", due_date: day(-2), assignee_id: "staff", assignee_name: "Sam Staff", contact_id: c1.id, contact_name: "Asha Rao" })).id;
    ids.today = (await task({ title: "Today email", due_date: today, assigned_to: "agencyOwner" })).id;
    ids.tomorrow = (await task({ title: "Tomorrow demo", due_date: day(1), owner_email: "Staff@example.test", opportunity_id: "deal1" })).id;
    ids.next = (await task({ title: "Next week review", due_date: day(9), associated_objects: [{ type: "company", id: "co1", name: "Acme" }] })).id;
    ids.iso = (await task({ title: "Instant due", due_date: `${day(3)}T10:30:00.000Z`, assignee_id: "staff" })).id;
    ids.nodate = (await task({ title: "No date", description: "find me in the body" })).id;
    ids.done = (await task({ title: "Done earlier", due_date: day(-5), status: "completed", completed: true })).id;
    ids.doneWord = (await task({ title: "Done word", due_date: day(-4), status: "done" })).id;
    // a note is never a task
    await ok("POST", "/v1/accounts/S1/activities", { activity: { type: "note", title: "A note", due_date: today } }, "agencyOwner", 201);
    const row = (await q("SELECT due_at FROM activities WHERE id = $1", [ids.today]))[0];
    assert.equal(row.due_at.toISOString(), `${today}T09:00:00.000Z`, "date only -> 09:00 in the sub-account's zone");
  });

  test("lists: all / due today / overdue / upcoming; done in either form", async () => {
    assert.equal((await list()).total, 8);
    assert.deepEqual(titles(await list({ list: "due_today" })), ["Today email"]);
    assert.deepEqual(titles(await list({ list: "overdue" })), ["Overdue call"], "done tasks are never overdue (status completed or done)");
    assert.deepEqual(titles(await list({ list: "upcoming" })), ["Tomorrow demo", "Instant due", "Next week review"]);
    assert.deepEqual(titles(await list({ status: "completed", sort: "title_asc" })), ["Done earlier", "Done word"]);
    assert.equal((await list({ status: "pending" })).total, 6);
  });

  test("filters: assignee (uid / email / me / unassigned), due buckets, object, contact, search", async () => {
    assert.deepEqual(titles(await list({ assignee: "staff,staff@example.test", sort: "title_asc" })), ["Instant due", "Overdue call", "Tomorrow demo"]);
    assert.deepEqual(titles(await list({ assignee: "agencyOwner" })), ["Today email"]);
    assert.deepEqual(titles(await list({ assignee: "unassigned", status: "pending", sort: "title_asc" })), ["Next week review", "No date"]);
    assert.deepEqual(titles(await list({ due: "tomorrow" })), ["Tomorrow demo"]);
    assert.deepEqual(titles(await list({ due: "this_week", status: "pending" })), ["Today email", "Tomorrow demo", "Instant due"]);
    assert.deepEqual(titles(await list({ due: "next_week" })), ["Next week review"]);
    assert.deepEqual(titles(await list({ due: "no_date" })), ["No date"]);
    assert.deepEqual(titles(await list({ object: "contact" })), ["Overdue call"]);
    assert.deepEqual(titles(await list({ object: "opportunity" })), ["Tomorrow demo"]);
    assert.deepEqual(titles(await list({ object: "company" })), ["Next week review"]);
    assert.deepEqual(titles(await list({ contact_id: c1.id })), ["Overdue call"]);
    assert.deepEqual(titles(await list({ q: "asha" })), ["Overdue call"], "contact name");
    assert.deepEqual(titles(await list({ q: "IN THE BODY" })), ["No date"], "description");
    assert.deepEqual(titles(await list({ q: "%" })), [], "LIKE characters are literal");
  });

  test("sort and paging: due ascending puts undated last; offset / limit with the total", async () => {
    const all = titles(await list({ limit: 50 }));
    assert.equal(all[0], "Done earlier");
    assert.equal(all.at(-1), "No date");
    const p1 = await list({ limit: 3, offset: 0 });
    const p2 = await list({ limit: 3, offset: 3 });
    const p3 = await list({ limit: 3, offset: 6 });
    assert.equal(p1.total, 8);
    assert.deepEqual([...titles(p1), ...titles(p2), ...titles(p3)], all);
    assert.deepEqual(titles(await list({ sort: "newest", limit: 1 })), ["Done word"]);
  });

  test("other sub-accounts, viewers and bad input", async () => {
    assert.equal((await ok("GET", "/v1/accounts/S2/tasks", undefined, "otherOwner")).total, 0);
    assert.equal((await call("GET", "/v1/accounts/S1/tasks", "outsider")).statusCode, 403);
    assert.equal((await call("GET", "/v1/accounts/S1/tasks?today=tomorrow", "agencyOwner")).statusCode, 400);
    assert.equal((await call("POST", "/v1/accounts/S1/tasks/batch", "agencyOwner", { op: "explode", ids: [ids.today] })).statusCode, 400);
    assert.equal((await call("POST", "/v1/accounts/S1/tasks/batch", "agencyOwner", { op: "complete", ids: [] })).statusCode, 400);
  });

  test("bulk complete / reopen / delete in one request; another sub-account's ids are left alone", async () => {
    const other = (await ok("POST", "/v1/accounts/S2/activities", { activity: { type: "task", title: "Theirs" } }, "otherOwner", 201)).activity;
    const r = await ok("POST", "/v1/accounts/S1/tasks/batch", { op: "complete", ids: [ids.today, ids.tomorrow, other.id] });
    assert.deepEqual(r, { updated: 2, created: 0 });
    const done = await list({ status: "completed" });
    assert.ok(titles(done).includes("Today email") && titles(done).includes("Tomorrow demo"));
    const row = (await q("SELECT status, data FROM activities WHERE id = $1", [ids.today]))[0];
    assert.equal(row.status, "completed");
    assert.equal(row.data.completed, true);
    assert.equal(row.data.completed_by, "agencyOwner");
    assert.equal((await q("SELECT status FROM activities WHERE id = $1", [other.id]))[0].status, "pending");
    assert.deepEqual(await ok("POST", "/v1/accounts/S1/tasks/batch", { op: "reopen", ids: [ids.today] }), { updated: 1, created: 0 });
    assert.equal((await list({ list: "due_today" })).tasks[0].status, "pending");
    // workflows see each completion ("task completed" trigger): one outbox row per task
    const topics = await q("SELECT count(*)::int AS n FROM outbox WHERE entity_id = ANY($1::text[]) AND topic = 'message.updated'", [[ids.today, ids.tomorrow]]);
    assert.ok(topics[0].n >= 3);
    // delete needs the explicit delete permission
    assert.equal((await call("POST", "/v1/accounts/S1/tasks/batch", "staff", { op: "delete", ids: [ids.nodate] })).statusCode, 403);
    assert.deepEqual(await ok("POST", "/v1/accounts/S1/tasks/batch", { op: "delete", ids: [ids.nodate, ids.doneWord, other.id] }), { deleted: 2 });
    assert.equal((await list()).total, 6);
    assert.equal((await q("SELECT count(*)::int AS n FROM activities WHERE id = $1", [other.id]))[0].n, 1);
  });

  test("repeating task: completing it (single PATCH or bulk) creates the next one once; ends after the count", async () => {
    const t = await task({ title: "Weekly check-in", due_date: day(-1), due_time: "8:00 AM", assignee_id: "staff", is_recurring: true, recurring_config: { repeat_interval: 1, repeat_unit: "days", ends: "count", ends_count: 3 } });
    await ok("PATCH", `/v1/accounts/S1/activities/${t.id}`, { patch: { status: "completed", completed: true } });
    let series = await q("SELECT id, status, data FROM activities WHERE type = 'task' AND (id = $1 OR data ->> 'recurrence_of' = $1) ORDER BY created_at", [t.id]);
    assert.equal(series.length, 2);
    const second = series[1];
    assert.equal(second.status, "pending");
    assert.equal(second.data.due_date, today, "a late completion catches up to today");
    assert.equal(second.data.recurrence_index, 2);
    assert.equal(second.data.assignee_id, "staff");
    assert.equal(second.data.completed, false);
    // re-open and complete again: still one next occurrence
    await ok("PATCH", `/v1/accounts/S1/activities/${t.id}`, { patch: { status: "pending", completed: false } });
    await ok("PATCH", `/v1/accounts/S1/activities/${t.id}`, { patch: { status: "completed", completed: true } });
    assert.equal((await q("SELECT count(*)::int AS n FROM activities WHERE data ->> 'recurrence_of' = $1", [t.id]))[0].n, 1);
    // bulk complete the second: the third is created; completing the third ends the series (count 3)
    assert.deepEqual(await ok("POST", "/v1/accounts/S1/tasks/batch", { op: "complete", ids: [second.id] }), { updated: 1, created: 1 });
    series = await q("SELECT id, data FROM activities WHERE data ->> 'recurrence_of' = $1 ORDER BY data ->> 'recurrence_index'", [t.id]);
    assert.equal(series.length, 2);
    assert.equal(series[1].data.recurrence_index, 3);
    assert.deepEqual(await ok("POST", "/v1/accounts/S1/tasks/batch", { op: "complete", ids: [series[1].id] }), { updated: 1, created: 0 });
  });
});

describe("task reminders and assignment notifications", () => {
  test("a task falls due: the assignee gets one 'Task due' bell entry + e-mail; done / late / unassigned get none", async () => {
    const now = Date.now();
    const at = (ms) => new Date(now + ms).toISOString();
    // tasks of the earlier tests that may already be due (they depend on the time of day): settled first
    await runTaskDueSweep(db.pool, { now });
    await db.pool.query("DELETE FROM staff_notifications WHERE type = 'task_due'");
    const due = await task({ title: "Send proposal", due_date: at(-60000), assignee_id: "staff" });
    const future = await task({ title: "Later", due_date: at(3600000), assignee_id: "staff" });
    const done = await task({ title: "Already done", due_date: at(-60000), assignee_id: "staff", status: "completed", completed: true });
    const late = await task({ title: "Way overdue", due_date: at(-3 * 86400000), assignee_id: "staff" });
    const nobody = await task({ title: "Nobody's", due_date: at(-60000) });
    const r = await runTaskDueSweep(db.pool, { now });
    assert.equal(r.notified, 1);
    const bell = await q("SELECT user_id, type, title, email_status, record_id FROM staff_notifications WHERE type = 'task_due'");
    assert.deepEqual(bell.map((b) => [b.user_id, b.title, b.email_status, b.record_id]), [["staff", "Task due: Send proposal", "pending", due.id]]);
    // a second pass sends nothing; the future one waits for its time
    assert.equal((await runTaskDueSweep(db.pool, { now })).notified, 0);
    assert.equal((await q("SELECT due_notified_at FROM activities WHERE id = $1", [future.id]))[0].due_notified_at, null);
    for (const id of [done.id, late.id, nobody.id]) assert.ok((await q("SELECT due_notified_at FROM activities WHERE id = $1", [id]))[0].due_notified_at, "marked, not sent");
    // moving the due date re-arms the reminder
    await ok("PATCH", `/v1/accounts/S1/activities/${due.id}`, { patch: { due_date: at(30000) } });
    assert.equal((await q("SELECT due_notified_at FROM activities WHERE id = $1", [due.id]))[0].due_notified_at, null);
    assert.equal((await runTaskDueSweep(db.pool, { now: now + 60000 })).notified, 1);
    assert.equal((await q("SELECT count(*)::int AS n FROM staff_notifications WHERE type = 'task_due' AND record_id = $1", [due.id]))[0].n, 2);
  });

  test("'Task due reminder' workflow: enrolled once at due minus the offset", async () => {
    const c = (await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Remy" }, "agencyOwner", 201)).contact;
    const created = await ok("POST", "/v1/accounts/S1/workflows", { workflow: { name: "Due soon", triggers: [{ id: "tdr1", type: "task_due_reminder", config: { amount: 1, unit: "hours" } }], steps: [{ id: "s1", kind: "action", type: "add_tag", config: { tags: ["due-soon"] } }], settings: { allow_reenrollment: true } } }, "agencyOwner", 201);
    await ok("POST", `/v1/accounts/S1/workflows/${created.workflow.id}/publish`, {});
    const now = Date.now();
    const soon = await task({ title: "Due in 30 min", due_date: new Date(now + 30 * 60000).toISOString(), contact_id: c.id });
    await task({ title: "Due in 3 hours", due_date: new Date(now + 3 * 3600000).toISOString(), contact_id: c.id });
    const r1 = await runTaskDueSweep(db.pool, { now });
    assert.equal(r1.enrolled, 1);
    assert.equal((await runTaskDueSweep(db.pool, { now })).enrolled, 0, "the same reminder never enrols twice");
    const runs = await q("SELECT trigger_type, record_id, contact_id FROM automation_runs WHERE automation_id = $1", [created.workflow.id]);
    assert.deepEqual(runs.map((x) => [x.trigger_type, x.record_id, x.contact_id]), [["task_due_reminder", soon.id, c.id]]);
  });

  test("handing a task to someone else on an edit notifies the new assignee once (also without a contact)", async () => {
    await pump();
    const t = await task({ title: "Hand over", assignee_id: "agencyOwner" });
    await ok("PATCH", `/v1/accounts/S1/activities/${t.id}`, { patch: { assignee_id: "staff", assigned_to: "staff", assignee_name: "Sam" } });
    await ok("PATCH", `/v1/accounts/S1/activities/${t.id}`, { patch: { title: "Hand over (edited)" } });
    await pump();
    const bell = await q("SELECT user_id, title, link FROM staff_notifications WHERE type = 'task_assigned' AND record_id = $1", [t.id]);
    assert.deepEqual(bell.map((b) => [b.user_id, b.title]), [["staff", "Task assigned: Hand over"]]);
    assert.match(bell[0].link, /\/account\/S1\/contacts\?tab=Tasks$/);
    // giving it to yourself: no bell
    await ok("PATCH", `/v1/accounts/S1/activities/${t.id}`, { patch: { assignee_id: "agencyOwner", assigned_to: "agencyOwner" } });
    await pump();
    assert.equal((await q("SELECT count(*)::int AS n FROM staff_notifications WHERE type = 'task_assigned' AND record_id = $1", [t.id]))[0].n, 1);
    assert.ok(USERS.staff);
  });
});
