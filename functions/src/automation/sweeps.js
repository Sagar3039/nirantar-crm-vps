/**
 * Time-based workflow triggers. They ride on the two existing schedules (no new Cloud Functions):
 *
 *   automationResumeWaiting (every minute) -> runMinuteSweeps():
 *     scheduler          "every day / week / month at HH:MM" for a tag or a saved smart list (claimed once per slot)
 *     task_due_reminder  AutomationSchedule reminder docs whose fire_at has come (written by syncTaskReminders)
 *     task_completed     legacy Task docs (no Firestore trigger) completed in the last few minutes
 *     review_received    reviews recorded since the last sweep (Reputation -> Reviews is written in the browser)
 *   automationBirthdays (daily 04:00 UTC) -> runDailySweeps():
 *     invoice_overdue    sent invoices past their due date
 *     task reminders     back-fill for tasks that existed before a "Task due reminder" workflow was published
 *   (birthday_reminder with an offset and custom_date_reminder are part of triggers.runBirthdayReminders.)
 *
 * AutomationSchedule (server-only collection) holds the per-slot scheduler claims, the task reminder docs and the
 * review cursor. Every sweep queues or runs workflows through runner.processEvents, with deterministic event ids so a
 * second sweep never enrolls the same contact twice for the same occasion.
 */
const crypto = require("node:crypto");
const { db } = require("../lib/admin");
const engine = require("./engine");
const { processEvents } = require("./runner");
const smartList = require("./smartListEval");

const T = engine.TRIGGER_TYPES;
const SCHEDULE = "AutomationSchedule";
const iso = (ms) => new Date(ms).toISOString();
const short = (s) => crypto.createHash("sha1").update(String(s)).digest("hex").slice(0, 12);
const safe = (s) => String(s || "").replace(/[^A-Za-z0-9_-]/g, "");

/** Scheduler occurrences older than this are not fired late (a long outage does not replay old slots). */
const SCHEDULE_GRACE_MS = 30 * 60000;
/** A schedule seen for the first time only fires an occurrence this fresh (publishing at 9:20 does not replay 9:00). */
const FIRST_SLOT_GRACE_MS = 3 * 60000;
const DEFAULT_SCHEDULE_CAP = 500;
const MAX_SCHEDULE_CAP = 5000;
const ENROLL_CHUNK = 100;

async function loadDoc(coll, id) {
  if (!id) return null;
  const snap = await db.collection(coll).doc(String(id)).get();
  return snap.exists ? { id: snap.id, ...snap.data() } : null;
}

/** Published workflows (any sub-account) that have a trigger of `type`: [{ automation, triggers }]. */
async function workflowsWith(type) {
  const snap = await db.collection("Automation").where("status", "==", "active").where("trigger_types", "array-contains", type).get();
  const out = [];
  for (const d of snap.docs) {
    const automation = { id: d.id, ...d.data() };
    if (!automation.sub_account_id || automation.deleted_at) continue;
    const triggers = engine.getTriggers(automation).filter((t) => t.type === type);
    if (triggers.length) out.push({ automation, triggers });
  }
  return out;
}

/** Cached sub-account time zones (invalid / missing -> UTC). */
function timeZones() {
  const cache = new Map();
  return async (subId) => {
    if (!cache.has(subId)) {
      const sub = await loadDoc("SubAccount", subId).catch(() => null);
      cache.set(subId, engine.validTimeZone(sub?.timezone) ? sub.timezone : "UTC");
    }
    return cache.get(subId);
  };
}

const pastDeadline = (deadline) => Boolean(deadline && Date.now() >= deadline);

// ---- Scheduler (recurring) --------------------------------------------------------------------

/**
 * Claim one occurrence of a scheduler trigger. Returns true for exactly one caller per slot (two overlapping minute
 * jobs, a retried invocation and later minutes all get false).
 */
async function claimSlot(automation, trigger, slot, now) {
  const ref = db.collection(SCHEDULE).doc(`sched_${safe(automation.id)}_${safe(trigger.id)}`);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const last = snap.exists ? String(snap.data().last_slot || "") : "";
    if (last && last >= slot.key) return false;
    const state = { kind: "scheduler_state", sub_account_id: automation.sub_account_id, automation_id: automation.id, trigger_id: trigger.id, last_slot: slot.key };
    // A schedule seen for the first time (just published) starts with its NEXT occurrence, unless this one is now.
    if (!snap.exists && now - slot.at > FIRST_SLOT_GRACE_MS) {
      tx.set(ref, { ...state, initialized_at: iso(now) });
      return false;
    }
    tx.set(ref, { ...state, fired_at: iso(now) });
    return true;
  });
}

/** Contacts of a sub-account, a page at a time (document-id cursor). */
async function* contactPages(subId, pageSize = 500) {
  let last = null;
  for (;;) {
    let q = db.collection("Contact").where("sub_account_id", "==", subId).orderBy("__name__").limit(pageSize);
    if (last) q = q.startAfter(last);
    const snap = await q.get();
    if (!snap.docs.length) return;
    yield snap.docs;
    if (snap.docs.length < pageSize) return;
    last = snap.docs[snap.docs.length - 1];
  }
}

/**
 * The scheduler trigger's audience, at most `cap` contacts: config.audience "tag" (config.tag, any upper / lower
 * case) or "smart_list" (config.smart_list_id, a saved list of the same sub-account). Returns { contacts, matched,
 * capped } - `matched` stops counting a little past the cap.
 */
async function scheduleAudience(subId, cfg, cap, now) {
  const contacts = [];
  let matched = 0;
  if (cfg.audience === "smart_list") {
    const list = await loadDoc("SmartList", cfg.smart_list_id);
    if (!list || list.sub_account_id !== subId) return { contacts, matched, capped: false, missing: true };
    const fields = await db.collection("CustomField").where("sub_account_id", "==", subId).get().catch(() => ({ docs: [] }));
    const types = smartList.customFieldTypes(fields.docs.map((d) => ({ id: d.id, ...d.data() })));
    for await (const docs of contactPages(subId)) {
      for (const d of docs) {
        const c = { id: d.id, ...d.data() };
        if (!smartList.matchesSmartList(c, list, types, now)) continue;
        matched++;
        if (contacts.length < cap) contacts.push(c);
      }
      if (matched > cap) break; // enough to know it is capped
    }
    return { contacts, matched, capped: matched > cap };
  }
  // Tags match case-insensitively (like the workflow engine), so the contacts are read page by page.
  const tag = String(cfg.tag || "").trim().toLowerCase();
  if (!tag) return { contacts, matched, capped: false, missing: true };
  for await (const docs of contactPages(subId)) {
    for (const d of docs) {
      const c = { id: d.id, ...d.data() };
      if (!engine.normalizeTags(c.tags).some((t) => t.toLowerCase() === tag)) continue;
      matched++;
      if (contacts.length < cap) contacts.push(c);
    }
    if (matched > cap) break;
  }
  return { contacts, matched, capped: matched > cap };
}

/** Scheduler: fire every published scheduler trigger whose latest occurrence is due and not fired yet. */
async function runSchedulers({ now = Date.now(), deadline = null } = {}) {
  const tzOf = timeZones();
  let fired = 0;
  let enrolled = 0;
  for (const { automation, triggers } of await workflowsWith(T.SCHEDULER)) {
    for (const trigger of triggers) {
      if (pastDeadline(deadline)) return { fired, enrolled, stopped: true };
      const cfg = trigger.config || {};
      const slot = engine.scheduleSlot(cfg, now, await tzOf(automation.sub_account_id));
      if (!slot || now - slot.at > SCHEDULE_GRACE_MS) continue;
      if (!(await claimSlot(automation, trigger, slot, now))) continue;
      fired++;
      const cap = Math.min(Math.max(Math.floor(Number(cfg.max_contacts) || DEFAULT_SCHEDULE_CAP), 1), MAX_SCHEDULE_CAP);
      const audience = await scheduleAudience(automation.sub_account_id, cfg, cap, now);
      const events = audience.contacts.map((c) => ({
        subAccountId: automation.sub_account_id, contactId: c.id, collection: "Contact", type: T.SCHEDULER,
        payload: { trigger_id: trigger.id, slot: slot.key }, record: c,
      }));
      // Queued (resume_at = now): the resume worker in this same minute job starts them, in batches.
      for (let i = 0; i < events.length; i += ENROLL_CHUNK) {
        const res = await processEvents(events.slice(i, i + ENROLL_CHUNK), `sched_${safe(trigger.id)}_${safe(slot.key)}_${i / ENROLL_CHUNK}`, {
          onlyAutomationId: automation.id, queueAt: iso(now), deadline,
        }).catch((err) => { console.error(`[automation] scheduler ${automation.id} failed:`, err); return []; });
        enrolled += res.length;
      }
      await db.collection(SCHEDULE).doc(`sched_${safe(automation.id)}_${safe(trigger.id)}`)
        .update({ matched: audience.matched, enrolled: events.length, capped: audience.capped, ...(audience.missing ? { audience_missing: true } : {}) })
        .catch(() => null);
      if (audience.capped) console.warn(`[automation] scheduler ${automation.id}/${trigger.id}: ${audience.matched} contacts match, only the first ${cap} were enrolled (contact cap).`);
    }
  }
  return { fired, enrolled };
}

// ---- Task due reminders -----------------------------------------------------------------------

const reminderDocId = (taskId, automationId, triggerId) => `taskdue_${safe(taskId)}_${safe(automationId)}_${safe(triggerId)}`;
const isTaskDone = (t) => Boolean(t) && (t.status === "completed" || t.completed === true);

/** Published workflows of one sub-account with a "Task due reminder" trigger. */
async function taskDueWorkflows(subId) {
  const snap = await db.collection("Automation").where("sub_account_id", "==", subId).where("status", "==", "active").get();
  return snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((a) => !a.deleted_at)
    .map((automation) => ({ automation, triggers: engine.getTriggers(automation).filter((t) => t.type === T.TASK_DUE_REMINDER) }))
    .filter((w) => w.triggers.length);
}

/** Write / remove the reminder docs of one task for the given workflows. Returns how many reminders are set. */
async function writeTaskReminders(taskId, task, workflows, timeZone, now) {
  let set = 0;
  for (const { automation, triggers } of workflows) {
    for (const trigger of triggers) {
      const ref = db.collection(SCHEDULE).doc(reminderDocId(taskId, automation.id, trigger.id));
      const fireAt = task && !isTaskDone(task) && task.contact_id ? engine.taskReminderAt(task, trigger.config, timeZone) : NaN;
      if (!Number.isFinite(fireAt) || fireAt < now - 60000) {
        await ref.delete().catch(() => null);
        continue;
      }
      await ref.set({
        kind: "task_due", sub_account_id: task.sub_account_id, automation_id: automation.id, trigger_id: trigger.id,
        record_id: taskId, record_collection: "Activity", contact_id: task.contact_id, fire_at: iso(fireAt),
        due_at: iso(engine.taskDueAt(task, timeZone)), updated_at: iso(now),
      });
      set++;
    }
  }
  return set;
}

/**
 * Activity watcher follow-up (triggers.js): a task was created, completed, re-opened, re-scheduled or deleted ->
 * its "Task due reminder" docs follow. Cheap for every other Activity write (returns before any read).
 */
async function syncTaskReminders(taskId, before, after, { now = Date.now() } = {}) {
  const doc = after || before;
  if (!doc || doc.type !== "task" || !doc.sub_account_id) return 0;
  if (before && after && before.due_date === after.due_date && (before.due_time || "") === (after.due_time || "")
    && isTaskDone(before) === isTaskDone(after) && before.contact_id === after.contact_id) return 0;
  const workflows = await taskDueWorkflows(doc.sub_account_id);
  if (!workflows.length) return 0;
  const tz = await timeZones()(doc.sub_account_id);
  return writeTaskReminders(taskId, after ? { id: taskId, ...after } : null, workflows, tz, now);
}

/** Minute sweep: reminder docs whose time has come -> task_due_reminder (re-checked against the task and the trigger). */
async function fireTaskReminders({ now = Date.now(), deadline = null } = {}) {
  const due = await db.collection(SCHEDULE).where("fire_at", "<=", iso(now)).limit(200).get();
  const tzOf = timeZones();
  let fired = 0;
  for (const doc of due.docs) {
    if (pastDeadline(deadline)) break;
    // Claim: whoever deletes the doc fires it.
    const claimed = await db.runTransaction(async (tx) => {
      const snap = await tx.get(doc.ref);
      if (!snap.exists || snap.data().kind !== "task_due" || snap.data().fire_at > iso(now)) return null;
      tx.delete(doc.ref);
      return snap.data();
    }).catch(() => null);
    if (!claimed) continue;
    const task = await loadDoc(claimed.record_collection || "Activity", claimed.record_id);
    if (!task || task.sub_account_id !== claimed.sub_account_id || isTaskDone(task) || !task.contact_id) continue;
    const automation = await loadDoc("Automation", claimed.automation_id);
    const trigger = automation && automation.status === "active" && !automation.deleted_at
      ? engine.getTriggers(automation).find((t) => t.id === claimed.trigger_id && t.type === T.TASK_DUE_REMINDER) : null;
    if (!trigger || automation.sub_account_id !== claimed.sub_account_id) continue;
    const tz = await tzOf(claimed.sub_account_id);
    const fireAt = engine.taskReminderAt(task, trigger.config, tz);
    if (!Number.isFinite(fireAt)) continue;
    if (fireAt > now + 60000) {
      // The task or the trigger changed since: park the reminder at the new time.
      await writeTaskReminders(task.id, task, [{ automation, triggers: [trigger] }], tz, now);
      continue;
    }
    if (now - fireAt > 86400000) continue; // more than a day late (outage): don't remind about it any more
    const dueAt = engine.taskDueAt(task, tz);
    const event = {
      subAccountId: task.sub_account_id, contactId: task.contact_id, collection: "Activity", recordId: task.id, type: T.TASK_DUE_REMINDER,
      payload: { trigger_id: trigger.id, title: task.title || "", due_date: task.due_date || "", due_at: iso(dueAt), assigned_to: String(task.assigned_to || task.assignee_id || "") },
      record: task,
    };
    const res = await processEvents([event], `taskdue_${safe(task.id)}_${safe(trigger.id)}_${short(dueAt)}`, { onlyAutomationId: automation.id, deadline })
      .catch((err) => { console.error(`[automation] task reminder ${task.id} failed:`, err); return []; });
    fired += res.length;
  }
  return { fired };
}

/** Daily back-fill: pending tasks due in the next 2 days get reminder docs (tasks older than the workflow). */
async function backfillTaskReminders({ now = Date.now(), deadline = null } = {}) {
  const bySub = new Map();
  for (const w of await workflowsWith(T.TASK_DUE_REMINDER)) {
    if (!bySub.has(w.automation.sub_account_id)) bySub.set(w.automation.sub_account_id, []);
    bySub.get(w.automation.sub_account_id).push(w);
  }
  const tzOf = timeZones();
  let set = 0;
  for (const [subId, workflows] of bySub) {
    if (pastDeadline(deadline)) break;
    const tz = await tzOf(subId);
    const tasks = await db.collection("Activity").where("sub_account_id", "==", subId).where("type", "==", "task").get();
    for (const d of tasks.docs) {
      const task = { id: d.id, ...d.data() };
      if (isTaskDone(task) || !task.contact_id) continue;
      const dueAt = engine.taskDueAt(task, tz);
      if (!Number.isFinite(dueAt) || dueAt < now || dueAt > now + 2 * 86400000) continue;
      set += await writeTaskReminders(task.id, task, workflows, tz, now);
    }
  }
  return { set };
}

// ---- Legacy Task docs: completed ----------------------------------------------------------------

/**
 * Task docs from older screens are not watched by a Firestore trigger. Every minute, tasks updated in the last few
 * minutes are checked: newly completed -> task_completed (marked on the task so it fires once); re-opened -> the
 * marker is cleared so completing it again fires again.
 */
async function sweepLegacyTasks({ now = Date.now(), deadline = null } = {}) {
  const workflows = await workflowsWith(T.TASK_COMPLETED);
  if (!workflows.length) return { fired: 0 };
  const subs = new Set(workflows.map((w) => w.automation.sub_account_id));
  const snap = await db.collection("Task").where("updated_at", ">=", iso(now - 5 * 60000)).limit(300).get();
  let fired = 0;
  for (const d of snap.docs) {
    if (pastDeadline(deadline)) break;
    const task = { id: d.id, ...d.data() };
    if (!subs.has(task.sub_account_id)) continue;
    if (!isTaskDone(task)) {
      if (task.automation_completed_marker) await d.ref.update({ automation_completed_marker: null }).catch(() => null);
      continue;
    }
    if (task.automation_completed_marker) continue;
    await d.ref.update({ automation_completed_marker: task.updated_at || iso(now) }).catch(() => null);
    const event = engine.legacyTaskCompletedEvent(task.id, task);
    if (!event) continue;
    const res = await processEvents([{ ...event, record: task }], `legacytask_${safe(task.id)}_${short(task.updated_at || now)}`, { deadline })
      .catch((err) => { console.error(`[automation] legacy task ${task.id} failed:`, err); return []; });
    fired += res.length;
  }
  return { fired };
}

// ---- Reviews ------------------------------------------------------------------------------------

/** Reviews whose created_at (browser clock) is up to this much older than the last sweep are still picked up. */
const REVIEW_OVERLAP_MS = 15 * 60000;

/** Contact for a review: its contact_id (same sub-account), else the reviewer's email. */
async function reviewContactId(event) {
  if (event.contactId) {
    const c = await loadDoc("Contact", event.contactId);
    return c && c.sub_account_id === event.subAccountId ? c.id : null;
  }
  if (!event.contactEmail) return null;
  const q = await db.collection("Contact").where("sub_account_id", "==", event.subAccountId).where("email", "==", event.contactEmail).limit(1).get();
  return q.empty ? null : q.docs[0].id;
}

/** Minute sweep: new Review docs -> review_received (once per review; reviews without a contact are skipped). */
async function sweepNewReviews({ now = Date.now(), deadline = null } = {}) {
  const workflows = await workflowsWith(T.REVIEW_RECEIVED);
  const cursorRef = db.collection(SCHEDULE).doc("review_cursor");
  if (!workflows.length) return { fired: 0 };
  const subs = new Set(workflows.map((w) => w.automation.sub_account_id));
  const cursor = await cursorRef.get();
  const last = cursor.exists ? Date.parse(cursor.data().last) : NaN;
  const since = iso(Math.max(Number.isFinite(last) ? last : now, now - 60 * 60000) - REVIEW_OVERLAP_MS);
  const snap = await db.collection("Review").where("created_at", ">", since).limit(300).get();
  let fired = 0;
  for (const d of snap.docs) {
    if (pastDeadline(deadline)) break;
    const review = d.data();
    if (!subs.has(review.sub_account_id) || review.automation_triggered_at) continue;
    await d.ref.update({ automation_triggered_at: iso(now) }).catch(() => null);
    const event = engine.reviewReceivedEvent(d.id, review);
    const contactId = event ? await reviewContactId(event).catch(() => null) : null;
    if (!contactId) continue;
    const { contactEmail, ...rest } = event; // eslint-disable-line no-unused-vars
    const res = await processEvents([{ ...rest, contactId, record: { id: d.id, ...review } }], `review_${safe(d.id)}`, { deadline })
      .catch((err) => { console.error(`[automation] review ${d.id} failed:`, err); return []; });
    fired += res.length;
  }
  await cursorRef.set({ kind: "review_cursor", last: iso(now) }).catch(() => null);
  return { fired };
}

// ---- Invoices overdue (daily) ---------------------------------------------------------------------

/** Contact of a payment record: contact_id (same sub-account), else the customer's email. */
async function payerContactId(event) {
  return reviewContactId(event);
}

const OPEN_INVOICE_STATUSES = Object.freeze(["sent", "viewed", "partially_paid", "overdue"]);

/**
 * Daily: invoices still "sent" (or partially paid) after their due date (sub-account calendar date) -> invoice_overdue, once per invoice
 * and trigger, when it is `days` overdue (up to 30 days later: older invoices are never picked up again).
 */
async function sweepOverdueInvoices({ now = Date.now(), deadline = null } = {}) {
  const bySub = new Map();
  for (const w of await workflowsWith(T.INVOICE_OVERDUE)) {
    if (!bySub.has(w.automation.sub_account_id)) bySub.set(w.automation.sub_account_id, []);
    bySub.get(w.automation.sub_account_id).push(w);
  }
  const tzOf = timeZones();
  let fired = 0;
  for (const [subId, workflows] of bySub) {
    if (pastDeadline(deadline)) break;
    const today = engine.calendarDateOf(now, await tzOf(subId));
    // Every invoice still owed (engine.overdueInvoiceEvent's statuses): a partially paid invoice past its due date is
    // overdue too - reading only "sent" ones never reminded anyone about a balance.
    const invoices = await db.collection("PayInvoice").where("account_id", "==", subId).where("status", "in", OPEN_INVOICE_STATUSES).get();
    for (const d of invoices.docs) {
      const inv = { id: d.id, ...d.data() };
      const event = engine.overdueInvoiceEvent(inv.id, inv, today);
      if (!event) continue;
      for (const { automation, triggers } of workflows) {
        for (const trigger of triggers) {
          const days = Math.max(1, Math.floor(Number(trigger.config?.days) || 1));
          if (event.payload.days_overdue < days || event.payload.days_overdue > days + 30) continue;
          if (!engine.triggerMatches(trigger, event)) continue;
          const contactId = await payerContactId(event).catch(() => null);
          if (!contactId) continue;
          const { contactEmail, ...rest } = event; // eslint-disable-line no-unused-vars
          const res = await processEvents([{ ...rest, contactId, record: inv }], `invoice_overdue_${safe(inv.id)}_${safe(trigger.id)}`, { onlyAutomationId: automation.id, deadline })
            .catch((err) => { console.error(`[automation] overdue invoice ${inv.id} failed:`, err); return []; });
          fired += res.length;
        }
      }
    }
  }
  return { fired };
}

// ---- Entry points ---------------------------------------------------------------------------------

/** Every minute, before the resume worker (runs are queued, so that same worker starts them). Never throws. */
async function runMinuteSweeps({ now = Date.now(), budgetMs = 60000 } = {}) {
  const deadline = Date.now() + budgetMs;
  const out = {};
  for (const [name, fn] of [["scheduler", runSchedulers], ["task_due", fireTaskReminders], ["legacy_tasks", sweepLegacyTasks], ["reviews", sweepNewReviews]]) {
    try {
      out[name] = await fn({ now, deadline });
    } catch (err) {
      console.error(`[automation] ${name} sweep failed:`, err);
    }
  }
  return out;
}

/** Daily (with the birthday sweep). Never throws. */
async function runDailySweeps({ now = Date.now(), deadline = null } = {}) {
  const out = {};
  for (const [name, fn] of [["invoice_overdue", sweepOverdueInvoices], ["task_reminders", backfillTaskReminders]]) {
    try {
      out[name] = await fn({ now, deadline });
    } catch (err) {
      console.error(`[automation] ${name} sweep failed:`, err);
    }
  }
  return out;
}

module.exports = {
  SCHEDULE,
  runMinuteSweeps,
  runDailySweeps,
  runSchedulers,
  scheduleAudience,
  syncTaskReminders,
  fireTaskReminders,
  backfillTaskReminders,
  sweepLegacyTasks,
  sweepNewReviews,
  sweepOverdueInvoices,
  reminderDocId,
};
