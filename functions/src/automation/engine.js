/**
 * Workflow / Automation engine - pure logic (no Firestore access).
 *
 *   CRM write (Contact / Deal / Appointment / Activity)
 *     -> detect*Events()      : which real CRM events happened in this write
 *     -> triggerMatches()     : which workflows listen for that event
 *     -> evaluateConditions() : does the contact / record pass the filters
 *     -> actions              : executed by ./runner.js
 *
 * Everything here works on the SAME documents the rest of the CRM reads and
 * writes (Contact.status, Contact.tags, Contact.custom_fields, Deal.stage,
 * Deal.status, Appointment.status, inbound Activity). There is no separate
 * automation-only copy of CRM data.
 *
 * Only events the backend can actually observe are listed. Form submissions
 * are intentionally absent: Forms are not implemented yet, so nothing could
 * ever fire that trigger.
 */

// ---- Catalog ---------------------------------------------------------------

const TRIGGER_TYPES = Object.freeze({
  CONTACT_CREATED: "contact_created",
  CONTACT_UPDATED: "contact_updated",
  CONTACT_FIELD_CHANGED: "contact_field_changed",
  CONTACT_STATUS_CHANGED: "contact_status_changed",
  TAG_ADDED: "tag_added",
  TAG_REMOVED: "tag_removed",
  OPPORTUNITY_CREATED: "opportunity_created",
  OPPORTUNITY_STAGE_CHANGED: "opportunity_stage_changed",
  OPPORTUNITY_STATUS_CHANGED: "opportunity_status_changed",
  APPOINTMENT_CREATED: "appointment_created",
  APPOINTMENT_STATUS_CHANGED: "appointment_status_changed",
  INBOUND_MESSAGE_RECEIVED: "inbound_message_received",
  BIRTHDAY_REMINDER: "birthday_reminder",
  INBOUND_WEBHOOK: "inbound_webhook",
  CONTACT_DND: "contact_dnd",
  TASK_ADDED: "task_added",
  TASK_COMPLETED: "task_completed",
  TRIGGER_LINK_CLICKED: "trigger_link_clicked",
});
const VALID_TRIGGERS = new Set(Object.values(TRIGGER_TYPES));

const ACTION_TYPES = Object.freeze({
  SEND_EMAIL: "send_email",
  SEND_SMS: "send_sms",
  ADD_TAG: "add_tag",
  REMOVE_TAG: "remove_tag",
  UPDATE_CONTACT_FIELD: "update_contact_field",
  CREATE_TASK: "create_task",
  CUSTOM_WEBHOOK: "custom_webhook",
  ADD_NOTE: "add_note",
  ASSIGN_USER: "assign_user",
  REMOVE_ASSIGNED_USER: "remove_assigned_user",
  UPSERT_OPPORTUNITY: "create_update_opportunity",
  UPDATE_APPOINTMENT_STATUS: "update_appointment_status",
  INTERNAL_NOTIFICATION: "internal_notification",
  SET_DND: "set_dnd",
  ADD_TO_WORKFLOW: "add_to_workflow",
  REMOVE_FROM_WORKFLOW: "remove_from_workflow",
});
const VALID_ACTIONS = new Set(Object.values(ACTION_TYPES));

const OPERATORS = Object.freeze([
  "equals",
  "not_equals",
  "contains",
  "not_contains",
  "starts_with",
  "is_empty",
  "is_not_empty",
  "greater_than",
  "less_than",
  "has_tag",
  "not_has_tag",
]);

/** Standard contact fields whose changes the engine reports. */
const CONTACT_WATCHED_FIELDS = Object.freeze([
  "first_name",
  "last_name",
  "email",
  "phone",
  "company",
  "job_title",
  "status",
  "source",
]);

/** Fields the "Update Contact Field" action may write (plus custom_fields.<id>). */
const UPDATABLE_CONTACT_FIELDS = Object.freeze(["status", "source", "company", "job_title"]);

// ---- Helpers ---------------------------------------------------------------

function normalizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  const seen = new Set();
  const out = [];
  for (const t of tags) {
    const s = typeof t === "string" ? t.trim() : "";
    if (!s || seen.has(s.toLowerCase())) continue;
    seen.add(s.toLowerCase());
    out.push(s);
  }
  return out;
}

function lc(v) {
  return v === undefined || v === null ? "" : String(v).trim().toLowerCase();
}

function sameValue(a, b) {
  return JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b);
}

/** Add/remove a tag case-insensitively. Returns { changed, tags }. */
function applyTagChange(tags, tag, add) {
  const current = normalizeTags(tags);
  const target = lc(tag);
  if (!target) return { changed: false, tags: current };
  const has = current.some((t) => lc(t) === target);
  if (add) {
    return has ? { changed: false, tags: current } : { changed: true, tags: [...current, String(tag).trim()] };
  }
  return has ? { changed: true, tags: current.filter((t) => lc(t) !== target) } : { changed: false, tags: current };
}

/**
 * Writes made BY the engine stamp `automation_meta.last_run_id`. Such writes
 * never fire workflows again - that is what prevents "tag added -> add tag"
 * or "contact updated -> update field" from looping forever.
 */
function isAutomationWrite(before, after) {
  const prev = before?.automation_meta?.last_run_id || null;
  const next = after?.automation_meta?.last_run_id || null;
  return Boolean(next) && next !== prev;
}

// ---- Event detection -------------------------------------------------------

function detectContactEvents(contactId, before, after) {
  if (!after) return []; // deletions are not a trigger
  const subAccountId = after.sub_account_id || "";
  if (!subAccountId) return [];
  const base = { subAccountId, contactId, collection: "Contact" };

  if (!before) {
    return [{ ...base, type: TRIGGER_TYPES.CONTACT_CREATED, payload: {} }];
  }
  if (isAutomationWrite(before, after)) return [];

  const events = [];
  const changedFields = [];

  for (const field of CONTACT_WATCHED_FIELDS) {
    if (!sameValue(before[field], after[field])) changedFields.push(field);
  }
  const beforeCustom = before.custom_fields || {};
  const afterCustom = after.custom_fields || {};
  for (const key of new Set([...Object.keys(beforeCustom), ...Object.keys(afterCustom)])) {
    if (!sameValue(beforeCustom[key], afterCustom[key])) changedFields.push(`custom_fields.${key}`);
  }

  const dndEvents = [];
  const beforeDnd = before.dnd_settings || {};
  const afterDnd = after.dnd_settings || {};
  for (const channel of new Set([...Object.keys(beforeDnd), ...Object.keys(afterDnd)])) {
    if (Boolean(beforeDnd[channel]) !== Boolean(afterDnd[channel])) {
      dndEvents.push({ ...base, type: TRIGGER_TYPES.CONTACT_DND, payload: { channel, enabled: Boolean(afterDnd[channel]) } });
    }
  }

  const beforeTags = normalizeTags(before.tags);
  const afterTags = normalizeTags(after.tags);
  const beforeSet = new Set(beforeTags.map(lc));
  const afterSet = new Set(afterTags.map(lc));
  const added = afterTags.filter((t) => !beforeSet.has(lc(t)));
  const removed = beforeTags.filter((t) => !afterSet.has(lc(t)));

  if (!changedFields.length && !added.length && !removed.length && !dndEvents.length) return [];

  if (changedFields.length || added.length || removed.length) events.push({ ...base, type: TRIGGER_TYPES.CONTACT_UPDATED, payload: { fields: changedFields } });
  for (const field of changedFields) {
    events.push({ ...base, type: TRIGGER_TYPES.CONTACT_FIELD_CHANGED, payload: { field } });
  }
  if (changedFields.includes("status")) {
    events.push({
      ...base,
      type: TRIGGER_TYPES.CONTACT_STATUS_CHANGED,
      payload: { from: before.status || "", to: after.status || "" },
    });
  }
  for (const tag of added) events.push({ ...base, type: TRIGGER_TYPES.TAG_ADDED, payload: { tag } });
  for (const tag of removed) events.push({ ...base, type: TRIGGER_TYPES.TAG_REMOVED, payload: { tag } });
  events.push(...dndEvents);
  return events;
}

function detectDealEvents(dealId, before, after) {
  if (!after) return [];
  const subAccountId = after.sub_account_id || "";
  if (!subAccountId) return [];
  const base = { subAccountId, contactId: after.contact_id || null, collection: "Deal", recordId: dealId };

  if (!before) {
    return [{ ...base, type: TRIGGER_TYPES.OPPORTUNITY_CREATED, payload: { stage: after.stage || "", pipeline_id: after.pipeline_id || "" } }];
  }
  const events = [];
  if (!sameValue(before.stage, after.stage)) {
    events.push({
      ...base,
      type: TRIGGER_TYPES.OPPORTUNITY_STAGE_CHANGED,
      payload: { from: before.stage || "", stage: after.stage || "", pipeline_id: after.pipeline_id || "" },
    });
  }
  if (!sameValue(before.status, after.status)) {
    events.push({
      ...base,
      type: TRIGGER_TYPES.OPPORTUNITY_STATUS_CHANGED,
      payload: { from: before.status || "", status: after.status || "" },
    });
  }
  return events;
}

function detectAppointmentEvents(appointmentId, before, after) {
  if (!after) return [];
  const subAccountId = after.sub_account_id || "";
  if (!subAccountId) return [];
  const base = { subAccountId, contactId: after.contact_id || null, collection: "Appointment", recordId: appointmentId };

  if (after.automation_skip) return []; // one-way / "disabled triggers" calendar imports never run workflows
  if (!before) {
    // Events imported from an external calendar that match no contact are personal
    // calendar noise, not CRM bookings - don't run workflows for them.
    if (!after.contact_id && after.source && after.source !== "local") return [];
    return [{ ...base, type: TRIGGER_TYPES.APPOINTMENT_CREATED, payload: { status: after.status || "", appointment_type: after.type || "" } }];
  }
  if (!sameValue(before.status, after.status)) {
    return [{ ...base, type: TRIGGER_TYPES.APPOINTMENT_STATUS_CHANGED, payload: { from: before.status || "", status: after.status || "" } }];
  }
  return [];
}

/**
 * Activity docs carry inbound SMS / WhatsApp (written by the Twilio webhook) and
 * tasks. `before` is null on creation.
 *   inbound sms/whatsapp created -> inbound_message_received
 *   task created                 -> task_added      (not for tasks a workflow made itself)
 *   task pending -> completed    -> task_completed
 */
function detectActivityEvents(activityId, before, after) {
  if (!after) return [];
  const subAccountId = after.sub_account_id || "";
  if (!subAccountId || !after.contact_id) return [];
  const base = { subAccountId, contactId: after.contact_id, collection: "Activity", recordId: activityId };
  const events = [];
  if (!before && after.direction === "inbound" && (after.type === "sms" || after.type === "whatsapp")) {
    events.push({ ...base, type: TRIGGER_TYPES.INBOUND_MESSAGE_RECEIVED, payload: { channel: after.type } });
  }
  if (after.type === "task") {
    if (!before && !after.automation_id) events.push({ ...base, type: TRIGGER_TYPES.TASK_ADDED, payload: { title: after.title || "" } });
    if (before && before.status !== "completed" && after.status === "completed") {
      events.push({ ...base, type: TRIGGER_TYPES.TASK_COMPLETED, payload: { title: after.title || "" } });
    }
  }
  return events;
}

/** A TriggerLinkClick doc (created by the trackLink endpoint) fires "trigger_link_clicked" for the contact. */
function detectLinkClickEvents(clickId, before, after) {
  if (before || !after || !after.contact_id || !after.sub_account_id) return [];
  return [{
    subAccountId: after.sub_account_id, contactId: after.contact_id, collection: "TriggerLinkClick", recordId: clickId,
    type: TRIGGER_TYPES.TRIGGER_LINK_CLICKED, payload: { link_id: after.link_id, link_key: after.link_key, link_name: after.link_name, unique: Boolean(after.unique) },
  }];
}

// ---- Trigger matching ------------------------------------------------------

/** Optional config value: empty means "any". */
function optionalMatch(configValue, actual) {
  if (configValue === undefined || configValue === null || String(configValue).trim() === "") return true;
  return lc(configValue) === lc(actual);
}

function triggerMatches(trigger, event) {
  if (!trigger || typeof trigger !== "object" || trigger.type !== event.type) return false;
  const cfg = trigger.config || {};
  const p = event.payload || {};
  switch (event.type) {
    case TRIGGER_TYPES.CONTACT_FIELD_CHANGED:
      return Boolean(cfg.field) && cfg.field === p.field;
    case TRIGGER_TYPES.CONTACT_STATUS_CHANGED:
      return optionalMatch(cfg.from, p.from) && optionalMatch(cfg.to, p.to);
    case TRIGGER_TYPES.TAG_ADDED:
    case TRIGGER_TYPES.TAG_REMOVED:
      return optionalMatch(cfg.tag, p.tag);
    case TRIGGER_TYPES.OPPORTUNITY_CREATED:
      return optionalMatch(cfg.pipeline_id, p.pipeline_id);
    case TRIGGER_TYPES.OPPORTUNITY_STAGE_CHANGED:
      return optionalMatch(cfg.pipeline_id, p.pipeline_id) && optionalMatch(cfg.stage, p.stage);
    case TRIGGER_TYPES.OPPORTUNITY_STATUS_CHANGED:
    case TRIGGER_TYPES.APPOINTMENT_STATUS_CHANGED:
      return optionalMatch(cfg.status, p.status);
    case TRIGGER_TYPES.INBOUND_MESSAGE_RECEIVED:
      return optionalMatch(cfg.channel, p.channel);
    case TRIGGER_TYPES.TRIGGER_LINK_CLICKED:
      return optionalMatch(cfg.link_id, p.link_id);
    case TRIGGER_TYPES.CONTACT_DND:
      return optionalMatch(cfg.channel, p.channel) && (cfg.state === undefined || cfg.state === "" || cfg.state === "any" || (cfg.state === "on") === Boolean(p.enabled));
    default:
      return true; // contact_created, contact_updated, appointment_created, birthday_reminder, inbound_webhook: no payload filter
  }
}

// ---- Conditions ------------------------------------------------------------

/**
 * Field paths:
 *   contact.<field>                 e.g. contact.status, contact.tags
 *   contact.custom_fields.<id>
 *   opportunity.<field>             (only on opportunity triggers)
 *   appointment.<field>             (only on appointment triggers)
 */
function resolveField(path, ctx) {
  if (typeof path !== "string" || !path.includes(".")) return undefined;
  const [root, ...rest] = path.split(".");
  let value = { contact: ctx.contact, opportunity: ctx.opportunity, appointment: ctx.appointment, workflow: ctx.workflow }[root];
  for (const key of rest) {
    if (value === undefined || value === null) return undefined;
    value = value[key];
  }
  return value;
}

function isEmptyValue(v) {
  if (v === undefined || v === null) return true;
  if (Array.isArray(v)) return v.length === 0;
  return String(v).trim() === "";
}

function evaluateCondition(condition, ctx) {
  const { field, operator } = condition || {};
  const expected = condition?.value;
  const actual = resolveField(field, ctx);

  switch (operator) {
    case "is_empty":
      return isEmptyValue(actual);
    case "is_not_empty":
      return !isEmptyValue(actual);
    case "has_tag":
    case "not_has_tag": {
      const has = normalizeTags(ctx.contact?.tags).some((t) => lc(t) === lc(expected));
      return operator === "has_tag" ? has : !has;
    }
    case "greater_than":
    case "less_than": {
      const a = Number(actual);
      const b = Number(expected);
      if (Number.isNaN(a) || Number.isNaN(b)) return false;
      return operator === "greater_than" ? a > b : a < b;
    }
    default:
      break;
  }

  if (Array.isArray(actual)) {
    const hit = actual.some((v) => lc(v) === lc(expected));
    if (operator === "equals" || operator === "contains") return hit;
    if (operator === "not_equals" || operator === "not_contains") return !hit;
    return false;
  }

  const a = lc(actual);
  const b = lc(expected);
  switch (operator) {
    case "equals":
      return a === b;
    case "not_equals":
      return a !== b;
    case "contains":
      return a.includes(b);
    case "not_contains":
      return !a.includes(b);
    case "starts_with":
      return a.startsWith(b);
    default:
      return false; // unknown operator never passes
  }
}

/** No conditions = always passes. match: "all" (default) | "any". */
function evaluateConditions(conditions, match, ctx) {
  const list = Array.isArray(conditions) ? conditions.filter((c) => c && c.field && c.operator) : [];
  if (!list.length) return true;
  return match === "any" ? list.some((c) => evaluateCondition(c, ctx)) : list.every((c) => evaluateCondition(c, ctx));
}

// ---- Workflow graph (steps) -------------------------------------------------
//
// A workflow is stored as a nested tree (easy to edit in the builder):
//
//   steps: [
//     { id, kind: "action",  type: "send_sms", name?, config },
//     { id, kind: "wait",    config: { amount: 1, unit: "days" } },
//     { id, kind: "if_else", name?, branches: [{ id, name, match, conditions, steps: [] }], else_steps: [] },
//   ]
//
// For execution the tree is compiled into a "program": every node knows the id
// of the node that runs after it. A contact's position in a workflow is just
// one node id, which is what lets a contact sit in a Wait step for days and
// resume later - even after the workflow was edited.

const STEP_KINDS = Object.freeze({ ACTION: "action", WAIT: "wait", IF_ELSE: "if_else", GO_TO: "go_to" });
const WAIT_UNITS = Object.freeze({ minutes: 60000, hours: 3600000, days: 86400000, weeks: 604800000 });
const MAX_WAIT_MS = 365 * 86400000;
const MAX_NODES = 200;

/** Triggers of a workflow. New workflows use `triggers[]`; legacy ones a single `trigger`. */
function getTriggers(automation) {
  if (Array.isArray(automation?.triggers) && automation.triggers.length) {
    return automation.triggers.filter((t) => t && typeof t === "object" && t.type);
  }
  return automation?.trigger && automation.trigger.type ? [automation.trigger] : [];
}

/** Steps of a workflow. Legacy workflows only had a flat `actions` list. */
function getSteps(automation) {
  if (Array.isArray(automation?.steps)) return automation.steps;
  const legacy = Array.isArray(automation?.actions) ? automation.actions : [];
  return legacy.map((a, i) => ({ id: `legacy_${i}`, kind: STEP_KINDS.ACTION, type: a?.type, config: a?.config || {} }));
}

/**
 * Compile the step tree. Returns
 *   { startId, nodes: { [id]: { node, next, branchNext: { [branchId]: id|null }, elseNext } } }
 * `next` is the node after this one (null = end of workflow). Throws on
 * duplicate / missing ids or oversized workflows.
 */
function compileProgram(steps) {
  const nodes = {};
  let count = 0;

  function link(list, continuation) {
    let following = continuation;
    for (let i = list.length - 1; i >= 0; i--) {
      const node = list[i];
      if (!node || typeof node.id !== "string" || !node.id) throw new Error("Workflow step is missing an id.");
      if (nodes[node.id]) throw new Error(`Duplicate workflow step id "${node.id}".`);
      if (++count > MAX_NODES) throw new Error(`Workflows are limited to ${MAX_NODES} steps.`);
      const entry = { node, next: following, branchNext: {}, elseNext: null };
      nodes[node.id] = entry;
      if (node.kind === STEP_KINDS.IF_ELSE) {
        for (const branch of Array.isArray(node.branches) ? node.branches : []) {
          entry.branchNext[branch.id] = link(Array.isArray(branch.steps) ? branch.steps : [], following);
        }
        entry.elseNext = link(Array.isArray(node.else_steps) ? node.else_steps : [], following);
      }
      following = node.id;
    }
    return list.length ? list[0].id : continuation;
  }

  const startId = link(Array.isArray(steps) ? steps : [], null);
  // Go To jumps: the "next" of a go_to node is its target (a missing target ends the workflow).
  for (const entry of Object.values(nodes)) {
    if (entry.node.kind === STEP_KINDS.GO_TO) {
      const target = entry.node.config?.target_step_id;
      entry.next = target && nodes[target] && target !== entry.node.id ? target : null;
      entry.brokenGoTo = !(target && nodes[target] && target !== entry.node.id);
    }
  }
  return { startId, nodes };
}

/**
 * When does a Wait step end? Returns an ISO string, or throws on bad config.
 *   mode "duration" (default): amount + unit
 *   mode "until"             : a fixed date-time (config.until, ISO) - never in the past
 *   mode "reply"             : wait for the contact to reply, at most amount + unit (the timeout)
 */
function computeResumeAt(config, now = Date.now()) {
  if (config?.mode === "until") {
    const t = Date.parse(config.until);
    if (!Number.isFinite(t)) throw new Error("Wait step needs a valid date and time.");
    return new Date(Math.min(Math.max(t, now), now + MAX_WAIT_MS)).toISOString();
  }
  const amount = Number(config?.amount);
  const unit = WAIT_UNITS[config?.unit];
  if (!unit || !Number.isFinite(amount) || amount <= 0) throw new Error("Wait step needs an amount greater than 0 and a unit.");
  const ms = Math.min(amount * unit, MAX_WAIT_MS);
  return new Date(now + ms).toISOString();
}

// ---- Time window (business hours) ------------------------------------------

function localParts(ms, timeZone) {
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const parts = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday);
  return { day, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

function parseHm(v, fallback) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(v || ""));
  return m ? Number(m[1]) * 60 + Number(m[2]) : fallback;
}

function validTimeZone(tz) {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
}

/** settings.time_window = { enabled, days: [0..6 Sun..Sat], start: "09:00", end: "18:00", timezone } */
function windowActive(tw) {
  return Boolean(tw && tw.enabled && Array.isArray(tw.days) && tw.days.length && validTimeZone(tw.timezone));
}

function inTimeWindow(tw, now = Date.now()) {
  if (!windowActive(tw)) return true;
  const { day, minutes } = localParts(now, tw.timezone);
  return tw.days.includes(day) && minutes >= parseHm(tw.start, 0) && minutes < parseHm(tw.end, 1440);
}

/** First moment (ISO, minute precision) at or after `now` inside the window. */
function nextWindowOpen(tw, now = Date.now()) {
  if (inTimeWindow(tw, now)) return new Date(now).toISOString();
  const start = Math.floor(now / 60000) * 60000;
  for (let i = 1; i <= 8 * 24 * 60; i++) {
    const t = start + i * 60000;
    if (inTimeWindow(tw, t)) return new Date(t).toISOString();
  }
  return new Date(now + 3600000).toISOString(); // empty window (start >= end): retry hourly rather than hang
}

/** Which branch of an If/Else step does the contact take? Returns branch id or "else". */
function chooseBranch(node, ctx) {
  for (const branch of Array.isArray(node.branches) ? node.branches : []) {
    const real = (branch.conditions || []).filter((c) => c && c.field && c.operator);
    if (!real.length) continue; // an empty branch never matches
    if (evaluateConditions(real, branch.match, ctx)) return branch.id;
  }
  return "else";
}

/** Is today (UTC) the contact's birthday? Feb-29 birthdays fire on Feb-28 in non-leap years. */
function isBirthdayToday(dateOfBirth, now = new Date()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateOfBirth || ""));
  if (!m) return false;
  const month = Number(m[2]);
  const day = Number(m[3]);
  const year = now.getUTCFullYear();
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const effDay = month === 2 && day === 29 && !leap ? 28 : day;
  return now.getUTCMonth() + 1 === month && now.getUTCDate() === effDay;
}

/** Which trigger of this workflow (if any) accepts the event, with its own filters applied. */
function findMatchingTrigger(automation, event, ctx) {
  for (const trigger of getTriggers(automation)) {
    if (!triggerMatches(trigger, event)) continue;
    if (!evaluateConditions(trigger.conditions, trigger.condition_match, ctx)) continue;
    return trigger;
  }
  return null;
}

module.exports = {
  TRIGGER_TYPES,
  VALID_TRIGGERS,
  ACTION_TYPES,
  VALID_ACTIONS,
  OPERATORS,
  CONTACT_WATCHED_FIELDS,
  UPDATABLE_CONTACT_FIELDS,
  normalizeTags,
  applyTagChange,
  isAutomationWrite,
  detectContactEvents,
  detectDealEvents,
  detectAppointmentEvents,
  detectActivityEvents,
  detectLinkClickEvents,
  triggerMatches,
  evaluateCondition,
  evaluateConditions,
  STEP_KINDS,
  WAIT_UNITS,
  MAX_NODES,
  getTriggers,
  getSteps,
  compileProgram,
  computeResumeAt,
  chooseBranch,
  inTimeWindow,
  nextWindowOpen,
  windowActive,
  validTimeZone,
  isBirthdayToday,
  findMatchingTrigger,
};
