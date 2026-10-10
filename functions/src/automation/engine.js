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
});
const VALID_TRIGGERS = new Set(Object.values(TRIGGER_TYPES));

const ACTION_TYPES = Object.freeze({
  SEND_EMAIL: "send_email",
  SEND_SMS: "send_sms",
  ADD_TAG: "add_tag",
  REMOVE_TAG: "remove_tag",
  UPDATE_CONTACT_FIELD: "update_contact_field",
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

  const beforeTags = normalizeTags(before.tags);
  const afterTags = normalizeTags(after.tags);
  const beforeSet = new Set(beforeTags.map(lc));
  const afterSet = new Set(afterTags.map(lc));
  const added = afterTags.filter((t) => !beforeSet.has(lc(t)));
  const removed = beforeTags.filter((t) => !afterSet.has(lc(t)));

  if (!changedFields.length && !added.length && !removed.length) return [];

  events.push({ ...base, type: TRIGGER_TYPES.CONTACT_UPDATED, payload: { fields: changedFields } });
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

  if (!before) {
    return [{ ...base, type: TRIGGER_TYPES.APPOINTMENT_CREATED, payload: { status: after.status || "", appointment_type: after.type || "" } }];
  }
  if (!sameValue(before.status, after.status)) {
    return [{ ...base, type: TRIGGER_TYPES.APPOINTMENT_STATUS_CHANGED, payload: { from: before.status || "", status: after.status || "" } }];
  }
  return [];
}

/** Inbound SMS / WhatsApp are written as Activity docs by the Twilio webhook. */
function detectActivityEvents(activityId, after) {
  if (!after || after.direction !== "inbound") return [];
  if (after.type !== "sms" && after.type !== "whatsapp") return [];
  const subAccountId = after.sub_account_id || "";
  if (!subAccountId || !after.contact_id) return [];
  return [
    {
      subAccountId,
      contactId: after.contact_id,
      collection: "Activity",
      recordId: activityId,
      type: TRIGGER_TYPES.INBOUND_MESSAGE_RECEIVED,
      payload: { channel: after.type },
    },
  ];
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
    default:
      return true; // contact_created, contact_updated, appointment_created: no config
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
  let value = { contact: ctx.contact, opportunity: ctx.opportunity, appointment: ctx.appointment }[root];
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
  triggerMatches,
  evaluateCondition,
  evaluateConditions,
};
