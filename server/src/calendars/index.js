/**
 * The calendars module (DESIGN.md phase 6). Registration lines in src/app.js and src/worker.js:
 *   app.js     const calendars = createCalendars({ pool, config });  calendarPublicRoutes(app, { calendars });
 *              calendarRoutes(api, { calendars, guard, HttpError })  (authenticated scope)
 *   worker.js  const cal = startCalendarWorker({ pool, config: loadConfig(), log })  + cal.handlers in the outbox worker
 * Importing this file also tells the workflow engine about appointments (outbox appointment.* -> Appointment
 * documents; record loaders for "wait relative to an appointment" and {{appointment.*}}).
 */
import { registerRecordLoader, registerRecordProvider, registerSource } from "../workflows/sources.js";
import { workflowServices } from "../workflows/services.js";
import { calendarsConfig } from "./config.js";
import { appointmentDoc } from "./model.js";
import * as repo from "./repo.js";
import { createCalendarContext } from "./booking.js";
import { createCalendarSync } from "./sync.js";
import { runReminderSweep } from "./reminders.js";

export { calendarRoutes, calendarPublicRoutes } from "./routes.js";

registerSource("appointment", { toDoc: appointmentDoc });
registerRecordLoader("Appointment", async (db, accountId, id) => {
  const row = await repo.getAppointment(db, accountId, id);
  return row ? appointmentDoc(row) : null;
});
registerRecordProvider("nextAppointmentOf", (db, accountId, contactId) => repo.nextAppointmentOf(db, accountId, contactId));

/**
 * { pool, cc, sync } for the routes and the worker. config: the app config (config.calendars overrides the
 * environment; config.calendarServices / config.workflowServices override the email / SMS services in tests).
 */
export function createCalendars({ pool, config = {}, fetchImpl = fetch, log = () => {} }) {
  const cfg = config.calendars || calendarsConfig(process.env);
  // Resolved when a message goes out (never cached), so the email / SMS services the email and conversations modules
  // register after start-up are the ones used: one email service (suppression list, idempotency keys).
  const over = config.calendarServices || config.workflowServices || {};
  const services = {
    get email() { return workflowServices(over).email; },
    get sms() { return workflowServices(over).sms; },
  };
  const sync = createCalendarSync({ pool, config: cfg, fetchImpl, log });
  const cc = createCalendarContext({
    pool, config: cfg, services, log,
    live: sync.enabled ? (accountId, members, fromMs, toMs, opts) => sync.liveBusy(accountId, members, fromMs, toMs, opts) : null,
    pushNow: sync.enabled ? (appt) => sync.pushNow(appt) : null,
  });
  return { pool, cc, sync, config: cfg };
}

/** Worker side: reminders every 5 minutes, queued pushes every 15 s and pulls every 15 minutes (with sync on). */
export function startCalendarWorker({ pool, config = {}, log = () => {}, fetchImpl = fetch }) {
  const calendars = createCalendars({ pool, config, fetchImpl, log });
  const timers = [];
  const every = (ms, name, fn) => {
    let running = false;
    const tick = async () => {
      if (running) return;
      running = true;
      try {
        const r = await fn();
        if (r && Object.values(r).some((v) => Number(v) > 0)) log(`[calendars] ${name} ${JSON.stringify(r)}`);
      } catch (err) {
        log(`[calendars] ${name} failed: ${err.message}`);
      } finally {
        running = false;
      }
    };
    timers.push(setInterval(tick, ms));
    return tick;
  };
  every(5 * 60 * 1000, "reminders", () => runReminderSweep(calendars.cc))();
  if (calendars.sync.enabled) {
    every(15 * 1000, "push", async () => ({ pushed: await calendars.sync.drainPushQueue() }));
    every(15 * 60 * 1000, "pull", () => calendars.sync.sweep());
  }
  return {
    calendars,
    handlers: [calendars.sync.pushHandler],
    stop: () => timers.forEach(clearInterval),
  };
}
