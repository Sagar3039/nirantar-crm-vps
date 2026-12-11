/**
 * Runs enrollments: the port of runner.js advance / resumeOne / resumeDueRuns / runTest / previewWorkflow on
 * PostgreSQL.
 *
 *   claim     due runs (status waiting, resume_at <= now) are taken with FOR UPDATE SKIP LOCKED and a lease
 *             (lease_owner / lease_until); every save re-checks the lease, so a worker that lost it stops at once.
 *   advance   executes steps from a node until the workflow ends or a Wait / the time window / a retry parks it.
 *             The position is saved after every step. A database step (tag, field, task, note, add to workflow ...)
 *             commits its CRM write and the new position in ONE transaction. An external step (SMS, email, webhook)
 *             first commits a `automation_step_sends` row ("sending") with the position, then calls the provider with
 *             the idempotency key <run>:<node>:<seq>, then commits the result and the next position.
 *   recover   a run whose lease ran out (the worker died): if nothing was being sent it simply continues where it was
 *             (database steps are atomic); if a send was in flight, it is sent again only when that service is
 *             idempotent, otherwise the run is failed with the Firebase message and can be retried by hand.
 */
import { randomBytes } from "node:crypto";
import { withTx } from "../db/tx.js";
import { contactDoc } from "../lib/contactModel.js";
import { engine, flow, types } from "./engine.js";
import {
  automationDoc, contactName, failStep, finalStatus, finishCounters, logStep, trimSteps, stepLabel, ENDED_SQL,
  MAX_GO_TO_JUMPS, MAX_SEND_ATTEMPTS, MAX_STEPS_PER_PASS, RETRY_BACKOFF_LABELS, RETRY_BACKOFF_MS,
} from "./model.js";
import { accountTimeZone, loadContact, loadSubAccount, withAssignee, withConditionData, withOpportunity } from "./context.js";
import { bumpStats, resumePoint, wakeScheduler } from "./enroll.js";
import { actionFor, previewAction } from "./actions.js";
import { sources } from "./sources.js";

const X = types.EXTRA_ACTION_TYPES;
const CANCELLED = new Set(["cancelled", "canceled"]);
const EVENT_WAIT_MAX_MS = 365 * 86400000;

class LeaseLost extends Error {}

const JSON_COLS = new Set(["steps", "retry", "wait_event", "goal_wake", "wait_anchor", "trigger_payload"]);
const COLS = new Set(["steps", "status", "current_node_id", "wait_node_id", "resume_at", "queued", "wait_for_reply", "wait_for_link", "wait_event", "watch_events",
  "goal_watch", "goal_wake", "wait_anchor", "wait_anchor_appointment_id", "last_wait_result", "jump_count", "retry", "retry_mode", "opportunity_id", "ai_output",
  "goal_reached_at", "goal_node_id", "step_seq", "claimed_at"]);

const compileErrorMessage = (err) => `This workflow can't run: ${err?.message || "its steps are invalid"} Open it in the builder and fix the steps, then publish it again.`;

/** The outbox actor of a workflow's writes (sources.stampFromActor reads it back). Test runs stamp the hop limit. */
/** "Dec 12, 2026, 3:20 AM" in the account's time zone, for the step log. */
function waitTime(iso, run = null) {
  const zone = (run && accountTimeZone(run)) || "UTC";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso || "");
  const text = d.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: zone }).replace(/[\u00a0\u202f]/g, " ");
  return zone === "UTC" ? `${text} UTC` : text;
}

/** A failed step's reason as the person reading the log can act on it. */
const plainError = (msg) => (/^Twilio is not configured/i.test(msg) ? "No phone number is connected yet, so this was not sent. Connect one in Settings > Phone System." : msg);

export const workflowActor = (run) => ({
  type: "workflow", id: run.automation.id, name: run.automation.name || "Workflow", source: "workflow", run_id: run.runId,
  hops: run.isTest ? engine.MAX_AUTOMATION_HOPS : (Number(run.hops) || 0) + 1, ...(run.isTest ? { test: true } : {}),
});

function parseAnchorDate(value, timeZone) {
  if (value === undefined || value === null || value === "") return null;
  const s = String(value).trim();
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (d) return engine.validTimeZone(timeZone) ? engine.zonedTimeToUtc(Number(d[1]), Number(d[2]), Number(d[3]), 0, 0, timeZone) : Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]));
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

export function createRunner({ pool, services, owner = `wf_${process.pid}_${randomBytes(3).toString("hex")}`, leaseMs = 60000, log = () => {} }) {
  const leaseS = Math.ceil(leaseMs / 1000);

  /* ---- persistence -------------------------------------------------------------------------------------------- */

  /** Saves `patch` on the run this runner holds. mode: "keep" (still running, lease extended) | "park" | { end: status } */
  async function save(db, S, patch, mode = "keep") {
    const sets = [];
    const vals = [S.runId, owner];
    const all = { ...patch, steps: trimSteps(S.steps), step_seq: S.seq };
    if (mode === "park") delete all.claimed_at;
    for (const [k, v] of Object.entries(all)) {
      if (!COLS.has(k)) continue;
      vals.push(JSON_COLS.has(k) ? (v === null || v === undefined ? null : JSON.stringify(v)) : v === undefined ? null : v);
      sets.push(`${k} = $${vals.length}`);
    }
    if (mode === "park") sets.push("status = 'waiting'", "lease_owner = NULL", "lease_until = NULL", "claimed_at = NULL", "updated_at = now()");
    else if (mode && mode.end) sets.push(`status = '${mode.end}'`, ENDED_SQL);
    else sets.push(`lease_until = now() + make_interval(secs => ${leaseS})`, "updated_at = now()");
    const { rowCount } = await db.query(`UPDATE automation_runs SET ${sets.join(", ")} WHERE id = $1 AND lease_owner = $2 AND status = 'running'`, vals);
    if (!rowCount) throw new LeaseLost(`lost the lease on ${S.runId}`);
  }

  async function finish(S, status) {
    await withTx(pool, { type: "system", source: "workflow" }, async (tx) => {
      await save(tx, S, {}, { end: status });
      if (!S.isTest) await bumpStats(tx, S.automation.id, { run_count: 1, enrolled_active: -1, ...finishCounters(status) }, { lastRunStatus: status });
    });
    return status;
  }

  const park = (S, patch) => withTx(pool, null, (tx) => save(tx, S, { claimed_at: null, ...patch }, "park")).then(() => "waiting");
  const step = (S, patch) => withTx(pool, null, (tx) => save(tx, S, patch));

  /* ---- waits relative to an appointment / a contact date --------------------------------------------------------- */

  async function anchorAppointment(S) {
    const run = S.run;
    const fromTrigger = S.ctx.appointment || (run.recordCollection === "Appointment" && run.recordId ? await sources.loadRecord(pool, run.automation.sub_account_id, "Appointment", run.recordId) : null);
    if (fromTrigger && fromTrigger.start_time && (!fromTrigger.sub_account_id || fromTrigger.sub_account_id === run.automation.sub_account_id)) {
      return { ...fromTrigger, id: fromTrigger.id || (run.recordCollection === "Appointment" ? run.recordId : null) };
    }
    return run.contact?.id ? sources.nextAppointmentOf(pool, run.automation.sub_account_id, run.contact.id) : null;
  }

  /** runner.computeEventWait */
  async function computeEventWait(config, S, now = Date.now()) {
    const unitMs = engine.WAIT_UNITS[config?.unit];
    const amount = Number(config?.amount ?? 0);
    if (!unitMs || !Number.isFinite(amount) || amount < 0) throw new Error("Wait step needs an amount (0 or more) and a unit.");
    const direction = config?.direction === "after" ? "after" : "before";
    const timeZone = accountTimeZone(S.run);
    let anchorMs = null;
    let label;
    let appointment = null;
    if (config?.anchor === "contact_field") {
      const field = String(config.field || "");
      if (!field) throw new Error("Wait step needs a contact date field.");
      const value = field.startsWith("custom_fields.") ? S.run.contact?.custom_fields?.[field.slice(14)] : S.run.contact?.[field];
      anchorMs = parseAnchorDate(value, timeZone);
      label = `the contact's ${field.replace("custom_fields.", "custom field ")}`;
      if (anchorMs === null) return { continueNow: `The contact has no date in ${label.replace("the contact's ", "")} - continuing.` };
    } else {
      appointment = await anchorAppointment(S);
      if (!appointment) return { continueNow: "The contact has no appointment to wait for - continuing." };
      anchorMs = Date.parse(appointment.start_time);
      label = `the appointment start (${waitTime(appointment.start_time, S.run)})`;
    }
    const target = anchorMs + (direction === "after" ? 1 : -1) * amount * unitMs;
    if (target <= now) return { continueNow: `The time ${amount} ${config.unit} ${direction} ${label} has already passed - continuing.` };
    return { resumeAt: new Date(Math.min(target, now + EVENT_WAIT_MAX_MS)).toISOString(), label, direction, appointment };
  }

  /** runner.recheckAppointmentAnchor (only when the calendars module provides appointments). */
  async function recheckAppointmentAnchor(claimed, now = Date.now()) {
    const anchor = claimed.wait_anchor;
    if (!anchor || anchor.type !== "appointment" || !anchor.appointment_id) return { action: "continue" };
    const appt = await sources.loadRecord(pool, claimed.sub_account_id, "Appointment", anchor.appointment_id);
    if (appt === undefined) return { action: "continue" };
    const gone = !appt || appt.sub_account_id !== claimed.sub_account_id;
    if (gone || CANCELLED.has(String(appt.status || "").toLowerCase())) {
      const what = gone ? "was deleted" : "was cancelled";
      if (anchor.if_cancelled === "continue") return { action: "continue", message: `The appointment ${what} - continuing.` };
      return { action: "stop", message: `The appointment ${what} - removed from the workflow.` };
    }
    const start = Date.parse(appt.start_time || "");
    const unitMs = engine.WAIT_UNITS[anchor.unit];
    if (!Number.isFinite(start) || !unitMs) return { action: "continue" };
    const target = start + (anchor.direction === "after" ? 1 : -1) * (Number(anchor.amount) || 0) * unitMs;
    const moved = anchor.target && new Date(Math.min(target, now + EVENT_WAIT_MAX_MS)).toISOString() !== anchor.target;
    if (target > now + 30000) {
      const resumeAt = new Date(Math.min(target, now + EVENT_WAIT_MAX_MS)).toISOString();
      return { action: "repark", resumeAt, message: moved ? `The appointment moved to ${waitTime(appt.start_time)} - now waiting until ${waitTime(resumeAt)}.` : null };
    }
    return { action: "continue", message: moved ? `The appointment moved to ${appt.start_time} - that time has passed, continuing.` : null };
  }

  /** Drip slot (flow.dripSlot) taken under a row lock on automation_state. */
  async function takeDripSlot(automationId, node, now = Date.now()) {
    const settings = flow.dripSettings(node?.config);
    if (settings.error) return settings;
    return withTx(pool, null, async (tx) => {
      await tx.query("INSERT INTO automation_state (automation_id, step_id, kind, data) VALUES ($1, $2, 'drip', '{}') ON CONFLICT DO NOTHING", [automationId, node.id]);
      const { rows } = await tx.query("SELECT data FROM automation_state WHERE automation_id = $1 AND step_id = $2 FOR UPDATE", [automationId, node.id]);
      const out = flow.dripSlot(rows[0]?.data?.drip, { now, ...settings });
      await tx.query("UPDATE automation_state SET data = $3, updated_at = now() WHERE automation_id = $1 AND step_id = $2", [automationId, node.id, { drip: out.state }]);
      return out;
    });
  }

  function eventAlreadyHappened(we, ctx) {
    if (we.event === "condition" && we.conditions.length && engine.evaluateConditions(we.conditions, we.match, ctx)) return "The conditions are already true";
    if (we.event === "tag_added" && we.tag && engine.normalizeTags(ctx.contact?.tags).some((t) => t.toLowerCase() === we.tag.toLowerCase())) return `The contact already has the tag "${we.tag}"`;
    return null;
  }

  /* ---- one action ----------------------------------------------------------------------------------------------- */

  /**
   * Runs one action node and, on success, commits the run-log entry and the next position in the SAME transaction as
   * the action's own writes (db actions) or as the record of the provider's answer (external actions).
   * -> { ok: true, next } | { ok: false, error } ; throws LeaseLost. Moves S.seq.
   */
  async function runAction(S, node, entry, { lg, attemptsBefore = 0, singleStep = false }) {
    const def = actionFor(node.type);
    const run = S.run;
    if (!run.contact && !engine.CONTACTLESS_ACTIONS.has(node.type)) return { ok: false, error: new Error("This event has no linked contact.") };
    S.seq += 1;
    const key = `${S.runId}:${node.id}:${S.seq}`;
    const x = { cfg: node.config || {}, run, ctx: S.ctx, node, services, key, db: pool, isTest: S.isTest };
    const contactBefore = run.contact;
    const opportunityBefore = run.opportunity;
    const contextOpportunityBefore = run.contextOpportunity;
    const aliasesBefore = run.assignedAliases;
    const logLength = S.steps.length;
    const aiBefore = run.aiOutput;
    const actor = workflowActor(run);
    const commit = async (tx, message) => {
      if (singleStep) for (const st of S.steps) if (st.node_id === node.id && st.status === "failed") st.superseded = true;
      logStep(S.steps, { ...lg, status: "success", message, ...(attemptsBefore ? { attempts: attemptsBefore + 1 } : {}) });
      const extra = {};
      if (run.aiOutput !== aiBefore) extra.ai_output = run.aiOutput;
      if (run.opportunity?.id !== opportunityBefore?.id) extra.opportunity_id = run.opportunity?.id || null;
      if (run.goalReached) {
        extra.goal_reached_at = new Date().toISOString();
        extra.goal_node_id = node.id;
        if (!S.isTest) await bumpStats(tx, S.automation.id, { goal_count: 1 });
      }
      const next = run.endWorkflow || singleStep ? null : entry.next || null;
      await save(tx, S, { ...extra, current_node_id: next, retry: null });
      return next;
    };
    try {
      if (!def.external) {
        const next = await withTx(pool, actor, async (tx) => {
          // The contact is locked and read fresh: steps of several runs on one contact never overwrite each other.
          if (run.contact?.id) {
            const { rows } = await tx.query("SELECT * FROM contacts WHERE sub_account_id = $1 AND id = $2 AND deleted_at IS NULL FOR UPDATE", [S.automation.sub_account_id, run.contact.id]);
            if (!rows[0]) failStep("The contact no longer exists.");
            run.contact = contactDoc(rows[0]);
          }
          return commit(tx, await def.run(tx, x));
        });
        return { ok: true, next };
      }
      const plan = await def.prepare(x);
      await withTx(pool, actor, async (tx) => {
        await save(tx, S, { current_node_id: node.id });
        await tx.query("INSERT INTO automation_step_sends (key, run_id, node_id, action_type) VALUES ($1, $2, $3, $4) ON CONFLICT (key) DO UPDATE SET status = 'sending', updated_at = now()", [key, S.runId, node.id, node.type]);
        if (def.before) await def.before(tx, x, plan);
      });
      let result;
      try {
        result = await def.send(x, plan);
      } catch (err) {
        await pool.query("UPDATE automation_step_sends SET status = 'failed', result = $2, updated_at = now() WHERE key = $1", [key, { error: String(err?.message || err).slice(0, 500), uncertain: Boolean(err?.uncertain) }]);
        throw err;
      }
      const next = await withTx(pool, actor, async (tx) => {
        await tx.query("UPDATE automation_step_sends SET status = 'sent', result = $2, updated_at = now() WHERE key = $1", [key, result && typeof result === "object" ? { id: result.id || null, provider: result.provider || null } : null]);
        return commit(tx, def.record ? await def.record(tx, x, plan, result) : "Done.");
      });
      return { ok: true, next };
    } catch (err) {
      S.steps.length = logLength;
      if (err instanceof LeaseLost) throw err;
      run.contact = contactBefore;
      run.opportunity = opportunityBefore;
      run.contextOpportunity = contextOpportunityBefore;
      run.assignedAliases = aliasesBefore;
      run.contactSwitched = false;
      run.aiOutput = aiBefore;
      run.goalReached = false;
      run.endWorkflow = false;
      return { ok: false, error: err };
    }
  }

  /* ---- advance -------------------------------------------------------------------------------------------------- */

  /**
   * Execute steps from `startId` (runner.advance). S = { runId, automation, program, ctx, run, steps, seq, jumps, isTest }.
   * Returns the final status or "waiting".
   */
  async function advance(S, startId, { retry = null, singleStep = false } = {}) {
    const { automation, program, ctx, run } = S;
    const timeWindow = automation.settings?.time_window;
    let pendingRetry = retry && retry.node_id ? retry : null;
    let cursor = startId;
    let guard = 0;
    while (cursor) {
      if (++guard > MAX_STEPS_PER_PASS) {
        logStep(S.steps, { node_id: cursor, kind: "error", status: "failed", message: "Step limit reached - workflow stopped." });
        return finish(S, "failed");
      }
      const entry = program.nodes[cursor];
      if (!entry) {
        logStep(S.steps, { node_id: cursor, kind: "info", status: "skipped", message: "The next step no longer exists in this workflow; enrollment ended." });
        break;
      }
      const { node } = entry;
      const lg = { node_id: node.id, kind: node.kind, type: node.type || null, name: stepLabel(node, engine) };
      const lwr = () => ctx.workflow?.last_wait_result || null;

      if (node.kind === engine.STEP_KINDS.ACTION && engine.windowActive(timeWindow) && !engine.inTimeWindow(timeWindow) && !S.isTest) {
        const resumeAt = engine.nextWindowOpen(timeWindow);
        const last = S.steps[S.steps.length - 1];
        if (!(last && last.node_id === node.id && last.status === "waiting")) logStep(S.steps, { ...lg, status: "waiting", message: `Outside the time window (${timeWindow.timezone}); continues ${resumeAt}.` });
        return park(S, { current_node_id: node.id, wait_node_id: null, resume_at: resumeAt, wait_for_reply: false, wait_for_link: null, jump_count: S.jumps, retry: pendingRetry, last_wait_result: lwr() });
      }

      if (node.kind === engine.STEP_KINDS.WAIT && S.isTest) {
        logStep(S.steps, { ...lg, status: "skipped", message: "Wait skipped in test run." });
        ctx.workflow = { ...(ctx.workflow || {}), last_wait_result: ["reply", "click", "event"].includes(node.config?.mode) ? "timeout" : null };
        cursor = entry.next;
        continue;
      }

      if (node.kind === engine.STEP_KINDS.WAIT && node.config?.mode === "event_time") {
        let out;
        try { out = await computeEventWait(node.config, S); } catch (err) { out = { error: err?.message || "Wait step is not configured." }; }
        if (out.error || out.continueNow) {
          logStep(S.steps, { ...lg, status: out.error ? "failed" : "success", message: out.error || out.continueNow });
          cursor = entry.next;
          await step(S, { current_node_id: cursor || null });
          continue;
        }
        const anchor = out.appointment?.id ? {
          type: "appointment", appointment_id: out.appointment.id, direction: out.direction, amount: Number(node.config.amount) || 0,
          unit: node.config.unit, if_cancelled: node.config.if_cancelled === "continue" ? "continue" : "stop", node_id: node.id, target: out.resumeAt,
        } : null;
        logStep(S.steps, { ...lg, status: "waiting", message: `Waiting until ${waitTime(out.resumeAt, run)} (${node.config.amount} ${node.config.unit} ${out.direction} ${out.label}).` });
        return park(S, {
          current_node_id: entry.next, wait_node_id: node.id, resume_at: out.resumeAt, wait_for_reply: false, wait_for_link: null, jump_count: S.jumps,
          wait_anchor: anchor, wait_anchor_appointment_id: anchor ? anchor.appointment_id : null, ...flow.watchFields(program, entry.next),
        });
      }

      if (node.kind === engine.STEP_KINDS.WAIT && node.config?.mode === "time_of_day") {
        const tz = accountTimeZone(run) || "UTC";
        let resumeAt;
        try {
          resumeAt = new Date(flow.nextTimeOfDay(node.config, tz)).toISOString();
        } catch (err) {
          logStep(S.steps, { ...lg, status: "failed", message: err.message });
          cursor = entry.next;
          await step(S, { current_node_id: cursor || null });
          continue;
        }
        logStep(S.steps, { ...lg, status: "waiting", message: `Waiting until ${waitTime(resumeAt, run)} (${node.config.time} in ${tz}).` });
        return park(S, { current_node_id: entry.next, wait_node_id: node.id, resume_at: resumeAt, wait_for_reply: false, wait_for_link: null, jump_count: S.jumps, ...flow.watchFields(program, entry.next) });
      }

      if (node.kind === engine.STEP_KINDS.WAIT && node.config?.mode === "event") {
        const we = flow.waitEventOf(node);
        let resumeAt = null;
        let problem = we ? null : "Wait: choose the event to wait for.";
        if (!problem) {
          try { resumeAt = engine.computeResumeAt({ amount: node.config.amount, unit: node.config.unit }); } catch { problem = "Wait: set how long to wait for the event (the timeout)."; }
        }
        if (problem) {
          logStep(S.steps, { ...lg, status: "failed", message: problem });
          cursor = entry.next;
          await step(S, { current_node_id: cursor || null });
          continue;
        }
        const already = eventAlreadyHappened(we, ctx);
        if (already) {
          ctx.workflow = { ...(ctx.workflow || {}), last_wait_result: flow.waitResultFor(we) };
          logStep(S.steps, { ...lg, status: "success", message: `${already} - continuing.` });
          cursor = entry.next;
          await step(S, { current_node_id: cursor || null, last_wait_result: ctx.workflow.last_wait_result });
          continue;
        }
        logStep(S.steps, { ...lg, status: "waiting", message: `Waiting for ${flow.waitEventLabel(we)} until ${waitTime(resumeAt, run)}.` });
        return park(S, { current_node_id: entry.next, wait_node_id: node.id, resume_at: resumeAt, wait_for_reply: false, wait_for_link: null, jump_count: S.jumps, ...flow.watchFields(program, entry.next, we) });
      }

      if (node.kind === engine.STEP_KINDS.WAIT) {
        const forReply = node.config?.mode === "reply";
        const forLink = node.config?.mode === "click" ? node.config.link_id || null : null;
        let resumeAt;
        try {
          resumeAt = engine.computeResumeAt(node.config);
        } catch (err) {
          logStep(S.steps, { ...lg, status: "failed", message: err.message });
          cursor = entry.next;
          await step(S, { current_node_id: cursor || null });
          continue;
        }
        logStep(S.steps, { ...lg, status: "waiting", message: forReply ? `Waiting for a reply until ${waitTime(resumeAt, run)}.` : forLink ? `Waiting for a click on the trigger link until ${waitTime(resumeAt, run)}.` : `Waiting until ${waitTime(resumeAt, run)}.` });
        return park(S, { current_node_id: entry.next, wait_node_id: node.id, resume_at: resumeAt, wait_for_reply: forReply, wait_for_link: forLink, jump_count: S.jumps, ...flow.watchFields(program, entry.next) });
      }

      if (node.kind === engine.STEP_KINDS.GO_TO) {
        if (entry.brokenGoTo) {
          logStep(S.steps, { ...lg, status: "failed", message: "Go To target step no longer exists." });
          cursor = null;
          break;
        }
        if (++S.jumps > MAX_GO_TO_JUMPS) {
          logStep(S.steps, { ...lg, status: "failed", message: `Go To was used more than ${MAX_GO_TO_JUMPS} times - workflow stopped to avoid an endless loop.` });
          return finish(S, "failed");
        }
        run.jumps = S.jumps;
        logStep(S.steps, { ...lg, status: "success", message: `Jumped to "${stepLabel(program.nodes[entry.next].node, engine)}".` });
        cursor = entry.next;
        await step(S, { current_node_id: cursor, jump_count: S.jumps });
        continue;
      }

      if (node.kind === engine.STEP_KINDS.IF_ELSE) {
        const branchId = engine.chooseBranch(node, ctx);
        const taken = branchId === "else" ? (node.split ? "Remainder" : "Else") : (node.branches.find((b) => b.id === branchId)?.name || "Branch");
        logStep(S.steps, { ...lg, status: "success", branch_id: branchId, message: node.split ? `A/B split: took path "${taken}".` : `Took branch "${taken}".` });
        cursor = branchId === "else" ? entry.elseNext : entry.branchNext[branchId];
        await step(S, { current_node_id: cursor || null });
        continue;
      }

      if (node.kind === engine.STEP_KINDS.ACTION && node.type === X.DRIP) {
        if (S.isTest) {
          logStep(S.steps, { ...lg, status: "skipped", message: "Drip skipped in test run (the contact is released at once)." });
          cursor = entry.next;
          continue;
        }
        let slot;
        try { slot = await takeDripSlot(automation.id, node); } catch (err) { slot = { error: `Drip: ${err?.message || "could not take a place in the queue"}.` }; }
        if (slot.error) {
          logStep(S.steps, { ...lg, status: "failed", message: slot.error });
        } else if (slot.releaseAt <= Date.now() + 1000) {
          logStep(S.steps, { ...lg, status: "success", message: `Released at once (batch ${slot.batch}, contact ${slot.position} of ${node.config.batch_size}).` });
        } else {
          const resumeAt = new Date(slot.releaseAt + slot.position).toISOString();
          logStep(S.steps, { ...lg, status: "waiting", message: `Drip: in batch ${slot.batch} (contact ${slot.position} of ${node.config.batch_size}) - continues ${resumeAt}.` });
          return park(S, { current_node_id: entry.next, wait_node_id: node.id, resume_at: resumeAt, wait_for_reply: false, wait_for_link: null, jump_count: S.jumps, ...flow.watchFields(program, entry.next) });
        }
        cursor = entry.next;
        await step(S, { current_node_id: cursor || null });
        continue;
      }

      // An action.
      run.currentNodeId = node.id;
      const attemptsBefore = pendingRetry && pendingRetry.node_id === node.id ? Number(pendingRetry.attempts) || 0 : 0;
      run.currentAttempt = attemptsBefore + 1;
      const opportunityBefore = run.opportunity || run.contextOpportunity || null;
      const out = await runAction(S, node, entry, { lg, attemptsBefore, singleStep });
      pendingRetry = null;
      if (out.ok) {
        if (run.contact) ctx.contact = { ...run.contact };
        if (run.assignedAliases) ctx.assignedAliases = run.assignedAliases;
        if (run.contactSwitched) await switchContact(S);
        else if ((run.opportunity || run.contextOpportunity || null) !== opportunityBefore) ctx.opportunity = run.opportunity || run.contextOpportunity || null;
        if (run.aiOutput) ctx.workflow = { ...(ctx.workflow || {}), ai_output: run.aiOutput };
        run.goalReached = false;
        if (run.endWorkflow || singleStep) break;
        cursor = out.next;
        continue;
      }
      const err = out.error;
      const attempt = attemptsBefore + 1;
      const msg = plainError(err?.message || String(err || "Failed"));
      if (!S.isTest && engine.isRetryableError(err) && attempt < MAX_SEND_ATTEMPTS) {
        const i = Math.min(attempt - 1, RETRY_BACKOFF_MS.length - 1);
        const resumeAt = new Date(Date.now() + RETRY_BACKOFF_MS[i]).toISOString();
        log(`${automation.id} step ${node.id} (${node.type}) will be retried (attempt ${attempt}): ${msg}`);
        logStep(S.steps, { ...lg, status: "retrying", attempts: attempt, retry_at: resumeAt, error: msg, message: `${msg} Trying again in ${RETRY_BACKOFF_LABELS[i]} (attempt ${attempt} of ${MAX_SEND_ATTEMPTS}).` });
        return park(S, { current_node_id: node.id, wait_node_id: null, resume_at: resumeAt, wait_for_reply: false, wait_for_link: null, jump_count: S.jumps, retry: { node_id: node.id, attempts: attempt } });
      }
      log(`${automation.id} step ${node.id} (${node.type}) failed: ${msg}`);
      logStep(S.steps, { ...lg, status: "failed", error: msg, message: attempt > 1 ? `${msg} (gave up after ${attempt} attempts)` : msg, attempts: attempt });
      if (singleStep) { cursor = null; await step(S, { current_node_id: null, retry: null }); break; }
      cursor = entry.next;
      await step(S, { current_node_id: cursor || null, retry: null });
    }
    return finish(S, finalStatus(S.steps));
  }

  /* ---- state of a claimed run ---------------------------------------------------------------------------------- */

  /** A Create / Find contact step moved the run to another contact: what the next steps read is theirs, not the old one's. */
  async function switchContact(S) {
    const { run, ctx, automation } = S;
    run.contactSwitched = false;
    if (run.recordCollection !== "Appointment") ctx.appointment = null;
    delete ctx.activeWorkflowIds;
    ctx.opportunity = run.opportunity || null;
    Object.assign(ctx, await withOpportunity(pool, ctx, automation.sub_account_id, [automation]));
    await withConditionData(pool, ctx, automation.sub_account_id, [automation], run.subAccount);
    run.contextOpportunity = ctx.opportunity || null;
  }

  async function stateFor(claimed, automation, extraCtx = {}) {
    const subAccount = await loadSubAccount(pool, claimed.sub_account_id);
    const contactRaw = claimed.contact_id ? await loadContact(pool, claimed.sub_account_id, claimed.contact_id) : null;
    const record = claimed.record_id && claimed.record_collection && claimed.record_collection !== "Contact"
      ? await sources.loadRecord(pool, claimed.sub_account_id, claimed.record_collection, claimed.record_id) : null;
    // The opportunity the run is about: the triggering one, or the one a Create / update opportunity step wrote since.
    let opportunity = claimed.record_collection === "Deal" && record ? record : null;
    if (claimed.opportunity_id && claimed.opportunity_id !== opportunity?.id) opportunity = (await sources.loadRecord(pool, claimed.sub_account_id, "Deal", claimed.opportunity_id)) || opportunity;
    if (opportunity && opportunity.sub_account_id !== claimed.sub_account_id) opportunity = null;
    if (!opportunity && claimed.record_collection === "Deal" && claimed.trigger_payload?.record) opportunity = claimed.trigger_payload.record;
    let ctx = {
      contact: contactRaw,
      opportunity,
      opportunitySource: opportunity ? "trigger" : null,
      appointment: claimed.record_collection === "Appointment" ? record || null : null,
      workflow: { last_wait_result: null, ai_output: claimed.ai_output || "" },
      ...extraCtx,
    };
    ctx = await withAssignee(pool, await withOpportunity(pool, ctx, claimed.sub_account_id, [automation]), claimed.sub_account_id, [automation]);
    await withConditionData(pool, ctx, claimed.sub_account_id, [automation], subAccount);
    let program = null;
    let compileError = null;
    try { program = engine.compileProgram(engine.getSteps(automation)); } catch (err) { compileError = err; }
    const run = {
      automation, contact: ctx.contact ? { ...ctx.contact } : null, subAccount, runId: claimed.id, triggerType: claimed.trigger_type,
      triggerPayload: claimed.trigger_payload || {}, recordId: claimed.record_id, recordCollection: claimed.record_collection, hops: Number(claimed.hops) || 0,
      jumps: claimed.jump_count || 0, isTest: Boolean(claimed.is_test), opportunity: ctx.opportunitySource === "latest" ? null : ctx.opportunity || null,
      contextOpportunity: ctx.opportunity || null, appointment: ctx.appointment || null, aiOutput: claimed.ai_output || "",
    };
    return { runId: claimed.id, automation, program, compileError, ctx, run, steps: [...(claimed.steps || [])], seq: claimed.step_seq || 0, jumps: claimed.jump_count || 0, isTest: Boolean(claimed.is_test), subAccount };
  }

  async function loadAutomation(id) {
    const { rows } = await pool.query("SELECT * FROM automations WHERE id = $1", [id]);
    return automationDoc(rows[0] || null);
  }

  /** Ends a claimed run outside advance() (runner.endClaimedRun). */
  async function endClaimed(S, status, message, kind = "info") {
    logStep(S.steps, { kind, status, message });
    await withTx(pool, null, async (tx) => {
      await save(tx, S, {}, { end: status });
      if (!S.isTest) await bumpStats(tx, S.automation?.id || S.automationId, { enrolled_active: -1, ...finishCounters(status), ...(status === "failed" ? { run_count: 1 } : {}) });
    });
  }

  /* ---- resume (runner.resumeOne) -------------------------------------------------------------------------------- */

  async function resumeOne(claimed) {
    const automation = await loadAutomation(claimed.automation_id);
    const bare = { runId: claimed.id, steps: [...(claimed.steps || [])], seq: claimed.step_seq || 0, automationId: claimed.automation_id, isTest: claimed.is_test };
    if (!automation || automation.sub_account_id !== claimed.sub_account_id || automation.status !== "active" || automation.deleted_at) {
      const why = !automation || automation.deleted_at ? "Workflow was deleted - enrollment stopped." : "Workflow is no longer published - enrollment stopped.";
      return endClaimed(bare, "stopped", why);
    }
    const waitResult = claimed.wait_for_reply || claimed.wait_for_link || claimed.wait_event ? "timeout" : claimed.last_wait_result || null;
    const S = await stateFor(claimed, automation);
    S.ctx.workflow = { last_wait_result: waitResult, ai_output: claimed.ai_output || "" };
    if (!S.ctx.contact && engine.workflowNeedsContact(automation)) return endClaimed(S, "stopped", "Contact no longer exists.");
    if (S.compileError) {
      logStep(S.steps, { node_id: null, kind: "error", status: "failed", message: compileErrorMessage(S.compileError) });
      return finish(S, "failed");
    }
    const { program, ctx } = S;
    const goalAhead = (from) => (program && from ? engine.goalsAhead(program, from).find((id) => id !== from && engine.goalMet(program.nodes[id].node, ctx)) || null : null);
    const nextStep = resumePoint(program, claimed);

    let liveGoalId = null;
    if (claimed.goal_wake) {
      const ahead = program && nextStep ? engine.goalsAhead(program, nextStep) : [];
      const woke = claimed.goal_wake.goal_node_id;
      if (woke && ahead.includes(woke) && flow.goalEventType(program.nodes[woke].node.config)) liveGoalId = woke;
      else liveGoalId = ahead.find((id) => !flow.goalEventType(program.nodes[id].node.config) && engine.goalMet(program.nodes[id].node, ctx)) || null;
      if (!liveGoalId) {
        // The goal no longer holds: back to the wait, until it would have ended anyway.
        return withTx(pool, null, (tx) => save(tx, S, { resume_at: claimed.goal_wake.resume_at || new Date().toISOString(), goal_wake: null }, "park"));
      }
    }
    if (!liveGoalId) {
      const anchorCheck = await recheckAppointmentAnchor(claimed);
      if (anchorCheck.action === "stop") return endClaimed(S, "stopped", anchorCheck.message);
      if (anchorCheck.action === "repark") {
        if (anchorCheck.message) logStep(S.steps, { kind: "info", status: "waiting", message: anchorCheck.message });
        return park(S, { resume_at: anchorCheck.resumeAt, wait_anchor: { ...claimed.wait_anchor, target: anchorCheck.resumeAt } });
      }
      if (anchorCheck.message) logStep(S.steps, { kind: "info", status: "success", message: anchorCheck.message });
    }

    let resumeFrom = nextStep;
    let retry = claimed.retry && claimed.retry.node_id === resumeFrom ? claimed.retry : null;
    const singleStep = claimed.retry_mode === "single";
    let endNow = false;
    if (liveGoalId) {
      logStep(S.steps, { node_id: liveGoalId, kind: "info", status: "success", message: `Goal met while waiting - skipped ahead to "${stepLabel(program.nodes[liveGoalId].node, engine)}".` });
      resumeFrom = liveGoalId;
      retry = null;
      S.run.reachedGoalId = liveGoalId;
    } else {
      const we = claimed.wait_event || null;
      const goalId = resumeFrom && !singleStep ? goalAhead(resumeFrom) : null;
      if (claimed.wait_for_reply || claimed.wait_for_link) {
        logStep(S.steps, { kind: "info", status: "success", message: claimed.wait_for_link ? "No click before the timeout - continuing." : "No reply before the timeout - continuing." });
      } else if (we) {
        const target = we.on_timeout === "goto" && program?.nodes[we.timeout_step_id] ? we.timeout_step_id : null;
        const what = `${flow.timeoutText(we)} before the timeout`;
        if (goalId) logStep(S.steps, { kind: "info", status: "success", message: `${what}.` });
        else if (we.on_timeout === "end") { logStep(S.steps, { kind: "info", status: "success", message: `${what} - workflow ended.` }); endNow = true; }
        else if (target) { logStep(S.steps, { kind: "info", status: "success", message: `${what} - jumping to "${stepLabel(program.nodes[target].node, engine)}".` }); resumeFrom = target; retry = null; }
        else logStep(S.steps, { kind: "info", status: "success", message: we.on_timeout === "goto" ? `${what} - the step to jump to no longer exists, continuing.` : `${what} - continuing.` });
      }
      if (goalId) {
        logStep(S.steps, { node_id: goalId, kind: "info", status: "success", message: `Goal already met - skipped ahead to "${stepLabel(program.nodes[goalId].node, engine)}".` });
        resumeFrom = goalId;
        retry = null;
      }
    }
    await step(S, { wait_for_reply: false, wait_for_link: null, wait_node_id: null, last_wait_result: waitResult, queued: false, wait_anchor: null, wait_anchor_appointment_id: null, wait_event: null, watch_events: [], goal_watch: false, goal_wake: null });
    if (endNow) resumeFrom = null;
    if (!resumeFrom) return finish(S, finalStatus(S.steps));
    return advance(S, resumeFrom, { retry, singleStep });
  }

  /* ---- claim / recover / drain ---------------------------------------------------------------------------------- */

  async function claimDue(limit = 20) {
    const { rows } = await pool.query(
      `UPDATE automation_runs r SET status = 'running', lease_owner = $1, lease_until = now() + make_interval(secs => $2), claimed_at = now(), updated_at = now()
        WHERE r.id IN (SELECT id FROM automation_runs WHERE status = 'waiting' AND resume_at <= now() ORDER BY resume_at, id LIMIT $3 FOR UPDATE SKIP LOCKED)
        RETURNING r.*`,
      [owner, leaseS, limit],
    );
    return rows.sort((a, b) => a.resume_at - b.resume_at || (a.id < b.id ? -1 : 1));
  }

  /**
   * Runs whose worker died (status running, lease expired). Nothing in flight -> continue from current_node_id (database
   * steps are atomic); a send in flight -> again only through an idempotent service, else failed for a manual Retry.
   */
  async function recoverStale(limit = 50) {
    const { rows } = await pool.query(
      `UPDATE automation_runs r SET lease_owner = $1, lease_until = now() + make_interval(secs => $2), updated_at = now()
        WHERE r.id IN (SELECT id FROM automation_runs WHERE status = 'running' AND lease_until < now() ORDER BY lease_until LIMIT $3 FOR UPDATE SKIP LOCKED)
        RETURNING r.*`,
      [owner, leaseS, limit],
    );
    let resumed = 0;
    let failed = 0;
    for (const r of rows) {
      const S = { runId: r.id, steps: [...(r.steps || [])], seq: r.step_seq || 0, automationId: r.automation_id, isTest: r.is_test };
      const { rows: sends } = await pool.query("SELECT * FROM automation_step_sends WHERE run_id = $1 AND status = 'sending' ORDER BY created_at DESC", [r.id]);
      const inFlight = sends[0] || null;
      const service = inFlight ? serviceOf(inFlight.action_type) : null;
      if (inFlight && !(service && service.idempotent === true)) {
        await pool.query("UPDATE automation_step_sends SET status = 'failed', result = '{\"uncertain\": true}', updated_at = now() WHERE run_id = $1 AND status = 'sending'", [r.id]);
        logStep(S.steps, { kind: "error", status: "failed", message: "Run was interrupted (server restart). It was not retried automatically to avoid duplicate messages - use Retry to continue." });
        await withTx(pool, null, async (tx) => {
          // current_node_id is kept: a manual Retry continues from the step that was interrupted.
          await tx.query(
            `UPDATE automation_runs SET status = 'failed', steps = $2, finished_at = now(), claimed_at = NULL, lease_owner = NULL, lease_until = NULL,
                    expires_at = now() + interval '180 days', updated_at = now() WHERE id = $1 AND lease_owner = $3`,
            [r.id, JSON.stringify(trimSteps(S.steps)), owner],
          );
          if (!r.is_test) await bumpStats(tx, r.automation_id, { enrolled_active: -1, failed_count: 1, run_count: 1 }, { lastRunStatus: "failed" });
        });
        failed++;
        continue;
      }
      if (inFlight) await pool.query("UPDATE automation_step_sends SET status = 'failed', result = '{\"retried\": true}', updated_at = now() WHERE run_id = $1 AND status = 'sending'", [r.id]);
      // Back to waiting at its position: the next claim continues it. An idempotent send keeps its key (same seq).
      await pool.query(
        `UPDATE automation_runs SET status = 'waiting', resume_at = now(), lease_owner = NULL, lease_until = NULL, claimed_at = NULL,
                step_seq = CASE WHEN $3 THEN greatest(step_seq - 1, 0) ELSE step_seq END, updated_at = now() WHERE id = $1 AND lease_owner = $2`,
        [r.id, owner, Boolean(inFlight)],
      );
      resumed++;
    }
    if (resumed) await wakeScheduler(pool);
    return { resumed, failed };
  }

  function serviceOf(actionType) {
    if (actionFor(actionType)?.idempotent === true) return { idempotent: true }; // registered module actions (src/apps)
    if (actionType === "send_email") return services.email;
    if (actionType === "send_sms" || actionType === "send_whatsapp" || actionType === "internal_notification") return services.sms;
    return null;
  }

  async function runClaimed(row) {
    try {
      return await resumeOne(row);
    } catch (err) {
      if (err instanceof LeaseLost) { log(`run ${row.id}: ${err.message}`); return null; }
      log(`run ${row.id} crashed: ${err?.stack || err?.message}`);
      // Hand it back after the lease: recoverStale decides (it knows whether a send was in flight).
      return null;
    }
  }

  /** Claims and runs due runs until none are due. -> number of runs handled */
  async function drainOnce({ batch = 20, concurrency = 5 } = {}) {
    const due = await claimDue(batch);
    let next = 0;
    const workers = Array.from({ length: Math.max(1, Math.min(concurrency, due.length)) }, async () => {
      while (next < due.length) await runClaimed(due[next++]);
    });
    await Promise.all(workers);
    return due.length;
  }

  /* ---- test runs ------------------------------------------------------------------------------------------------ */

  /**
   * Test run from the builder (runner.runTest): the steps run once for the chosen contact, for real (messages are
   * sent), Wait / Drip skipped; contact writes stamp the hop limit (they trigger no workflow); "Add to workflow"
   * never enrolls. The run is kept (is_test) for the history. -> { status, steps, runId }
   */
  async function runTest(automation, contact) {
    const program = engine.compileProgram(engine.getSteps(automation));
    const runId = `test_${Date.now()}_${randomBytes(3).toString("hex")}_${automation.id}`;
    await pool.query(
      `INSERT INTO automation_runs (id, sub_account_id, automation_id, automation_name, trigger_type, contact_id, contact_name, status, is_test, lease_owner, lease_until, claimed_at)
       VALUES ($1, $2, $3, $4, 'manual_test', $5, $6, 'running', true, $7, now() + make_interval(secs => $8), now())`,
      [runId, automation.sub_account_id, automation.id, automation.name || "", contact.id, contactName(contact), owner, leaseS],
    );
    const { rows } = await pool.query("SELECT * FROM automation_runs WHERE id = $1", [runId]);
    const S = await stateFor(rows[0], automation);
    const status = await advance(S, program.startId);
    return { status, steps: trimSteps(S.steps), runId };
  }

  /** Dry run (testWorkflow dry_run): what each step WOULD do for the contact. -> [{ stepId, kind, type, name, outcome, detail, preview? }] */
  async function previewWorkflow(automation, contact) {
    const program = engine.compileProgram(engine.getSteps(automation));
    const fake = { id: `preview_${automation.id}`, sub_account_id: automation.sub_account_id, automation_id: automation.id, contact_id: contact.id, trigger_type: "manual_test", trigger_payload: {}, is_test: true, steps: [] };
    const S = await stateFor(fake, automation);
    const plan = [];
    let cursor = program.startId;
    let guard = 0;
    let jumps = 0;
    while (cursor && ++guard <= MAX_STEPS_PER_PASS) {
      const entry = program.nodes[cursor];
      if (!entry) break;
      const { node } = entry;
      const base = { stepId: node.id, kind: node.kind, type: node.type || null, name: stepLabel(node, engine) };
      if (node.kind === engine.STEP_KINDS.WAIT) {
        plan.push({ ...base, outcome: "would_wait", detail: "The contact would wait here (skipped in this preview)." });
        cursor = entry.next;
      } else if (node.kind === engine.STEP_KINDS.GO_TO) {
        if (entry.brokenGoTo || ++jumps > MAX_GO_TO_JUMPS) { plan.push({ ...base, outcome: "would_fail", detail: entry.brokenGoTo ? "Go To target step no longer exists." : "Go To loop limit reached." }); break; }
        plan.push({ ...base, outcome: "would_run", detail: "Would jump to the target step." });
        cursor = entry.next;
      } else if (node.kind === engine.STEP_KINDS.IF_ELSE) {
        const branchId = engine.chooseBranch(node, { ...S.ctx, contact: S.run.contact });
        const taken = branchId === "else" ? (node.split ? "Remainder" : "Else") : (node.branches.find((b) => b.id === branchId)?.name || "Branch");
        plan.push({ ...base, outcome: "would_run", detail: `Would take branch "${taken}".`, branch_id: branchId });
        cursor = branchId === "else" ? entry.elseNext : entry.branchNext[branchId];
      } else {
        const r = await previewAction(node, S.run, S.ctx, services, pool);
        plan.push({ ...base, ...r });
        if (r.outcome === "would_end") break;
        cursor = entry.next;
      }
    }
    return plan;
  }

  return { owner, claimDue, drainOnce, recoverStale, resumeOne, runTest, previewWorkflow };
}
