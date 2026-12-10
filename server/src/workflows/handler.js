/**
 * Outbox handlers of the workflow module (registered in src/worker.js), the VPS replacement of the Firestore
 * triggers automationOnContactWrite / OnDealWrite / OnAppointmentWrite / OnActivityWrite / OnLinkClick and the
 * growth watchers (forms, campaign recipients, payments, invoices):
 *   workflows     outbox row -> engine events -> wake-ups (replies, clicks, waits, goals) + enrolments (queued runs)
 *   staff_notify  the same events -> the assignee's bell (staffNotify.js)
 * Both only write PostgreSQL inside the worker's batch transaction, so they are exactly once per outbox row.
 */
import { eventsFromOutbox, messageDoc, sourceTopics } from "./sources.js";
import { processEvents, wakeScheduler } from "./enroll.js";
import { notifyStaff, notifyTaskReassigned } from "./staffNotify.js";

const safeKey = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 200);

/** The enrolment id base of an outbox row: a module's own event key when it gave one (crm_workflow_event p_key). */
export const eventKeyOf = (ev) => (ev.topic === "workflow.event" && ev.after?.key ? `ev_${safeKey(ev.after.key)}` : `ob${ev.id}`);

/** Appointment moved / cancelled / deleted: runs waiting relative to it wake up now and re-check (runner.retargetAppointmentWaits). */
async function retargetAppointmentWaits(tx, ev) {
  if (ev.entity_type !== "appointment" || !ev.before) return;
  const b = ev.before;
  const a = ev.after;
  const changed = !a || ev.topic.endsWith(".deleted") || ev.topic.endsWith(".purged") || String(b.start_time || "") !== String(a.start_time || "") || String(b.status || "") !== String(a.status || "");
  if (!changed) return;
  const { rowCount } = await tx.query(
    "UPDATE automation_runs SET resume_at = now(), updated_at = now() WHERE wait_anchor_appointment_id = $1 AND status = 'waiting'",
    [ev.entity_id],
  );
  if (rowCount) await wakeScheduler(tx);
}

export function workflowTriggerHandler() {
  return {
    name: "workflows",
    topics: sourceTopics(),
    async handle(ev, tx) {
      await retargetAppointmentWaits(tx, ev);
      // Written by an import with "Don't trigger workflows" (src/hubspot/job.js): creates and updates alike.
      if (ev.actor?.skip_automation === true) return;
      const events = eventsFromOutbox(ev);
      if (events.length) await processEvents(tx, events, eventKeyOf(ev));
    },
  };
}

export function staffNotifyHandler({ log = () => {} } = {}) {
  return {
    name: "staff_notify",
    topics: ["contact.created", "contact.updated", "activity.created", "message.created", "message.updated", "deal.*", "appointment.*"],
    async handle(ev, tx) {
      if (ev.topic === "message.updated") {
        // only a task handed to someone else on an edit (engine events of updates are the workflow handler's)
        if (ev.before?.type === "task" && ev.after?.type === "task") {
          await tx.query("SAVEPOINT task_reassign");
          try {
            await notifyTaskReassigned(tx, ev.sub_account_id, { id: ev.entity_id, ...messageDoc(ev.before) }, { id: ev.entity_id, ...messageDoc(ev.after) }, { actor: ev.actor?.id || ev.actor?.uid || null });
            await tx.query("RELEASE SAVEPOINT task_reassign");
          } catch (err) {
            await tx.query("ROLLBACK TO SAVEPOINT task_reassign");
            log(`task re-assign notification not written: ${err.message}`);
          }
        }
        return;
      }
      const events = eventsFromOutbox(ev);
      if (events.length) await notifyStaff(tx, events, log);
    },
  };
}

export const workflowHandlers = (opts) => [workflowTriggerHandler(opts), staffNotifyHandler(opts)];
