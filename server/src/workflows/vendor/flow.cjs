/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/automation/actions/flow.js on 2026-11-29.
 * Pure logic shared with the Firebase engine, so both decide triggers / conditions / waits identically.
 * Update by copying the file again; do not edit the logic here. */
/**
 * Flow control for workflows (used by runner.js):
 *
 *   Drip            { batch_size, interval_amount, interval_unit }: contacts reaching the step are released N at a
 *                   time every X minutes / hours / days, in the order they arrived. The batch state lives in the
 *                   server-only AutomationState/{automationId}_{stepId} doc (taken in a transaction).
 *   Wait: time of day  { mode: "time_of_day", time: "09:00", days: [1..5] (empty = any day) } in the sub-account's
 *                   time zone - the next such moment.
 *   Wait: event     { mode: "event", event, tag?, scope?, channel?, conditions?, match?, amount, unit (timeout),
 *                   on_timeout: "continue" | "goto" | "end", timeout_step_id }. The run is parked with `wait_event`
 *                   and `watch_events` (the CRM event types that can wake it); runner.processEvents wakes it.
 *   Live goals      a run parked in a Wait with a Goal step ahead also watches the event types its goal conditions
 *                   depend on (goal_watch), so it skips ahead as soon as the goal is met.
 */
const engine = require("./engine.cjs") /* VPS: was ../engine */;

const DRIP_UNITS = Object.freeze({ minutes: 60000, hours: 3600000, days: 86400000 });
const MIN_DRIP_INTERVAL_MS = 60000;
const MAX_DRIP_BATCH = 10000;

/** Drip settings of a step: { size, intervalMs } or { error }. */
function dripSettings(config = {}) {
  const size = Math.floor(Number(config.batch_size));
  const amount = Number(config.interval_amount);
  const unit = DRIP_UNITS[config.interval_unit];
  if (!Number.isFinite(size) || size < 1 || size > MAX_DRIP_BATCH) return { error: `Drip: the batch size must be between 1 and ${MAX_DRIP_BATCH}.` };
  if (!unit || !Number.isFinite(amount) || amount <= 0) return { error: "Drip: set how often a batch is released." };
  return { size, intervalMs: Math.max(MIN_DRIP_INTERVAL_MS, amount * unit) };
}

/**
 * The slot of the next contact in a drip. state = { slot_at (epoch ms of the current batch), used, batch } (or empty).
 * A batch opens when the first contact arrives (released at once); contacts beyond `size` go into the next batch,
 * `intervalMs` later. Returns { releaseAt, batch, position, state } - position = 1-based place in its batch.
 */
function dripSlot(state, { now, size, intervalMs }) {
  let slot = Number(state?.slot_at) || 0;
  let used = Number(state?.used) || 0;
  let batch = Number(state?.batch) || 0;
  if (!slot || slot + intervalMs <= now) {
    // No batch is open (none yet, or the last one ended a while ago): a new batch is released now.
    slot = now;
    used = 0;
    batch += 1;
  }
  while (used >= size) {
    slot += intervalMs;
    used = 0;
    batch += 1;
  }
  used += 1;
  return { releaseAt: Math.max(slot, now), batch, position: used, state: { slot_at: slot, used, batch } };
}

const dripStateId = (automationId, stepId) => `${automationId}_${stepId}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 400);

/**
 * Take the next drip slot (transaction on AutomationState). readOnly: only compute it (dry run). Returns the dripSlot
 * result, or { error }. The resume time gets the contact's place in its batch added (ms) so the resume worker, which
 * reads due runs in resume_at order, releases them in the order they arrived.
 */
async function takeDripSlot(db, automationId, node, { now = Date.now(), readOnly = false } = {}) {
  const settings = dripSettings(node?.config);
  if (settings.error) return settings;
  const ref = db.collection("AutomationState").doc(dripStateId(automationId, node.id));
  if (readOnly) {
    const snap = await ref.get();
    return dripSlot(snap.exists ? snap.data()?.drip : null, { now, ...settings });
  }
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const cur = snap.exists ? snap.data() || {} : null;
    const out = dripSlot(cur?.drip, { now, ...settings });
    const doc = { automation_id: automationId, step_id: node.id, kind: "drip", drip: out.state, updated_at: new Date(now).toISOString() };
    if (snap.exists) tx.update(ref, doc);
    else tx.set(ref, doc);
    return out;
  });
}

// ---- Wait until a time of day ---------------------------------------------------------

const HM = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/**
 * The next moment (epoch ms, after `now`) the wall clock in `timeZone` shows `time` on one of `days` (0 = Sunday;
 * empty = every day). Throws on a bad time.
 */
function nextTimeOfDay(config = {}, timeZone, now = Date.now()) {
  const m = HM.exec(String(config.time || "").trim());
  if (!m) throw new Error("Wait: choose the time of day.");
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  const tz = engine.validTimeZone(timeZone) ? timeZone : "UTC";
  const days = Array.isArray(config.days) && config.days.length ? config.days.map(Number).filter((d) => d >= 0 && d <= 6) : [0, 1, 2, 3, 4, 5, 6];
  if (!days.length) throw new Error("Wait: choose at least one day.");
  const today = engine.zonedParts(now, tz);
  for (let i = 0; i <= 8; i++) {
    const d = new Date(Date.UTC(today.year, today.month - 1, today.day + i));
    if (!days.includes(d.getUTCDay())) continue;
    const t = engine.zonedTimeToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), hour, minute, tz);
    if (t > now) return t;
  }
  throw new Error("Wait: could not find the next matching day.");
}

// ---- Wait until an event ----------------------------------------------------------------

const T = engine.TRIGGER_TYPES;
const OPPORTUNITY_EVENTS = [T.OPPORTUNITY_CREATED, T.OPPORTUNITY_STAGE_CHANGED, T.OPPORTUNITY_STATUS_CHANGED, T.OPPORTUNITY_CHANGED, T.OPPORTUNITY_ASSIGNED];

/** The usable conditions of a list (AND / OR groups included), with the engine's own rule when it has one. */
const usableConditions = (list) => (typeof engine.realConditions === "function"
  ? engine.realConditions(list)
  : (Array.isArray(list) ? list : []).filter((x) => x && x.field && x.operator));

/** CRM event types after which conditions on these fields may have become true (looks inside AND / OR groups). */
function conditionEventTypes(conditions, out = new Set(), depth = 0) {
  for (const c of Array.isArray(conditions) ? conditions : []) {
    if (c && Array.isArray(c.conditions) && depth < 5) { conditionEventTypes(c.conditions, out, depth + 1); continue; }
    const field = String(c?.field || "");
    if (!field || field.startsWith("workflow.")) continue;
    if (field.startsWith("opportunity.")) OPPORTUNITY_EVENTS.forEach((t) => out.add(t));
    else if (field.startsWith("appointment.")) [T.APPOINTMENT_CREATED, T.APPOINTMENT_STATUS_CHANGED].forEach((t) => out.add(t));
    else out.add(T.CONTACT_UPDATED); // contact fields, tags, custom fields (detectContactEvents reports them all)
  }
  return [...out];
}

const LABELS = {
  tag_added: (we) => (we.tag ? `the tag "${we.tag}" to be added` : "a tag to be added"),
  email_opened: () => "an email to be opened",
  email_clicked: () => "a link in an email to be clicked",
  appointment_booked: () => "an appointment to be booked",
  replied: () => "a reply",
  condition: () => "the conditions to become true",
};

/** The wait_event stored on a parked run (a copy of the step config with what matching needs). */
function waitEventOf(node) {
  const c = node?.config || {};
  const event = LABELS[c.event] ? c.event : null;
  if (!event) return null;
  return {
    node_id: node.id,
    event,
    tag: String(c.tag || "").trim(),
    scope: c.scope === "any" ? "any" : "this_workflow",
    // Every channel the builder offers (website chat, Facebook, Instagram too): a channel dropped here would let a
    // reply on ANY channel end the wait.
    channel: engine.REPLY_CHANNELS.includes(c.channel) ? c.channel : "",
    conditions: event === "condition" ? usableConditions(c.conditions) : [],
    match: c.match === "any" ? "any" : "all",
    on_timeout: ["goto", "end"].includes(c.on_timeout) ? c.on_timeout : "continue",
    timeout_step_id: c.on_timeout === "goto" ? String(c.timeout_step_id || "") : "",
  };
}

const waitEventLabel = (we) => (LABELS[we?.event] || (() => "the event"))(we || {});

const TIMEOUT_TEXT = {
  tag_added: (we) => (we.tag ? `The tag "${we.tag}" was not added` : "No tag was added"),
  email_opened: () => "The email was not opened",
  email_clicked: () => "No link in the email was clicked",
  appointment_booked: () => "No appointment was booked",
  replied: () => "No reply",
  condition: () => "The conditions did not become true",
};
/** Run-log text for a "wait until event" that timed out (followed by " before the timeout"). */
const timeoutText = (we) => (TIMEOUT_TEXT[we?.event] || (() => "The event did not happen"))(we || {});

/** Event types that can end this wait. */
function waitEventTypes(we) {
  switch (we?.event) {
    case "tag_added": return [T.TAG_ADDED];
    case "email_opened": return [T.EMAIL_OPENED];
    case "email_clicked": return [T.EMAIL_CLICKED];
    case "appointment_booked": return [T.APPOINTMENT_CREATED];
    case "replied": return [T.INBOUND_MESSAGE_RECEIVED];
    case "condition": return conditionEventTypes(we.conditions);
    default: return [];
  }
}

/**
 * Does `event` end the wait? true / false, or "check" when the conditions must be evaluated against fresh data
 * (condition waits). automationId: the waiting workflow ("this workflow's emails" scope).
 */
function eventMatchesWait(we, event, { automationId } = {}) {
  if (!we || !event || !waitEventTypes(we).includes(event.type)) return false;
  const p = event.payload || {};
  switch (we.event) {
    case "tag_added":
      return !we.tag || String(p.tag || "").trim().toLowerCase() === we.tag.toLowerCase();
    case "email_opened":
    case "email_clicked":
      return we.scope === "any" || (p.source === "workflow" && p.workflow_id === automationId);
    case "appointment_booked":
      return true;
    case "replied":
      return !p.opt_out && (!we.channel || p.channel === we.channel);
    case "condition":
      return we.conditions.length ? "check" : false;
    default:
      return false;
  }
}

/** What last_wait_result becomes when the event arrives (If / Else "Result of last Wait"). */
const waitResultFor = (we) => (we?.event === "replied" ? "replied" : we?.event === "email_clicked" ? "clicked" : "event");

/** An event goal (Goal step goal_type other than "conditions"): the trigger event that reaches it, else null. */
function goalEventType(config) {
  const kind = config?.goal_type;
  if (!kind || kind === "conditions") return null;
  return engine.GOAL_EVENT_TYPES?.[kind]?.event || null;
}

/**
 * Is goal step `node` reached? Event goals by the event that just happened (engine.goalMatches), condition goals by
 * the contact's data (engine.goalMet). `event` may be null (then only condition goals can be met).
 */
function goalReached(node, ctx, event = null) {
  if (goalEventType(node?.config)) return Boolean(event) && typeof engine.goalMatches === "function" && engine.goalMatches(node.config, event);
  return Boolean(ctx) && engine.goalMet(node, ctx);
}

/** Event types that may reach a goal ahead of `fromId` (goals checked live while the contact waits). */
function goalWatchTypes(program, fromId) {
  if (!program || !fromId) return [];
  const out = new Set();
  for (const id of engine.goalsAhead(program, fromId)) {
    const config = program.nodes[id]?.node?.config;
    const eventType = goalEventType(config);
    if (eventType) out.add(eventType);
    else for (const t of conditionEventTypes(config?.conditions)) out.add(t);
  }
  return [...out];
}

/** Fields of a parked Wait: what wakes it early (event waits, live goals). */
function watchFields(program, nextId, we = null) {
  const goalTypes = goalWatchTypes(program, nextId);
  const types = new Set([...(we ? waitEventTypes(we) : []), ...goalTypes]);
  return { wait_event: we || null, watch_events: [...types], goal_watch: goalTypes.length > 0, goal_wake: null };
}

/** The fields a run that is no longer waiting must not keep. */
const CLEARED_WATCH = Object.freeze({ wait_event: null, watch_events: [], goal_watch: false, goal_wake: null });

module.exports = {
  DRIP_UNITS, dripSettings, dripSlot, dripStateId, takeDripSlot,
  nextTimeOfDay,
  conditionEventTypes, waitEventOf, waitEventLabel, timeoutText, waitEventTypes, eventMatchesWait, waitResultFor, goalEventType, goalReached, goalWatchTypes, watchFields,
  CLEARED_WATCH,
};
