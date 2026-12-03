/**
 * The workflow scheduler on the worker process (src/worker.js): the VPS replacement of automationResumeWaiting
 * (every minute) and automationBirthdays (daily).
 *   - due runs: woken by NOTIFY crm_workflows (a new enrolment, a reply, an event) and a poll every pollMs; claimed with
 *     FOR UPDATE SKIP LOCKED + a lease (./runner.js), a few at a time
 *   - stale runs (lease ran out: the worker died mid-step): recovered every recoverEveryMs (runner.recoverStale)
 *   - date reminders (birthday_reminder, custom_date_reminder): every dateEveryMs, the occasions of the next day are
 *     queued at their local time; deterministic run ids make re-running the sweep harmless (triggers.runBirthdayReminders)
 *   - housekeeping: finished runs past expires_at (180 days) are deleted
 */
import { withTx } from "../db/tx.js";
import { engine } from "./engine.js";
import { automationDoc } from "./model.js";
import { contactDoc } from "../lib/contactModel.js";
import { processEvents } from "./enroll.js";
import { createRunner } from "./runner.js";
import { workflowServices } from "./services.js";
import { runTaskDueSweep } from "../records/tasks.js";

const BIRTHDAY_HOUR = 9;
const PAGE = 500;

/**
 * Daily date reminders, port of triggers.runBirthdayReminders. Only contacts that HAVE a value in the field are read
 * (SQL filter), page by page in id order. -> { subAccounts, queued }
 */
export async function runDateReminders(pool, { now = Date.now() } = {}) {
  const TT = engine.TRIGGER_TYPES;
  const { rows } = await pool.query(
    `SELECT * FROM automations WHERE status = 'active' AND deleted_at IS NULL AND trigger_types && $1::text[] ORDER BY sub_account_id, id`,
    [[TT.BIRTHDAY_REMINDER, TT.CUSTOM_DATE_REMINDER]],
  );
  const bySub = new Map();
  for (const a of rows.map(automationDoc)) {
    for (const trigger of engine.getTriggers(a).filter((t) => t.type === TT.BIRTHDAY_REMINDER || t.type === TT.CUSTOM_DATE_REMINDER)) {
      if (!bySub.has(a.sub_account_id)) bySub.set(a.sub_account_id, []);
      bySub.get(a.sub_account_id).push({ automation: a, trigger });
    }
  }
  let queued = 0;
  for (const [subId, entries] of bySub) {
    const { rows: subRows } = await pool.query("SELECT timezone FROM sub_accounts WHERE id = $1", [subId]);
    const tz = engine.validTimeZone(subRows[0]?.timezone) ? subRows[0].timezone : "UTC";
    const plans = entries.map((e) => {
      const cfg = e.trigger.config || {};
      const birthday = e.trigger.type === TT.BIRTHDAY_REMINDER;
      const { hour, minute } = engine.parseTimeOfDay(cfg.time, `${BIRTHDAY_HOUR}:00`);
      return {
        ...e, birthday, daysBefore: Math.max(0, Math.min(Math.floor(Number(cfg.days_before) || 0), 30)),
        field: birthday ? "date_of_birth" : String(cfg.field || "").replace(/^contact\./, ""),
        everyYear: birthday || engine.reminderEveryYear(cfg),
        slots: engine.localTimesInRange(tz, now - 2 * 3600000, now + 24 * 3600000, hour, minute),
      };
    }).filter((p) => p.slots.length && p.field && (p.field === "date_of_birth" || /^custom_fields\.[A-Za-z0-9_-]{1,128}$/.test(p.field)));
    for (const field of [...new Set(plans.map((p) => p.field))]) {
      const fieldPlans = plans.filter((p) => p.field === field);
      const cond = field === "date_of_birth" ? "coalesce(extra ->> 'date_of_birth', '') <> ''" : "coalesce(custom_fields ->> $3, '') <> ''";
      let last = "";
      for (;;) {
        const vals = field === "date_of_birth" ? [subId, last] : [subId, last, field.slice(14)];
        const { rows: page } = await pool.query(
          `SELECT * FROM contacts WHERE sub_account_id = $1 AND deleted_at IS NULL AND id > $2 AND ${cond} ORDER BY id LIMIT ${PAGE}`, vals);
        if (!page.length) break;
        last = page[page.length - 1].id;
        for (const row of page) {
          const contact = contactDoc(row);
          for (const plan of fieldPlans) {
            const value = engine.contactDateValue(contact, plan.field);
            if (value === undefined || value === null || value === "") continue;
            for (const slot of plan.slots) {
              const target = plan.birthday ? engine.addDaysYmd(slot.date, plan.daysBefore) : engine.dateReminderTarget(slot.date, plan.trigger.config || {});
              if (!engine.dateMatchesTarget(value, target, { everyYear: plan.everyYear, timeZone: tz })) continue;
              const year = Number(String(target).slice(0, 4));
              const payload = plan.birthday
                ? { trigger_id: plan.trigger.id, year, date: target, days_before: plan.daysBefore }
                : { trigger_id: plan.trigger.id, field: plan.field, date: target, offset_days: Math.floor(Number(plan.trigger.config?.offset_days) || 0), direction: plan.trigger.config?.direction === "after" ? "after" : "before" };
              const type = plan.birthday ? TT.BIRTHDAY_REMINDER : TT.CUSTOM_DATE_REMINDER;
              const eventKey = plan.birthday
                ? (plan.daysBefore ? `birthday_${year}_d${plan.daysBefore}_${contact.id}` : `birthday_${year}_${contact.id}`)
                : `datereminder_${String(plan.trigger.id).replace(/[^A-Za-z0-9_-]/g, "")}_${target}_${contact.id}`;
              const queueAt = new Date(Math.max(slot.at, now)).toISOString();
              const res = await withTx(pool, { type: "system", source: "workflow" }, (tx) => processEvents(tx, [{ subAccountId: subId, contactId: contact.id, collection: "Contact", type, payload }], eventKey, { onlyAutomationId: plan.automation.id, queueAt }));
              queued += res.length;
            }
          }
        }
        if (page.length < PAGE) break;
      }
    }
  }
  return { subAccounts: bySub.size, queued };
}

export async function workflowHousekeeping(pool) {
  const r = await pool.query("DELETE FROM automation_runs WHERE expires_at < now() AND status NOT IN ('running', 'waiting')");
  return { deletedRuns: r.rowCount };
}

export function createWorkflowScheduler({ pool, services = workflowServices(), log = () => {}, concurrency = 5, batch = 20, leaseMs = 60000, owner } = {}) {
  const runner = createRunner({ pool, services, log, leaseMs, owner });
  let stopped = false;
  let timer = null;
  let running = null;
  let listener = null;
  let lastRecover = 0;
  let lastDates = 0;
  let lastTidy = 0;
  let lastTasks = 0;

  async function drain() {
    if (running) { running.again = true; return running.p; }
    const state = { again: false };
    running = state;
    state.p = (async () => {
      try {
        do {
          state.again = false;
          while (!stopped && (await runner.drainOnce({ batch, concurrency })) > 0);
        } while (state.again && !stopped);
      } catch (err) {
        log(`scheduler pass failed: ${err.message}`);
      } finally {
        running = null;
      }
    })();
    return state.p;
  }

  return {
    runner,
    drain,
    async start({ connect, pollMs = 2000, recoverEveryMs = 30000, dateEveryMs = 60 * 60 * 1000, tidyEveryMs = 6 * 60 * 60 * 1000, taskEveryMs = 60000 } = {}) {
      if (connect) {
        try {
          listener = await connect();
          listener.on("notification", () => drain());
          listener.on("error", (err) => log(`scheduler LISTEN lost: ${err.message}`));
          await listener.query("LISTEN crm_workflows");
        } catch (err) {
          log(`scheduler LISTEN failed, polling only: ${err.message}`);
        }
      }
      const tick = async () => {
        const now = Date.now();
        if (now - lastRecover > recoverEveryMs) {
          lastRecover = now;
          await runner.recoverStale().catch((e) => log(`recover: ${e.message}`));
        }
        if (now - lastDates > dateEveryMs) {
          lastDates = now;
          await runDateReminders(pool).then((r) => r.queued && log(`date reminders queued ${r.queued}`)).catch((e) => log(`date reminders: ${e.message}`));
        }
        if (now - lastTasks > taskEveryMs) {
          lastTasks = now;
          // tasks that fell due: the assignee's bell / e-mail, "Task due reminder" workflows (src/records/tasks.js)
          await runTaskDueSweep(pool, { log }).then((r) => (r.notified || r.enrolled) && log(`task reminders: ${r.notified} sent, ${r.enrolled} workflow runs`)).catch((e) => log(`task reminders: ${e.message}`));
        }
        if (now - lastTidy > tidyEveryMs) {
          lastTidy = now;
          await workflowHousekeeping(pool).catch((e) => log(`housekeeping: ${e.message}`));
        }
        await drain();
        if (!stopped) timer = setTimeout(tick, pollMs);
      };
      tick();
    },
    async stop() {
      stopped = true;
      clearTimeout(timer);
      if (running) await running.p;
      if (listener) await listener.end().catch(() => {});
    },
  };
}
