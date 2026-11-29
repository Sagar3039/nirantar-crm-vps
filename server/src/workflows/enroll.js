/**
 * Enrolment and wake-ups, inside ONE transaction of the caller (the outbox worker's batch, an API request, a step):
 * ports of runner.js processEvents / enroll / enrollmentBlocked / handleReply / handleLinkClick / handleEventWaits /
 * stopRun / wakeRun / manualEnroll. Everything here only writes PostgreSQL; the steps themselves run in the
 * scheduler (./runner.js), which a NOTIFY on `crm_workflows` wakes as soon as this transaction commits.
 *
 * Dedupe: the run id is deterministic per (event, workflow), so a redelivered event never enrolls twice
 * (INSERT ... ON CONFLICT DO NOTHING); the partial unique index automation_runs_lock is the AutomationLock (one
 * active run per workflow + contact [+ appointment / opportunity]); an advisory lock per workflow + contact closes the
 * race of two transactions checking "allow re-entry" at the same moment.
 */
import { engine, flow, types } from "./engine.js";
import { automationDoc, contactName, logStep, trimSteps, ACTIVE_STATUSES } from "./model.js";
import { buildContext, loadContact, loadSubAccount, withAssignee, withConditionData, withOpportunity } from "./context.js";

const T = engine.TRIGGER_TYPES;
const A = engine.ACTION_TYPES;
const X = types.EXTRA_ACTION_TYPES;

/** Adds to the workflow's counters (+ last_run_*). Runs in the caller's transaction (exactly once with the run change). */
export async function bumpStats(db, automationId, inc = {}, { lastRunStatus = null } = {}) {
  if (!automationId) return;
  const sets = [];
  const vals = [automationId];
  for (const [k, n] of Object.entries(inc)) {
    if (!n || !/^[a-z_]+$/.test(k)) continue;
    vals.push(n);
    sets.push(`${k} = greatest(0, ${k} + $${vals.length})`);
  }
  if (lastRunStatus) {
    vals.push(lastRunStatus);
    sets.push(`last_run_at = now(), last_run_status = $${vals.length}`);
  }
  if (sets.length) await db.query(`UPDATE automations SET ${sets.join(", ")} WHERE id = $1`, vals);
}

/** NOTIFY the scheduler (delivered when the transaction commits; identical payloads fold into one). */
export const wakeScheduler = (db) => db.query("SELECT pg_notify('crm_workflows', 'due')");

/** Appointment / opportunity triggers enroll per record. runner.isRecordScoped */
export const isRecordScoped = (event) => Boolean(event?.recordId) && (event.collection === "Appointment" || event.collection === "Deal");

const compileErrorMessage = (err) => `This workflow can't run: ${err?.message || "its steps are invalid"} Open it in the builder and fix the steps, then publish it again.`;

/** The published (active, not deleted) workflows of a sub-account, as documents. */
export async function liveAutomations(db, accountId, { onlyId = null } = {}) {
  const { rows } = await db.query(
    `SELECT * FROM automations WHERE sub_account_id = $1 AND status = 'active' AND deleted_at IS NULL${onlyId ? " AND id = $2" : ""}`,
    onlyId ? [accountId, onlyId] : [accountId],
  );
  return rows.map(automationDoc);
}

/** runner.enrollmentBlocked */
async function enrollmentBlocked(db, automation, contactId, event, recordScoped) {
  if (!contactId) return false;
  const vals = [automation.id, contactId];
  let scope = "";
  if (recordScoped) {
    vals.push(event.recordId);
    scope = " AND record_id = $3";
  }
  const { rows: active } = await db.query(
    `SELECT 1 FROM automation_runs WHERE automation_id = $1 AND contact_id = $2${scope} AND status IN ('running', 'waiting') AND NOT is_test LIMIT 1`, vals);
  if (active.length) return true;
  const isAppointment = String(event.type || "").startsWith("appointment_");
  if (automation.settings?.allow_reenrollment === false && !isAppointment) {
    const { rows } = await db.query("SELECT 1 FROM automation_runs WHERE automation_id = $1 AND contact_id = $2 AND NOT is_test LIMIT 1", [automation.id, contactId]);
    if (rows.length) return true;
  }
  return false;
}

/** runner.recordNoContactSkip: kept in the enrollment history so people can see why. */
async function recordNoContactSkip(db, automation, event, runId) {
  const message = event.collection === "Deal"
    ? "Skipped: this opportunity has no contact (or its contact was deleted), and this workflow's steps need a contact."
    : "Skipped: no contact is linked to this event, and this workflow's steps need a contact.";
  await db.query(
    `INSERT INTO automation_runs (id, sub_account_id, automation_id, automation_name, trigger_type, trigger_payload, record_id, record_collection,
                                  status, skip_reason, steps, finished_at, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'skipped', 'no_contact', $9, now(), now() + interval '180 days') ON CONFLICT DO NOTHING`,
    [runId, automation.sub_account_id, automation.id, automation.name || "", event.type, event.payload || {}, event.recordId || null, event.collection || null,
      JSON.stringify([{ index: 0, kind: "info", status: "skipped", message, at: new Date().toISOString() }])],
  );
}

/**
 * Enroll one contact into one workflow for one event: the run is created QUEUED (status waiting, resume_at = now or
 * queueAt) and the scheduler starts it. Returns "queued", "failed" / "skipped" (compile error / no steps), or null when
 * skipped (already in it, re-entry off, duplicate delivery).
 */
export async function enroll(db, automation, event, ctx, runId, { trigger = null, queueAt = null, source = null, stats = true } = {}) {
  if (!ctx.contact && engine.workflowNeedsContact(automation)) {
    await recordNoContactSkip(db, automation, event, runId);
    return null;
  }
  const contactId = ctx.contact?.id || null;
  const recordScoped = isRecordScoped(event);
  if (contactId) await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`wf:${automation.id}:${contactId}`]);
  if (await enrollmentBlocked(db, automation, contactId, event, recordScoped)) return null;

  let startId = null;
  let compileError = null;
  try {
    startId = engine.compileProgram(engine.getSteps(automation)).startId;
  } catch (err) {
    compileError = err;
  }
  const at = new Date().toISOString();
  const ended = compileError || !startId;
  const steps = compileError
    ? [{ index: 0, kind: "error", status: "failed", message: compileErrorMessage(compileError), at }]
    : !startId ? [{ index: 0, kind: "info", status: "skipped", message: "This workflow has no steps.", at }] : [];
  const status = compileError ? "failed" : !startId ? "skipped" : "waiting";
  const { rows } = await db.query(
    `INSERT INTO automation_runs (id, sub_account_id, automation_id, automation_name, trigger_type, trigger_id, trigger_payload, record_id,
                                  record_collection, contact_id, contact_name, lock_record, status, steps, current_node_id, resume_at, queued,
                                  hops, opportunity_id, source, finished_at, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20,
             CASE WHEN $21 THEN now() END, CASE WHEN $21 THEN now() + interval '180 days' END)
     ON CONFLICT DO NOTHING RETURNING id`,
    [runId, automation.sub_account_id, automation.id, automation.name || "", event.type, trigger?.id || null, event.payload || {}, event.recordId || null,
      event.collection || null, contactId, ctx.contact ? contactName(ctx.contact) : "", recordScoped ? String(event.recordId) : "", status, JSON.stringify(steps),
      ended ? null : startId, ended ? null : queueAt || at, !ended, Number(event.hops) || 0,
      ctx.opportunitySource === "trigger" ? ctx.opportunity?.id || null : null, source || event.payload?.source || null, Boolean(ended)],
  );
  if (!rows.length) return null; // duplicate delivery, or the contact is in the workflow right now (lock index)
  if (ended) {
    await bumpStats(db, automation.id, { enrolled_total: 1, run_count: 1, ...(compileError ? { failed_count: 1 } : { completed_count: 1 }) }, { lastRunStatus: status });
    return status;
  }
  if (stats) await bumpStats(db, automation.id, { enrolled_total: 1, enrolled_active: 1 });
  await wakeScheduler(db);
  return "queued";
}

/**
 * Manual enrolment ("Add to workflow" from Contacts, Opportunities, an import, Conversations, the API). runner.manualEnroll
 */
export async function manualEnroll(db, automation, contact, { batchId, by = "", source = "", queueAt = null, stats = true } = {}) {
  if (!automation || !contact || contact.sub_account_id !== automation.sub_account_id) return null;
  const from = String(source || "conversations_bulk").slice(0, 40);
  const event = {
    subAccountId: automation.sub_account_id, contactId: contact.id, collection: "Contact", type: "manual_bulk_enroll",
    payload: { batch_id: batchId || null, added_by: by || null, source: from },
  };
  return enroll(db, automation, event, { contact: { ...contact }, opportunity: null, appointment: null }, `${batchId || "manual"}_${contact.id}_${automation.id}`, {
    queueAt, source: from, stats,
  });
}

/** SQL assignments + values of an ended run (runner.endedPatch). */
function endedSet(status) {
  return `status = '${status}', current_node_id = NULL, wait_node_id = NULL, resume_at = NULL, claimed_at = NULL, wait_for_reply = false,
    wait_for_link = NULL, retry = NULL, retry_mode = NULL, queued = false, wait_anchor = NULL, wait_anchor_appointment_id = NULL,
    wait_event = NULL, watch_events = '{}', goal_watch = false, goal_wake = NULL, lease_owner = NULL, lease_until = NULL,
    finished_at = now(), expires_at = now() + interval '180 days', updated_at = now()`;
}

/** Stop a WAITING run (manual removal, stop on response, Remove from workflow). Re-checks the status under a row lock. */
export async function stopRun(db, runId, message) {
  const { rows } = await db.query("SELECT * FROM automation_runs WHERE id = $1 FOR UPDATE", [runId]);
  const cur = rows[0];
  if (!cur || cur.status !== "waiting") return false;
  const steps = [...(cur.steps || [])];
  logStep(steps, { kind: "info", status: "stopped", message });
  await db.query(`UPDATE automation_runs SET ${endedSet("stopped")}, steps = $2 WHERE id = $1`, [runId, JSON.stringify(trimSteps(steps))]);
  await bumpStats(db, cur.automation_id, { enrolled_active: -1, stopped_count: 1 });
  return true;
}

/** Wake a waiting run now (reply / click / event), if it still waits for that. runner.wakeRun */
async function wakeRun(db, runId, stillWaiting, message, patch) {
  const { rows } = await db.query("SELECT * FROM automation_runs WHERE id = $1 FOR UPDATE", [runId]);
  const cur = rows[0];
  if (!cur || cur.status !== "waiting" || !stillWaiting(cur)) return false;
  const steps = [...(cur.steps || [])];
  logStep(steps, { kind: "info", status: "success", message });
  const sets = ["steps = $2", "resume_at = now()", "updated_at = now()"];
  const vals = [runId, JSON.stringify(trimSteps(steps))];
  for (const [k, v] of Object.entries(patch)) {
    vals.push(k === "wait_event" || k === "goal_wake" ? (v === null ? null : JSON.stringify(v)) : v);
    sets.push(`${k} = $${vals.length}`);
  }
  await db.query(`UPDATE automation_runs SET ${sets.join(", ")} WHERE id = $1`, vals);
  await wakeScheduler(db);
  return true;
}

const CLEARED = { wait_event: null, watch_events: [], goal_watch: false, goal_wake: null };

/** Event types that can wake a waiting run (runner.WAKE_EVENT_TYPES). */
const WAKE_EVENT_TYPES = new Set([
  T.INBOUND_MESSAGE_RECEIVED, T.TRIGGER_LINK_CLICKED, T.TAG_ADDED, T.EMAIL_OPENED, T.EMAIL_CLICKED, T.APPOINTMENT_CREATED, T.APPOINTMENT_STATUS_CHANGED,
  T.CONTACT_UPDATED, T.OPPORTUNITY_CREATED, T.OPPORTUNITY_STAGE_CHANGED, T.OPPORTUNITY_STATUS_CHANGED, T.OPPORTUNITY_CHANGED, T.OPPORTUNITY_ASSIGNED,
  ...(Array.isArray(engine.GOAL_EVENT_TRIGGERS) ? engine.GOAL_EVENT_TRIGGERS : []),
]);

async function waitingRuns(db, event, cache) {
  const key = `${event.subAccountId}|${event.contactId}`;
  if (cache.has(key)) return cache.get(key);
  const { rows } = await db.query("SELECT * FROM automation_runs WHERE sub_account_id = $1 AND contact_id = $2 AND status = 'waiting' ORDER BY id", [event.subAccountId, event.contactId]);
  cache.set(key, rows);
  return rows;
}

async function loadAutomation(db, id) {
  const { rows } = await db.query("SELECT * FROM automations WHERE id = $1", [id]);
  return automationDoc(rows[0] || null);
}

/** runner.handleReply: wakes "Wait for reply"; Stop on response removes runs that messaged the contact on that channel. */
async function handleReply(db, event, runs) {
  if (event.type !== T.INBOUND_MESSAGE_RECEIVED || !event.contactId || event.payload?.opt_out) return;
  for (const run of runs) {
    if (run.wait_for_reply) {
      await wakeRun(db, run.id, (cur) => Boolean(cur.wait_for_reply), "Contact replied - continuing.", { wait_for_reply: false, last_wait_result: "replied" });
      continue;
    }
    if (run.wait_event?.event === "replied") continue;
    const automation = await loadAutomation(db, run.automation_id);
    if (!automation || !automation.settings?.stop_on_response) continue;
    const channel = event.payload?.channel;
    const sentTypes = channel === "email" ? [A.SEND_EMAIL]
      : engine.CHAT_CHANNELS.includes(channel) ? [A.SEND_CHANNEL_MESSAGE]
        : [A.SEND_SMS, X.SEND_WHATSAPP, X.SEND_WHATSAPP_TEMPLATE];
    const messaged = (run.steps || []).some((s) => sentTypes.includes(s.type) && s.status === "success");
    if (!messaged) continue;
    await stopRun(db, run.id, "Contact replied - removed from the workflow (Stop on response).");
  }
}

/** runner.handleLinkClick */
async function handleLinkClick(db, event, runs) {
  if (event.type !== T.TRIGGER_LINK_CLICKED || !event.contactId) return;
  const linkId = event.payload?.link_id;
  if (!linkId) return;
  for (const run of runs) {
    if (run.wait_for_link !== linkId) continue;
    await wakeRun(db, run.id, (cur) => cur.wait_for_link === linkId, "Contact clicked the link - continuing.", { wait_for_link: null, last_wait_result: "clicked" });
  }
}

function eventArrivedMessage(we, event) {
  switch (we.event) {
    case "tag_added": return `The tag "${event.payload?.tag || we.tag}" was added - continuing.`;
    case "email_opened": return "The contact opened the email - continuing.";
    case "email_clicked": return "The contact clicked a link in the email - continuing.";
    case "appointment_booked": return "An appointment was booked - continuing.";
    case "replied": return "Contact replied - continuing.";
    default: return "The conditions are now true - continuing.";
  }
}

/** runner.resumePoint (shared with the scheduler). */
export function resumePoint(program, data) {
  const isHolding = (entry) => {
    const node = entry?.node;
    return Boolean(node) && (node.kind === engine.STEP_KINDS.WAIT || (node.kind === engine.STEP_KINDS.ACTION && node.type === X.DRIP));
  };
  const cur = data?.current_node_id || null;
  if (!program || !data) return cur;
  if (data.wait_node_id) {
    const entry = program.nodes[data.wait_node_id];
    return isHolding(entry) ? entry.next : cur;
  }
  if (!cur || program.nodes[cur]) return cur;
  const log = Array.isArray(data.steps) ? data.steps : [];
  for (let i = log.length - 1; i >= 0; i--) {
    if (!log[i]?.node_id) continue;
    const entry = program.nodes[log[i].node_id];
    return log[i].status === "waiting" && isHolding(entry) ? entry.next : cur;
  }
  return cur;
}

/** runner.handleEventWaits: "wait until event" steps and live goals. */
async function handleEventWaits(db, event, runs) {
  if (!event.contactId) return;
  const watching = runs.filter((r) => Array.isArray(r.watch_events) && r.watch_events.includes(event.type));
  if (!watching.length) return;
  let base = null;
  let subAccount;
  const liveCtx = async (automationLike, data) => {
    if (!base) base = await buildContext(db, event);
    if (subAccount === undefined) subAccount = await loadSubAccount(db, event.subAccountId);
    const ctx = await withAssignee(db, await withOpportunity(db, { ...base }, event.subAccountId, [automationLike]), event.subAccountId, [automationLike]);
    await withConditionData(db, ctx, event.subAccountId, [automationLike], subAccount);
    return { ...ctx, workflow: { last_wait_result: data.last_wait_result || null, ai_output: data.ai_output || "" } };
  };
  const automations = new Map();
  for (const data of watching) {
    const we = data.wait_event;
    if (we && flow.waitEventTypes(we).includes(event.type)) {
      let hit = flow.eventMatchesWait(we, event, { automationId: data.automation_id });
      if (hit === "check") {
        const ctx = await liveCtx({ steps: [{ kind: "action", type: "goal_event", config: { conditions: we.conditions } }] }, data);
        hit = Boolean(ctx.contact) && engine.evaluateConditions(we.conditions, we.match, ctx);
      }
      if (hit) {
        const woke = await wakeRun(db, data.id, (cur) => cur.wait_event?.node_id === we.node_id, eventArrivedMessage(we, event), { ...CLEARED, last_wait_result: flow.waitResultFor(we) });
        if (woke) continue;
      }
    }
    if (!data.goal_watch || data.goal_wake || !data.current_node_id) continue;
    if (!automations.has(data.automation_id)) automations.set(data.automation_id, await loadAutomation(db, data.automation_id));
    const automation = automations.get(data.automation_id);
    if (!automation || automation.sub_account_id !== data.sub_account_id || automation.status !== "active" || automation.deleted_at) continue;
    let program;
    try { program = engine.compileProgram(engine.getSteps(automation)); } catch { continue; }
    const from = resumePoint(program, data);
    if (!from) continue;
    const ahead = engine.goalsAhead(program, from);
    let goalId = ahead.find((id) => flow.goalEventType(program.nodes[id].node.config) && flow.goalReached(program.nodes[id].node, null, event)) || null;
    if (!goalId && ahead.some((id) => !flow.goalEventType(program.nodes[id].node.config))) {
      const ctx = await liveCtx(automation, data);
      if (ctx.contact) goalId = ahead.find((id) => !flow.goalEventType(program.nodes[id].node.config) && engine.goalMet(program.nodes[id].node, ctx)) || null;
    }
    if (!goalId) continue;
    const { rowCount } = await db.query(
      `UPDATE automation_runs SET goal_wake = jsonb_build_object('resume_at', to_jsonb(resume_at), 'at', now(), 'goal_node_id', $2::text),
              resume_at = now(), updated_at = now()
        WHERE id = $1 AND status = 'waiting' AND goal_wake IS NULL AND goal_watch`,
      [data.id, goalId],
    );
    if (rowCount) await wakeScheduler(db);
  }
}

/**
 * runner.processEvents, transactional: wake-ups first, then trigger matching and enrolment.
 *   eventKey      stable id of the source (outbox row, webhook call, birthday occasion): run ids derive from it
 *   onlyAutomationId  restrict matching to one workflow (inbound webhook, date reminders)
 *   queueAt       ISO start time of the new runs (default now)
 * Returns [{ automationId, type, status, runId }].
 */
export async function processEvents(db, events, eventKey, { onlyAutomationId = null, queueAt = null, log = (m) => console.warn(`[workflows] ${m}`) } = {}) {
  if (!Array.isArray(events) || !events.length) return [];
  const automationsBySub = new Map();
  const subAccounts = new Map();
  const results = [];
  const enrolled = new Set();
  const waitCache = new Map();

  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    const subId = event.subAccountId;
    if (!subId) continue;
    if (!event.contactId && event.contactEmail) {
      // Payments carry the customer's email only (growthTriggers.resolveContactId): one contact of the same sub-account.
      const { rows } = await db.query("SELECT id FROM contacts WHERE sub_account_id = $1 AND email_key = $2 AND deleted_at IS NULL ORDER BY created_at LIMIT 1", [subId, String(event.contactEmail).trim().toLowerCase()]);
      if (!rows[0]) continue;
      event.contactId = rows[0].id;
    }

    if (event.contactId && WAKE_EVENT_TYPES.has(event.type)) {
      const runs = await waitingRuns(db, event, waitCache);
      if (runs.length) {
        await handleReply(db, event, runs);
        await handleLinkClick(db, event, runs);
        await handleEventWaits(db, event, runs);
        waitCache.delete(`${event.subAccountId}|${event.contactId}`);
      }
    }

    if (!automationsBySub.has(subId)) automationsBySub.set(subId, await liveAutomations(db, subId, { onlyId: onlyAutomationId }));
    const madeBy = event.sourceAutomationId
      || (event.collection === "Deal"
        ? (event.type === T.OPPORTUNITY_CREATED ? event.record?.created_by_automation_id : null)
        : event.record?.automation_id)
      || null;
    const candidates = automationsBySub.get(subId).filter((a) => (!onlyAutomationId || a.id === onlyAutomationId) && a.id !== madeBy);
    if (!candidates.length) continue;
    if (!subAccounts.has(subId)) subAccounts.set(subId, await loadSubAccount(db, subId));
    const subAccount = subAccounts.get(subId);
    const ctx = await withConditionData(db, await withAssignee(db, await withOpportunity(db, await buildContext(db, event), subId, candidates), subId, candidates), subId, candidates, subAccount);
    const matching = [];
    for (const a of candidates) {
      try {
        const trigger = engine.findMatchingTrigger(a, event, ctx);
        if (trigger && engine.evaluateConditions(a.conditions, a.condition_match, ctx)) matching.push({ automation: a, trigger });
      } catch (err) {
        log(`workflow ${a.id}: trigger check failed on ${event.type}: ${err?.message || err}`);
      }
    }
    for (const { automation, trigger } of matching) {
      const key = `${automation.id}|${event.contactId || ""}|${isRecordScoped(event) ? event.recordId : ""}`;
      if (enrolled.has(key)) continue;
      enrolled.add(key);
      const runId = `${eventKey}_${i}_${automation.id}`;
      // One broken workflow never blocks the others (runner.processEvents logs and goes on).
      await db.query("SAVEPOINT wf_enroll");
      try {
        const status = await enroll(db, automation, event, { ...ctx }, runId, { trigger, queueAt });
        await db.query("RELEASE SAVEPOINT wf_enroll");
        if (status) results.push({ automationId: automation.id, type: event.type, status, runId });
      } catch (err) {
        await db.query("ROLLBACK TO SAVEPOINT wf_enroll");
        log(`workflow ${automation.id} crashed on ${event.type}: ${err?.message || err}`);
      }
    }
  }
  return results;
}

export { loadContact, ACTIVE_STATUSES };
