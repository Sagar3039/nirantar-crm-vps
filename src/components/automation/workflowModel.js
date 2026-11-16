import { EXTRA_TRIGGER_GROUPS } from "./catalog/extraTriggers.js";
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
export const APPOINTMENT_STATUSES = ["scheduled", "confirmed", "rescheduled", "completed", "cancelled", "no_show"];
/** Statuses a workflow step can set ("rescheduled" needs a new time, so only the trigger offers it). */
export const SETTABLE_APPOINTMENT_STATUSES = APPOINTMENT_STATUSES.filter((st) => st !== "rescheduled");
export const MESSAGE_CHANNELS = ["sms", "whatsapp", "email"];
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

/** Fields the "Update contact field" action may write (matches UPDATABLE_CONTACT_FIELDS in the backend). */
export const UPDATABLE_FIELDS = [
  { value: "status", label: "Status" },
  { value: "source", label: "Lead source" },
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
  { value: "greater_than", label: "is greater than", needsValue: true },
  { value: "less_than", label: "is less than", needsValue: true },
];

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
  // value = team member uid (contacts saved before the picker may hold an email or a name; resolveStaffMember matches those)
  { value: "contact.assigned_to", label: "Assigned user", operators: ["equals", "not_equals", "is_empty", "is_not_empty"], optionsFrom: "staff" },
  // Opportunity: the opportunity that started the workflow (or that a Create / update opportunity step wrote), else
  // the contact's latest one. Same paths the backend engine resolves (engine.js OPPORTUNITY_FIELDS).
  //   optionsFrom: "pipelines" (value = pipeline id) | "stages" (value = stage name, any pipeline) | "staff" (value = uid)
  { value: "opportunity.status", label: "Opportunity status", group: "Opportunity", operators: ["equals", "not_equals"], options: OPPORTUNITY_STATUSES },
  { value: "opportunity.pipeline", label: "Opportunity pipeline", group: "Opportunity", operators: ["equals", "not_equals"], optionsFrom: "pipelines" },
  { value: "opportunity.stage", label: "Opportunity stage", group: "Opportunity", operators: ["equals", "not_equals"], optionsFrom: "stages" },
  { value: "opportunity.value", label: "Opportunity value", group: "Opportunity", operators: ["greater_than", "less_than", "equals", "not_equals", "is_empty", "is_not_empty"], inputType: "number" },
  { value: "opportunity.owner", label: "Opportunity owner", group: "Opportunity", operators: ["equals", "not_equals", "is_empty", "is_not_empty"], optionsFrom: "staff" },
  { value: "opportunity.source", label: "Opportunity source", group: "Opportunity" },
  { value: "opportunity.tags", label: "Opportunity tags", group: "Opportunity", operators: ["has_tag", "not_has_tag", "is_empty", "is_not_empty"] },
  { value: "workflow.last_wait_result", label: "Result of last Wait (reply / click)", group: "Workflow", operators: ["equals", "not_equals"], options: ["replied", "clicked", "timeout"], ifElseOnly: true },
];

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
];

export function operatorsForField(field) {
  const def = CONDITION_FIELDS.find((f) => f.value === field);
  const allowed = def?.operators || TEXT_OPERATORS;
  return CONDITION_OPERATORS.filter((o) => allowed.includes(o.value));
}

export function operatorNeedsValue(operator) {
  return CONDITION_OPERATORS.find((o) => o.value === operator)?.needsValue !== false;
}

// ---- Trigger catalog -------------------------------------------------------
//
// `fields` describe the config form. kinds:
//   select   -> options: [{value,label}] (empty value = "any")
//   text / contact_field / tag / pipeline / stage
// Only triggers the backend can really observe are listed.

const anyOption = { value: "", label: "Any" };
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
      { type: "birthday_reminder", label: "Birthday reminder", icon: "Cake", desc: "Runs once a year on the contact's date of birth (checked daily at 04:00 UTC).", fields: [] },
    ],
  },
  {
    group: "Tasks",
    items: [
      { type: "task_added", label: "Task added", icon: "ListPlus", desc: "Runs when someone adds a task to a contact. Tasks created by workflows don't trigger workflows.", fields: [] },
      { type: "task_completed", label: "Task completed", icon: "CheckCheck", desc: "Runs when a contact's task is marked completed.", fields: [] },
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
      { type: "appointment_created", label: "Appointment booked", icon: "CalendarPlus", desc: "Runs when an appointment is scheduled.", fields: [] },
      {
        type: "appointment_status_changed", label: "Appointment status changed", icon: "CalendarCheck", desc: "Runs when an appointment is confirmed, rescheduled, completed, cancelled or marked no-show.",
        fields: [{ key: "status", kind: "select", label: "New status", options: [anyOption, ...toOptions(APPOINTMENT_STATUSES)] }],
      },
    ],
  },
  {
    group: "Conversations",
    items: [
      {
        type: "inbound_message_received", label: "Customer replied", icon: "MessageSquare", desc: "Runs when a contact sends an SMS, WhatsApp message or email.",
        fields: [{ key: "channel", kind: "select", label: "Channel", options: [anyOption, ...toOptions(MESSAGE_CHANNELS)] }],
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
        fields: [{ key: "form_id", kind: "form", label: "Form (leave empty for any form)" }],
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
        ],
      },
      { type: "invoice_paid", label: "Invoice paid", icon: "Receipt", desc: "Runs when one of the contact's invoices is marked paid.", fields: [] },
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
      { type: "email_opened", label: "Email opened", icon: "MailOpen", desc: "Runs the first time a contact opens a campaign or bulk email.", fields: [{ key: "campaign_id", kind: "campaign", label: "Campaign (leave empty for any)" }] },
      { type: "email_clicked", label: "Email link clicked", icon: "MousePointerClick", desc: "Runs the first time a contact clicks a link in a campaign or bulk email.", fields: [{ key: "campaign_id", kind: "campaign", label: "Campaign (leave empty for any)" }] },
      { type: "email_bounced", label: "Email bounced", icon: "MailX", desc: "Runs when a campaign email to the contact bounces (reported by SendGrid).", fields: [{ key: "campaign_id", kind: "campaign", label: "Campaign (leave empty for any)" }] },
    ],
  },
  {
    group: "Events",
    items: [
      { type: "inbound_webhook", label: "Inbound webhook", icon: "Webhook", desc: "Runs when another system POSTs to this workflow's unique URL. The contact is created (or matched) from the posted data.", fields: [], special: "webhook" },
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

// ---- Step catalog ----------------------------------------------------------

export const ACTION_CATALOG = [
  {
    group: "Communication",
    items: [
      { kind: "action", type: "send_sms", label: "Send SMS", icon: "MessageSquare", desc: "Send a text message from a saved SMS snippet." },
      { kind: "action", type: "send_email", label: "Send email", icon: "Mail", desc: "Send an email from the workflow owner's connected mailbox." },
      { kind: "action", type: "internal_notification", label: "Send internal notification", icon: "Bell", desc: "Email your team members about this contact." },
      { kind: "action", type: "send_review_request", label: "Send review request", icon: "Star", desc: "Ask the contact for a review by SMS or email, with your review link (Reputation → Settings)." },
    ],
  },
  {
    group: "Contact",
    items: [
      { kind: "action", type: "add_tag", label: "Add tag", icon: "Tag", desc: "Add a tag to the contact." },
      { kind: "action", type: "remove_tag", label: "Remove tag", icon: "Tag", desc: "Remove a tag from the contact." },
      { kind: "action", type: "update_contact_field", label: "Update contact field", icon: "UserCheck", desc: "Change status, source, company, job title or a custom field." },
      { kind: "action", type: "create_task", label: "Create task", icon: "CheckSquare", desc: "Add a task for this contact to the Tasks list." },
      { kind: "action", type: "add_note", label: "Add note", icon: "StickyNote", desc: "Add an internal note to the contact's timeline." },
      { kind: "action", type: "assign_user", label: "Assign to user", icon: "UserCog", desc: "Assign the contact to a team member." },
      { kind: "action", type: "remove_assigned_user", label: "Remove assigned user", icon: "UserMinus", desc: "Clear the contact's assigned team member." },
      { kind: "action", type: "set_dnd", label: "Update Do Not Disturb", icon: "BellOff", desc: "Turn DND on or off for a channel." },
      { kind: "action", type: "formatter", label: "Math & formatter", icon: "Calculator", desc: "Calculate or reformat a number, date or text and save it to a contact field." },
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
    group: "Flow control",
    items: [
      { kind: "wait", type: "wait", label: "Wait", icon: "Clock", desc: "Pause the contact here for minutes, hours, days or weeks, then continue." },
      { kind: "if_else", type: "if_else", label: "If / Else", icon: "Split", desc: "Send contacts down different paths based on their data." },
      { kind: "if_else", type: "ab_split", label: "A/B split", icon: "Shuffle", desc: "Send a random share of contacts down each path to compare them." },
      { kind: "action", type: "goal_event", label: "Goal event", icon: "Target", desc: "Mark a goal. Waiting contacts who already meet it skip ahead to this step." },
      { kind: "go_to", type: "go_to", label: "Go to", icon: "CornerUpLeft", desc: "Jump to another step in this workflow (up to 10 jumps per contact)." },
      { kind: "action", type: "add_to_workflow", label: "Add to workflow", icon: "ListPlus", desc: "Enroll the contact in another published workflow." },
      { kind: "action", type: "remove_from_workflow", label: "Remove from workflow", icon: "ListX", desc: "Take the contact out of another workflow (or all) while they are waiting." },
    ],
  },
  {
    group: "Marketing",
    items: [
      { kind: "action", type: "add_to_campaign", label: "Add to campaign", icon: "Megaphone", desc: "Add the contact to a draft campaign's list, or send them a campaign that already went out." },
    ],
  },
  {
    group: "Integrations",
    items: [
      { kind: "action", type: "custom_webhook", label: "Webhook", icon: "Webhook", desc: "Send contact data to another system with an HTTP request." },
    ],
  },
];

export const STEP_BY_TYPE = Object.fromEntries(ACTION_CATALOG.flatMap((g) => g.items.map((s) => [s.type, s])));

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
  return `${String(baseUrl).replace(/\/$/, "")}/automationWebhook/${workflowId}/${secret}`;
}

// ---- Creating things ------------------------------------------------------

export function createTrigger(type) {
  const def = TRIGGER_BY_TYPE[type];
  if (!def) throw new Error(`Unknown trigger "${type}"`);
  const config = {};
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
  if (type === "create_task") Object.assign(config, { title: "", description: "", due_in_days: 1 });
  if (type === "custom_webhook") Object.assign(config, { method: "POST", url: "", headers: [] });
  if (type === "add_note") config.body = "";
  if (type === "assign_user") config.user = "";
  if (type === "set_dnd") Object.assign(config, { channel: "sms", enabled: true });
  if (type === "internal_notification") Object.assign(config, { recipients: [], subject: "", body: "" });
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
      if (c.mode === "click") {
        if (!c.link_id) { issues.push({ scope: "step", id: s.id, message: "Wait for link click: choose the trigger link." }); continue; }
        if (ctx.triggerLinkIds && !ctx.triggerLinkIds.has(c.link_id)) { issues.push({ scope: "step", id: s.id, message: "Wait for link click: the selected trigger link no longer exists." }); continue; }
      }
      const amount = Number(c.amount);
      const what = c.mode === "reply" || c.mode === "click" ? "Wait: enter a timeout greater than 0." : "Wait: enter an amount greater than 0.";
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
        const real = (b.conditions || []).filter((x) => x.field && x.operator);
        if (!real.length) issues.push({ scope: "step", id: s.id, message: `${label}: branch "${b.name}" needs at least one condition.` });
        for (const cond of b.conditions || []) {
          const problem = conditionProblem(cond);
          if (problem) issues.push({ scope: "step", id: s.id, message: `${label} (${b.name}): ${problem}` });
        }
      }
      continue;
    }
    switch (s.type) {
      case "send_sms":
        if (!c.template_id) issues.push({ scope: "step", id: s.id, message: "Send SMS: choose a message." });
        else if (ctx.smsTemplateIds && !ctx.smsTemplateIds.has(c.template_id)) issues.push({ scope: "step", id: s.id, message: "Send SMS: the selected message no longer exists." });
        break;
      case "send_email":
        if (!c.template_id) issues.push({ scope: "step", id: s.id, message: "Send email: choose an email template." });
        else if (ctx.emailTemplateIds && !ctx.emailTemplateIds.has(c.template_id)) issues.push({ scope: "step", id: s.id, message: "Send email: the selected template no longer exists." });
        if (c.from_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(c.from_email).trim())) issues.push({ scope: "step", id: s.id, message: "Send email: the From email is not a valid address." });
        break;
      case "add_tag":
      case "remove_tag":
        if (!String(c.tag || "").trim()) issues.push({ scope: "step", id: s.id, message: `${label}: enter a tag.` });
        break;
      case "update_contact_field":
        if (!c.field) issues.push({ scope: "step", id: s.id, message: "Update contact field: choose a field." });
        else if (!String(c.value ?? "").trim()) issues.push({ scope: "step", id: s.id, message: "Update contact field: enter the new value." });
        else if (c.field === "status" && !CONTACT_STATUSES.includes(c.value)) issues.push({ scope: "step", id: s.id, message: "Update contact field: choose a valid status." });
        break;
      case "create_task":
        if (!String(c.title || "").trim()) issues.push({ scope: "step", id: s.id, message: "Create task: enter a title." });
        break;
      case "add_note":
        if (!String(c.body || "").trim()) issues.push({ scope: "step", id: s.id, message: "Add note: write the note." });
        break;
      case "assign_user":
        if (!String(c.user || "").trim()) issues.push({ scope: "step", id: s.id, message: "Assign to user: choose a team member." });
        break;
      case "remove_assigned_user":
        break;
      case "set_dnd":
        if (!DND_CHANNELS.some((d) => d.value === c.channel)) issues.push({ scope: "step", id: s.id, message: "Update DND: choose a channel." });
        break;
      case "internal_notification":
        if (!(c.recipients || []).length) issues.push({ scope: "step", id: s.id, message: "Internal notification: choose at least one recipient." });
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
        if (!SETTABLE_APPOINTMENT_STATUSES.includes(c.status)) issues.push({ scope: "step", id: s.id, message: "Update appointment status: choose a status." });
        break;
      case "add_to_workflow":
      case "remove_from_workflow":
        if (!c.workflow_id) issues.push({ scope: "step", id: s.id, message: `${label}: choose a workflow.` });
        else if (c.workflow_id !== "all" && ctx.workflowIds && !ctx.workflowIds.has(c.workflow_id)) issues.push({ scope: "step", id: s.id, message: `${label}: the selected workflow no longer exists.` });
        break;
      case "custom_webhook":
        if (!/^https?:\/\/.+/i.test(String(c.url || "").trim())) issues.push({ scope: "step", id: s.id, message: "Webhook: enter a URL starting with http:// or https://." });
        break;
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
      case "goal_event":
        if (!(c.conditions || []).some((x) => x.field && x.operator)) issues.push({ scope: "step", id: s.id, message: "Goal event: add the condition that means the goal is reached." });
        for (const cond of c.conditions || []) {
          const problem = conditionProblem(cond);
          if (problem) issues.push({ scope: "step", id: s.id, message: `Goal event: ${problem}` });
        }
        break;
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

function conditionProblem(c) {
  if (!c || !c.field || !c.operator) return "choose a field and an operator.";
  if (operatorNeedsValue(c.operator) && !String(c.value ?? "").trim()) return "enter a value.";
  const def = CONDITION_FIELDS.find((f) => f.value === c.field);
  if (def?.inputType === "number" && operatorNeedsValue(c.operator) && !Number.isFinite(Number(c.value))) return "enter a number.";
  return null;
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
    if (f.kind === "opportunity_field" && !raw) v = "";
    if (v) bits.push(`${f.label.split(" (")[0].toLowerCase()}: ${v}`);
  }
  if ((t.conditions || []).length) bits.push(`${t.conditions.length} filter${t.conditions.length > 1 ? "s" : ""}`);
  return bits.join(" · ") || def.desc;
}

export function describeStep(step, lookups = {}) {
  const c = step.config || {};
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
      return amt === 0 ? `Wait until ${target}` : `Wait until ${amt} ${unit} ${c.direction === "after" ? "after" : "before"} ${target}`;
    }
    const span = c.amount ? `${c.amount} ${Number(c.amount) === 1 ? String(c.unit).replace(/s$/, "") : c.unit}` : "";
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
    case "send_sms": return lookups.sms?.[c.template_id] || "Choose a message";
    case "send_email": return lookups.email?.[c.template_id] || "Choose a template";
    case "add_tag": case "remove_tag": return c.tag || "Enter a tag";
    case "update_contact_field": return c.field ? `${c.field.replace("custom_fields.", "")} = ${c.value || "(empty)"}` : "Choose a field";
    case "create_task": return c.title || "Enter a title";
    case "add_note": return c.body ? c.body.slice(0, 60) : "Write a note";
    case "assign_user": return c.user ? lookups.staff?.[c.user] || lookups.staffAlias?.[String(c.user).trim().toLowerCase()] || c.user : "Choose a team member";
    case "remove_assigned_user": return "Clear the assigned user";
    case "set_dnd": return `${c.enabled === false ? "Turn off" : "Turn on"} DND · ${c.channel || "?"}`;
    case "internal_notification": return (c.recipients || []).length ? `To ${c.recipients.length} team member${c.recipients.length > 1 ? "s" : ""}` : "Choose recipients";
    case "create_update_opportunity": return c.stage ? `Stage: ${c.stage}` : c.pipeline_id ? "Pick a stage (default: first)" : "Choose a pipeline";
    case "remove_opportunity": return c.pipeline_id === "all" ? "In every pipeline" : c.pipeline_id ? `In ${lookups.pipelines?.[c.pipeline_id] || "the chosen pipeline"}` : "Choose a pipeline";
    case "assign_opportunity_user": return c.user === CONTACT_OWNER ? "To the contact's assigned user" : c.user ? `To ${lookups.staff?.[c.user] || "a team member"}` : "Choose a team member";
    case "add_opportunity_followers":
    case "remove_opportunity_followers": {
      const n = (c.users || []).length;
      return n ? `${n} team member${n > 1 ? "s" : ""}` : "Choose team members";
    }
    case "update_appointment_status": return c.status ? `Set to ${String(c.status).replace("_", " ")}` : "Choose a status";
    case "add_to_workflow": return lookups.workflows?.[c.workflow_id] || "Choose a workflow";
    case "remove_from_workflow": return c.workflow_id === "all" ? "All other workflows" : lookups.workflows?.[c.workflow_id] || "Choose a workflow";
    case "custom_webhook": return c.url ? `${c.method || "POST"} ${safeHost(c.url)}` : "Enter a URL";
    case "send_review_request": return `By ${c.channel === "email" ? "email" : "SMS"}`;
    case "formatter": {
      const op = FORMATTER_OPERATIONS.find((o) => o.value === c.operation);
      return op && c.output_field ? `${op.label} → ${c.output_field.replace("custom_fields.", "")}` : "Choose an operation";
    }
    case "goal_event": return (c.conditions || []).some((x) => x.field) ? `${c.conditions.length} condition${c.conditions.length > 1 ? "s" : ""}${c.if_not_met === "end" ? " · ends if not met" : ""}` : "Add a goal condition";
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
