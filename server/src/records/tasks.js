/**
 * The Tasks tab on the VPS (GHL "Tasks"): every task of a sub-account, filtered, sorted and paged by PostgreSQL, so a
 * sub-account with tens of thousands of tasks never sends them all to the browser. Tasks are `activities` rows of type
 * "task" (src/records/activities.js writes them; migration 999u_crm_tasks_due.sql keeps `due_at`).
 *
 *   GET  /accounts/:a/tasks           { tasks, total }   ?list=all|due_today|overdue|upcoming|completed|pending
 *                                      &status=all|pending|completed &due=any|today|tomorrow|this_week|next_week|overdue|no_date
 *                                      &assignee=<uid|email>,...|unassigned &object=all|contact|opportunity|company
 *                                      &contact_id= &q= &sort=due_date_asc|due_date_desc|title_asc|title_desc|newest|oldest
 *                                      &offset= &limit= (<= 500) &today=YYYY-MM-DD &tz=<IANA zone of the viewer>
 *   POST /accounts/:a/tasks/batch     { ids (<= 500), op: complete | reopen | delete }  -> { updated | deleted, created }
 *
 * Repeating tasks: completing one (here, or a PATCH of /activities) creates the next occurrence (lib/taskModel.js).
 * Reminders: runTaskDueSweep (worker, every minute) puts "Task due" in the assignee's bell (+ e-mail per their settings)
 * and starts "Task due reminder" workflows at the trigger's offset.
 */
import { withTx } from "../db/tx.js";
import { isId } from "../lib/ids.js";
import { automationDoc } from "../workflows/model.js";
import { addDays, cleanTaskQuery, isTaskDone, nextRecurringTask } from "../lib/taskModel.js";
import * as repo from "../conversations/repo.js";
import { activityDoc } from "../conversations/model.js";
import { notifyTaskDue } from "../workflows/staffNotify.js";
import { engine, T } from "../workflows/engine.js";
import { processEvents } from "../workflows/enroll.js";

const MAX_BATCH = 500;
const DONE_SQL = "crm_task_done(a.status, a.data)";
const ASSIGNEE_SQL = "lower(coalesce(nullif(a.data ->> 'assignee_id', ''), nullif(a.data ->> 'assigned_to', ''), nullif(a.data ->> 'owner_email', '')))";

/** "YYYY-MM-DD" today in `tz`. */
export function todayIn(tz, now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const get = (t) => parts.find((p) => p.type === t)?.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** The SQL of one Tasks tab query: -> { where, params, order } (a = activities). */
export function taskListSql(accountId, f) {
  const p = [accountId];
  const add = (v) => { p.push(v); return `$${p.length}`; };
  const where = ["a.sub_account_id = $1", "a.type = 'task'"];
  const tz = add(f.tz);
  where.push(`${tz}::text IS NOT NULL`); // typed even when nothing below needs the zone (the count query has no ORDER BY)
  // the local day a task is due: a date-only due_date as written, else the due instant's day in the viewer's zone
  const day = `(CASE WHEN coalesce(a.data ->> 'due_date', '') ~ '^\\d{4}-\\d{2}-\\d{2}$' THEN a.data ->> 'due_date'
                     WHEN a.due_at IS NOT NULL THEN to_char(a.due_at AT TIME ZONE ${tz}::text, 'YYYY-MM-DD') END)`;
  const today = f.today;
  const onDay = (d) => `${day} = ${add(d)}`;
  const between = (from, to) => `${day} >= ${add(from)} AND ${day} <= ${add(to)}`;
  if (f.list === "due_today") where.push(onDay(today));
  else if (f.list === "overdue") where.push(`${day} < ${add(today)} AND NOT ${DONE_SQL}`);
  else if (f.list === "upcoming") where.push(`${day} > ${add(today)} AND NOT ${DONE_SQL}`);
  else if (f.list === "completed") where.push(DONE_SQL);
  else if (f.list === "pending") where.push(`NOT ${DONE_SQL}`);
  if (f.status === "pending") where.push(`NOT ${DONE_SQL}`);
  else if (f.status === "completed") where.push(DONE_SQL);
  if (f.due === "today") where.push(onDay(today));
  else if (f.due === "tomorrow") where.push(onDay(addDays(today, 1)));
  else if (f.due === "overdue") where.push(`${day} < ${add(today)} AND NOT ${DONE_SQL}`);
  else if (f.due === "this_week") where.push(between(today, addDays(today, 7)));
  else if (f.due === "next_week") where.push(between(addDays(today, 7), addDays(today, 14)));
  else if (f.due === "no_date") where.push(`${day} IS NULL`);
  const who = [];
  if (f.assignees.length) who.push(`${ASSIGNEE_SQL} = ANY(${add(f.assignees.map((s) => s.toLowerCase()))}::text[])`);
  if (f.unassigned) who.push(`${ASSIGNEE_SQL} IS NULL`);
  if (who.length) where.push(`(${who.join(" OR ")})`);
  const linked = (type, col) => `(${col} OR coalesce(a.data -> 'associated_objects', '[]'::jsonb) @> ${add(JSON.stringify([{ type }]))}::jsonb)`;
  if (f.object === "contact") where.push(linked("contact", "a.contact_id IS NOT NULL"));
  else if (f.object === "opportunity") where.push(linked("opportunity", "coalesce(a.data ->> 'opportunity_id', '') <> ''"));
  else if (f.object === "company") where.push(linked("company", "coalesce(a.data ->> 'company_id', '') <> ''"));
  if (f.contactId) where.push(`a.contact_id = ${add(f.contactId)}`);
  if (f.q) {
    const like = add(`%${f.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    where.push(`(a.title ILIKE ${like} OR a.body ILIKE ${like} OR a.data ->> 'contact_name' ILIKE ${like} OR a.data ->> 'assignee_name' ILIKE ${like})`);
  }
  const order = {
    due_date_asc: `${day} ASC NULLS LAST, a.due_at ASC NULLS LAST, a.id`,
    due_date_desc: `${day} DESC NULLS LAST, a.due_at DESC NULLS LAST, a.id`,
    title_asc: "lower(coalesce(a.title, '')) ASC, a.id",
    title_desc: "lower(coalesce(a.title, '')) DESC, a.id",
    newest: "a.created_at DESC, a.id DESC",
    oldest: "a.created_at ASC, a.id",
  }[f.sort];
  return { where: where.join(" AND "), params: p, order };
}

/**
 * A task just became done: the next occurrence of a repeating one (inserted in the same transaction). -> row | null
 */
export async function createNextOccurrence(db, accountId, beforeRow, afterRow, { uid = null, agencyId = null, tz = "UTC" } = {}) {
  if (!afterRow || afterRow.type !== "task") return null;
  const before = activityDoc(beforeRow);
  const after = activityDoc(afterRow);
  if (isTaskDone(before) || !isTaskDone(after)) return null;
  const next = nextRecurringTask(after, { today: todayIn(tz) });
  if (!next) return null;
  // one next occurrence per completed occurrence, even when it is completed, re-opened and completed again
  const id = `${afterRow.id}_r${next.recurrence_index}`.slice(0, 120);
  const { title, description, status, contact_id: contactId, type: _t, direction: _d, ...data } = next;
  return repo.insertActivity(db, {
    id, sub_account_id: accountId, agency_id: agencyId || afterRow.agency_id || null, contact_id: contactId || null, type: "task", direction: "internal",
    status: status || "pending", title: title ?? null, body: description ?? null, sender_id: uid || afterRow.sender_id || null,
    data: { ...data, created_by: uid || data.created_by || null },
  }, { onConflict: "nothing" });
}

async function accountZone(db, accountId) {
  const tz = (await db.query("SELECT timezone FROM sub_accounts WHERE id = $1", [accountId])).rows[0]?.timezone;
  return engine.validTimeZone(tz) ? tz : "UTC";
}

export function taskRoutes(api, { pool, guard, HttpError }) {
  const fail = (status, code, message) => { throw new HttpError(status, code, message); };

  api.get("/accounts/:accountId/tasks", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "general", action: "view" });
    let f;
    try { f = cleanTaskQuery(req.query || {}); } catch (e) { fail(400, "invalid-argument", e.message); }
    if (f.contactId && !isId(f.contactId)) fail(400, "invalid-argument", "contact_id is invalid.");
    if (!f.today) f.today = todayIn(f.tz);
    const { where, params, order } = taskListSql(ctx.accountId, f);
    const [rows, count] = await Promise.all([
      pool.query(`SELECT a.* FROM activities a WHERE ${where} ORDER BY ${order} LIMIT ${f.limit} OFFSET ${f.offset}`, params),
      pool.query(`SELECT count(*)::int AS n FROM activities a WHERE ${where}`, params),
    ]);
    return { tasks: rows.rows.map(activityDoc), total: count.rows[0].n, offset: f.offset, limit: f.limit, today: f.today };
  });

  api.post("/accounts/:accountId/tasks/batch", async (req) => {
    const op = String(req.body?.op || "");
    if (!["complete", "reopen", "delete"].includes(op)) fail(400, "invalid-argument", "op must be complete, reopen or delete.");
    const ids = Array.isArray(req.body?.ids) ? [...new Set(req.body.ids.map(String))] : [];
    if (!ids.length) fail(400, "invalid-argument", "ids must be a non-empty list.");
    if (ids.length > MAX_BATCH) fail(400, "invalid-argument", `At most ${MAX_BATCH} tasks at a time.`);
    if (!ids.every(isId)) fail(400, "invalid-argument", "ids contains an invalid id.");
    const ctx = await guard(req, req.params.accountId, { module: "general", action: op === "delete" ? "delete" : "edit" });
    return withTx(pool, { ...ctx.actor, source: "bulk" }, async (db) => {
      const { rows } = await db.query("SELECT * FROM activities WHERE sub_account_id = $1 AND id = ANY($2::text[]) AND type = 'task' ORDER BY id FOR UPDATE", [ctx.accountId, ids]);
      if (op === "delete") {
        await db.query("DELETE FROM activities WHERE sub_account_id = $1 AND id = ANY($2::text[]) AND type = 'task'", [ctx.accountId, rows.map((r) => r.id)]);
        return { deleted: rows.length };
      }
      const done = op === "complete";
      const tz = await accountZone(db, ctx.accountId);
      let updated = 0;
      let created = 0;
      const at = new Date().toISOString();
      for (const row of rows) {
        if (isTaskDone(activityDoc(row)) === done) continue;
        const after = await repo.patchActivity(db, ctx.accountId, row.id, {
          columns: { status: done ? "completed" : "pending" },
          data: { completed: done, completed_at: done ? at : null, completed_by: done ? ctx.uid : null, updated_by: ctx.uid },
        });
        updated++;
        if (done && (await createNextOccurrence(db, ctx.accountId, row, after, { uid: ctx.uid, agencyId: ctx.subAccount?.agency_id, tz }))) created++;
      }
      return { updated, created };
    });
  });
}

/* ---- reminders (worker) ------------------------------------------------------------------------------------------ */

const DAY_MS = 86400000;

/**
 * One pass of the task reminder sweep:
 *   1. tasks that fell due (due_at <= now, reminder not sent): claimed with SKIP LOCKED, the assignee gets "Task due"
 *      (bell + e-mail); done tasks and ones more than a day late (an outage) are only marked
 *   2. published workflows with a "Task due reminder" trigger: tasks whose reminder time (due - offset) passed in the
 *      last day start the workflow once (deterministic run ids: re-running the pass never enrols twice)
 * -> { notified, skipped, enrolled }
 */
export async function runTaskDueSweep(pool, { now = Date.now(), batch = 200, log = () => {} } = {}) {
  const nowIso = new Date(now).toISOString();
  const out = await withTx(pool, { type: "system", id: "task-reminders" }, async (db) => {
    const { rows } = await db.query(
      `SELECT * FROM activities WHERE type = 'task' AND due_at IS NOT NULL AND due_notified_at IS NULL AND due_at <= $1
        ORDER BY due_at LIMIT $2 FOR UPDATE SKIP LOCKED`,
      [nowIso, batch],
    );
    let notified = 0;
    let skipped = 0;
    for (const row of rows) {
      await db.query("UPDATE activities SET due_notified_at = $3 WHERE sub_account_id = $1 AND id = $2", [row.sub_account_id, row.id, nowIso]);
      const doc = { ...activityDoc(row), due_at: row.due_at.toISOString() };
      if (isTaskDone(doc) || now - row.due_at.getTime() > DAY_MS) { skipped++; continue; }
      await db.query("SAVEPOINT task_due");
      try {
        const r = await notifyTaskDue(db, row.sub_account_id, doc);
        await db.query("RELEASE SAVEPOINT task_due");
        if (r === "in_app") notified++; else skipped++;
      } catch (err) {
        await db.query("ROLLBACK TO SAVEPOINT task_due");
        log(`task ${row.id} reminder not written: ${err.message}`);
      }
    }
    return { notified, skipped };
  });
  out.enrolled = await runTaskDueWorkflows(pool, { now, log }).catch((err) => { log(`task due workflows: ${err.message}`); return 0; });
  return out;
}

/** Step 2 of runTaskDueSweep (functions/src/automation/sweeps.js fireTaskReminders, without the schedule documents). */
export async function runTaskDueWorkflows(pool, { now = Date.now(), log = () => {} } = {}) {
  const { rows: autos } = await pool.query(
    "SELECT * FROM automations WHERE status = 'active' AND deleted_at IS NULL AND trigger_types && $1::text[] ORDER BY sub_account_id, id",
    [[T.TASK_DUE_REMINDER]],
  );
  let enrolled = 0;
  for (const automation of autos.map(automationDoc)) {
    const a = automation;
    for (const trigger of engine.getTriggers(automation).filter((t) => t.type === T.TASK_DUE_REMINDER)) {
      const offset = Math.max(0, engine.taskReminderAt({ due_at: new Date(0).toISOString() }, trigger.config || {}) * -1);
      // reminder time = due - offset in (now - 1 day, now]  <=>  due in (now - 1 day + offset, now + offset]
      const { rows } = await pool.query(
        `SELECT * FROM activities a WHERE a.sub_account_id = $1 AND a.type = 'task' AND a.contact_id IS NOT NULL AND NOT ${DONE_SQL}
            AND a.due_at > $2 AND a.due_at <= $3 ORDER BY a.due_at LIMIT 500`,
        [a.sub_account_id, new Date(now - DAY_MS + offset).toISOString(), new Date(now + offset).toISOString()],
      );
      for (const row of rows) {
        const task = { ...activityDoc(row), due_at: row.due_at.toISOString() };
        const event = {
          subAccountId: row.sub_account_id, contactId: row.contact_id, collection: "Activity", recordId: row.id, type: T.TASK_DUE_REMINDER,
          payload: { trigger_id: trigger.id, title: task.title || "", due_date: task.due_date || "", due_at: task.due_at, assigned_to: String(task.assigned_to || task.assignee_id || "") },
          record: task,
        };
        const key = `taskdue_${row.id}_${trigger.id}_${row.due_at.getTime()}`.replace(/[^A-Za-z0-9_-]/g, "_");
        const res = await withTx(pool, { type: "system", id: "task-reminders" }, (db) => processEvents(db, [event], key, { onlyAutomationId: a.id, log }));
        enrolled += res.filter((r) => r.status).length;
      }
    }
  }
  return enrolled;
}
