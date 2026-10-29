import { newId } from "./workflowModel.js";

/**
 * Starter workflows. They only use steps that really run. Anything that needs a
 * choice from the account (which SMS / email template) is left empty, so the
 * builder flags it and the workflow cannot be published until it is filled in.
 */
export const WORKFLOW_TEMPLATES = [
  {
    id: "speed-to-lead",
    name: "Speed to lead",
    desc: "New contact → tag it, create a follow-up task, and text them right away.",
    build: () => ({
      triggers: [{ id: newId("trg"), type: "contact_created", config: {}, conditions: [], condition_match: "all" }],
      steps: [
        { id: newId("stp"), kind: "action", type: "add_tag", config: { tag: "new-lead" } },
        { id: newId("stp"), kind: "action", type: "create_task", config: { title: "Call {{first_name}} {{last_name}}", description: "New lead - call within 5 minutes.", due_in_days: 1 } },
        { id: newId("stp"), kind: "action", type: "send_sms", config: { template_id: "" } },
      ],
    }),
  },
  {
    id: "no-show-follow-up",
    name: "Appointment no-show follow-up",
    desc: "Appointment marked no-show → wait a day → text them to rebook.",
    build: () => ({
      triggers: [{ id: newId("trg"), type: "appointment_status_changed", config: { status: "no_show" }, conditions: [], condition_match: "all" }],
      steps: [
        { id: newId("stp"), kind: "wait", config: { amount: 1, unit: "days" } },
        { id: newId("stp"), kind: "action", type: "send_sms", config: { template_id: "" } },
        { id: newId("stp"), kind: "action", type: "add_tag", config: { tag: "no-show" } },
      ],
    }),
  },
  {
    id: "birthday-wishes",
    name: "Birthday wishes",
    desc: "On a contact's birthday → send them an email.",
    build: () => ({
      triggers: [{ id: newId("trg"), type: "birthday_reminder", config: {}, conditions: [], condition_match: "all" }],
      steps: [{ id: newId("stp"), kind: "action", type: "send_email", config: { template_id: "" } }],
    }),
  },
  {
    id: "nurture-with-reply-check",
    name: "Lead nurture with reply check",
    desc: "Tagged contact → text, wait 2 days, then branch: customers get a thank-you task, everyone else a second text. Stops if they reply.",
    settings: { allow_reenrollment: false, stop_on_response: true },
    build: () => {
      const branchId = newId("brn");
      return {
        triggers: [{ id: newId("trg"), type: "tag_added", config: { tag: "nurture" }, conditions: [], condition_match: "all" }],
        steps: [
          { id: newId("stp"), kind: "action", type: "send_sms", config: { template_id: "" } },
          { id: newId("stp"), kind: "wait", config: { amount: 2, unit: "days" } },
          {
            id: newId("stp"), kind: "if_else", name: "Already a customer?",
            branches: [{ id: branchId, name: "Customer", match: "all", conditions: [{ field: "contact.status", operator: "equals", value: "customer" }], steps: [
              { id: newId("stp"), kind: "action", type: "create_task", config: { title: "Thank {{first_name}} for their business", description: "", due_in_days: 1 } },
            ] }],
            else_steps: [{ id: newId("stp"), kind: "action", type: "send_sms", config: { template_id: "" } }],
          },
        ],
      };
    },
  },
];
