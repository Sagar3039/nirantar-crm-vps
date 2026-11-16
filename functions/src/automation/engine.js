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
 * Only events the backend can actually observe are listed. The growth triggers
 * (forms, email engagement, calls, payments) are fed by ./growthTriggers.js and
 * by the Activity watcher in ./triggers.js.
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
  OPPORTUNITY_CHANGED: "opportunity_changed",
  OPPORTUNITY_ASSIGNED: "opportunity_assigned",
  OPPORTUNITY_DELETED: "opportunity_deleted",
  OPPORTUNITY_STALE: "opportunity_stale",
  APPOINTMENT_CREATED: "appointment_created",
  APPOINTMENT_STATUS_CHANGED: "appointment_status_changed",
  INBOUND_MESSAGE_RECEIVED: "inbound_message_received",
  BIRTHDAY_REMINDER: "birthday_reminder",
  INBOUND_WEBHOOK: "inbound_webhook",
  CONTACT_DND: "contact_dnd",
  TASK_ADDED: "task_added",
  TASK_COMPLETED: "task_completed",
  TRIGGER_LINK_CLICKED: "trigger_link_clicked",
  FORM_SUBMITTED: "form_submitted",
  EMAIL_OPENED: "email_opened",
  EMAIL_CLICKED: "email_clicked",
  EMAIL_BOUNCED: "email_bounced",
  CALL_MISSED: "call_missed",
  CALL_COMPLETED: "call_completed",
  PAYMENT_RECEIVED: "payment_received",
  INVOICE_PAID: "invoice_paid",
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
  REMOVE_OPPORTUNITY: "remove_opportunity",
  ASSIGN_OPPORTUNITY_USER: "assign_opportunity_user",
  ADD_OPPORTUNITY_FOLLOWERS: "add_opportunity_followers",
  REMOVE_OPPORTUNITY_FOLLOWERS: "remove_opportunity_followers",
  UPDATE_APPOINTMENT_STATUS: "update_appointment_status",
  INTERNAL_NOTIFICATION: "internal_notification",
  SET_DND: "set_dnd",
  ADD_TO_WORKFLOW: "add_to_workflow",
  REMOVE_FROM_WORKFLOW: "remove_from_workflow",
  SEND_REVIEW_REQUEST: "send_review_request",
  FORMATTER: "formatter",
  GOAL_EVENT: "goal_event",
  ADD_TO_CAMPAIGN: "add_to_campaign",
});
const VALID_ACTIONS = new Set(Object.values(ACTION_TYPES));

/**
 * Actions that work on the opportunity itself, so a workflow made only of these (plus Wait / If-Else / Go To) can
 * run for an opportunity that has no contact. Every other action needs a contact.
 */
const CONTACTLESS_ACTIONS = new Set([
  ACTION_TYPES.ASSIGN_OPPORTUNITY_USER,
  ACTION_TYPES.ADD_OPPORTUNITY_FOLLOWERS,
  ACTION_TYPES.REMOVE_OPPORTUNITY_FOLLOWERS,
]);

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

/** Standard contact fields whose changes the engine reports (Contact Changed / Field Changed triggers). */
const CONTACT_WATCHED_FIELDS = Object.freeze([
  "first_name",
  "last_name",
  "email",
  "phone",
  "company",
  "job_title",
  "status",
  "source",
  "assigned_to",
  "date_of_birth",
  "address",
  "city",
  "state",
  "postal_code",
  "country",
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

/** A stored id as a trimmed string ("" when absent). */
function idOf(v) {
  return v === undefined || v === null ? "" : String(v).trim();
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
 * Writes made BY the engine stamp `automation_meta` ({ last_run_id, write_id, automation_id, hops, updated_at }). Such
 * a write never re-triggers the workflow that made it, and once a chain of workflow-made changes reaches
 * MAX_AUTOMATION_HOPS it triggers nothing - that is what stops "tag added -> add tag" or two workflows changing the
 * same record back and forth from looping forever. A second write by the same run carries a new write_id and a newer
 * updated_at, so it counts too; a person saving an older copy of the record (same or older stamp) does not.
 */
function isAutomationWrite(before, after) {
  const prev = before?.automation_meta || null;
  const next = after?.automation_meta || null;
  if (!next?.last_run_id) return false;
  if (!prev?.last_run_id || next.last_run_id !== prev.last_run_id) return true;
  if (!next.write_id || next.write_id === prev.write_id) return false;
  return String(next.updated_at || "") >= String(prev.updated_at || "");
}

/**
 * Deals: a workflow's own deal write never triggers that same workflow, and every workflow write carries a hop count
 * (`automation_meta.hops` = hops of the event that started the run + 1). Once a chain of workflow-made changes reaches
 * MAX_AUTOMATION_HOPS it stops, so two workflows can't move a deal back and forth forever.
 */
const MAX_AUTOMATION_HOPS = 5;

function automationHops(doc) {
  const n = Number(doc?.automation_meta?.hops);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** Which workflow made this deal write ({ automationId, hops }), or null for people / other code. */
function dealWriteSource(before, after) {
  if (!after) {
    // Workflows stamp `automation_meta.deleting` on a deal right before deleting it.
    const meta = before?.automation_meta;
    return meta?.deleting ? { automationId: meta.automation_id || null, hops: automationHops(before) } : null;
  }
  if (!isAutomationWrite(before, after)) return null;
  return { automationId: after.automation_meta.automation_id || null, hops: automationHops(after) };
}

/**
 * Contacts / appointments: same idea as deals. A write stamped by a workflow ({ automation_id, hops }) triggers every
 * OTHER workflow (the writer is skipped, see runner.processEvents) until the chain reaches MAX_AUTOMATION_HOPS.
 * Returns null for people / other code, { legacy: true } for stamps written before workflows named themselves
 * (those never triggered anything and still don't), else { automationId, hops }.
 */
function recordWriteSource(before, after) {
  if (!after || !before || !isAutomationWrite(before, after)) return null;
  const automationId = after.automation_meta.automation_id || null;
  if (!automationId) return { legacy: true, automationId: null, hops: MAX_AUTOMATION_HOPS };
  return { automationId, hops: automationHops(after) };
}

/** The deal's owner (team member uid). Older deals used assigned_to / owner_uid / assigned_user_id. */
function dealOwner(deal) {
  return idOf(deal?.owner_id || deal?.assigned_to || deal?.owner_uid || deal?.assigned_user_id);
}

const sortedIds = (list) => (Array.isArray(list) ? list.map(idOf).filter(Boolean).sort() : []);
const tagKey = (tags) => normalizeTags(tags).map(lc).sort();

/** Did the deal change stage? Moving to another pipeline always counts (old pipelines may share stage ids). */
function dealStageMoved(before, after) {
  const fromPipeline = idOf(before.pipeline_id);
  const toPipeline = idOf(after.pipeline_id);
  if (fromPipeline && toPipeline && fromPipeline !== toPipeline) return true;
  // Deals store `stage_id` next to the stage name (older deals: the name only). When both versions carry an id,
  // the id decides, so renaming a stage (which may rewrite the stored name) is not a move.
  const beforeStageId = idOf(before.stage_id);
  const afterStageId = idOf(after.stage_id);
  return beforeStageId && afterStageId ? beforeStageId !== afterStageId : !sameValue(before.stage, after.stage);
}

/**
 * The deal fields a person would call "changed" (Opportunity Changed trigger): title, value, owner, status, stage,
 * pipeline, source, tags, close_date, lost_reason, followers, contact and custom_fields.<id>. Bookkeeping fields
 * (updated_at, automation_meta, contact_name copies, stale markers, ...) are ignored.
 */
function dealChangedFields(before, after) {
  const out = [];
  const add = (name, a, b) => { if (!sameValue(a, b)) out.push(name); };
  add("title", before.title ?? before.name ?? null, after.title ?? after.name ?? null);
  if ((Number(before.value) || 0) !== (Number(after.value) || 0)) out.push("value");
  add("owner", dealOwner(before), dealOwner(after));
  add("status", lc(before.status || "open"), lc(after.status || "open"));
  if (dealStageMoved(before, after)) out.push("stage");
  add("pipeline", idOf(before.pipeline_id), idOf(after.pipeline_id));
  add("source", before.source || "", after.source || "");
  add("tags", tagKey(before.tags), tagKey(after.tags));
  add("close_date", before.close_date || null, after.close_date || null);
  add("lost_reason", before.lost_reason || null, after.lost_reason || null);
  add("followers", sortedIds(before.follower_ids), sortedIds(after.follower_ids));
  add("contact", idOf(before.contact_id), idOf(after.contact_id));
  const beforeCustom = before.custom_fields && typeof before.custom_fields === "object" ? before.custom_fields : {};
  const afterCustom = after.custom_fields && typeof after.custom_fields === "object" ? after.custom_fields : {};
  for (const key of new Set([...Object.keys(beforeCustom), ...Object.keys(afterCustom)])) {
    if (!sameValue(beforeCustom[key], afterCustom[key])) out.push(`custom_fields.${key}`);
  }
  return out;
}

// ---- Event detection -------------------------------------------------------

/**
 * Contact written -> contact events.
 *   created -> contact_created + tag_added for each initial tag (nothing for imports marked skip_automation)
 *   updated -> contact_updated / contact_field_changed / contact_status_changed / tag_added / tag_removed / contact_dnd
 * A workflow's own write carries `sourceAutomationId` (that workflow is not re-triggered) and `hops` (loop guard).
 */
function detectContactEvents(contactId, before, after) {
  if (!after) return []; // deletions are not a trigger
  const subAccountId = after.sub_account_id || "";
  if (!subAccountId) return [];

  if (!before) {
    // CSV import with "Don't trigger workflows" (later edits trigger as usual).
    if (after.skip_automation === true) return [];
    const base = { subAccountId, contactId, collection: "Contact", sourceAutomationId: null, hops: 0 };
    return [
      { ...base, type: TRIGGER_TYPES.CONTACT_CREATED, payload: {} },
      ...normalizeTags(after.tags).map((tag) => ({ ...base, type: TRIGGER_TYPES.TAG_ADDED, payload: { tag, on_create: true } })),
    ];
  }
  const source = recordWriteSource(before, after);
  if (source && source.hops >= MAX_AUTOMATION_HOPS) return []; // loop guard (and legacy stamps)
  const base = { subAccountId, contactId, collection: "Contact", sourceAutomationId: source?.automationId || null, hops: source?.hops || 0 };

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

/**
 * Deal written -> opportunity events. Every event carries `sourceAutomationId` (the workflow that made this write,
 * never re-triggered by it) and `hops` (see MAX_AUTOMATION_HOPS).
 *   created  -> opportunity_created   (not for migrated legacy rows, nor imports marked skip_automation)
 *   updated  -> opportunity_stage_changed / opportunity_status_changed / opportunity_assigned (new owner set) /
 *               opportunity_changed (any watched field, payload.fields lists them)
 *   deleted  -> opportunity_deleted
 */
function detectDealEvents(dealId, before, after) {
  const doc = after || before;
  if (!doc) return [];
  const subAccountId = doc.sub_account_id || "";
  if (!subAccountId) return [];
  const source = dealWriteSource(before, after);
  if (source && source.hops >= MAX_AUTOMATION_HOPS) return []; // loop guard: workflows kept changing this deal
  const base = {
    subAccountId, contactId: doc.contact_id || null, collection: "Deal", recordId: dealId,
    sourceAutomationId: source?.automationId || null, hops: source?.hops || 0,
  };
  const where = (d) => ({ pipeline_id: idOf(d.pipeline_id), stage: d.stage || "", stage_id: idOf(d.stage_id) });

  if (!after) {
    return [{ ...base, type: TRIGGER_TYPES.OPPORTUNITY_DELETED, payload: { ...where(before), status: before.status || "open", title: before.title || before.name || "" } }];
  }
  if (!before) {
    // Moving a legacy Opportunity into Deal (migrateOpportunities / migrate-on-edit) is not a new opportunity.
    if (after.migrated_from === "Opportunity") return [];
    // CSV import with "Don't trigger workflows for imported opportunities" (later edits trigger as usual).
    if (after.skip_automation === true) return [];
    return [{ ...base, type: TRIGGER_TYPES.OPPORTUNITY_CREATED, payload: where(after) }];
  }

  const fields = dealChangedFields(before, after);
  if (!fields.length) return [];
  const events = [];
  if (fields.includes("stage")) {
    events.push({
      ...base,
      type: TRIGGER_TYPES.OPPORTUNITY_STAGE_CHANGED,
      payload: {
        from: before.stage || "",
        from_stage_id: idOf(before.stage_id),
        from_pipeline_id: idOf(before.pipeline_id),
        ...where(after),
      },
    });
  }
  if (fields.includes("status")) {
    events.push({
      ...base,
      type: TRIGGER_TYPES.OPPORTUNITY_STATUS_CHANGED,
      payload: { from: before.status || "open", status: after.status || "open", pipeline_id: idOf(after.pipeline_id) },
    });
  }
  if (fields.includes("owner") && dealOwner(after)) {
    events.push({
      ...base,
      type: TRIGGER_TYPES.OPPORTUNITY_ASSIGNED,
      payload: { from_owner_id: dealOwner(before), owner_id: dealOwner(after), owner_name: after.owner_name || "", pipeline_id: idOf(after.pipeline_id) },
    });
  }
  events.push({ ...base, type: TRIGGER_TYPES.OPPORTUNITY_CHANGED, payload: { fields, ...where(after), status: after.status || "open" } });
  return events;
}

// ---- Stale opportunities (fired by the daily scheduler) ---------------------

const DAY_MS = 86400000;

/** Whole days the deal has been in its current stage (falls back to created_at). Same rule as pipelineOps.daysInStage. */
function daysInStage(deal, now = Date.now()) {
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const since = Date.parse(deal?.last_stage_change || deal?.created_at || deal?.created_date || "");
  return Number.isFinite(since) ? Math.max(0, Math.floor((nowMs - since) / DAY_MS)) : 0;
}

/** One value per "stage entry" of a deal: a stale workflow fires once per deal each time it enters a stage. */
function staleMarker(deal) {
  return `${idOf(deal?.pipeline_id)}:${idOf(deal?.stage_id) || lc(deal?.stage)}:${deal?.last_stage_change || deal?.created_at || deal?.created_date || ""}`;
}

/** The "opportunity_stale" event for an open deal (null for closed deals / deals without a sub-account). */
function staleOpportunityEvent(dealId, deal, now = Date.now()) {
  if (!deal?.sub_account_id || lc(deal.status || "open") !== "open") return null;
  return {
    subAccountId: deal.sub_account_id, contactId: deal.contact_id || null, collection: "Deal", recordId: dealId,
    sourceAutomationId: null, hops: 0,
    type: TRIGGER_TYPES.OPPORTUNITY_STALE,
    payload: { pipeline_id: idOf(deal.pipeline_id), stage: deal.stage || "", stage_id: idOf(deal.stage_id), days_in_stage: daysInStage(deal, now) },
  };
}

function detectAppointmentEvents(appointmentId, before, after) {
  if (!after) return [];
  const subAccountId = after.sub_account_id || "";
  if (!subAccountId) return [];
  // A workflow's "Update appointment status" write: never re-triggers that workflow, and chains stop at the hop limit.
  const source = recordWriteSource(before, after);
  if (source && source.hops >= MAX_AUTOMATION_HOPS) return [];
  const base = {
    subAccountId, contactId: after.contact_id || null, collection: "Appointment", recordId: appointmentId,
    ...(source ? { sourceAutomationId: source.automationId, hops: source.hops } : {}),
  };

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
  // Moved to another time with the status unchanged (a second customer reschedule, or staff dragging it in the
  // calendar): report it as "rescheduled" so reschedule follow-ups run every time.
  if (before.start_time && after.start_time && !sameValue(before.start_time, after.start_time) && after.status !== "cancelled") {
    return [{ ...base, type: TRIGGER_TYPES.APPOINTMENT_STATUS_CHANGED, payload: { from: before.status || "", status: "rescheduled", previous_start_time: before.start_time } }];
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
  // Inbound email is written by the conversations mailbox sync with the same shape (type email, direction inbound).
  // STOP / opt-out keywords (smsInbound marks them opt_keyword: "stop") are flagged so they never count as a reply.
  if (!before && after.direction === "inbound" && (after.type === "sms" || after.type === "whatsapp" || after.type === "email") && !after.automated) {
    const optOut = after.opt_keyword === "stop";
    events.push({ ...base, type: TRIGGER_TYPES.INBOUND_MESSAGE_RECEIVED, payload: { channel: after.type, ...(optOut ? { opt_out: true } : {}) } });
  }
  // Calls: the voice webhooks open the Activity as "ringing"/"initiated" and finalise it as completed / missed.
  if (after.type === "call" && (before?.status || "") !== (after.status || "")) {
    const payload = { direction: after.direction || "", duration_seconds: Number(after.duration_seconds) || 0 };
    if (after.status === "missed" || after.status === "no-answer" || after.status === "busy") events.push({ ...base, type: TRIGGER_TYPES.CALL_MISSED, payload });
    if (after.status === "completed") events.push({ ...base, type: TRIGGER_TYPES.CALL_COMPLETED, payload });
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

/**
 * FormSubmission (written by the sites agent's submitForm endpoint) -> form_submitted.
 * Accepts the snake_case doc fields and the camelCase contract ({formId, contactId, answers}).
 */
function detectFormSubmissionEvents(submissionId, before, after) {
  if (before || !after) return [];
  const subAccountId = after.sub_account_id || "";
  const contactId = after.contact_id || after.contactId || null;
  if (!subAccountId || !contactId) return [];
  const answers = after.answers && typeof after.answers === "object" ? after.answers : {};
  return [{
    subAccountId, contactId, collection: "FormSubmission", recordId: submissionId,
    type: TRIGGER_TYPES.FORM_SUBMITTED,
    payload: { form_id: after.form_id || after.formId || "", form_name: after.form_name || "", answers: Object.fromEntries(Object.entries(answers).slice(0, 50)) },
  }];
}

/**
 * CampaignRecipient flags flip false -> true when the open pixel / click redirect (tracking.js) or the
 * SendGrid event webhook record engagement. Each flag fires its trigger once per recipient.
 */
function detectCampaignRecipientEvents(recipientId, before, after) {
  if (!after || !after.contact_id || !after.sub_account_id) return [];
  const base = { subAccountId: after.sub_account_id, contactId: after.contact_id, collection: "CampaignRecipient", recordId: recipientId };
  // Workflow emails get a recipient row too (runner.actionSendEmail, parent_collection "Automation").
  const fromWorkflow = after.parent_collection === "Automation";
  const payload = {
    campaign_id: after.campaign_id || "", channel: after.channel || "email",
    source: fromWorkflow ? "workflow" : after.parent_collection === "BulkAction" ? "bulk" : "campaign",
    ...(fromWorkflow ? { workflow_id: after.automation_id || "" } : {}),
  };
  const events = [];
  const flipped = (k) => Boolean(after[k]) && !(before && before[k]);
  if (flipped("opened")) events.push({ ...base, type: TRIGGER_TYPES.EMAIL_OPENED, payload });
  if (flipped("clicked")) events.push({ ...base, type: TRIGGER_TYPES.EMAIL_CLICKED, payload });
  if (flipped("bounced")) events.push({ ...base, type: TRIGGER_TYPES.EMAIL_BOUNCED, payload });
  return events;
}

/**
 * PayTransaction -> payment_received when its status becomes "succeeded". Transactions carry the
 * sub-account in account_id and usually only the customer's email, so contactId may be null here:
 * growthTriggers.js resolves it from `contactEmail` before running workflows.
 */
function detectPaymentEvents(txId, before, after) {
  if (!after || after.status !== "succeeded" || (before && before.status === "succeeded")) return [];
  const subAccountId = after.sub_account_id || after.account_id || "";
  if (!subAccountId) return [];
  return [{
    subAccountId, contactId: after.contact_id || null, contactEmail: lc(after.customer_email), collection: "PayTransaction", recordId: txId,
    type: TRIGGER_TYPES.PAYMENT_RECEIVED,
    payload: { amount_cents: Number(after.amount_cents) || 0, source: after.source || "", source_id: after.source_id || "", description: after.description || "" },
  }];
}

/** PayInvoice -> invoice_paid when its status becomes "paid". */
function detectInvoiceEvents(invoiceId, before, after) {
  if (!after || after.status !== "paid" || (before && before.status === "paid")) return [];
  const subAccountId = after.sub_account_id || after.account_id || "";
  if (!subAccountId) return [];
  return [{
    subAccountId, contactId: after.contact_id || null, contactEmail: lc(after.customer_email), collection: "PayInvoice", recordId: invoiceId,
    type: TRIGGER_TYPES.INVOICE_PAID,
    payload: { invoice_id: invoiceId, number: after.number || "", amount_cents: Number(after.total_cents) || 0 },
  }];
}

// ---- Trigger matching ------------------------------------------------------

/** Optional config value: empty means "any". */
function optionalMatch(configValue, actual) {
  if (configValue === undefined || configValue === null || String(configValue).trim() === "") return true;
  return lc(configValue) === lc(actual);
}

/**
 * "Pipeline stage changed" stage filter. The builder saves the stage name (`config.stage`) and,
 * when available, its id (`config.stage_id`); events carry the deal's `stage` and `stage_id`.
 *   - both sides have an id          -> the ids decide (a renamed stage still matches);
 *   - otherwise                      -> the names match (case-insensitive), or, given the
 *     pipeline's stages (`stages`), the stage the config names / ids is the deal's stage.
 */
function stageMatches(cfg, p, stages) {
  const cfgId = idOf(cfg.stage_id);
  const cfgName = lc(cfg.stage);
  if (!cfgId && !cfgName) return true;
  const dealId = idOf(p.stage_id);
  if (cfgId && dealId) return cfgId === dealId;
  if (cfgName && cfgName === lc(p.stage)) return true;
  const list = Array.isArray(stages) ? stages.filter((s) => s && typeof s === "object") : [];
  if (!list.length) return false;
  // The config's stage, resolved by id first, then by name.
  const cfgStage = (cfgId && list.find((s) => idOf(s.id) === cfgId)) || (cfgName && list.find((s) => lc(s.name) === cfgName)) || null;
  if (!cfgStage) return false;
  if (dealId) return idOf(cfgStage.id) === dealId;
  return lc(cfgStage.name) === lc(p.stage);
}

/**
 * "Pipeline stage changed" from-stage filter (config.from_stage / from_stage_id), same id-then-name rules as the
 * to-stage. A deal that came from another pipeline never matches a from-stage of the trigger's pipeline (old
 * pipelines may share stage ids), and the deal's current pipeline is only used to resolve names when it did not move.
 */
function fromStageMatches(cfg, p, ctx) {
  if (!idOf(cfg.from_stage_id) && !lc(cfg.from_stage)) return true;
  const fromPipeline = idOf(p.from_pipeline_id);
  const samePipeline = !fromPipeline || fromPipeline === idOf(p.pipeline_id);
  if (!samePipeline && idOf(cfg.pipeline_id) && idOf(cfg.pipeline_id) !== fromPipeline) return false;
  return stageMatches(
    { stage: cfg.from_stage, stage_id: cfg.from_stage_id },
    { stage: p.from, stage_id: p.from_stage_id },
    samePipeline ? ctx?.pipeline?.stages : null
  );
}

/** "Opportunity changed" field filter: empty = any change; "custom_fields" = any custom field. */
function changedFieldMatches(field, fields) {
  const list = Array.isArray(fields) ? fields : [];
  const want = idOf(field);
  if (!want) return list.length > 0;
  if (want === "custom_fields") return list.some((f) => f.startsWith("custom_fields."));
  return list.includes(want);
}

/**
 * Does the trigger accept the event? `ctx.pipeline` (the deal's pipeline doc, when the caller
 * loaded it) lets stage triggers resolve a stage name to its id and back.
 */
function triggerMatches(trigger, event, ctx = null) {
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
    case TRIGGER_TYPES.OPPORTUNITY_DELETED:
      return optionalMatch(cfg.pipeline_id, p.pipeline_id);
    case TRIGGER_TYPES.OPPORTUNITY_STAGE_CHANGED:
      return optionalMatch(cfg.pipeline_id, p.pipeline_id) && stageMatches(cfg, p, ctx?.pipeline?.stages) && fromStageMatches(cfg, p, ctx);
    case TRIGGER_TYPES.OPPORTUNITY_STATUS_CHANGED:
      return optionalMatch(cfg.pipeline_id, p.pipeline_id) && optionalMatch(cfg.status, p.status);
    case TRIGGER_TYPES.OPPORTUNITY_CHANGED:
      return optionalMatch(cfg.pipeline_id, p.pipeline_id) && changedFieldMatches(cfg.field, p.fields);
    case TRIGGER_TYPES.OPPORTUNITY_ASSIGNED:
      return optionalMatch(cfg.pipeline_id, p.pipeline_id) && optionalMatch(cfg.owner_id, p.owner_id);
    case TRIGGER_TYPES.OPPORTUNITY_STALE: {
      const days = Number(cfg.days);
      if (!Number.isFinite(days) || days < 1) return false;
      return optionalMatch(cfg.pipeline_id, p.pipeline_id) && stageMatches(cfg, p, ctx?.pipeline?.stages) && Number(p.days_in_stage) >= days;
    }
    case TRIGGER_TYPES.APPOINTMENT_STATUS_CHANGED:
      return optionalMatch(cfg.status, p.status);
    case TRIGGER_TYPES.INBOUND_MESSAGE_RECEIVED:
      return optionalMatch(cfg.channel, p.channel);
    case TRIGGER_TYPES.TRIGGER_LINK_CLICKED:
      return optionalMatch(cfg.link_id, p.link_id);
    case TRIGGER_TYPES.FORM_SUBMITTED:
      return optionalMatch(cfg.form_id, p.form_id);
    case TRIGGER_TYPES.EMAIL_OPENED:
    case TRIGGER_TYPES.EMAIL_CLICKED:
    case TRIGGER_TYPES.EMAIL_BOUNCED:
      // Optional filters: one campaign, one workflow's emails, or one kind ("campaign" | "bulk" | "workflow").
      return optionalMatch(cfg.campaign_id, p.campaign_id) && optionalMatch(cfg.workflow_id, p.workflow_id) && optionalMatch(cfg.source, p.source);
    case TRIGGER_TYPES.CALL_MISSED:
    case TRIGGER_TYPES.CALL_COMPLETED: {
      if (!optionalMatch(cfg.direction, p.direction)) return false;
      const min = Number(cfg.min_duration_seconds);
      return !(Number.isFinite(min) && min > 0) || Number(p.duration_seconds) >= min;
    }
    case TRIGGER_TYPES.PAYMENT_RECEIVED: {
      if (!optionalMatch(cfg.source, p.source)) return false;
      const min = Number(cfg.min_amount);
      return !(Number.isFinite(min) && min > 0) || Number(p.amount_cents) >= Math.round(min * 100);
    }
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
 *   opportunity.<field>             the triggering opportunity, else the contact's latest one (runner.js loads it).
 *                                   Builder fields: status, stage (name or id), pipeline (id), value, owner (uid),
 *                                   source, tags, name, lost_reason; anything else is read from the deal as stored.
 *   appointment.<field>             (only on appointment triggers)
 */
const OPPORTUNITY_FIELDS = Object.freeze({
  status: (o) => o.status || "open",
  stage: (o) => [o.stage, o.stage_id].map(idOf).filter(Boolean), // "is X" matches the stage name or its id
  pipeline: (o) => o.pipeline_id,
  owner: (o) => dealOwner(o),
  value: (o) => (o.value === undefined || o.value === null || o.value === "" ? undefined : Number(o.value)),
  name: (o) => o.title || o.name,
  tags: (o) => normalizeTags(o.tags),
  followers: (o) => (Array.isArray(o.follower_ids) ? o.follower_ids : []),
});

function resolveField(path, ctx) {
  if (typeof path !== "string" || !path.includes(".")) return undefined;
  // contact.assigned_to: the contact may store a uid, an email or a name; the runner resolves the team member and
  // passes every way of naming them (ctx.assignedAliases), so "is <uid>" matches older email / name values too.
  if (path === "contact.assigned_to" && Array.isArray(ctx.assignedAliases) && ctx.assignedAliases.length) return ctx.assignedAliases;
  const [root, ...rest] = path.split(".");
  if (root === "opportunity" && rest.length === 1 && OPPORTUNITY_FIELDS[rest[0]]) {
    return ctx.opportunity ? OPPORTUNITY_FIELDS[rest[0]](ctx.opportunity) : undefined;
  }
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
      // opportunity.tags checks the opportunity's tags; every other field (contact.tags) the contact's.
      const tags = String(field || "").startsWith("opportunity.") ? (Array.isArray(actual) ? actual : []) : ctx.contact?.tags;
      const has = normalizeTags(tags).some((t) => lc(t) === lc(expected));
      return operator === "has_tag" ? has : !has;
    }
    case "greater_than":
    case "less_than": {
      // An empty field / empty compare value is "unknown", never 0: "score less than 5" is false for a blank score.
      if (isEmptyValue(actual) || isEmptyValue(expected) || Array.isArray(actual)) return false;
      const a = Number(String(actual).trim());
      const b = Number(String(expected).trim());
      if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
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

// Intl.DateTimeFormat is expensive to build: one cached formatter per time zone.
const ZONE_FORMATTERS = new Map();
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function zoneFormatter(timeZone) {
  let fmt = ZONE_FORMATTERS.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23", weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    ZONE_FORMATTERS.set(timeZone, fmt);
  }
  return fmt;
}

/** Wall-clock parts of instant `ms` in `timeZone`: { year, month (1-12), day, hour, minute, second, weekday (0 = Sun) }. */
function zonedParts(ms, timeZone) {
  const p = {};
  for (const x of zoneFormatter(timeZone).formatToParts(new Date(ms))) p[x.type] = x.value;
  return {
    year: Number(p.year), month: Number(p.month), day: Number(p.day), hour: Number(p.hour) % 24,
    minute: Number(p.minute), second: Number(p.second), weekday: WEEKDAYS.indexOf(p.weekday),
  };
}

/** Offset (ms) of `timeZone` from UTC at instant `ms`. */
function tzOffsetMs(ms, timeZone) {
  const z = zonedParts(ms, timeZone);
  return Date.UTC(z.year, z.month - 1, z.day, z.hour, z.minute, z.second) - Math.floor(ms / 1000) * 1000;
}

/** Epoch ms of the local wall-clock time year-month-day hour:minute in `timeZone` (DST-safe). */
function zonedTimeToUtc(year, month, day, hour, minute, timeZone) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  let t = guess - tzOffsetMs(guess, timeZone);
  const second = guess - tzOffsetMs(t, timeZone); // DST edge
  if (second !== t) t = second;
  return t;
}

function localParts(ms, timeZone) {
  const z = zonedParts(ms, timeZone);
  return { day: z.weekday, minutes: z.hour * 60 + z.minute };
}

function parseHm(v, fallback) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(v || ""));
  return m ? Number(m[1]) * 60 + Number(m[2]) : fallback;
}

function validTimeZone(tz) {
  if (!tz || typeof tz !== "string") return false;
  try { zoneFormatter(tz); return true; } catch { return false; }
}

/**
 * settings.time_window = { enabled, days: [0..6 Sun..Sat], start: "09:00", end: "18:00", timezone }.
 * start > end is an overnight window ("22:00" - "06:00": opens on a listed day, closes the next morning);
 * start == end means the whole day.
 */
function windowActive(tw) {
  return Boolean(tw && tw.enabled && Array.isArray(tw.days) && tw.days.length && validTimeZone(tw.timezone));
}

function windowBounds(tw) {
  return { start: parseHm(tw.start, 0), end: parseHm(tw.end, 1440), days: tw.days.map(Number) };
}

function inTimeWindow(tw, now = Date.now()) {
  if (!windowActive(tw)) return true;
  const { day, minutes } = localParts(now, tw.timezone);
  const { start, end, days } = windowBounds(tw);
  if (start === end) return days.includes(day);
  if (start < end) return days.includes(day) && minutes >= start && minutes < end;
  return (days.includes(day) && minutes >= start) || (days.includes((day + 6) % 7) && minutes < end);
}

/**
 * First moment (ISO) at or after `now` inside the window. Jumps day by day to the window's opening time instead of
 * testing every minute (the window only ever opens at its start time on a listed day).
 */
function nextWindowOpen(tw, now = Date.now()) {
  if (!windowActive(tw) || inTimeWindow(tw, now)) return new Date(now).toISOString();
  const { start, end, days } = windowBounds(tw);
  const opensAt = start === end ? 0 : start;
  const today = zonedParts(now, tw.timezone);
  for (let i = 0; i <= 8; i++) {
    const date = new Date(Date.UTC(today.year, today.month - 1, today.day + i));
    if (!days.includes(date.getUTCDay())) continue;
    let t = zonedTimeToUtc(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), Math.floor(opensAt / 60), opensAt % 60, tw.timezone);
    if (t <= now) continue;
    if (!inTimeWindow(tw, t)) t += 3600000; // the opening time fell into a DST gap
    if (inTimeWindow(tw, t)) return new Date(t).toISOString();
  }
  return new Date(now + 3600000).toISOString(); // should not happen: retry hourly rather than hang
}

/**
 * A/B split: an If/Else node with `split: true`. Each branch carries `percent` (0-100); Else gets the
 * remainder. `rand` is a number in [0, 1). Returns branch id or "else".
 */
function chooseSplitBranch(node, rand) {
  let edge = 0;
  const r = Math.min(Math.max(Number(rand) || 0, 0), 0.999999) * 100;
  for (const branch of Array.isArray(node.branches) ? node.branches : []) {
    const pct = Math.min(Math.max(Number(branch.percent) || 0, 0), 100);
    edge += pct;
    if (r < edge) return branch.id;
  }
  return "else";
}

/** Percent of contacts the Else path of a split receives (never negative). */
function splitRemainder(node) {
  const used = (Array.isArray(node?.branches) ? node.branches : []).reduce((s, b) => s + Math.max(Number(b.percent) || 0, 0), 0);
  return Math.max(0, 100 - used);
}

/** Which branch of an If/Else step does the contact take? Returns branch id or "else". */
function chooseBranch(node, ctx, rand = Math.random()) {
  if (node.split) return chooseSplitBranch(node, rand);
  for (const branch of Array.isArray(node.branches) ? node.branches : []) {
    const real = (branch.conditions || []).filter((c) => c && c.field && c.operator);
    if (!real.length) continue; // an empty branch never matches
    if (evaluateConditions(real, branch.match, ctx)) return branch.id;
  }
  return "else";
}

// ---- Formatter ("Math & formatter" action) ----------------------------------

const FORMATTER_OPS = Object.freeze([
  "number_add", "number_subtract", "number_multiply", "number_divide", "number_round",
  "date_add_days", "date_format",
  "text_upper", "text_lower", "text_title", "text_trim", "text_replace", "text_first_word",
]);

function toNumber(v) {
  const n = Number(String(v ?? "").replace(/[, ]/g, ""));
  return Number.isFinite(n) ? n : NaN;
}

function parseDateValue(v) {
  const s = String(v ?? "").trim();
  if (!s) return NaN;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return Date.parse(`${s}T00:00:00Z`);
  return Date.parse(s);
}

/**
 * Pure transformation used by the formatter action. Returns { ok, value } or { ok:false, error }.
 *   number_*      : input and operand are numbers; result is rounded to `decimals` (default 2)
 *   date_add_days : input date (or "now") + operand days -> YYYY-MM-DD
 *   date_format   : operand is "YYYY-MM-DD" | "DD/MM/YYYY" | "MM/DD/YYYY" | "iso"
 *   text_*        : string transforms; text_replace uses operand as search and `replacement`
 */
function applyFormatter(op, input, operand, options = {}) {
  if (!FORMATTER_OPS.includes(op)) return { ok: false, error: `Unknown formatter operation "${op}".` };
  const decimals = Number.isInteger(Number(options.decimals)) ? Math.min(Math.max(Number(options.decimals), 0), 10) : 2;
  const round = (n) => Number(n.toFixed(decimals));
  if (op.startsWith("number_")) {
    const a = toNumber(input);
    if (Number.isNaN(a)) return { ok: false, error: `"${input}" is not a number.` };
    if (op === "number_round") return { ok: true, value: String(round(a)) };
    const b = toNumber(operand);
    if (Number.isNaN(b)) return { ok: false, error: `"${operand}" is not a number.` };
    if (op === "number_divide" && b === 0) return { ok: false, error: "Cannot divide by zero." };
    const out = op === "number_add" ? a + b : op === "number_subtract" ? a - b : op === "number_multiply" ? a * b : a / b;
    return { ok: true, value: String(round(out)) };
  }
  if (op.startsWith("date_")) {
    const raw = String(input ?? "").trim();
    const isNow = raw.toLowerCase() === "now" || (raw === "" && op === "date_add_days");
    const t = isNow ? Number(options.now ?? Date.now()) : parseDateValue(input);
    if (!Number.isFinite(t)) return { ok: false, error: `"${input}" is not a date.` };
    // The calendar date in the account's time zone ("now" at 23:30 in New York is still today there, not tomorrow
    // in UTC). Date-only inputs ("2026-03-14") are calendar dates already.
    const tz = validTimeZone(options.timeZone) ? options.timeZone : null;
    const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(raw);
    const local = tz && !dateOnly ? zonedParts(t, tz) : null;
    const cal = local ? new Date(Date.UTC(local.year, local.month - 1, local.day)) : new Date(t);
    if (op === "date_add_days") {
      const days = toNumber(operand);
      if (Number.isNaN(days)) return { ok: false, error: `"${operand}" is not a number of days.` };
      return { ok: true, value: new Date(Date.UTC(cal.getUTCFullYear(), cal.getUTCMonth(), cal.getUTCDate()) + Math.floor(days) * 86400000).toISOString().slice(0, 10) };
    }
    const d = new Date(t);
    const y = cal.getUTCFullYear();
    const m = String(cal.getUTCMonth() + 1).padStart(2, "0");
    const day = String(cal.getUTCDate()).padStart(2, "0");
    const fmt = String(operand || "YYYY-MM-DD");
    if (fmt === "iso") return { ok: true, value: d.toISOString() };
    if (fmt === "DD/MM/YYYY") return { ok: true, value: `${day}/${m}/${y}` };
    if (fmt === "MM/DD/YYYY") return { ok: true, value: `${m}/${day}/${y}` };
    return { ok: true, value: `${y}-${m}-${day}` };
  }
  const text = String(input ?? "");
  switch (op) {
    case "text_upper": return { ok: true, value: text.toUpperCase() };
    case "text_lower": return { ok: true, value: text.toLowerCase() };
    case "text_trim": return { ok: true, value: text.trim().replace(/\s+/g, " ") };
    case "text_title": return { ok: true, value: text.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (m, sep, ch) => sep + ch.toUpperCase()) };
    case "text_first_word": return { ok: true, value: text.trim().split(/\s+/)[0] || "" };
    case "text_replace": {
      const search = String(operand ?? "");
      if (!search) return { ok: false, error: "Enter the text to replace." };
      return { ok: true, value: text.split(search).join(String(options.replacement ?? "")) };
    }
    default: return { ok: false, error: `Unknown formatter operation "${op}".` };
  }
}

/**
 * Goal event: the node ids of goal steps reachable from `startId` by following plain `next` links
 * (never backwards, never into another branch). Used to let a waiting contact who already meets a
 * goal skip ahead to it.
 */
function goalsAhead(program, startId) {
  const out = [];
  const seen = new Set();
  let cursor = startId;
  while (cursor && !seen.has(cursor) && program.nodes[cursor]) {
    seen.add(cursor);
    const entry = program.nodes[cursor];
    if (entry.node.kind === STEP_KINDS.ACTION && entry.node.type === ACTION_TYPES.GOAL_EVENT) out.push(cursor);
    if (entry.node.kind === STEP_KINDS.GO_TO) break;
    cursor = entry.next;
  }
  return out;
}

/** Is a goal step's condition met? A goal with no conditions is never "met" early. */
function goalMet(node, ctx) {
  const real = (node?.config?.conditions || []).filter((c) => c && c.field && c.operator);
  return real.length > 0 && evaluateConditions(real, node.config?.match, ctx);
}

/** Is calendar date { year, month (1-12), day } the birthday of `dateOfBirth` ("YYYY-MM-DD...")? Feb-29 birthdays fire on Feb-28 in non-leap years. */
function isBirthdayOn(dateOfBirth, { year, month, day }) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateOfBirth || ""));
  if (!m) return false;
  const bMonth = Number(m[2]);
  const bDay = Number(m[3]);
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const effDay = bMonth === 2 && bDay === 29 && !leap ? 28 : bDay;
  return month === bMonth && day === effDay;
}

/** Is today (UTC) the contact's birthday? */
function isBirthdayToday(dateOfBirth, now = new Date()) {
  return isBirthdayOn(dateOfBirth, { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1, day: now.getUTCDate() });
}

const pad2 = (n) => String(n).padStart(2, "0");

/**
 * The local calendar dates whose `hour`:00 (in `timeZone`) falls inside [fromMs, toMs). The daily birthday sweep uses
 * it to queue each sub-account's birthday runs for 9:00 in that sub-account's own time zone.
 * Returns [{ year, month, day, date: "YYYY-MM-DD", at: epoch ms }].
 */
function localTimesInRange(timeZone, fromMs, toMs, hour = 9) {
  const tz = validTimeZone(timeZone) ? timeZone : "UTC";
  const start = zonedParts(fromMs, tz);
  const out = [];
  for (let i = -1; i <= 2; i++) {
    const d = new Date(Date.UTC(start.year, start.month - 1, start.day + i));
    const year = d.getUTCFullYear();
    const month = d.getUTCMonth() + 1;
    const day = d.getUTCDate();
    const at = zonedTimeToUtc(year, month, day, hour, 0, tz);
    if (at >= fromMs && at < toMs) out.push({ year, month, day, date: `${year}-${pad2(month)}-${pad2(day)}`, at });
  }
  return out;
}

// ---- Transient send failures -------------------------------------------------

const RETRYABLE_CODES = new Set(["resource-exhausted", "unavailable", "deadline-exceeded", "aborted", 4, 8, 10, 14, 20429]);
const RETRYABLE_MESSAGE = /too many requests|rate.?limit|timed? ?out|temporarily unavailable|service unavailable|bad gateway|gateway time-?out|internal server error|econnreset|econnrefused|etimedout|eai_again|socket hang up|network error|fetch failed|\b(?:http|status|code)\s*:?\s*(?:429|5\d\d)\b/i;

/**
 * Is this error worth retrying later (rate limits, provider 429 / 5xx, timeouts, network blips, Firestore
 * contention)? Our own step failures are permanent unless they were marked `retryable` (webhook 429 / 5xx).
 */
function isRetryableError(err) {
  if (!err) return false;
  if (typeof err.retryable === "boolean") return err.retryable;
  if (err.isStepFailure) return false;
  if (RETRYABLE_CODES.has(err.code)) return true;
  const status = Number(err.status ?? err.statusCode ?? err.response?.status);
  if (status === 429 || (status >= 500 && status <= 599)) return true;
  return RETRYABLE_MESSAGE.test(String(err.message || ""));
}

function flattenStepTree(steps, out = []) {
  for (const s of Array.isArray(steps) ? steps : []) {
    if (!s || typeof s !== "object") continue;
    out.push(s);
    if (s.kind === STEP_KINDS.IF_ELSE) {
      for (const b of Array.isArray(s.branches) ? s.branches : []) flattenStepTree(b?.steps, out);
      flattenStepTree(s.else_steps, out);
    }
  }
  return out;
}

/** Does the workflow need a contact? Yes, unless every action works on the opportunity itself (CONTACTLESS_ACTIONS). */
function workflowNeedsContact(automation) {
  return flattenStepTree(getSteps(automation)).some((s) => s.kind === STEP_KINDS.ACTION && !CONTACTLESS_ACTIONS.has(s.type));
}

/** Does any filter, condition or step of the workflow read the opportunity (opportunity.* fields / merge tags)? */
function usesOpportunity(automation) {
  const parts = [automation?.conditions, getSteps(automation), ...getTriggers(automation).map((t) => t.conditions)];
  return /opportunity\./.test(JSON.stringify(parts));
}

/** Which trigger of this workflow (if any) accepts the event, with its own filters applied. */
function findMatchingTrigger(automation, event, ctx) {
  for (const trigger of getTriggers(automation)) {
    if (!triggerMatches(trigger, event, ctx)) continue;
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
  CONTACTLESS_ACTIONS,
  OPERATORS,
  CONTACT_WATCHED_FIELDS,
  UPDATABLE_CONTACT_FIELDS,
  normalizeTags,
  applyTagChange,
  isAutomationWrite,
  recordWriteSource,
  MAX_AUTOMATION_HOPS,
  automationHops,
  dealOwner,
  dealChangedFields,
  detectContactEvents,
  detectDealEvents,
  daysInStage,
  staleMarker,
  staleOpportunityEvent,
  detectAppointmentEvents,
  detectActivityEvents,
  detectLinkClickEvents,
  detectFormSubmissionEvents,
  detectCampaignRecipientEvents,
  detectPaymentEvents,
  detectInvoiceEvents,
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
  chooseSplitBranch,
  splitRemainder,
  FORMATTER_OPS,
  applyFormatter,
  goalsAhead,
  goalMet,
  inTimeWindow,
  nextWindowOpen,
  windowActive,
  validTimeZone,
  zonedParts,
  tzOffsetMs,
  zonedTimeToUtc,
  isBirthdayToday,
  isBirthdayOn,
  localTimesInRange,
  isRetryableError,
  findMatchingTrigger,
  workflowNeedsContact,
  usesOpportunity,
  flattenStepTree,
};
