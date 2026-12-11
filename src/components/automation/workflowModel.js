// i18n-ignore-file: the English labels here are the source text; localizeTexts() (modelText.js) shows them through automation:model
import { EXTRA_TRIGGER_GROUPS, MAX_SCHEDULE_CONTACTS, REPLY_INTENTS, DOCUMENT_KIND_OPTIONS, SCHEDULE_FREQUENCY_OPTIONS, WEEKDAY_OPTIONS, SCHEDULE_AUDIENCES } from "./catalog/extraTriggers.js";
import { localizeTexts, modelText } from "./modelText.js";
/**
 * Workflow builder - pure logic (no React, no Firestore).
 *
 * A workflow document (collection `Automation`) looks like:
 *   {
 *     name, status: "draft" | "active" | "inactive",     // "active" == Published
 *     triggers: [{ id, type, config, conditions?, condition_match? }],
 *     trigger_types: ["contact_created", ...],             // denormalised, lets the backend query
 *     steps: [ action | wait | if_else ... ]               // nested tree, see below
 *     settings: { allow_reenrollment, stop_on_response },
 *     folder_id, sub_account_id, owner_uid, ...
 *   }
 *
 * The backend (functions/src/automation/engine.js) executes exactly this shape.
 * Keep trigger / action type strings and config keys in sync with it - the
 * tests in tests/workflow-builder.test.js check that.
 */

// ---- Option lists ----------------------------------------------------------

export const CONTACT_STATUSES = ["lead", "prospect", "customer", "churned", "unqualified"];
export const OPPORTUNITY_STATUSES = ["open", "won", "lost", "abandoned"];
// "showed" / "invalid": set on the Calendars page (GHL statuses); conditions and the status trigger can test them.
export const APPOINTMENT_STATUSES = ["scheduled", "confirmed", "rescheduled", "completed", "showed", "cancelled", "no_show", "invalid"];
/** Statuses a workflow step can set ("rescheduled" needs a new time, so only the trigger offers it). */
// What the "Update appointment status" step may write (the Firebase runner knows only these; the VPS accepts the same).
export const SETTABLE_APPOINTMENT_STATUSES = APPOINTMENT_STATUSES.filter((st) => !["rescheduled", "showed", "invalid"].includes(st));
/** Channels a contact can reply on (engine.REPLY_CHANNELS): "Customer replied", Wait for reply, Goal "replied". */
export const MESSAGE_CHANNELS = ["sms", "whatsapp", "email", "live_chat", "facebook", "instagram"];
export const REPLY_CHANNEL_OPTIONS = [
  { value: "sms", label: "SMS" },
  { value: "whatsapp", label: "WhatsApp" },
  { value: "email", label: "Email" },
  { value: "live_chat", label: "Chat" },
  { value: "facebook", label: "Facebook" },
  { value: "instagram", label: "Instagram" },
];
/** "Send social / chat message" channels (runner.resolveChatChannel). */
export const CHAT_MESSAGE_CHANNELS = [
  { value: "auto", label: "Automatic (the channel the contact last wrote on)" },
  { value: "live_chat", label: "Website chat" },
  { value: "facebook", label: "Facebook Messenger" },
  { value: "instagram", label: "Instagram" },
];
/** Longest Send social / chat message (Facebook / Instagram / chat widget limit, channels.deliverOutbound). */
export const MAX_CHAT_MESSAGE = 2000;
export const WAIT_UNITS = ["minutes", "hours", "days", "weeks"];
export const WAIT_UNIT_MS = { minutes: 60000, hours: 3600000, days: 86400000, weeks: 604800000 };
/** The longest a contact can be held in one Wait step (same limit as the engine). */
export const MAX_WAIT_DAYS = 365;
/** More steps than this make a workflow hard to follow and slow to run: split it with "Add to workflow". */
export const MAX_STEPS = 200;

export const STANDARD_CONTACT_FIELDS = [
  { value: "first_name", label: "First name" },
  { value: "last_name", label: "Last name" },
  { value: "email", label: "Email" },
  { value: "phone", label: "Phone" },
  { value: "company", label: "Company" },
  { value: "job_title", label: "Job title" },
  { value: "status", label: "Status" },
  { value: "source", label: "Lead source" },
];

/**
 * Standard fields the "Update contact field" action (and Math & formatter, webhook response mapping) may write - the
 * same list as CONTACT_WRITABLE_FIELDS in the backend (functions/src/automation/actions/types.js).
 */
export const UPDATABLE_FIELDS = [
  { value: "first_name", label: "First name" },
  { value: "last_name", label: "Last name" },
  { value: "email", label: "Email" },
  { value: "phone", label: "Phone" },
  { value: "date_of_birth", label: "Date of birth" },
  { value: "address", label: "Street address" },
  { value: "city", label: "City" },
  { value: "state", label: "State / region" },
  { value: "postal_code", label: "Postal code" },
  { value: "country", label: "Country" },
  { value: "website", label: "Website" },
  { value: "timezone", label: "Time zone" },
  { value: "source", label: "Lead source" },
  { value: "status", label: "Status" },
  { value: "company", label: "Company" },
  { value: "job_title", label: "Job title" },
];

export const CONDITION_OPERATORS = [
  { value: "equals", label: "is", needsValue: true },
  { value: "not_equals", label: "is not", needsValue: true },
  { value: "contains", label: "contains", needsValue: true },
  { value: "not_contains", label: "does not contain", needsValue: true },
  { value: "starts_with", label: "starts with", needsValue: true },
  { value: "has_tag", label: "has tag", needsValue: true },
  { value: "not_has_tag", label: "does not have tag", needsValue: true },
  { value: "is_not_empty", label: "is not empty", needsValue: false },
  { value: "is_empty", label: "is empty", needsValue: false },
  { value: "greater_than", label: "is greater than", needsValue: true, valueKind: "number" },
  { value: "less_than", label: "is less than", needsValue: true, valueKind: "number" },
  // Numbers (numeric custom fields, opportunity value)
  { value: "number_equals", label: "equals", needsValue: true, valueKind: "number" },
  { value: "greater_or_equal", label: "is at least", needsValue: true, valueKind: "number" },
  { value: "less_or_equal", label: "is at most", needsValue: true, valueKind: "number" },
  // Dates: calendar days in the sub-account's time zone (engine.evaluateDateCondition)
  { value: "date_before", label: "is before", needsValue: true, valueKind: "date" },
  { value: "date_after", label: "is after", needsValue: true, valueKind: "date" },
  { value: "date_on", label: "is on", needsValue: true, valueKind: "date" },
  { value: "within_last_days", label: "is in the last … days", needsValue: true, valueKind: "days" },
  { value: "within_next_days", label: "is in the next … days", needsValue: true, valueKind: "days" },
  // "Is in workflow": value = a workflow id, or "any"
  { value: "is_in_workflow", label: "is in workflow", needsValue: true },
  { value: "not_in_workflow", label: "is not in workflow", needsValue: true },
];

/** Operators by value type (custom fields use their field type: text / number / date). */
export const DATE_CONDITION_OPERATORS = ["date_on", "date_before", "date_after", "within_last_days", "within_next_days", "is_empty", "is_not_empty"];
export const NUMBER_CONDITION_OPERATORS = ["number_equals", "greater_than", "less_than", "greater_or_equal", "less_or_equal", "is_empty", "is_not_empty"];

export const CONDITION_FIELDS = [
  { value: "contact.tags", label: "Contact tags", operators: ["has_tag", "not_has_tag", "is_empty", "is_not_empty"] },
  { value: "contact.status", label: "Contact status", operators: ["equals", "not_equals"], options: CONTACT_STATUSES },
  { value: "contact.first_name", label: "First name" },
  { value: "contact.last_name", label: "Last name" },
  { value: "contact.email", label: "Email" },
  { value: "contact.phone", label: "Phone" },
  { value: "contact.company", label: "Company" },
  { value: "contact.job_title", label: "Job title" },
  { value: "contact.source", label: "Lead source" },
  { value: "contact.date_of_birth", label: "Date of birth", operators: DATE_CONDITION_OPERATORS, inputType: "date" },
  { value: "contact.date_added", label: "Date added", operators: DATE_CONDITION_OPERATORS, inputType: "date" },
  // value = team member uid (contacts saved before the picker may hold an email or a name; resolveStaffMember matches those)
  { value: "contact.assigned_to", label: "Assigned user", operators: ["equals", "not_equals", "is_empty", "is_not_empty"], optionsFrom: "staff" },
  // The workflows the contact is running / waiting in right now (value = workflow id, or "any").
  { value: "contact.workflows", label: "Workflows", operators: ["is_in_workflow", "not_in_workflow"], optionsFrom: "workflows" },
  // Opportunity: the opportunity that started the workflow (or that a Create / update opportunity step wrote), else
  // the contact's latest one. Same paths the backend engine resolves (engine.js OPPORTUNITY_FIELDS).
  //   optionsFrom: "pipelines" (value = pipeline id) | "stages" (value = stage name, any pipeline) | "staff" (value = uid)
  { value: "opportunity.status", label: "Opportunity status", group: "Opportunity", operators: ["equals", "not_equals"], options: OPPORTUNITY_STATUSES },
  { value: "opportunity.pipeline", label: "Opportunity pipeline", group: "Opportunity", operators: ["equals", "not_equals"], optionsFrom: "pipelines" },
  { value: "opportunity.stage", label: "Opportunity stage", group: "Opportunity", operators: ["equals", "not_equals"], optionsFrom: "stages" },
  { value: "opportunity.value", label: "Opportunity value", group: "Opportunity", operators: ["greater_than", "less_than", "greater_or_equal", "less_or_equal", "equals", "not_equals", "is_empty", "is_not_empty"], inputType: "number" },
  { value: "opportunity.owner", label: "Opportunity owner", group: "Opportunity", operators: ["equals", "not_equals", "is_empty", "is_not_empty"], optionsFrom: "staff" },
  { value: "opportunity.source", label: "Opportunity source", group: "Opportunity" },
  { value: "opportunity.tags", label: "Opportunity tags", group: "Opportunity", operators: ["has_tag", "not_has_tag", "is_empty", "is_not_empty"] },
  // Appointment: the appointment that started the workflow (appointment triggers).
  { value: "appointment.status", label: "Appointment status", group: "Appointment", operators: ["equals", "not_equals"], options: APPOINTMENT_STATUSES },
  { value: "appointment.calendar", label: "Appointment calendar", group: "Appointment", operators: ["equals", "not_equals", "is_empty", "is_not_empty"], optionsFrom: "calendars" },
  { value: "appointment.start_time", label: "Appointment start time", group: "Appointment", operators: DATE_CONDITION_OPERATORS, inputType: "date" },
  { value: "workflow.last_wait_result", label: "Result of last Wait (reply / click / event)", group: "Workflow", operators: ["equals", "not_equals"], options: ["replied", "clicked", "event", "timeout"], ifElseOnly: true },
];

/** If / Else, filters and goals may nest AND / OR groups up to this many levels (the top list counts: same as the engine). */
export const MAX_CONDITION_DEPTH = 3;

/** A nested condition group: { kind: "group", match: "all" | "any", conditions: [...] }. */
export const isConditionGroup = (c) => Boolean(c) && typeof c === "object" && (c.kind === "group" || (!c.field && Array.isArray(c.conditions)));

export function newConditionGroup() {
  return { kind: "group", match: "any", conditions: [{ field: "contact.tags", operator: "has_tag", value: "" }] };
}

/** Rows that say something (complete rows, and groups holding at least one at any depth) - same rule as engine.realConditions. */
export function realConditions(list, depth = 1) {
  if (depth > 10) return [];
  return (Array.isArray(list) ? list : []).filter((c) => (isConditionGroup(c)
    ? realConditions(c.conditions, depth + 1).length > 0
    : Boolean(c && c.field && c.operator)));
}

/** Every condition row in a list, groups flattened (for counting / reference checks). */
export function conditionRows(list) {
  return (Array.isArray(list) ? list : []).flatMap((c) => (isConditionGroup(c) ? conditionRows(c.conditions) : c ? [c] : []));
}

/** "Opportunity changed" trigger: which change to react to (engine.dealChangedFields names). */
export const OPPORTUNITY_CHANGE_FIELDS = [
  { value: "", label: "Any change" },
  { value: "title", label: "Name" },
  { value: "value", label: "Value" },
  { value: "owner", label: "Owner" },
  { value: "status", label: "Status" },
  { value: "stage", label: "Stage" },
  { value: "pipeline", label: "Pipeline" },
  { value: "source", label: "Source" },
  { value: "tags", label: "Tags" },
  { value: "close_date", label: "Close date" },
  { value: "lost_reason", label: "Lost reason" },
  { value: "followers", label: "Followers" },
  { value: "custom_fields", label: "Any custom field" },
];

/** Owner choice of the opportunity steps meaning "the contact's assigned user" (otherwise a team member uid). */
export const CONTACT_OWNER = "contact_owner";

const TEXT_OPERATORS = ["equals", "not_equals", "contains", "not_contains", "starts_with", "is_empty", "is_not_empty"];

/** Operations of the "Math & formatter" action (same list as FORMATTER_OPS in the backend engine). */
export const FORMATTER_OPERATIONS = [
  { value: "number_add", label: "Number: add", group: "Number", needsOperand: true, operandLabel: "Add" },
  { value: "number_subtract", label: "Number: subtract", group: "Number", needsOperand: true, operandLabel: "Subtract" },
  { value: "number_multiply", label: "Number: multiply", group: "Number", needsOperand: true, operandLabel: "Multiply by" },
  { value: "number_divide", label: "Number: divide", group: "Number", needsOperand: true, operandLabel: "Divide by" },
  { value: "number_round", label: "Number: round", group: "Number", needsOperand: false },
  { value: "date_add_days", label: "Date: add days", group: "Date", needsOperand: true, operandLabel: "Days to add (negative to subtract)", inputOptional: true },
  { value: "date_format", label: "Date: format", group: "Date", needsOperand: true, operandLabel: "Format", operandOptions: ["YYYY-MM-DD", "DD/MM/YYYY", "MM/DD/YYYY", "iso"] },
  { value: "text_upper", label: "Text: UPPERCASE", group: "Text", needsOperand: false },
  { value: "text_lower", label: "Text: lowercase", group: "Text", needsOperand: false },
  { value: "text_title", label: "Text: Title Case", group: "Text", needsOperand: false },
  { value: "text_trim", label: "Text: trim spaces", group: "Text", needsOperand: false },
  { value: "text_first_word", label: "Text: first word", group: "Text", needsOperand: false },
  { value: "text_replace", label: "Text: find and replace", group: "Text", needsOperand: true, operandLabel: "Find" },
];

export const DND_CHANNELS = [
  { value: "all", label: "All channels" }, { value: "sms", label: "SMS" }, { value: "email", label: "Email" },
  { value: "calls", label: "Calls" }, { value: "inbound", label: "Inbound calls & SMS" }, { value: "whatsapp", label: "WhatsApp" },
  { value: "live_chat", label: "Website chat" }, { value: "facebook", label: "Facebook" }, { value: "instagram", label: "Instagram" },
];

/**
 * The field definition for a condition path: built-in fields, else a contact custom field
 * ("contact.custom_fields.<id>", typed from `customFields` [{ id, name, type: "text" | "number" | "date" }]).
 */
export function conditionFieldDef(field, customFields = []) {
  const builtIn = CONDITION_FIELDS.find((f) => f.value === field);
  if (builtIn) return builtIn;
  const m = /^contact\.custom_fields\.(.+)$/.exec(String(field || ""));
  if (!m) return null;
  const cf = (customFields || []).find((f) => f.id === m[1]);
  const type = String(cf?.type || "").toLowerCase();
  const inputType = type === "date" ? "date" : type === "number" ? "number" : undefined;
  return {
    value: field, label: cf ? `${modelText("Custom")}: ${cf.name}` : modelText("Custom field"), custom: true, inputType,
    operators: inputType === "date" ? DATE_CONDITION_OPERATORS : inputType === "number" ? [...NUMBER_CONDITION_OPERATORS, "equals", "not_equals"] : undefined,
  };
}

export function operatorsForField(field, customFields = []) {
  const def = conditionFieldDef(field, customFields);
  const allowed = def?.operators || TEXT_OPERATORS;
  return CONDITION_OPERATORS.filter((o) => allowed.includes(o.value));
}

export function operatorNeedsValue(operator) {
  return CONDITION_OPERATORS.find((o) => o.value === operator)?.needsValue !== false;
}

/** What a condition's value must be: "number" | "date" | "days" | "" (text / choice). */
export const operatorValueKind = (operator) => CONDITION_OPERATORS.find((o) => o.value === operator)?.valueKind || "";

// ---- Trigger catalog -------------------------------------------------------
//
// `fields` describe the config form. kinds:
//   select   -> options: [{value,label}] (empty value = "any")
//   text / contact_field / tag / pipeline / stage
// Only triggers the backend can really observe are listed.

const anyOption = { value: "", label: "Any" };
/** Appointment.type values (calendarBooking.js writes meeting / call / in_person). */
const APPOINTMENT_TYPES = [{ value: "meeting", label: "Meeting" }, { value: "call", label: "Phone call" }, { value: "in_person", label: "In person" }];
/** Email engagement filters: one campaign, one workflow's emails, or one kind of email (engine: campaign_id / workflow_id / source). */
const EMAIL_FILTER_FIELDS = [
  { key: "campaign_id", kind: "campaign", label: "Campaign (leave empty for any)" },
  { key: "workflow_id", kind: "workflow", label: "Sent by workflow (leave empty for any)" },
  { key: "source", kind: "select", label: "Kind of email", options: [{ value: "", label: "Any email" }, { value: "campaign", label: "Campaigns" }, { value: "bulk", label: "Bulk emails" }, { value: "workflow", label: "Workflow emails" }] },
];
const toOptions = (list) => list.map((v) => ({ value: v, label: v.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()) }));

const BASE_TRIGGER_CATALOG = [
  {
    group: "Contact",
    items: [
      { type: "contact_created", label: "Contact created", icon: "UserPlus", desc: "Runs when a new contact is added to this sub-account.", fields: [] },
      { type: "contact_updated", label: "Contact changed", icon: "Users", desc: "Runs when any field or tag of a contact changes.", fields: [] },
      {
        type: "contact_field_changed", label: "Contact field changed", icon: "PenLine", desc: "Runs when one specific contact field changes.",
        fields: [{ key: "field", kind: "contact_field", label: "Field", required: true }],
      },
      {
        type: "contact_status_changed", label: "Contact status changed", icon: "Flag", desc: "Runs when the contact's lifecycle status changes.",
        fields: [
          { key: "from", kind: "select", label: "Changed from", options: [anyOption, ...toOptions(CONTACT_STATUSES)] },
          { key: "to", kind: "select", label: "Changed to", options: [anyOption, ...toOptions(CONTACT_STATUSES)] },
        ],
      },
      { type: "tag_added", label: "Contact tag added", icon: "Tag", desc: "Runs when a tag is added to a contact.", fields: [{ key: "tag", kind: "tag", label: "Tag (leave empty for any tag)" }] },
      { type: "tag_removed", label: "Contact tag removed", icon: "Tag", desc: "Runs when a tag is removed from a contact.", fields: [{ key: "tag", kind: "tag", label: "Tag (leave empty for any tag)" }] },
      {
        type: "contact_dnd", label: "Contact DND", icon: "BellOff", desc: "Runs when Do Not Disturb is switched on or off for a contact.",
        fields: [
          { key: "channel", kind: "select", label: "Channel", options: [anyOption, ...DND_CHANNELS] },
          { key: "state", kind: "select", label: "Changed to", options: [{ value: "", label: "On or off" }, { value: "on", label: "On" }, { value: "off", label: "Off" }] },
        ],
      },
      {
        type: "birthday_reminder", label: "Birthday reminder", icon: "Cake",
        desc: "Runs once a year on the contact's birthday - or a few days before it - at the time you pick in your sub-account's time zone (9:00 by default).",
        fields: [
          { key: "days_before", kind: "number", label: "Days before the birthday (0 = on the day)", placeholder: "0", min: 0 },
          { key: "time", kind: "time", label: "Time of day" },
        ],
      },
    ],
  },
  {
    group: "Tasks",
    items: [
      {
        type: "task_added", label: "Task added", icon: "ListPlus", desc: "Runs when someone adds a task to a contact. Tasks created by workflows don't trigger workflows.",
        fields: [{ key: "assigned_to", kind: "staff", label: "Assigned to" }, { key: "keywords", kind: "keywords", label: "Only when the title mentions (optional)" }],
      },
      {
        type: "task_completed", label: "Task completed", icon: "CheckCheck", desc: "Runs when a contact's task is marked completed (older task lists included).",
        fields: [{ key: "assigned_to", kind: "staff", label: "Assigned to" }, { key: "keywords", kind: "keywords", label: "Only when the title mentions (optional)" }],
      },
    ],
  },
  {
    group: "Opportunities",
    items: [
      { type: "opportunity_created", label: "Opportunity created", icon: "Briefcase", desc: "Runs when a deal is added to a pipeline.", fields: [{ key: "pipeline_id", kind: "pipeline", label: "Pipeline" }] },
      {
        type: "opportunity_stage_changed", label: "Pipeline stage changed", icon: "GitBranch", desc: "Runs when a deal moves to another stage, or to another pipeline.",
        fields: [
          { key: "pipeline_id", kind: "pipeline", label: "Pipeline" },
          { key: "from_stage", kind: "stage", idKey: "from_stage_id", label: "Moved from stage" },
          { key: "stage", kind: "stage", label: "Moved to stage" },
        ],
      },
      {
        type: "opportunity_status_changed", label: "Opportunity status changed", icon: "Trophy", desc: "Runs when a deal is marked open, won, lost or abandoned.",
        fields: [{ key: "pipeline_id", kind: "pipeline", label: "Pipeline" }, { key: "status", kind: "select", label: "New status", options: [anyOption, ...toOptions(OPPORTUNITY_STATUSES)] }],
      },
      {
        type: "opportunity_changed", label: "Opportunity changed", icon: "PenLine", desc: "Runs when something on a deal changes - anything, or only the field you pick (value, owner, status, stage, a custom field...).",
        fields: [{ key: "pipeline_id", kind: "pipeline", label: "Pipeline" }, { key: "field", kind: "opportunity_field", label: "What changed" }],
      },
      {
        type: "opportunity_assigned", label: "Opportunity assigned", icon: "UserCog", desc: "Runs when a deal gets a new owner.",
        fields: [{ key: "pipeline_id", kind: "pipeline", label: "Pipeline" }, { key: "owner_id", kind: "staff", label: "Assigned to" }],
      },
      {
        type: "opportunity_stale", label: "Stale opportunity", icon: "Clock",
        desc: "Runs once when an open deal has stayed in the same stage for the number of days you set (checked daily at 04:00 UTC). It runs again if the deal moves and gets stuck again.",
        fields: [
          { key: "days", kind: "number", label: "Days in the same stage", placeholder: "e.g. 7", min: 1 },
          { key: "pipeline_id", kind: "pipeline", label: "Pipeline" },
          { key: "stage", kind: "stage", label: "Stage" },
        ],
      },
      { type: "opportunity_deleted", label: "Opportunity deleted", icon: "Delete", desc: "Runs when a deal is deleted. The steps run for the deal's contact.", fields: [{ key: "pipeline_id", kind: "pipeline", label: "Pipeline" }] },
    ],
  },
  {
    group: "Appointments",
    items: [
      {
        type: "appointment_created", label: "Appointment booked", icon: "CalendarPlus", desc: "Runs when an appointment is scheduled.",
        fields: [
          { key: "calendar_id", kind: "calendar", label: "Calendar" },
          { key: "appointment_type", kind: "select", label: "Appointment type", options: [anyOption, ...APPOINTMENT_TYPES] },
        ],
      },
      {
        type: "appointment_status_changed", label: "Appointment status changed", icon: "CalendarCheck", desc: "Runs when an appointment is confirmed, rescheduled, completed, cancelled or marked no-show.",
        fields: [
          { key: "status", kind: "select", label: "New status", options: [anyOption, ...toOptions(APPOINTMENT_STATUSES)] },
          { key: "calendar_id", kind: "calendar", label: "Calendar" },
          { key: "appointment_type", kind: "select", label: "Appointment type", options: [anyOption, ...APPOINTMENT_TYPES] },
        ],
      },
    ],
  },
  {
    group: "Conversations",
    items: [
      {
        type: "inbound_message_received", label: "Customer replied", icon: "MessageSquare", desc: "Runs when a contact sends an SMS, WhatsApp, email, website chat, Facebook or Instagram message.",
        fields: [
          { key: "channel", kind: "select", label: "Channel", options: [anyOption, ...REPLY_CHANNEL_OPTIONS] },
          { key: "keywords", kind: "keywords", label: "Only when the message contains (optional)" },
          { key: "intent", kind: "select", label: "Reply type", options: REPLY_INTENTS },
          { key: "exclude_opt_out", kind: "toggle", label: "Ignore opt-out messages (STOP, unsubscribe)" },
        ],
        defaults: { exclude_opt_out: true },
      },
      {
        type: "call_missed", label: "Call missed", icon: "PhoneMissed", desc: "Runs when a call with the contact is not answered.",
        fields: [{ key: "direction", kind: "select", label: "Direction", options: [anyOption, { value: "inbound", label: "Inbound" }, { value: "outbound", label: "Outbound" }] }],
      },
      {
        type: "call_completed", label: "Call completed", icon: "PhoneCall", desc: "Runs when a call with the contact ends after being answered.",
        fields: [
          { key: "direction", kind: "select", label: "Direction", options: [anyOption, { value: "inbound", label: "Inbound" }, { value: "outbound", label: "Outbound" }] },
          { key: "min_duration_seconds", kind: "number", label: "Minimum length in seconds (optional)" },
        ],
      },
    ],
  },
  {
    group: "Forms",
    items: [
      {
        type: "form_submitted", label: "Form submitted", icon: "FileText", desc: "Runs when a contact submits one of your forms (Sites → Forms).",
        fields: [
          { key: "form_id", kind: "form", label: "Form (leave empty for any form)" },
          { key: "answer_field", kind: "form_answer", label: "Only when an answer is (optional)" },
        ],
      },
    ],
  },
  {
    group: "Payments",
    items: [
      {
        type: "payment_received", label: "Payment received", icon: "CreditCard", desc: "Runs when a payment from the contact succeeds (matched by the payer's email).",
        fields: [
          { key: "source", kind: "select", label: "Paid through", options: [anyOption, { value: "link", label: "Payment link" }, { value: "invoice", label: "Invoice" }] },
          { key: "min_amount", kind: "number", label: "Minimum amount (optional)" },
          { key: "max_amount", kind: "number", label: "Maximum amount (optional)", placeholder: "No maximum" },
        ],
      },
      {
        type: "invoice_paid", label: "Invoice paid", icon: "Receipt", desc: "Runs when one of the contact's invoices is marked paid.",
        fields: [{ key: "min_amount", kind: "number", label: "Minimum amount (optional)" }, { key: "max_amount", kind: "number", label: "Maximum amount (optional)", placeholder: "No maximum" }],
      },
    ],
  },
  {
    group: "Marketing",
    items: [
      {
        type: "trigger_link_clicked", label: "Trigger link clicked", icon: "MousePointerClick",
        desc: "Runs when a contact clicks one of your Trigger Links (Marketing → Trigger Links) in an email, SMS or workflow message.",
        fields: [{ key: "link_id", kind: "trigger_link", label: "Trigger link", required: true }],
      },
      { type: "email_opened", label: "Email opened", icon: "MailOpen", desc: "Runs the first time a contact opens a campaign, bulk or workflow email.", fields: EMAIL_FILTER_FIELDS },
      { type: "email_clicked", label: "Email link clicked", icon: "MousePointerClick", desc: "Runs the first time a contact clicks a link in a campaign, bulk or workflow email.", fields: EMAIL_FILTER_FIELDS },
      { type: "email_bounced", label: "Email bounced", icon: "MailX", desc: "Runs when an email to the contact bounces.", fields: EMAIL_FILTER_FIELDS },
    ],
  },
  {
    group: "Events",
    items: [
      {
        type: "inbound_webhook", label: "Inbound webhook", icon: "Webhook",
        desc: "Runs when another system POSTs to this workflow's unique URL. The contact is created (or matched) from the posted data. Use {{trigger.body.<key>}} in messages to show posted values.",
        // config.mapping [{ key, field, mode }] + match_key / match_field (external id): see engine.mapWebhookFields.
        fields: [{ key: "mapping", kind: "webhook_mapping", label: "Map posted fields to contact fields" }],
        special: "webhook",
      },
    ],
  },
];

/** Built-in triggers plus catalog/extraTriggers.js (same group name → appended to that group). */
function mergeTriggerGroups(base, extra) {
  const out = base.map((g) => ({ ...g, items: [...g.items] }));
  for (const g of extra || []) {
    const hit = out.find((x) => x.group === g.group);
    if (hit) hit.items.push(...(g.items || []));
    else out.push({ ...g, items: [...(g.items || [])] });
  }
  return out;
}
export const TRIGGER_CATALOG = mergeTriggerGroups(BASE_TRIGGER_CATALOG, EXTRA_TRIGGER_GROUPS);

export const TRIGGER_BY_TYPE = Object.fromEntries(TRIGGER_CATALOG.flatMap((g) => g.items.map((t) => [t.type, t])));

/** "Every day at 09:00" / "Every Mon, Thu at 08:30" / "Every month on day 1 at 09:00". */
export function describeSchedule(c = {}) {
  const at = /^\d{1,2}:\d{2}$/.test(String(c.time || "")) ? ` at ${c.time}` : "";
  if (c.frequency === "daily") return `Every day${at}`;
  if (c.frequency === "weekly") {
    const days = (Array.isArray(c.weekdays) ? c.weekdays : []).map(Number).sort().map((d) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d]).filter(Boolean);
    return days.length ? `Every ${days.join(", ")}${at}` : "Choose the days";
  }
  if (c.frequency === "monthly") return c.month_day ? `Every month on day ${c.month_day}${at}` : "Choose the day of the month";
  return "";
}

// ---- Goal events -------------------------------------------------------------
//
// The Goal step's "goal is reached when ...": the classic condition list (goal_type "conditions") or one of these
// events. Same types and filter keys as the backend (engine.GOAL_EVENT_TYPES / goalMatches); empty filters = any.

export const GOAL_EVENT_OPTIONS = [
  { value: "conditions", label: "The contact matches conditions", filters: [] },
  { value: "tag_added", label: "A tag is added", filters: [{ key: "tag", kind: "tag", label: "Tag (leave empty for any tag)" }] },
  { value: "email_opened", label: "An email is opened", filters: [{ key: "campaign_id", kind: "campaign", label: "Campaign (leave empty for any)" }, { key: "workflow_id", kind: "workflow", label: "Sent by workflow (leave empty for any)" }] },
  { value: "email_clicked", label: "A link in an email is clicked", filters: [{ key: "campaign_id", kind: "campaign", label: "Campaign (leave empty for any)" }, { key: "workflow_id", kind: "workflow", label: "Sent by workflow (leave empty for any)" }] },
  { value: "appointment_booked", label: "An appointment is booked", filters: [{ key: "calendar_id", kind: "calendar", label: "Calendar (leave empty for any)" }] },
  { value: "replied", label: "The contact replies", filters: [{ key: "channel", kind: "select", label: "Channel", options: [anyOption, ...REPLY_CHANNEL_OPTIONS] }] },
  { value: "form_submitted", label: "A form is submitted", filters: [{ key: "form_id", kind: "form", label: "Form (leave empty for any form)" }] },
  { value: "opportunity_won", label: "An opportunity is won", filters: [{ key: "pipeline_id", kind: "pipeline", label: "Pipeline (leave empty for any)" }] },
];
export const GOAL_EVENT_BY_TYPE = Object.fromEntries(GOAL_EVENT_OPTIONS.filter((g) => g.value !== "conditions").map((g) => [g.value, g]));

// ---- Step catalog ----------------------------------------------------------

/** "Wait until event": what the contact waits for (actions/flow.js on the backend). */
export const WAIT_EVENTS = [
  { value: "tag_added", label: "A tag is added" },
  { value: "email_opened", label: "An email is opened" },
  { value: "email_clicked", label: "A link in an email is clicked" },
  { value: "appointment_booked", label: "An appointment is booked" },
  { value: "replied", label: "The contact replies" },
  { value: "condition", label: "Conditions become true" },
];
export const WEEKDAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const DRIP_UNITS = ["minutes", "hours", "days"];
export const TASK_TYPES = [
  { value: "task", label: "Task" },
  { value: "call", label: "Manual call (shows in Manual Actions)" },
  { value: "sms", label: "Manual SMS (shows in Manual Actions)" },
];
export const WEBHOOK_METHODS = ["POST", "PUT", "PATCH", "GET", "DELETE"];
const HM_PATTERN = /^([01]?\d|2[0-3]):[0-5]\d$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Actions. `agencyOnly`: only offered to agency owners (the step works only in workflows the agency owner owns).
 * `unavailable`: nothing runs this step yet, so it is never offered (offeredActions); a workflow saved earlier that has
 * one still opens, says so, and can't be published. Same list as UNAVAILABLE_STEPS in server/src/workflows/actions.js.
 * Keep every type in sync with the backend (engine.ACTION_TYPES + functions/src/automation/actions/types.js).
 */
export const ACTION_CATALOG = [
  {
    group: "Communication",
    items: [
      { kind: "action", type: "send_sms", label: "Send SMS", icon: "MessageSquare", desc: "Text the contact - write the message here or use a saved snippet. Pictures from Media Storage go as MMS." },
      { kind: "action", type: "send_email", label: "Send email", icon: "Mail", desc: "Email the contact - write it here or use a template, with attachments from Media Storage." },
      { kind: "action", type: "send_whatsapp", label: "Send WhatsApp", icon: "MessageCircle", desc: "Send a free-form WhatsApp message (Settings → WhatsApp). WhatsApp delivers it only within 24 hours of the contact's last message." },
      { kind: "action", type: "send_whatsapp_template", label: "Send WhatsApp template", icon: "MessageCircle", desc: "Send an approved WhatsApp Business Platform template with its variables filled in - works any time, also outside the 24-hour window." },
      { kind: "action", type: "send_channel_message", label: "Send social / chat message", icon: "MessageCircle", desc: "Reply on website chat, Facebook Messenger or Instagram - on the channel the contact last wrote on, or one you choose." },
      { kind: "action", type: "internal_notification", label: "Send internal notification", icon: "Bell", desc: "Tell team members or the contact's assigned user - by email, SMS or the in-app bell." },
      { kind: "action", type: "send_review_request", label: "Send review request", icon: "Star", desc: "Ask the contact for a review by SMS or email, with your review link (Reputation → Settings)." },
      { kind: "action", type: "send_otp", label: "Send one-time code", icon: "KeyRound", desc: "Text or email the contact a verification code and save it in a custom field.", unavailable: true },
    ],
  },
  {
    group: "Contact",
    items: [
      { kind: "action", type: "create_contact", label: "Create contact", icon: "UserPlus", desc: "Add another contact, or use the one that already has that email or phone number." },
      { kind: "action", type: "find_contact", label: "Find contact", icon: "Search", desc: "Look up a contact by email or phone number." },
      { kind: "action", type: "add_tag", label: "Add tag", icon: "Tag", desc: "Add a tag to the contact." },
      { kind: "action", type: "remove_tag", label: "Remove tag", icon: "Tag", desc: "Remove a tag from the contact." },
      { kind: "action", type: "update_contact_field", label: "Update contact field", icon: "UserCheck", desc: "Change any contact field - name, email, phone, address, status... - or a custom field." },
      { kind: "action", type: "create_task", label: "Create task", icon: "CheckSquare", desc: "Add a task, a manual call or a manual SMS for your team." },
      { kind: "action", type: "add_note", label: "Add note", icon: "StickyNote", desc: "Add an internal note to the contact's timeline." },
      { kind: "action", type: "assign_user", label: "Assign to user", icon: "UserCog", desc: "Assign the contact to a team member, or rotate between several (round robin)." },
      { kind: "action", type: "remove_assigned_user", label: "Remove assigned user", icon: "UserMinus", desc: "Clear the contact's assigned team member." },
      { kind: "action", type: "set_dnd", label: "Update Do Not Disturb", icon: "BellOff", desc: "Turn DND on or off for a channel." },
      { kind: "action", type: "formatter", label: "Math & formatter", icon: "Calculator", desc: "Calculate or reformat a number, date or text and save it to a contact field." },
      { kind: "action", type: "delete_contact", label: "Delete contact", icon: "UserX", desc: "Move the contact to the Recycle Bin and end this workflow for them." },
      { kind: "action", type: "copy_contact", label: "Copy contact to sub-account", icon: "CopyPlus", desc: "Copy the contact into another sub-account of your agency.", agencyOnly: true, unavailable: true },
    ],
  },
  {
    group: "Opportunities & appointments",
    items: [
      { kind: "action", type: "create_update_opportunity", label: "Create / update opportunity", icon: "Briefcase", desc: "Create a deal, or update the contact's deal in that pipeline: stage, status, value, owner and more." },
      { kind: "action", type: "remove_opportunity", label: "Remove opportunity", icon: "Delete", desc: "Delete the contact's deals in a pipeline, or in every pipeline." },
      { kind: "action", type: "assign_opportunity_user", label: "Assign opportunity owner", icon: "UserCog", desc: "Make a team member (or the contact's assigned user) the owner of the deal." },
      { kind: "action", type: "add_opportunity_followers", label: "Add opportunity followers", icon: "UserPlus", desc: "Let team members follow the deal." },
      { kind: "action", type: "remove_opportunity_followers", label: "Remove opportunity followers", icon: "UserMinus", desc: "Stop team members following the deal." },
      { kind: "action", type: "update_appointment_status", label: "Update appointment status", icon: "CalendarCheck", desc: "Confirm, complete, cancel or mark no-show on the contact's appointment." },
    ],
  },
  {
    group: "Payments & memberships",
    items: [
      { kind: "action", type: "send_invoice", label: "Send invoice / text-to-pay", icon: "Receipt", desc: "Create an invoice for the contact and send the payment link by email or SMS.", unavailable: true },
      { kind: "action", type: "membership_access", label: "Membership access", icon: "GraduationCap", desc: "Give the contact access to a course offer, or take it away." },
    ],
  },
  {
    group: "Documents & contracts",
    items: [
      { kind: "action", type: "send_document", label: "Send document / contract", icon: "FileText", desc: "Create a document from one of your templates for the contact and send it for e-signature by email or SMS." },
    ],
  },
  {
    group: "Flow control",
    items: [
      { kind: "wait", type: "wait", label: "Wait", icon: "Clock", desc: "Pause for a time, until a date or a time of day, or until something happens (tag added, email opened, reply...)." },
      { kind: "if_else", type: "if_else", label: "If / Else", icon: "Split", desc: "Send contacts down different paths based on their data." },
      { kind: "if_else", type: "ab_split", label: "A/B split", icon: "Shuffle", desc: "Send a random share of contacts down each path to compare them." },
      { kind: "action", type: "goal_event", label: "Goal event", icon: "Target", desc: "Mark a goal. Waiting contacts skip ahead to it as soon as they reach it." },
      { kind: "go_to", type: "go_to", label: "Go to", icon: "CornerUpLeft", desc: "Jump to another step in this workflow (up to 10 jumps per contact)." },
      { kind: "action", type: "drip", label: "Drip", icon: "Droplets", desc: "Let contacts through in batches - e.g. 10 every hour - in the order they arrive." },
      { kind: "action", type: "end_workflow", label: "End workflow", icon: "OctagonX", desc: "Stop here: the contact leaves this workflow." },
      { kind: "action", type: "add_to_workflow", label: "Add to workflow", icon: "ListPlus", desc: "Enroll the contact in another published workflow." },
      { kind: "action", type: "remove_from_workflow", label: "Remove from workflow", icon: "ListX", desc: "Take the contact out of another workflow (or all) while they are waiting." },
    ],
  },
  {
    group: "AI & internal tools",
    items: [
      { kind: "action", type: "ai_generate", label: "AI: write text", icon: "Sparkles", desc: "Let AI write a message, summary or reply; use it in later steps as {{ai.output}} or save it to a field." },
      { kind: "action", type: "update_custom_value", label: "Update custom value", icon: "Braces", desc: "Change one of this sub-account's custom values (Settings → Custom Values)." },
    ],
  },
  {
    group: "Marketing",
    items: [
      { kind: "action", type: "add_to_campaign", label: "Add to campaign", icon: "Megaphone", desc: "Add the contact to a draft campaign's list, or send them a campaign that already went out.", unavailable: true },
    ],
  },
  {
    group: "Integrations",
    items: [
      { kind: "action", type: "custom_webhook", label: "Webhook", icon: "Webhook", desc: "Call another system (any method, headers, auth, custom body) and save values from its answer." },
      { kind: "action", type: "slack_message", label: "Slack message", icon: "Slack", desc: "Post a message to a Slack channel through an incoming webhook." },
      { kind: "action", type: "google_sheets_row", label: "Add Google Sheets row", icon: "FileSpreadsheet", desc: "Add a row to a Google Sheet through a small Apps Script web app." },
    ],
  },
];

export const STEP_BY_TYPE = Object.fromEntries(ACTION_CATALOG.flatMap((g) => g.items.map((s) => [s.type, s])));

/** Is this a step nothing can run yet (kept only so a workflow saved earlier still opens)? */
export const isUnavailableStep = (step) => step?.kind === "action" && Boolean(STEP_BY_TYPE[step.type]?.unavailable);

/** The actions the step picker offers. */
export function offeredActions({ agencyLevel = false } = {}) {
  return ACTION_CATALOG.map((g) => ({ ...g, items: g.items.filter((i) => !i.unavailable && (agencyLevel || !i.agencyOnly)) })).filter((g) => g.items.length);
}

/**
 * What a workflow needs to be set up before it works: { texts, calls, webhooks }. The builder warns (it doesn't block)
 * when one of them isn't there yet.
 */
export function workflowNeeds(workflow) {
  const out = { texts: false, calls: false, webhooks: false };
  for (const s of flattenSteps(workflow?.steps || [])) {
    if (s.kind !== "action") continue;
    const c = s.config || {};
    if (s.type === "send_sms") out.texts = true;
    else if (s.type === "internal_notification") out.texts = out.texts || Boolean(c.channels?.sms);
    else if (s.type === "send_review_request") out.texts = out.texts || c.channel === "sms";
    else if (s.type === "send_document") out.texts = out.texts || c.channel === "sms" || c.channel === "both";
    else if (s.type === "create_task") { out.texts = out.texts || c.task_type === "sms"; out.calls = out.calls || c.task_type === "call"; }
    else if (s.type === "custom_webhook") out.webhooks = true;
  }
  return out;
}

// ---- ids ------------------------------------------------------------------

let counter = 0;
export function newId(prefix = "n") {
  counter += 1;
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}${counter.toString(36)}${rand}`;
}

export function newWebhookSecret() {
  const bytes = new Uint8Array(18);
  (globalThis.crypto || { getRandomValues: (a) => a.map(() => Math.floor(Math.random() * 256)) }).getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function buildWebhookUrl(baseUrl, workflowId, secret) {
  // POST /v1/hooks/workflows/:automationId/:secret on the VPS API (server/src/workflows/routes.js workflowHookRoutes)
  return `${String(baseUrl).replace(/\/$/, "")}/v1/hooks/workflows/${workflowId}/${secret}`;
}

// ---- Creating things ------------------------------------------------------

export function createTrigger(type) {
  const def = TRIGGER_BY_TYPE[type];
  if (!def) throw new Error(`Unknown trigger "${type}"`);
  const config = def.defaults ? JSON.parse(JSON.stringify(def.defaults)) : {};
  if (def.special === "webhook") config.webhook_secret = newWebhookSecret();
  return { id: newId("trg"), type, config, conditions: [], condition_match: "all" };
}

export function createStep(type) {
  const def = STEP_BY_TYPE[type];
  if (!def) throw new Error(`Unknown step "${type}"`);
  const id = newId("stp");
  if (def.kind === "wait") return { id, kind: "wait", config: { mode: "duration", amount: 1, unit: "days" } };
  if (def.kind === "go_to") return { id, kind: "go_to", config: { target_step_id: "" } };
  if (def.kind === "if_else" && type === "ab_split") {
    return {
      id, kind: "if_else", type: "ab_split", split: true, name: "A/B split",
      branches: [{ id: newId("brn"), name: "Path A", percent: "", match: "all", conditions: [], steps: [] }],
      else_steps: [],
    };
  }
  if (def.kind === "if_else") {
    return {
      id, kind: "if_else", name: "If / Else",
      branches: [{ id: newId("brn"), name: "Branch 1", match: "all", conditions: [{ field: "contact.tags", operator: "has_tag", value: "" }], steps: [] }],
      else_steps: [],
    };
  }
  const config = {};
  // New Send SMS / email / WhatsApp steps start in the inline composer (older steps only have template_id).
  if (type === "send_sms") Object.assign(config, { mode: "inline", body: "", template_id: "", from: "", attachments: [] });
  if (type === "send_whatsapp") Object.assign(config, { mode: "inline", body: "", template_id: "", attachments: [] });
  if (type === "send_whatsapp_template") Object.assign(config, { template_id: "", template_name: "", template_language: "", values: {}, variable_keys: [], needs_header_media: false, header_media_url: "" });
  if (type === "send_channel_message") Object.assign(config, { channel: "auto", text: "" });
  if (type === "send_email") Object.assign(config, { mode: "inline", subject: "", body: "", body_format: "text", template_id: "", attachments: [] });
  if (type === "create_task") Object.assign(config, { title: "", description: "", task_type: "task", assignee: "", due_amount: 1, due_unit: "days" });
  if (type === "custom_webhook") Object.assign(config, { method: "POST", url: "", headers: [], query: [], auth: { type: "none" }, body_type: "default", body: "", form: [], response_map: [] });
  if (type === "add_note") config.body = "";
  if (type === "assign_user") Object.assign(config, { mode: "single", user: "", users: [], only_unassigned: false });
  if (type === "set_dnd") Object.assign(config, { channel: "sms", enabled: true });
  if (type === "internal_notification") Object.assign(config, { recipients: [], include_assigned_user: false, channels: { email: true, sms: false, in_app: true }, subject: "", body: "" });
  if (type === "create_contact") Object.assign(config, { first_name: "", last_name: "", email: "", phone: "", tags: "", use_contact: false });
  if (type === "find_contact") Object.assign(config, { email: "", phone: "", use_contact: true, if_not_found: "end" });
  if (type === "copy_contact") Object.assign(config, { sub_account_id: "", copy_tags: true, copy_custom_fields: true, if_exists: "update", add_tags: "" });
  if (type === "update_custom_value") Object.assign(config, { custom_value_id: "", value: "" });
  if (type === "ai_generate") Object.assign(config, { prompt: "", instructions: "", length: "medium", save_to: "" });
  if (type === "slack_message") Object.assign(config, { webhook_url: "", text: "" });
  if (type === "google_sheets_row") Object.assign(config, { script_url: "", columns: [{ key: "Name", value: "{{full_name}}" }, { key: "Email", value: "{{email}}" }, { key: "Phone", value: "{{phone}}" }] });
  if (type === "send_otp") Object.assign(config, { save_to: "", length: 6, channel: "sms", message: "Your verification code is {{otp.code}}", subject: "Your verification code" });
  if (type === "membership_access") Object.assign(config, { action: "grant", offer_id: "", send_welcome: true });
  if (type === "send_invoice") Object.assign(config, { title: "", items: [{ name: "", qty: 1, price: "" }], due_days: 7, channels: { email: true, sms: false } });
  if (type === "send_document") Object.assign(config, { template_id: "", channel: "email", company_signer: "", expires_days: 30 });
  if (type === "drip") Object.assign(config, { batch_size: 10, interval_amount: 1, interval_unit: "hours" });
  // v: 2 = the GoHighLevel behaviour (see runner.actionUpsertOpportunity); steps saved without it keep the old one.
  if (type === "create_update_opportunity") Object.assign(config, { v: 2, pipeline_id: "", stage_id: "", stage: "", title: "", value: "", status: "", lost_reason: "", source: "", owner: "", allow_backward: true, allow_duplicate: false });
  if (type === "remove_opportunity") config.pipeline_id = "";
  if (type === "assign_opportunity_user") Object.assign(config, { user: "", pipeline_id: "", only_unassigned: false });
  if (type === "add_opportunity_followers" || type === "remove_opportunity_followers") Object.assign(config, { users: [], pipeline_id: "" });
  if (type === "update_appointment_status") config.status = "confirmed";
  if (type === "add_to_workflow") config.workflow_id = "";
  if (type === "remove_from_workflow") config.workflow_id = "";
  if (type === "update_contact_field") Object.assign(config, { field: "status", value: "" });
  if (type === "send_review_request") config.channel = "";
  if (type === "formatter") Object.assign(config, { operation: "number_add", input: "", operand: "", replacement: "", decimals: 2, output_field: "" });
  if (type === "goal_event") Object.assign(config, { conditions: [{ field: "contact.tags", operator: "has_tag", value: "" }], match: "all", if_not_met: "continue" });
  if (type === "add_to_campaign") config.campaign_id = "";
  return { id, kind: "action", type, config };
}

/**
 * A Create / update opportunity step saved before the newer options (no `v: 2`), converted to them on its first edit
 * so it keeps doing what it showed: the stage gets its id (an empty stage meant "the first stage"), and the old
 * default name ("{{full_name}}") and status ("open") become "not set" - new deals are still named after the contact
 * and open, an updated deal keeps its name. From then on the step also updates a won / lost deal (GoHighLevel).
 */
export function upgradeOpportunityConfig(config = {}, pipelines = []) {
  if (Number(config.v) >= 2) return config;
  const pipeline = pipelines.find((p) => p.id === config.pipeline_id);
  const stages = pipeline?.stages || [];
  const stage = config.stage ? stages.find((st) => st.name === config.stage) : stages[0];
  return {
    ...config,
    v: 2,
    stage: config.stage || stage?.name || "",
    stage_id: config.stage_id || stage?.id || "",
    title: config.title === "{{full_name}}" ? "" : config.title || "",
    status: !config.status || config.status === "open" ? "" : config.status,
    allow_backward: config.allow_backward !== false,
  };
}

export function browserTimeZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; }
}

/**
 * Same defaults as HighLevel: contacts enter once unless "Allow re-entry" is switched on. The time window uses the
 * sub-account's time zone when it is known (pass it in), else the browser's.
 */
export function defaultSettings(timezone) {
  const tz = timezone && isValidTimeZone(timezone) ? timezone : browserTimeZone();
  return { allow_reenrollment: false, stop_on_response: false, time_window: { enabled: false, days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00", timezone: tz } };
}

/**
 * Name for a workflow started from scratch: "New workflow, 21 Nov 3:15 PM" (in the sub-account's time zone when
 * known). It used to be "New Workflow : 1795252635839", the raw epoch milliseconds.
 */
export function defaultWorkflowName(date = new Date(), { timeZone, locale = "en-GB" } = {}) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return "New workflow";
  const opts = { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true };
  let text;
  try {
    text = d.toLocaleString(locale, timeZone && isValidTimeZone(timeZone) ? { ...opts, timeZone } : opts);
  } catch {
    text = d.toLocaleString(locale, opts);
  }
  // en-GB writes "21 Nov, 3:15 pm"; keep it compact and consistent: "21 Nov 3:15 PM".
  return `New workflow, ${text.replace(",", "").replace(/\s*([ap])\.?m\.?$/i, (_, p) => ` ${p.toUpperCase()}M`)}`;
}

export function emptyWorkflow({ name, subAccountId, ownerUid, folderId = null, timezone }) {
  const now = new Date().toISOString();
  return {
    name,
    sub_account_id: subAccountId,
    owner_uid: ownerUid || null,
    folder_id: folderId,
    status: "draft",
    triggers: [],
    trigger_types: [],
    steps: [],
    settings: defaultSettings(timezone),
    notes: [],
    enrolled_total: 0,
    enrolled_active: 0,
    run_count: 0,
    created_at: now,
    updated_at: now,
  };
}

// ---- Tree operations (immutable) -------------------------------------------
//
// A "slot" names a list of steps inside the workflow:
//   { parentId: null, slot: "root" }                  -> workflow.steps
//   { parentId: <if_else id>, slot: <branch id> }     -> that branch's steps
//   { parentId: <if_else id>, slot: "else" }          -> the else path

function slotList(steps, parentId, slot) {
  if (!parentId) return steps;
  const parent = findStep(steps, parentId)?.step;
  if (!parent || parent.kind !== "if_else") return null;
  if (slot === "else") return parent.else_steps || [];
  return (parent.branches || []).find((b) => b.id === slot)?.steps || null;
}

export function findStep(steps, id) {
  for (const step of steps || []) {
    if (step.id === id) return { step };
    if (step.kind === "if_else") {
      for (const b of step.branches || []) {
        const hit = findStep(b.steps, id);
        if (hit) return hit;
      }
      const hit = findStep(step.else_steps, id);
      if (hit) return hit;
    }
  }
  return null;
}

function mapSteps(steps, fn) {
  return (steps || []).map((step) => {
    const next = fn(step);
    if (next.kind !== "if_else") return next;
    return {
      ...next,
      branches: (next.branches || []).map((b) => ({ ...b, steps: mapSteps(b.steps, fn) })),
      else_steps: mapSteps(next.else_steps, fn),
    };
  });
}

/** Insert `step` at `index` of the given slot. Returns new steps (unchanged if the slot is missing). */
export function insertStep(steps, { parentId = null, slot = "root", index }, step) {
  const target = slotList(steps, parentId, slot);
  if (!target) return steps;
  const at = index === undefined ? target.length : Math.max(0, Math.min(index, target.length));
  const inserted = [...target.slice(0, at), step, ...target.slice(at)];
  return replaceSlot(steps, parentId, slot, inserted);
}

function replaceSlot(steps, parentId, slot, list) {
  if (!parentId) return list;
  return mapSteps(steps, (s) => {
    if (s.id !== parentId) return s;
    if (slot === "else") return { ...s, else_steps: list };
    return { ...s, branches: (s.branches || []).map((b) => (b.id === slot ? { ...b, steps: list } : b)) };
  });
}

export function removeStep(steps, id) {
  const filter = (list) =>
    (list || [])
      .filter((s) => s.id !== id)
      .map((s) =>
        s.kind === "if_else"
          ? { ...s, branches: (s.branches || []).map((b) => ({ ...b, steps: filter(b.steps) })), else_steps: filter(s.else_steps) }
          : s
      );
  return filter(steps);
}

export function updateStep(steps, id, patch) {
  return mapSteps(steps, (s) => (s.id === id ? { ...s, ...(typeof patch === "function" ? patch(s) : patch) } : s));
}

/** Where a step currently sits: { parentId, slot, index } (the same shape insertStep takes), or null. */
export function locateStep(steps, id, parentId = null, slot = "root") {
  const list = parentId ? slotList(steps, parentId, slot) : steps;
  for (let i = 0; i < (list || []).length; i++) {
    const step = list[i];
    if (step.id === id) return { parentId, slot, index: i };
    if (step.kind === "if_else") {
      for (const b of step.branches || []) {
        const hit = locateStep(steps, id, step.id, b.id);
        if (hit) return hit;
      }
      const hit = locateStep(steps, id, step.id, "else");
      if (hit) return hit;
    }
  }
  return null;
}

/** Is `maybeChildId` anywhere inside `step` (its branches, at any depth)? */
export function containsStep(step, maybeChildId) {
  if (!step || step.kind !== "if_else") return false;
  const inList = (list) => (list || []).some((s) => s.id === maybeChildId || containsStep(s, maybeChildId));
  return (step.branches || []).some((b) => inList(b.steps)) || inList(step.else_steps);
}

/**
 * Can `id` be dropped at `loc`? Not into itself or its own branches, and not where it already is
 * (dropping on the connector just above or below a step changes nothing).
 */
export function canMoveStep(steps, id, loc) {
  const here = locateStep(steps, id);
  const step = findStep(steps, id)?.step;
  if (!here || !step) return false;
  if (loc.parentId && (loc.parentId === id || containsStep(step, loc.parentId))) return false;
  if (slotList(steps, loc.parentId || null, loc.slot || "root") === null) return false;
  const sameList = (here.parentId || null) === (loc.parentId || null) && here.slot === (loc.slot || "root");
  if (sameList && (loc.index === here.index || loc.index === here.index + 1)) return false;
  return true;
}

/**
 * Move a step (with everything inside it) to another position or branch. Ids are kept, so Go-to jumps
 * that point at the step keep working. Returns the same array when the move is not allowed or is a no-op.
 */
export function moveStep(steps, id, loc) {
  if (!canMoveStep(steps, id, loc)) return steps;
  const here = locateStep(steps, id);
  const step = findStep(steps, id).step;
  const sameList = (here.parentId || null) === (loc.parentId || null) && here.slot === (loc.slot || "root");
  const index = sameList && here.index < loc.index ? loc.index - 1 : loc.index; // the list shrinks by one once the step is lifted out
  return insertStep(removeStep(steps, id), { parentId: loc.parentId || null, slot: loc.slot || "root", index }, step);
}

export function addBranch(steps, ifElseId) {
  return updateStep(steps, ifElseId, (s) => {
    const branches = s.branches || [];
    return { branches: [...branches, { id: newId("brn"), name: `Branch ${branches.length + 1}`, match: "all", conditions: [{ field: "contact.tags", operator: "has_tag", value: "" }], steps: [] }] };
  });
}

export function removeBranch(steps, ifElseId, branchId) {
  return updateStep(steps, ifElseId, (s) => ((s.branches || []).length <= 1 ? {} : { branches: s.branches.filter((b) => b.id !== branchId) }));
}

/**
 * Deep copies of a list of steps with fresh ids for every step and branch (duplicate, paste, "Duplicate workflow").
 * A Go-to inside the copied steps that jumps to another copied step is pointed at that step's copy; a jump to a step
 * outside the copied set keeps its target. If / Else steps saved without branches or an else path are tolerated.
 */
export function cloneSteps(steps) {
  const copy = JSON.parse(JSON.stringify(Array.isArray(steps) ? steps : []));
  const idMap = new Map();
  const reid = (s) => {
    if (!s || typeof s !== "object") return;
    const fresh = newId("stp");
    if (s.id) idMap.set(s.id, fresh);
    s.id = fresh;
    if (s.kind === "if_else") {
      s.branches = (Array.isArray(s.branches) ? s.branches : []).map((b) => ({ ...(b || {}), id: newId("brn"), steps: Array.isArray(b?.steps) ? b.steps : [] }));
      s.else_steps = Array.isArray(s.else_steps) ? s.else_steps : [];
      s.branches.forEach((b) => b.steps.forEach(reid));
      s.else_steps.forEach(reid);
    }
  };
  const remap = (list) => list.forEach((s) => {
    if (!s || typeof s !== "object") return;
    if (s.kind === "go_to" && s.config?.target_step_id && idMap.has(s.config.target_step_id)) s.config.target_step_id = idMap.get(s.config.target_step_id);
    if (s.kind === "if_else") {
      s.branches.forEach((b) => remap(b.steps));
      remap(s.else_steps);
    }
  });
  copy.forEach(reid);
  remap(copy);
  return copy.filter((s) => s && typeof s === "object");
}

/** Deep copy of one step (with everything inside it) with fresh ids. */
export function cloneStep(step) {
  return cloneSteps([step])[0];
}

/** Copies of triggers with fresh ids; an inbound webhook gets a new secret (a copy must never share the old URL). */
export function cloneTriggers(triggers) {
  return JSON.parse(JSON.stringify(Array.isArray(triggers) ? triggers : []))
    .filter((t) => t && typeof t === "object")
    .map((t) => ({ ...t, id: newId("trg"), config: TRIGGER_BY_TYPE[t.type]?.special === "webhook" ? { ...(t.config || {}), webhook_secret: newWebhookSecret() } : t.config || {} }));
}

export function flattenSteps(steps) {
  const out = [];
  const walk = (list) => (list || []).forEach((s) => {
    if (!s) return;
    out.push(s);
    if (s.kind === "if_else") {
      (s.branches || []).forEach((b) => walk(b?.steps));
      walk(s.else_steps);
    }
  });
  walk(steps);
  return out;
}

export const countSteps = (steps) => flattenSteps(steps).length;

export function triggerTypesOf(workflow) {
  return Array.from(new Set((workflow.triggers || []).map((t) => t.type)));
}

// ---- Validation ------------------------------------------------------------

/**
 * A JSON import / copy writes "missing:<kind>:<name>" where it could not re-link a reference in this sub-account (see
 * list/workflowTransfer.js), so a trigger for pipeline "Sales" never silently becomes "any pipeline". Such a value
 * must be chosen again before the workflow can run. (Same wording as list/workflowListModel.referenceIssues.)
 */
const MISSING_REF_PREFIX = "missing:";
const MISSING_REF_LABELS = {
  pipeline: "Pipeline", stage: "Pipeline stage", form: "Form", campaign: "Campaign", staff: "Team member",
  custom_field: "Custom field", trigger_link: "Trigger link", workflow: "Workflow", email_template: "Email template", sms_template: "SMS message",
};
export const isMissingReference = (v) => typeof v === "string" && v.startsWith(MISSING_REF_PREFIX);

/** "missing:pipeline:Sales" -> "Pipeline “Sales” was not found in this sub-account - choose it again." */
export function missingReferenceMessage(v) {
  const [, kind = "", ...rest] = String(v).split(":");
  const name = rest.join(":");
  return `${MISSING_REF_LABELS[kind] || "Item"}${name ? ` “${name}”` : ""} was not found in this sub-account - choose it again.`;
}

/** Every "missing:" value anywhere inside `value` (config objects, condition lists) -> one issue each. */
function collectMissingReferences(value, scope, id, issues, seen) {
  if (isMissingReference(value)) {
    const message = missingReferenceMessage(value);
    const key = `${id}|${message}`;
    if (!seen.has(key)) { seen.add(key); issues.push({ scope, id, message }); }
    return;
  }
  if (Array.isArray(value)) value.forEach((v) => collectMissingReferences(v, scope, id, issues, seen));
  else if (value && typeof value === "object") Object.values(value).forEach((v) => collectMissingReferences(v, scope, id, issues, seen));
}

/**
 * Problems that would stop a workflow from doing what it says. A workflow with
 * issues can be saved as a draft but cannot be published.
 * ctx: { emailTemplateIds, smsTemplateIds, pipelines:[{id,stages:[{name}]}], workflowIds:Set, staffEmails:Set }  (optional - skips existence checks when absent)
 */
export function validateWorkflow(workflow, ctx = {}) {
  const issues = [];
  const seenMissing = new Set();
  const triggers = workflow.triggers || [];
  if (!triggers.length) issues.push({ scope: "workflow", message: "Add a trigger - it decides when contacts enter this workflow." });

  for (const t of triggers) {
    const def = TRIGGER_BY_TYPE[t.type];
    if (!def) { issues.push({ scope: "trigger", id: t.id, message: `Unknown trigger "${t.type}".` }); continue; }
    for (const f of def.fields) {
      if (f.required && !String(t.config?.[f.key] ?? "").trim()) issues.push({ scope: "trigger", id: t.id, message: `${def.label}: choose a ${f.label.toLowerCase()}.` });
    }
    if (t.type === "trigger_link_clicked" && t.config?.link_id && ctx.triggerLinkIds && !ctx.triggerLinkIds.has(t.config.link_id)) {
      issues.push({ scope: "trigger", id: t.id, message: "Trigger link clicked: the selected trigger link no longer exists." });
    }
    // (The inbound webhook's secret is issued and kept by the server - getWorkflowWebhookUrl - so it is not checked here.)
    if (t.type === "opportunity_stale") {
      const days = Number(t.config?.days);
      if (!Number.isInteger(days) || days < 1) issues.push({ scope: "trigger", id: t.id, message: "Stale opportunity: enter how many days (1 or more) a deal may stay in a stage." });
    }
    for (const message of triggerConfigProblems(t, def)) issues.push({ scope: "trigger", id: t.id, message: `${def.label}: ${message}` });
    for (const c of t.conditions || []) {
      const problem = conditionProblem(c);
      if (problem) issues.push({ scope: "trigger", id: t.id, message: `${def.label} filter: ${problem}` });
    }
    // References an import could not re-link, and filters pointing at a pipeline / form / campaign that is gone
    // (such a trigger would silently never fire). ctx.formIds is optional (validationContext has no forms yet).
    collectMissingReferences(t.config, "trigger", t.id, issues, seenMissing);
    collectMissingReferences(t.conditions, "trigger", t.id, issues, seenMissing);
    const tc = t.config || {};
    if (tc.pipeline_id && !isMissingReference(tc.pipeline_id) && ctx.pipelines && !ctx.pipelines.some((p) => p.id === tc.pipeline_id)) issues.push({ scope: "trigger", id: t.id, message: `${def.label}: the selected pipeline no longer exists.` });
    if (tc.form_id && !isMissingReference(tc.form_id) && ctx.formIds && !ctx.formIds.has(tc.form_id)) issues.push({ scope: "trigger", id: t.id, message: `${def.label}: the selected form no longer exists.` });
    if (tc.campaign_id && !isMissingReference(tc.campaign_id) && ctx.campaignIds && !ctx.campaignIds.has(tc.campaign_id)) issues.push({ scope: "trigger", id: t.id, message: `${def.label}: the selected campaign no longer exists.` });
  }

  const tw = workflow.settings?.time_window;
  if (tw?.enabled) {
    if (!Array.isArray(tw.days) || !tw.days.length) issues.push({ scope: "workflow", message: "Time window: choose at least one day." });
    else if (!timeWindowHoursValid(tw)) issues.push({ scope: "workflow", message: "Time window: choose a start and an end time - they can't be the same." });
    if (!isValidTimeZone(tw.timezone)) issues.push({ scope: "workflow", message: "Time window: choose a valid time zone." });
  }

  const steps = workflow.steps || [];
  const all = flattenSteps(steps);
  const allIds = new Set(all.map((x) => x.id));
  if (!steps.length) issues.push({ scope: "workflow", message: "Add at least one action." });
  if (all.length > MAX_STEPS) issues.push({ scope: "workflow", message: `This workflow has ${all.length} steps - the limit is ${MAX_STEPS}. Move part of it into another workflow and connect them with an "Add to workflow" step.` });
  const tooLong = (amount, unit) => Number(amount) * (WAIT_UNIT_MS[unit] || 0) > MAX_WAIT_DAYS * WAIT_UNIT_MS.days;

  for (const s of all) {
    const label = s.name || STEP_BY_TYPE[s.type || s.kind]?.label || s.kind;
    const c = s.config || {};
    collectMissingReferences(s.config, "step", s.id, issues, seenMissing);
    if (s.kind === "if_else") (s.branches || []).forEach((b) => collectMissingReferences(b?.conditions, "step", s.id, issues, seenMissing));
    if (s.kind === "wait") {
      if (c.mode === "until") {
        const at = Date.parse(c.until);
        if (!Number.isFinite(at)) issues.push({ scope: "step", id: s.id, message: "Wait: choose a date and time." });
        else if (at - Date.now() > MAX_WAIT_DAYS * WAIT_UNIT_MS.days) issues.push({ scope: "step", id: s.id, message: `Wait: choose a date within the next ${MAX_WAIT_DAYS} days.` });
        continue;
      }
      if (c.mode === "event_time") {
        // X before / after an appointment start or a contact date field (0 = at that time).
        const amt = Number(c.amount);
        if (c.amount === "" || c.amount === undefined || !Number.isFinite(amt) || amt < 0) issues.push({ scope: "step", id: s.id, message: "Wait: enter an amount of 0 or more." });
        else if (!WAIT_UNITS.includes(c.unit)) issues.push({ scope: "step", id: s.id, message: "Wait: choose a unit." });
        else if (tooLong(amt, c.unit)) issues.push({ scope: "step", id: s.id, message: `Wait: the longest wait is ${MAX_WAIT_DAYS} days.` });
        if (c.anchor === "contact_field" && !c.field) issues.push({ scope: "step", id: s.id, message: "Wait: choose the contact date field." });
        continue;
      }
      if (c.mode === "time_of_day") {
        if (!HM_PATTERN.test(String(c.time || ""))) issues.push({ scope: "step", id: s.id, message: "Wait: choose the time of day." });
        if (Array.isArray(c.days) && c.days.length === 0 && c.days_mode === "some") issues.push({ scope: "step", id: s.id, message: "Wait: choose at least one day." });
        continue;
      }
      if (c.mode === "event") {
        if (!WAIT_EVENTS.some((e) => e.value === c.event)) issues.push({ scope: "step", id: s.id, message: "Wait for event: choose what to wait for." });
        if (c.event === "condition") {
          if (!realConditions(c.conditions).length) issues.push({ scope: "step", id: s.id, message: "Wait for event: add the conditions to wait for." });
          for (const cond of c.conditions || []) {
            const problem = conditionProblem(cond);
            if (problem) issues.push({ scope: "step", id: s.id, message: `Wait for event: ${problem}` });
          }
        }
        if (c.on_timeout === "goto") {
          if (!c.timeout_step_id) issues.push({ scope: "step", id: s.id, message: "Wait for event: choose the step to go to when time runs out." });
          else if (c.timeout_step_id === s.id || !allIds.has(c.timeout_step_id)) issues.push({ scope: "step", id: s.id, message: "Wait for event: the step to go to when time runs out no longer exists." });
        }
      }
      if (c.mode === "click") {
        if (!c.link_id) { issues.push({ scope: "step", id: s.id, message: "Wait for link click: choose the trigger link." }); continue; }
        if (ctx.triggerLinkIds && !ctx.triggerLinkIds.has(c.link_id)) { issues.push({ scope: "step", id: s.id, message: "Wait for link click: the selected trigger link no longer exists." }); continue; }
      }
      const amount = Number(c.amount);
      const what = c.mode === "reply" || c.mode === "click" || c.mode === "event" ? "Wait: enter a timeout greater than 0." : "Wait: enter an amount greater than 0.";
      if (!Number.isFinite(amount) || amount <= 0) issues.push({ scope: "step", id: s.id, message: what });
      else if (!WAIT_UNITS.includes(c.unit)) issues.push({ scope: "step", id: s.id, message: "Wait: choose a unit." });
      else if (tooLong(amount, c.unit)) issues.push({ scope: "step", id: s.id, message: `Wait: the longest wait is ${MAX_WAIT_DAYS} days.` });
      continue;
    }
    if (s.kind === "go_to") {
      if (!c.target_step_id) issues.push({ scope: "step", id: s.id, message: "Go to: choose the step to jump to." });
      else if (c.target_step_id === s.id || !allIds.has(c.target_step_id)) issues.push({ scope: "step", id: s.id, message: "Go to: the target step no longer exists." });
      continue;
    }
    if (s.kind === "if_else" && s.split) {
      const pcts = (s.branches || []).map((b) => Number(b.percent));
      if (pcts.some((p) => !Number.isFinite(p) || p <= 0 || p > 100)) issues.push({ scope: "step", id: s.id, message: `${label}: every path needs a share between 1 and 100%.` });
      else if (pcts.reduce((a, b) => a + b, 0) > 100) issues.push({ scope: "step", id: s.id, message: `${label}: the paths add up to more than 100%.` });
      continue;
    }
    if (s.kind === "if_else") {
      for (const b of s.branches || []) {
        const real = realConditions(b.conditions);
        if (!real.length) issues.push({ scope: "step", id: s.id, message: `${label}: branch "${b.name}" needs at least one condition.` });
        for (const cond of b.conditions || []) {
          const problem = conditionProblem(cond);
          if (problem) issues.push({ scope: "step", id: s.id, message: `${label} (${b.name}): ${problem}` });
        }
      }
      continue;
    }
    if (isUnavailableStep(s)) {
      issues.push({ scope: "step", id: s.id, message: `${label}: ${modelText("this step isn't available yet. Delete it to publish.")}` });
      continue;
    }
    switch (s.type) {
      case "send_sms":
      case "send_whatsapp": {
        const what = s.type === "send_whatsapp" ? "Send WhatsApp" : "Send SMS";
        if (isInlineMessage(c)) {
          if (!String(c.body || "").trim() && !(c.attachments || []).length) issues.push({ scope: "step", id: s.id, message: `${what}: write the message.` });
          else if (String(c.body || "").length > 1600) issues.push({ scope: "step", id: s.id, message: `${what}: the message is longer than 1600 characters.` });
        } else if (!c.template_id) issues.push({ scope: "step", id: s.id, message: `${what}: choose a message.` });
        else if (ctx.smsTemplateIds && !ctx.smsTemplateIds.has(c.template_id)) issues.push({ scope: "step", id: s.id, message: `${what}: the selected message no longer exists.` });
        if (attachmentsTooBig(c.attachments)) issues.push({ scope: "step", id: s.id, message: `${what}: ${modelText("attach at most 5 files, 5 MB each.")}` });
        break;
      }
      case "send_whatsapp_template": {
        if (!c.template_id) { issues.push({ scope: "step", id: s.id, message: "Send WhatsApp template: choose a template." }); break; }
        const missing = (c.variable_keys || []).filter((k) => !String(c.values?.[k] ?? "").trim());
        if (missing.length) issues.push({ scope: "step", id: s.id, message: `Send WhatsApp template: fill in every variable (${missing.length} empty).` });
        if (c.needs_header_media && !/^(https:\/\/\S+|.*\{\{.+\}\}.*)$/.test(String(c.header_media_url || "").trim())) issues.push({ scope: "step", id: s.id, message: "Send WhatsApp template: add the https link of the header image, video or document." });
        break;
      }
      case "send_channel_message":
        if (!CHAT_MESSAGE_CHANNELS.some((o) => o.value === (c.channel || "auto"))) issues.push({ scope: "step", id: s.id, message: "Send social / chat message: choose the channel." });
        if (!String(c.text || "").trim()) issues.push({ scope: "step", id: s.id, message: "Send social / chat message: write the message." });
        else if (String(c.text).length > MAX_CHAT_MESSAGE) issues.push({ scope: "step", id: s.id, message: "Send social / chat message: the message is longer than 2,000 characters." });
        break;
      case "send_email":
        if (isInlineMessage(c)) {
          if (!String(c.subject || "").trim()) issues.push({ scope: "step", id: s.id, message: "Send email: enter the subject." });
          if (!String(c.body || "").trim()) issues.push({ scope: "step", id: s.id, message: "Send email: write the email." });
        } else if (!c.template_id) issues.push({ scope: "step", id: s.id, message: "Send email: choose an email template." });
        else if (ctx.emailTemplateIds && !ctx.emailTemplateIds.has(c.template_id)) issues.push({ scope: "step", id: s.id, message: "Send email: the selected template no longer exists." });
        if (c.from_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(c.from_email).trim())) issues.push({ scope: "step", id: s.id, message: "Send email: the From email is not a valid address." });
        if (attachmentsTooBig(c.attachments, 10)) issues.push({ scope: "step", id: s.id, message: `Send email: ${modelText("attach at most 5 files, 5 MB each and 10 MB in total.")}` });
        break;
      case "add_tag":
      case "remove_tag":
        if (!String(c.tag || "").trim()) issues.push({ scope: "step", id: s.id, message: `${label}: enter a tag.` });
        break;
      case "update_contact_field":
        if (!c.field) issues.push({ scope: "step", id: s.id, message: "Update contact field: choose a field." });
        else if (!String(c.value ?? "").trim() && !(c.clear && c.field !== "status")) issues.push({ scope: "step", id: s.id, message: "Update contact field: enter the new value (or choose to clear the field)." });
        else if (c.field === "status" && !CONTACT_STATUSES.includes(c.value)) issues.push({ scope: "step", id: s.id, message: "Update contact field: choose a valid status." });
        else if (c.field === "email" && !String(c.value).includes("{{") && String(c.value).trim() && !EMAIL_PATTERN.test(String(c.value).trim())) issues.push({ scope: "step", id: s.id, message: "Update contact field: the email is not a valid address." });
        else if (c.field === "timezone" && String(c.value).trim() && !String(c.value).includes("{{") && !isValidTimeZone(String(c.value).trim())) issues.push({ scope: "step", id: s.id, message: "Update contact field: choose a valid time zone." });
        break;
      case "create_task":
        if (!String(c.title || "").trim() && !["call", "sms"].includes(c.task_type)) issues.push({ scope: "step", id: s.id, message: "Create task: enter a title." });
        if (c.assignee && c.assignee !== CONTACT_OWNER && ctx.staffIds && !ctx.staffIds.has(c.assignee)) issues.push({ scope: "step", id: s.id, message: "Create task: the assignee is no longer on the team." });
        if (c.due_unit && c.due_amount !== "" && c.due_amount !== undefined && (!Number.isFinite(Number(c.due_amount)) || Number(c.due_amount) < 0)) issues.push({ scope: "step", id: s.id, message: "Create task: the due time must be 0 or more." });
        break;
      case "add_note":
        if (!String(c.body || "").trim()) issues.push({ scope: "step", id: s.id, message: "Add note: write the note." });
        break;
      case "assign_user":
        if (c.mode === "round_robin") {
          if (!(c.users || []).length) issues.push({ scope: "step", id: s.id, message: "Assign to user: choose the team members to rotate between." });
          else if (ctx.staffIds && !(c.users || []).some((u) => ctx.staffIds.has(u))) issues.push({ scope: "step", id: s.id, message: "Assign to user: none of the chosen team members are on the team any more." });
        } else if (!String(c.user || "").trim()) issues.push({ scope: "step", id: s.id, message: "Assign to user: choose a team member." });
        break;
      case "remove_assigned_user":
        break;
      case "set_dnd":
        if (!DND_CHANNELS.some((d) => d.value === c.channel)) issues.push({ scope: "step", id: s.id, message: "Update DND: choose a channel." });
        break;
      case "internal_notification":
        if (c.channels && !c.channels.email && !c.channels.sms && !c.channels.in_app) issues.push({ scope: "step", id: s.id, message: "Internal notification: choose email, SMS or in-app." });
        if (!(c.recipients || []).length && !c.include_assigned_user) issues.push({ scope: "step", id: s.id, message: "Internal notification: choose at least one recipient." });
        else if (ctx.staffEmails && c.recipients.some((e) => !ctx.staffEmails.has(String(e).toLowerCase()))) issues.push({ scope: "step", id: s.id, message: "Internal notification: a recipient no longer belongs to this sub-account." });
        if (!String(c.subject || "").trim() || !String(c.body || "").trim()) issues.push({ scope: "step", id: s.id, message: "Internal notification: enter a subject and a message." });
        break;
      case "create_update_opportunity": {
        const pipeline = ctx.pipelines?.find((p) => p.id === c.pipeline_id);
        // The stage is saved by id (older steps: by name only); either one still existing is fine.
        const stageExists = (st) => (c.stage_id && st.id === c.stage_id) || (c.stage && st.name === c.stage);
        if (!c.pipeline_id) issues.push({ scope: "step", id: s.id, message: "Create / update opportunity: choose a pipeline." });
        else if (ctx.pipelines && !pipeline) issues.push({ scope: "step", id: s.id, message: "Create / update opportunity: the pipeline no longer exists." });
        else if (pipeline && (c.stage || c.stage_id) && !pipeline.stages.some(stageExists)) issues.push({ scope: "step", id: s.id, message: `Create / update opportunity: stage "${c.stage || c.stage_id}" no longer exists.` });
        if (c.value !== "" && c.value !== undefined && c.value !== null && !Number.isFinite(Number(c.value))) issues.push({ scope: "step", id: s.id, message: "Create / update opportunity: the value must be a number." });
        if (c.owner && c.owner !== CONTACT_OWNER && ctx.staffIds && !ctx.staffIds.has(c.owner)) issues.push({ scope: "step", id: s.id, message: "Create / update opportunity: the chosen owner is no longer on the team." });
        break;
      }
      case "remove_opportunity":
        if (!c.pipeline_id) issues.push({ scope: "step", id: s.id, message: "Remove opportunity: choose a pipeline (or all pipelines)." });
        else if (c.pipeline_id !== "all" && ctx.pipelines && !ctx.pipelines.some((p) => p.id === c.pipeline_id)) issues.push({ scope: "step", id: s.id, message: "Remove opportunity: the pipeline no longer exists." });
        break;
      case "assign_opportunity_user":
        if (!c.user) issues.push({ scope: "step", id: s.id, message: "Assign opportunity owner: choose a team member." });
        else if (c.user !== CONTACT_OWNER && ctx.staffIds && !ctx.staffIds.has(c.user)) issues.push({ scope: "step", id: s.id, message: "Assign opportunity owner: the team member is no longer on the team." });
        if (c.pipeline_id && c.pipeline_id !== "all" && ctx.pipelines && !ctx.pipelines.some((p) => p.id === c.pipeline_id)) issues.push({ scope: "step", id: s.id, message: "Assign opportunity owner: the pipeline no longer exists." });
        break;
      case "add_opportunity_followers":
      case "remove_opportunity_followers":
        if (!(c.users || []).length) issues.push({ scope: "step", id: s.id, message: `${label}: choose at least one team member.` });
        if (c.pipeline_id && c.pipeline_id !== "all" && ctx.pipelines && !ctx.pipelines.some((p) => p.id === c.pipeline_id)) issues.push({ scope: "step", id: s.id, message: `${label}: the pipeline no longer exists.` });
        break;
      case "update_appointment_status":
        if (!SETTABLE_APPOINTMENT_STATUSES.includes(c.status) || c.status === "showed") issues.push({ scope: "step", id: s.id, message: "Update appointment status: choose a status." });
        break;
      case "add_to_workflow":
      case "remove_from_workflow":
        if (!c.workflow_id) issues.push({ scope: "step", id: s.id, message: `${label}: choose a workflow.` });
        else if (c.workflow_id !== "all" && ctx.workflowIds && !ctx.workflowIds.has(c.workflow_id)) issues.push({ scope: "step", id: s.id, message: `${label}: the selected workflow no longer exists.` });
        break;
      case "custom_webhook":
        if (!/^https?:\/\/.+/i.test(String(c.url || "").trim())) issues.push({ scope: "step", id: s.id, message: "Webhook: enter a URL starting with http:// or https://." });
        if (c.method && !WEBHOOK_METHODS.includes(String(c.method).toUpperCase())) issues.push({ scope: "step", id: s.id, message: "Webhook: choose a method." });
        if (c.auth?.type === "bearer" && !String(c.auth.token || "").trim()) issues.push({ scope: "step", id: s.id, message: "Webhook: enter the bearer token." });
        if (c.auth?.type === "basic" && !String(c.auth.username || "").trim()) issues.push({ scope: "step", id: s.id, message: "Webhook: enter the user name for basic authentication." });
        if (c.body_type === "json" && String(c.method || "POST").toUpperCase() !== "GET" && !jsonTemplateValid(c.body)) issues.push({ scope: "step", id: s.id, message: "Webhook: the custom JSON body is not valid JSON." });
        if ((c.response_map || []).some((m) => m && (String(m.path || "").trim() ? !m.target : m.target))) issues.push({ scope: "step", id: s.id, message: "Webhook: every saved response value needs a path and a field." });
        break;
      case "slack_message":
        if (!/^https:\/\/hooks\.slack(-gov)?\.com\//i.test(String(c.webhook_url || "").trim())) issues.push({ scope: "step", id: s.id, message: "Slack message: paste the incoming webhook URL (https://hooks.slack.com/...)." });
        if (!String(c.text || "").trim()) issues.push({ scope: "step", id: s.id, message: "Slack message: write the message." });
        break;
      case "google_sheets_row":
        if (!/^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec$/i.test(String(c.script_url || "").trim())) issues.push({ scope: "step", id: s.id, message: "Google Sheets: paste the Apps Script web app URL (https://script.google.com/macros/s/.../exec)." });
        if (!(c.columns || []).some((x) => String(x?.key || "").trim())) issues.push({ scope: "step", id: s.id, message: "Google Sheets: add at least one column." });
        break;
      case "end_workflow":
        break;
      case "drip": {
        const size = Number(c.batch_size);
        const every = Number(c.interval_amount);
        if (!Number.isInteger(size) || size < 1 || size > 10000) issues.push({ scope: "step", id: s.id, message: "Drip: the batch size must be a whole number from 1 to 10000." });
        if (!Number.isFinite(every) || every <= 0 || !DRIP_UNITS.includes(c.interval_unit)) issues.push({ scope: "step", id: s.id, message: "Drip: set how often a batch is released." });
        else if (every * (WAIT_UNIT_MS[c.interval_unit] || 0) < WAIT_UNIT_MS.minutes) issues.push({ scope: "step", id: s.id, message: "Drip: release batches at most once a minute." });
        break;
      }
      case "create_contact":
        if (!["first_name", "last_name", "email", "phone"].some((k) => String(c[k] || "").trim())) issues.push({ scope: "step", id: s.id, message: `${label}: ${modelText("enter at least a name, an email or a phone number.")}` });
        break;
      case "find_contact":
        if (!String(c.email || "").trim() && !String(c.phone || "").trim()) issues.push({ scope: "step", id: s.id, message: `${label}: ${modelText("enter the email or phone number to look for.")}` });
        break;
      case "delete_contact":
        break;
      case "copy_contact":
        if (!c.sub_account_id) issues.push({ scope: "step", id: s.id, message: "Copy contact: choose the sub-account to copy to." });
        break;
      case "update_custom_value":
        if (!c.custom_value_id) issues.push({ scope: "step", id: s.id, message: "Update custom value: choose the custom value." });
        break;
      case "ai_generate":
        if (!String(c.prompt || "").trim()) issues.push({ scope: "step", id: s.id, message: "AI: write the prompt." });
        if (c.save_to && !String(c.save_to).startsWith("custom_fields.")) issues.push({ scope: "step", id: s.id, message: "AI: the text can only be saved to a custom field." });
        break;
      case "send_otp":
        if (!String(c.save_to || "").startsWith("custom_fields.")) issues.push({ scope: "step", id: s.id, message: "One-time code: choose the custom field to save the code in." });
        if (c.channel !== "none" && !/\{\{\s*otp[._]code\s*\}\}/.test(String(c.message || ""))) issues.push({ scope: "step", id: s.id, message: "One-time code: put {{otp.code}} in the message." });
        break;
      case "membership_access":
        if (c.action !== "revoke" && !c.offer_id) issues.push({ scope: "step", id: s.id, message: "Membership access: choose the offer." });
        break;
      case "send_invoice": {
        const items = (c.items || []).filter((i) => i && (String(i.name || "").trim() || String(i.price ?? "").trim()));
        if (!items.length) issues.push({ scope: "step", id: s.id, message: "Send invoice: add at least one item." });
        else if (items.some((i) => !String(i.name || "").trim() || !Number.isFinite(Number(i.price)) || Number(i.price) < 0)) issues.push({ scope: "step", id: s.id, message: "Send invoice: every item needs a name and a price." });
        else if (items.reduce((n, i) => n + Number(i.price) * (Number(i.qty) || 1), 0) < 0.5) issues.push({ scope: "step", id: s.id, message: "Send invoice: the total must be at least 0.50." });
        break;
      }
      case "send_document": {
        if (!c.template_id) issues.push({ scope: "step", id: s.id, message: "Send document: choose a template." });
        if (c.channel && !["email", "sms", "both"].includes(c.channel)) issues.push({ scope: "step", id: s.id, message: "Send document: choose email, SMS or both." });
        const days = c.expires_days === "" || c.expires_days === undefined ? 0 : Number(c.expires_days);
        if (!Number.isInteger(days) || days < 0 || days > 365) issues.push({ scope: "step", id: s.id, message: "Send document: expiry must be a whole number of days from 0 to 365." });
        break;
      }
      case "send_review_request":
        if (!["sms", "email"].includes(c.channel)) issues.push({ scope: "step", id: s.id, message: "Send review request: choose SMS or email." });
        break;
      case "formatter": {
        const op = FORMATTER_OPERATIONS.find((o) => o.value === c.operation);
        if (!op) { issues.push({ scope: "step", id: s.id, message: "Math & formatter: choose an operation." }); break; }
        if (!op.inputOptional && !String(c.input ?? "").trim()) issues.push({ scope: "step", id: s.id, message: "Math & formatter: enter the input value or merge tag." });
        if (op.needsOperand && !String(c.operand ?? "").trim()) issues.push({ scope: "step", id: s.id, message: `Math & formatter: enter "${op.operandLabel}".` });
        if (!c.output_field) issues.push({ scope: "step", id: s.id, message: "Math & formatter: choose where to save the result." });
        break;
      }
      case "goal_event": {
        // goal_type: "conditions" (default, the classic condition list) or an event goal (GOAL_EVENT_OPTIONS).
        const goalType = c.goal_type || "conditions";
        if (goalType !== "conditions") {
          if (!GOAL_EVENT_BY_TYPE[goalType]) issues.push({ scope: "step", id: s.id, message: "Goal event: choose what reaches the goal." });
          else if (c.workflow_id && c.workflow_id !== "any" && ctx.workflowIds && !ctx.workflowIds.has(c.workflow_id)) issues.push({ scope: "step", id: s.id, message: "Goal event: the selected workflow no longer exists." });
          else if (c.form_id && ctx.formIds && !ctx.formIds.has(c.form_id)) issues.push({ scope: "step", id: s.id, message: "Goal event: the selected form no longer exists." });
          else if (c.campaign_id && ctx.campaignIds && !ctx.campaignIds.has(c.campaign_id)) issues.push({ scope: "step", id: s.id, message: "Goal event: the selected campaign no longer exists." });
          else if (c.pipeline_id && ctx.pipelines && !ctx.pipelines.some((pl) => pl.id === c.pipeline_id)) issues.push({ scope: "step", id: s.id, message: "Goal event: the selected pipeline no longer exists." });
          break;
        }
        if (!realConditions(c.conditions).length) issues.push({ scope: "step", id: s.id, message: "Goal event: add the condition that means the goal is reached." });
        for (const cond of c.conditions || []) {
          const problem = conditionProblem(cond);
          if (problem) issues.push({ scope: "step", id: s.id, message: `Goal event: ${problem}` });
        }
        break;
      }
      case "add_to_campaign":
        if (!c.campaign_id) issues.push({ scope: "step", id: s.id, message: "Add to campaign: choose a campaign." });
        else if (ctx.campaignIds && !ctx.campaignIds.has(c.campaign_id)) issues.push({ scope: "step", id: s.id, message: "Add to campaign: the selected campaign no longer exists." });
        break;
      default:
        issues.push({ scope: "step", id: s.id, message: `Unknown step "${s.type}".` });
    }
  }
  return issues;
}

/**
 * A time window needs a start and an end in HH:MM that are not the same. The end may be earlier than the start: that is
 * an overnight window (e.g. 22:00 - 06:00 runs from 10 pm until 6 am the next morning).
 */
export function timeWindowHoursValid(tw) {
  const hm = /^([01]\d|2[0-3]):[0-5]\d$/;
  return Boolean(tw && hm.test(String(tw.start || "")) && hm.test(String(tw.end || "")) && tw.start !== tw.end);
}

/** Does this time window run past midnight (end earlier than start)? */
export const isOvernightWindow = (tw) => timeWindowHoursValid(tw) && tw.end < tw.start;

export function isValidTimeZone(tz) {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return Boolean(tz); } catch { return false; }
}

/**
 * What is wrong with one condition row or group (null = fine). `depth` = depth of the list holding it (top = 1):
 * groups may sit at depths 1 and 2 only (MAX_CONDITION_DEPTH levels including the top list), and may not be empty.
 */
/** Attachments past what one message can carry (server/src/workflows/attachments.js): 5 files of 5 MB; totalMb = all of them together. */
export const MAX_ATTACHMENTS = 5;
function attachmentsTooBig(list, totalMb = Infinity) {
  const mb = (list || []).map((f) => (Number(f?.size) || 0) / 1048576);
  return mb.length > MAX_ATTACHMENTS || mb.some((n) => n > 5) || mb.reduce((a, b) => a + b, 0) > totalMb;
}

/** Is a Send SMS / email / WhatsApp step's message written in the step (not a saved template)? Same rule as the backend. */
export function isInlineMessage(c = {}) {
  if (c.mode === "inline") return true;
  if (c.mode === "template") return false;
  return !c.template_id && typeof c.body === "string" && c.body.trim() !== "";
}

/** Is a webhook's custom JSON body valid once merge tags are filled in (each tag replaced by a plain value - a number fits both inside and outside quotes)? */
export function jsonTemplateValid(text) {
  const t = String(text || "").trim();
  if (!t) return true;
  try { JSON.parse(t.replace(/\{\{\s*[a-zA-Z0-9_.-]+\s*\}\}/g, "0")); return true; } catch { return false; }
}

export function conditionProblem(c, depth = 1) {
  if (isConditionGroup(c)) {
    if (depth >= MAX_CONDITION_DEPTH) return `groups can only be nested ${MAX_CONDITION_DEPTH - 1} levels deep - move these conditions up a level.`;
    const list = Array.isArray(c.conditions) ? c.conditions : [];
    if (!list.length) return "a condition group is empty - add a condition to it or remove it.";
    for (const x of list) {
      const problem = conditionProblem(x, depth + 1);
      if (problem) return problem;
    }
    return null;
  }
  if (!c || !c.field || !c.operator) return "choose a field and an operator.";
  if (operatorNeedsValue(c.operator) && !String(c.value ?? "").trim()) return "enter a value.";
  const v = String(c.value ?? "").trim();
  const kind = operatorValueKind(c.operator);
  if (kind === "number" && !Number.isFinite(Number(v.replace(/,/g, "")))) return "enter a number.";
  if (kind === "days" && !(Number.isInteger(Number(v)) && Number(v) >= 0)) return "enter a whole number of days (0 or more).";
  if (kind === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(v) && v.toLowerCase() !== "today") return "choose a date.";
  const def = CONDITION_FIELDS.find((f) => f.value === c.field);
  if (def?.inputType === "number" && operatorNeedsValue(c.operator) && !Number.isFinite(Number(c.value))) return "enter a number.";
  return null;
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const isBlankValue = (v) => v === undefined || v === null || String(v).trim() === "";

/** Config problems of one trigger (messages without the trigger label). */
export function triggerConfigProblems(t, def = TRIGGER_BY_TYPE[t?.type]) {
  const out = [];
  const c = t?.config || {};
  const fieldKeys = new Set((def?.fields || []).map((f) => f.key));
  const wholeIn = (v, min, max) => Number.isInteger(Number(v)) && Number(v) >= min && Number(v) <= max;
  if (fieldKeys.has("min_amount") || fieldKeys.has("max_amount")) {
    const min = isBlankValue(c.min_amount) ? null : Number(c.min_amount);
    const max = isBlankValue(c.max_amount) ? null : Number(c.max_amount);
    if ((min !== null && !(Number.isFinite(min) && min >= 0)) || (max !== null && !(Number.isFinite(max) && max >= 0))) out.push("amounts must be numbers of 0 or more.");
    else if (min !== null && max !== null && min > max) out.push("the minimum amount is more than the maximum.");
  }
  if (fieldKeys.has("time") && !isBlankValue(c.time) && !HHMM.test(String(c.time))) out.push("choose a time of day.");
  switch (t?.type) {
    case "birthday_reminder":
      if (!isBlankValue(c.days_before) && !wholeIn(c.days_before, 0, 30)) out.push("days before the birthday must be a whole number from 0 to 30.");
      break;
    case "custom_date_reminder":
      if (!isBlankValue(c.offset_days) && !wholeIn(c.offset_days, 0, 365)) out.push("days before / after must be a whole number from 0 to 365.");
      break;
    case "task_due_reminder":
      if (isBlankValue(c.amount) || !(Number(c.amount) >= 0)) out.push("enter how long before the due time (0 or more).");
      if (!["minutes", "hours", "days"].includes(c.unit)) out.push("choose minutes, hours or days.");
      break;
    case "invoice_overdue":
      if (!wholeIn(c.days, 1, 365)) out.push("enter how many days past the due date (1 or more).");
      break;
    case "review_received":
      if (!isBlankValue(c.min_rating) && !isBlankValue(c.max_rating) && Number(c.min_rating) > Number(c.max_rating)) out.push("the lowest rating is higher than the highest rating.");
      break;
    case "scheduler": {
      if (!["daily", "weekly", "monthly"].includes(c.frequency)) out.push("choose how often it repeats.");
      if (c.frequency === "weekly" && !(Array.isArray(c.weekdays) && c.weekdays.length)) out.push("choose at least one day of the week.");
      if (c.frequency === "monthly" && !wholeIn(c.month_day, 1, 31)) out.push("choose the day of the month (1-31).");
      if (!HHMM.test(String(c.time || ""))) out.push("choose a time of day.");
      if (c.audience === "smart_list") { if (!c.smart_list_id) out.push("choose a smart list."); }
      else if (!String(c.tag || "").trim()) out.push("enter the tag of the contacts to enroll.");
      if (!isBlankValue(c.max_contacts) && !wholeIn(c.max_contacts, 1, MAX_SCHEDULE_CONTACTS)) out.push(`enroll between 1 and ${MAX_SCHEDULE_CONTACTS.toLocaleString("en-US")} contacts per run.`);
      break;
    }
    case "inbound_webhook": {
      const rows = Array.isArray(c.mapping) ? c.mapping : [];
      if (rows.some((m) => !String(m?.key || "").trim() || !m?.field)) out.push("every mapped field needs a posted key and a contact field.");
      if (Boolean(String(c.match_key || "").trim()) !== Boolean(c.match_field)) out.push("for the external id, enter the posted key and choose the contact field it is saved in.");
      break;
    }
    default:
      break;
  }
  // "Only when an answer is" (form / survey): an answer value unless the check is "is empty / is not empty".
  if (fieldKeys.has("answer_field") && c.answer_field && !["is_empty", "is_not_empty"].includes(c.answer_operator) && isBlankValue(c.answer_value)) out.push("enter the answer to look for.");
  return out;
}

// ---- Display helpers -------------------------------------------------------

export const isPublished = (w) => w?.status === "active";
export const statusLabel = (w) => (isPublished(w) ? "Published" : "Draft");

export function describeTrigger(t, names = {}) {
  const def = TRIGGER_BY_TYPE[t?.type];
  if (!def) return "Unknown trigger";
  const c = t.config || {};
  const bits = [];
  for (const f of def.fields) {
    const raw = c[f.key];
    let v = raw;
    if (f.kind === "trigger_link") v = names.triggerLinks?.[raw] || raw;
    else if (f.kind === "pipeline") v = names.pipelines?.[raw] || raw;
    else if (f.kind === "staff") v = raw ? names.staff?.[raw] || "a team member" : raw;
    else if (f.kind === "opportunity_field") v = OPPORTUNITY_CHANGE_FIELDS.find((o) => o.value === raw)?.label || (String(raw || "").startsWith("custom_fields.") ? "a custom field" : raw);
    else if (f.kind === "workflow") v = raw ? names.workflows?.[raw] || "a workflow" : raw;
    else if (f.kind === "form") v = raw ? names.forms?.[raw] || "a form" : raw;
    else if (f.kind === "lead_ads_page") v = raw ? c.page_name || "a Facebook Page" : raw;
    else if (f.kind === "lead_ads_form") v = raw ? c.form_name || "a lead form" : raw;
    else if (f.kind === "campaign") v = raw ? names.campaigns?.[raw] || "a campaign" : raw;
    else if (f.kind === "calendar") v = raw ? names.calendars?.[raw] || "a calendar" : raw;
    else if (f.kind === "offer") v = raw ? names.offers?.[raw] || "an offer" : raw;
    else if (f.kind === "course") v = raw ? names.courses?.[raw] || "a course" : raw;
    else if (f.kind === "lesson") v = raw ? names.lessons?.[raw] || "a lesson" : raw;
    else if (f.kind === "pay_product") v = raw ? names.products?.[raw] || "a product" : raw;
    else if (f.kind === "date_field") v = raw === "date_of_birth" ? "date of birth" : raw ? names.customFields?.[String(raw).replace(/^custom_fields\./, "")] || "a custom field" : raw;
    else if (f.kind === "select") v = raw === undefined || raw === "" ? "" : f.options?.find((o) => String(o.value) === String(raw))?.label || raw;
    else if (f.kind === "toggle") v = raw === true ? "on" : "";
    else if (f.kind === "schedule") v = describeSchedule(c);
    else if (f.kind === "audience") v = c.audience === "smart_list" ? (c.smart_list_id ? "a smart list" : "") : c.tag ? `tag “${c.tag}”` : "";
    else if (f.kind === "form_answer") v = raw ? "a specific answer" : "";
    else if (Array.isArray(raw)) v = raw.length ? `${raw.length} mapped` : "";
    else if (raw && typeof raw === "object") v = "";
    if (f.kind === "opportunity_field" && !raw) v = "";
    if (v) bits.push(`${f.label.split(" (")[0].toLowerCase()}: ${v}`);
  }
  if ((t.conditions || []).length) bits.push(`${t.conditions.length} filter${t.conditions.length > 1 ? "s" : ""}`);
  return bits.join(" · ") || def.desc;
}

export function describeStep(step, lookups = {}) {
  const c = step.config || {};
  if (isUnavailableStep(step)) return modelText("Not available yet");
  if (step.kind === "wait") {
    if (c.mode === "until") return c.until ? `Wait until ${formatInZone(c.until, lookups.timezone)}` : "Choose a date and time";
    if (c.mode === "event_time") {
      const amt = Number(c.amount);
      const unit = Number.isFinite(amt) && amt === 1 ? String(c.unit || "").replace(/s$/, "") : c.unit;
      const target = c.anchor === "contact_field"
        ? (c.field ? (c.field === "date_of_birth" ? "date of birth" : String(c.field).startsWith("custom_fields.") ? `“${lookups.customFields?.[String(c.field).slice(14)] || "custom field"}”` : c.field) : "")
        : "appointment start";
      if (!target) return "Choose a contact date field";
      if (!Number.isFinite(amt) || c.amount === "" || c.amount === undefined || !c.unit) return `Set a time relative to ${target}`;
      const cancelled = c.anchor !== "contact_field" && c.if_cancelled === "continue" ? " · continues if cancelled" : "";
      return (amt === 0 ? `Wait until ${target}` : `Wait until ${amt} ${unit} ${c.direction === "after" ? "after" : "before"} ${target}`) + cancelled;
    }
    const span = c.amount ? `${c.amount} ${Number(c.amount) === 1 ? String(c.unit).replace(/s$/, "") : c.unit}` : "";
    if (c.mode === "time_of_day") {
      if (!HM_PATTERN.test(String(c.time || ""))) return "Choose a time of day";
      const days = Array.isArray(c.days) && c.days.length && c.days.length < 7 ? ` on ${[...c.days].map(Number).sort().map((d) => WEEKDAY_LABELS[d]).join(", ")}` : "";
      return `Wait until ${c.time}${days}`;
    }
    if (c.mode === "event") {
      const ev = WAIT_EVENTS.find((e) => e.value === c.event);
      if (!ev) return "Choose what to wait for";
      const what = c.event === "tag_added" && c.tag ? `tag “${c.tag}” is added` : ev.label.replace(/^A |^An |^The /, (m) => m.toLowerCase());
      const after = c.on_timeout === "end" ? " · then end" : c.on_timeout === "goto" ? ` · then go to “${lookups.stepNames?.[c.timeout_step_id] || "missing step"}”` : "";
      return `Wait until ${what}${span ? `, up to ${span}` : ""}${after}`;
    }
    if (c.mode === "reply") return span ? `Wait for reply, up to ${span}` : "Set a timeout";
    if (c.mode === "click") return c.link_id ? `Wait for “${lookups.triggerLinks?.[c.link_id] || "missing link"}” click, up to ${span || "?"}` : "Choose a trigger link";
    return span ? `Wait ${span}` : "Set a wait time";
  }
  if (step.kind === "go_to") return c.target_step_id ? `Jump to “${lookups.stepNames?.[c.target_step_id] || "missing step"}”` : "Choose a step";
  if (step.kind === "if_else" && step.split) {
    const used = (step.branches || []).reduce((a, b) => a + (Number(b.percent) || 0), 0);
    return `${(step.branches || []).map((b) => `${b.name} ${Number(b.percent) || 0}%`).join(" · ")} · Remainder ${Math.max(0, 100 - used)}%`;
  }
  if (step.kind === "if_else") return `${(step.branches || []).length} branch${(step.branches || []).length === 1 ? "" : "es"} + else`;
  switch (step.type) {
    case "send_sms":
    case "send_whatsapp": {
      const files = (c.attachments || []).length ? ` · ${(c.attachments || []).length} file${(c.attachments || []).length > 1 ? "s" : ""}` : "";
      if (isInlineMessage(c)) return String(c.body || "").trim() ? `${String(c.body).trim().slice(0, 60)}${files}` : files ? `Picture message${files}` : "Write the message";
      return lookups.sms?.[c.template_id] ? `${lookups.sms[c.template_id]}${files}` : "Choose a message";
    }
    case "send_whatsapp_template":
      return c.template_id ? `Template “${c.template_name || "WhatsApp template"}”${c.template_language ? ` · ${c.template_language}` : ""}` : "Choose a template";
    case "send_channel_message": {
      const via = { live_chat: "Chat", facebook: "Facebook", instagram: "Instagram" }[c.channel] || "Automatic";
      const text = String(c.text || "").trim();
      return text ? `${via} · ${text.slice(0, 60)}` : "Write the message";
    }
    case "send_email": {
      const files = (c.attachments || []).length ? ` · ${(c.attachments || []).length} attachment${(c.attachments || []).length > 1 ? "s" : ""}` : "";
      if (isInlineMessage(c)) return String(c.subject || "").trim() ? `${String(c.subject).trim().slice(0, 60)}${files}` : "Write the email";
      return lookups.email?.[c.template_id] ? `${lookups.email[c.template_id]}${files}` : "Choose a template";
    }
    case "add_tag": case "remove_tag": return c.tag || "Enter a tag";
    case "update_contact_field": {
      if (!c.field) return "Choose a field";
      const name = String(c.field).startsWith("custom_fields.") ? lookups.customFields?.[String(c.field).slice(14)] || "custom field" : UPDATABLE_FIELDS.find((f) => f.value === c.field)?.label || c.field;
      return `${name} = ${String(c.value ?? "") || "(cleared)"}`;
    }
    case "create_task": {
      const kind = c.task_type === "call" ? "Manual call" : c.task_type === "sms" ? "Manual SMS" : "";
      const who = c.assignee === CONTACT_OWNER ? " · contact's user" : c.assignee ? ` · ${lookups.staff?.[c.assignee] || "a team member"}` : "";
      const due = c.due_unit && Number(c.due_amount) > 0 ? ` · due in ${c.due_amount} ${Number(c.due_amount) === 1 ? String(c.due_unit).replace(/s$/, "") : c.due_unit}` : "";
      return `${kind ? `${kind}: ` : ""}${c.title || (kind ? "{{full_name}}" : "Enter a title")}${who}${due}`;
    }
    case "add_note": return c.body ? c.body.slice(0, 60) : "Write a note";
    case "assign_user": {
      const only = c.only_unassigned ? " · only if unassigned" : "";
      if (c.mode === "round_robin") return (c.users || []).length ? `Round robin · ${(c.users || []).length} team member${(c.users || []).length > 1 ? "s" : ""}${only}` : "Choose team members";
      return c.user ? `${lookups.staff?.[c.user] || lookups.staffAlias?.[String(c.user).trim().toLowerCase()] || c.user}${only}` : "Choose a team member";
    }
    case "remove_assigned_user": return "Clear the assigned user";
    case "create_contact": return [c.first_name, c.last_name].map((v) => String(v || "").trim()).filter(Boolean).join(" ").slice(0, 60) || c.email || c.phone || modelText("Enter the contact's details");
    case "find_contact": return c.email || c.phone || modelText("Enter an email or phone number");
    case "delete_contact": return modelText("To the Recycle Bin");
    case "set_dnd": return `${c.enabled === false ? "Turn off" : "Turn on"} DND · ${c.channel || "?"}`;
    case "internal_notification": {
      const n = (c.recipients || []).length;
      const who = [n ? `${n} team member${n > 1 ? "s" : ""}` : "", c.include_assigned_user ? "assigned user" : ""].filter(Boolean).join(" + ");
      const how = c.channels ? ["email", "sms", "in_app"].filter((k) => c.channels[k]).map((k) => (k === "in_app" ? "in-app" : k === "sms" ? "SMS" : "email")).join(", ") : "email";
      return who ? `To ${who} · ${how || "no channel"}` : "Choose recipients";
    }
    case "create_update_opportunity": return c.stage ? `Stage: ${c.stage}` : c.pipeline_id ? "Pick a stage (default: first)" : "Choose a pipeline";
    case "remove_opportunity": return c.pipeline_id === "all" ? "In every pipeline" : c.pipeline_id ? `In ${lookups.pipelines?.[c.pipeline_id] || "the chosen pipeline"}` : "Choose a pipeline";
    case "assign_opportunity_user": return c.user === CONTACT_OWNER ? "To the contact's assigned user" : c.user ? `To ${lookups.staff?.[c.user] || "a team member"}` : "Choose a team member";
    case "add_opportunity_followers":
    case "remove_opportunity_followers": {
      const n = (c.users || []).length;
      return n ? `${n} team member${n > 1 ? "s" : ""}` : "Choose team members";
    }
    case "update_appointment_status": return c.status ? `Set to ${String(c.status).replace("_", " ")}${c.which === "next" ? " · next appointment" : ""}` : "Choose a status";
    case "add_to_workflow": return lookups.workflows?.[c.workflow_id] || "Choose a workflow";
    case "remove_from_workflow": return c.workflow_id === "all" ? "All other workflows" : lookups.workflows?.[c.workflow_id] || "Choose a workflow";
    case "custom_webhook": {
      if (!c.url) return "Enter a URL";
      const maps = (c.response_map || []).filter((m) => m && m.path && m.target).length;
      return `${String(c.method || "POST").toUpperCase()} ${safeHost(c.url)}${c.auth?.type && c.auth.type !== "none" ? ` · ${c.auth.type} auth` : ""}${maps ? ` · saves ${maps} value${maps > 1 ? "s" : ""}` : ""}`;
    }
    case "slack_message": return c.webhook_url ? (String(c.text || "").trim().slice(0, 60) || "Write the message") : "Paste the Slack webhook URL";
    case "google_sheets_row": return c.script_url ? `${(c.columns || []).filter((x) => x?.key).length} column${(c.columns || []).filter((x) => x?.key).length === 1 ? "" : "s"}` : "Paste the Apps Script URL";
    case "end_workflow": return "The contact leaves the workflow";
    case "drip": return Number(c.batch_size) > 0 && Number(c.interval_amount) > 0 ? `${c.batch_size} every ${Number(c.interval_amount) === 1 ? String(c.interval_unit || "hours").replace(/s$/, "") : `${c.interval_amount} ${c.interval_unit}`}` : "Set the batch size";
    case "copy_contact": return c.sub_account_id ? `To ${lookups.subAccounts?.[c.sub_account_id] || "another sub-account"}` : "Choose a sub-account";
    case "update_custom_value": return c.custom_value_id ? `${lookups.customValues?.[c.custom_value_id] || "Custom value"} = ${String(c.value ?? "").slice(0, 40) || "(empty)"}` : "Choose a custom value";
    case "ai_generate": return String(c.prompt || "").trim() ? `${String(c.prompt).trim().slice(0, 50)}${c.save_to ? " · saved to a field" : ""}` : "Write the prompt";
    case "send_otp": return String(c.save_to || "").startsWith("custom_fields.") ? `${c.length || 6}-digit code by ${c.channel === "email" ? "email" : c.channel === "none" ? "nothing (saved only)" : "SMS"}` : "Choose where to save the code";
    case "membership_access": return c.action === "revoke" ? (c.offer_id && c.offer_id !== "all" ? `Revoke ${lookups.offers?.[c.offer_id] || "an offer"}` : "Revoke all access") : c.offer_id ? `Grant ${lookups.offers?.[c.offer_id] || "an offer"}` : "Choose an offer";
    case "send_invoice": {
      const items = (c.items || []).filter((i) => i && i.name);
      const total = items.reduce((n, i) => n + (Number(i.price) || 0) * (Number(i.qty) || 1), 0);
      const how = [c.channels?.email ? "email" : "", c.channels?.sms ? "SMS" : ""].filter(Boolean).join(" + ") || "not sent";
      return items.length ? `${total.toFixed(2)} · ${items.length} item${items.length > 1 ? "s" : ""} · ${how}` : "Add the items";
    }
    case "send_document": {
      if (!c.template_id) return "Choose a template";
      const how = c.channel === "both" ? "email + SMS" : c.channel === "sms" ? "SMS" : "email";
      const days = Number(c.expires_days) || 0;
      return `${lookups.documentTemplates?.[c.template_id] || "Document template"} · ${how}${c.company_signer ? " · countersigned" : ""}${days ? ` · expires in ${days}d` : ""}`;
    }
    case "send_review_request": return `By ${c.channel === "email" ? "email" : "SMS"}`;
    case "formatter": {
      const op = FORMATTER_OPERATIONS.find((o) => o.value === c.operation);
      return op && c.output_field ? `${op.label} → ${c.output_field.replace("custom_fields.", "")}` : "Choose an operation";
    }
    case "goal_event": {
      const ends = c.if_not_met === "end" ? " · ends if not met" : "";
      if (c.goal_type && c.goal_type !== "conditions") return GOAL_EVENT_BY_TYPE[c.goal_type] ? `${GOAL_EVENT_BY_TYPE[c.goal_type].label}${ends}` : "Choose what reaches the goal";
      return (c.conditions || []).some((x) => x.field) ? `${c.conditions.length} condition${c.conditions.length > 1 ? "s" : ""}${ends}` : "Add a goal condition";
    }
    case "add_to_campaign": return lookups.campaigns?.[c.campaign_id] || "Choose a campaign";
    default: return "";
  }
}

function safeHost(url) {
  try { return new URL(url).host; } catch { return url; }
}

export function stepLabel(step) {
  return step.name || STEP_BY_TYPE[step.type || step.kind]?.label || step.kind;
}

/** Contacts currently inside the workflow, never negative (counters predate some workflows). */
export const activeEnrolled = (w) => Math.max(0, Number(w?.enrolled_active) || 0);
export const totalEnrolled = (w) => Math.max(0, Number(w?.enrolled_total) || 0);

/**
 * Workflows created before the builder existed have `trigger` + `actions`.
 * Upgrade them to `triggers` + `steps` on first open so everything edits the same way.
 */
export function upgradeLegacyWorkflow(w) {
  if (Array.isArray(w.steps) && Array.isArray(w.triggers)) return w;
  const triggers = w.trigger?.type ? [{ id: newId("trg"), type: w.trigger.type, config: w.trigger.config || {}, conditions: w.conditions || [], condition_match: w.condition_match || "all" }] : [];
  const steps = (w.actions || []).map((a) => ({ id: newId("stp"), kind: "action", type: a.type, config: a.config || {} }));
  const status = w.status === "active" ? "active" : "draft";
  // Clear the legacy fields so they can never filter / run alongside the new ones.
  return {
    ...w, triggers, steps, status,
    trigger: null, actions: [], conditions: [], condition_match: "all",
    trigger_types: triggers.map((t) => t.type),
    settings: w.settings || { ...defaultSettings(), allow_reenrollment: true }, // old workflows keep re-entry on
  };
}

/** Fields to write when saving (never writes `id`). Keeps trigger_types in sync for the backend query. */
export function toSavePayload(w) {
  const { id: _id, ...rest } = w;
  return { ...rest, trigger_types: triggerTypesOf(w), updated_at: new Date().toISOString() };
}

// ---- Team members ----------------------------------------------------------

/**
 * The team member a stored value points at: a uid (what pickers save now), else an email or a name (what older
 * "Assign to user" steps and contacts saved). staff: [{ id, email, name, label }]. Returns the member or null.
 */
export function resolveStaffMember(value, staff = []) {
  const v = String(value ?? "").trim();
  if (!v) return null;
  const low = v.toLowerCase();
  const list = Array.isArray(staff) ? staff : [];
  return list.find((m) => m.id === v)
    || list.find((m) => String(m.email || "").toLowerCase() === low)
    || list.find((m) => String(m.name || "").trim().toLowerCase() === low || String(m.label || "").trim().toLowerCase() === low)
    || null;
}

// ---- Draft vs live (published workflows) -----------------------------------
//
// A published workflow keeps the edits in `draft` = { triggers, steps, settings, notes, updated_at, updated_by } until
// someone presses "Publish changes"; the runner only ever reads the live fields. Name and description are not part of
// the draft (they change nothing about what runs).

export const DRAFT_FIELDS = ["triggers", "steps", "settings", "notes"];

/** The parts of a workflow that decide what runs (plus the canvas notes), with empty defaults. */
export function workflowContent(w) {
  return {
    triggers: Array.isArray(w?.triggers) ? w.triggers : [],
    steps: Array.isArray(w?.steps) ? w.steps : [],
    settings: w?.settings && typeof w.settings === "object" ? w.settings : {},
    notes: Array.isArray(w?.notes) ? w.notes : [],
  };
}

function stableStringify(v) {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(",")}}`;
  }
  return JSON.stringify(v === undefined ? null : v);
}

/** Do two workflows have the same triggers, steps, settings and notes (key order does not matter)? */
export function sameContent(a, b) {
  return stableStringify(workflowContent(a)) === stableStringify(workflowContent(b));
}

export const hasSavedDraft = (w) => Boolean(w?.draft && typeof w.draft === "object" && !Array.isArray(w.draft));

/** What the builder shows: the saved draft (when there is one) over the live fields. */
export function applyDraft(w) {
  if (!hasSavedDraft(w)) return w;
  const out = { ...w };
  for (const f of DRAFT_FIELDS) if (w.draft[f] !== undefined) out[f] = w.draft[f];
  return out;
}

// ---- Inbound webhook secrets -----------------------------------------------

const isWebhookTrigger = (t) => TRIGGER_BY_TYPE[t?.type]?.special === "webhook";

/** Triggers without their webhook secrets (saved versions never store a secret). */
export function stripWebhookSecrets(triggers) {
  return (Array.isArray(triggers) ? triggers : []).map((t) => {
    if (!isWebhookTrigger(t) || !t.config || !("webhook_secret" in t.config)) return t;
    const { webhook_secret: _secret, ...config } = t.config;
    return { ...t, config };
  });
}

/**
 * Inbound webhook triggers in `next` get the secret the same trigger has in `current` (the saved workflow), so a URL
 * that was rotated meanwhile, or a version being restored, never brings back an old secret.
 *   restore: true  -> never keep a secret from `next` (an old version); a webhook trigger the current workflow does
 *                     not have reuses the current workflow's secret, else gets a new one.
 */
export function keepWebhookSecrets(next, current, { restore = false } = {}) {
  const pool = (Array.isArray(current) ? current : []).filter((t) => isWebhookTrigger(t) && t.config?.webhook_secret);
  const used = new Set();
  return (Array.isArray(next) ? next : []).map((t) => {
    if (!isWebhookTrigger(t)) return t;
    const saved = pool.find((c) => c.id === t.id);
    // A secret rotated in this browser (servers without getWorkflowWebhookUrl) wins over the saved one.
    const rotatedHere = !restore && t.config?.webhook_secret && t.config?.webhook_secret_rotated_at
      && String(t.config.webhook_secret_rotated_at) > String(saved?.config.webhook_secret_rotated_at || "");
    let secret = rotatedHere ? t.config.webhook_secret : saved?.config.webhook_secret;
    if (!secret && !restore) secret = t.config?.webhook_secret;
    if (!secret && restore) secret = pool.find((c) => !used.has(c.config.webhook_secret))?.config.webhook_secret || newWebhookSecret();
    if (!secret) return t;
    used.add(secret);
    return { ...t, config: { ...(t.config || {}), webhook_secret: secret } };
  });
}

// ---- Time zones ------------------------------------------------------------

function zoneParts(ms, tz) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(ms));
  const get = (type) => Number(parts.find((p) => p.type === type)?.value);
  return { y: get("year"), mo: get("month"), d: get("day"), h: get("hour") % 24, mi: get("minute"), s: get("second") };
}

function zoneOffsetMs(ms, tz) {
  const p = zoneParts(ms, tz);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
}

/** "2026-03-01T09:30" read as a wall-clock time in `tz` -> ISO instant. Without a valid tz: the browser's time zone. */
export function zonedLocalToIso(local, tz) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(local || ""));
  if (!m) return "";
  if (!tz || !isValidTimeZone(tz)) {
    const d = new Date(local);
    return Number.isNaN(d.getTime()) ? "" : d.toISOString();
  }
  const wall = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  let ts = wall - zoneOffsetMs(wall, tz);
  ts = wall - zoneOffsetMs(ts, tz); // second pass: the offset at the real instant (daylight saving changes)
  return new Date(ts).toISOString();
}

/** ISO instant -> "YYYY-MM-DDTHH:MM" wall-clock time in `tz` (for a datetime-local input). */
export function isoToZonedLocal(iso, tz) {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const pad = (n) => String(n).padStart(2, "0");
  if (!tz || !isValidTimeZone(tz)) {
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  const p = zoneParts(ms, tz);
  return `${p.y}-${pad(p.mo)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}`;
}

function formatInZone(iso, tz) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "an invalid date";
  try {
    return d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short", ...(tz && isValidTimeZone(tz) ? { timeZone: tz } : {}) });
  } catch {
    return d.toLocaleString();
  }
}

// ---- Runs (enrollment history, canvas counts) ------------------------------

/**
 * Per-step numbers for the canvas badges, from AutomationRun docs (test runs are ignored):
 *   waiting - contacts held at the step right now (a Wait, or an action waiting for the time window);
 *   passed  - contacts whose run went through the step (counted once per run).
 * Returns { [stepId]: { waiting, passed } }.
 */
export function stepRunCounts(runs) {
  const out = {};
  const bump = (id, key) => {
    if (!id) return;
    if (!out[id]) out[id] = { waiting: 0, passed: 0 };
    out[id][key] += 1;
  };
  for (const r of Array.isArray(runs) ? runs : []) {
    if (!r || r.is_test) continue;
    const log = Array.isArray(r.steps) ? r.steps : [];
    let waitingAt = null;
    if (r.status === "waiting") {
      for (let i = log.length - 1; i >= 0; i--) {
        if (log[i]?.status === "waiting" && log[i].node_id) { waitingAt = log[i].node_id; break; }
      }
      waitingAt = waitingAt || r.current_node_id || null;
    }
    const seen = new Set(log.map((x) => x?.node_id).filter(Boolean));
    seen.forEach((id) => { if (id !== waitingAt) bump(id, "passed"); });
    if (waitingAt) bump(waitingAt, "waiting");
  }
  return out;
}

/** Where a manual enrollment came from (enrollContactsInWorkflow `source`). */
export const ENROLL_SOURCE_LABELS = {
  contacts: "Added from Contacts",
  pipeline: "Added from Opportunities",
  import: "Added by a contact import",
  conversations: "Added from Conversations",
  conversations_bulk: "Added from Conversations",
  builder: "Added in the workflow builder",
  api: "Added through the API",
};

const MANUAL_RUN_TYPES = new Set(["manual_bulk_enroll", "manual_enroll"]);

/** Filter key of a run: its trigger type, or "source:<source>" for contacts someone added by hand. */
export function runSourceKey(run) {
  const type = run?.trigger_type || "";
  const source = run?.source || run?.trigger_payload?.source || "";
  const manual = MANUAL_RUN_TYPES.has(type) || (source && !TRIGGER_BY_TYPE[type] && type !== "manual_test" && type !== "added_from_workflow");
  if (manual) return `source:${source || "manual"}`;
  return type || "unknown";
}

/** Plain-language "how did this contact get here" for a run. */
export function runSourceLabel(run) {
  const type = run?.trigger_type || "";
  const payload = run?.trigger_payload || {};
  if (type === "manual_test") return "Test run";
  if (type === "added_from_workflow") return payload.from_workflow_name ? `Added by workflow “${payload.from_workflow_name}”` : "Added by another workflow";
  const key = runSourceKey(run);
  if (key.startsWith("source:")) return ENROLL_SOURCE_LABELS[key.slice(7)] || "Added by a team member";
  return TRIGGER_BY_TYPE[type]?.label || (type ? type.replace(/_/g, " ").replace(/^./, (ch) => ch.toUpperCase()) : "—");
}

// Labels read in the person's language (English in node tests): see modelText.js.
localizeTexts([REPLY_CHANNEL_OPTIONS, CHAT_MESSAGE_CHANNELS, STANDARD_CONTACT_FIELDS, UPDATABLE_FIELDS, CONDITION_OPERATORS, CONDITION_FIELDS, OPPORTUNITY_CHANGE_FIELDS, FORMATTER_OPERATIONS, DND_CHANNELS, TRIGGER_CATALOG, GOAL_EVENT_OPTIONS, WAIT_EVENTS, TASK_TYPES, ACTION_CATALOG, EXTRA_TRIGGER_GROUPS, REPLY_INTENTS, DOCUMENT_KIND_OPTIONS, SCHEDULE_FREQUENCY_OPTIONS, WEEKDAY_OPTIONS, SCHEDULE_AUDIENCES]);
