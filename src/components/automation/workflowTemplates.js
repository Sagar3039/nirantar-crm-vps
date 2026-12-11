// i18n-ignore-file: the English labels here are the source text; localizeTexts() (modelText.js) shows them through automation:model
import { newId, newWebhookSecret } from "./workflowModel.js";
import { localizeTexts } from "./modelText.js";

/**
 * Recipes: ready-made workflows (GoHighLevel "recipes"). They only use triggers and steps from the catalog in
 * workflowModel.js, so everything in them really runs. Anything that needs a choice from the sub-account (which
 * SMS / email template, which team members, which trigger link) is left empty: the builder and the list's
 * "Needs review" flag it, and the workflow cannot be published until it is filled in.
 *
 * Recipe shape: { id, name, desc, category, settings?, pipeline?, build(pipelineId?) -> { triggers, steps } }.
 * `id`s are stable (never rename one: nothing stores them today, but links and analytics may).
 */

// ---- tiny builders (fresh ids on every build) -------------------------------

const trigger = (type, config = {}) => ({ id: newId("trg"), type, config, conditions: [], condition_match: "all" });
const action = (type, config = {}, name) => ({ id: newId("stp"), kind: "action", type, config, ...(name ? { name } : {}) });
const sms = (name) => action("send_sms", { template_id: "" }, name);
const email = (name) => action("send_email", { template_id: "" }, name);
const tag = (value) => action("add_tag", { tag: value });
const untag = (value) => action("remove_tag", { tag: value });
const task = (title, description = "", dueInDays = 1) => action("create_task", { title, description, due_in_days: dueInDays });
const note = (body) => action("add_note", { body });
const notify = (subject, body) => action("internal_notification", { recipients: [], subject, body });
const wait = (amount, unit) => ({ id: newId("stp"), kind: "wait", config: { mode: "duration", amount, unit } });
const waitForReply = (amount, unit) => ({ id: newId("stp"), kind: "wait", name: "Wait for a reply", config: { mode: "reply", amount, unit } });
const beforeAppointment = (amount, unit) => ({
  id: newId("stp"), kind: "wait", name: `${amount} ${amount === 1 ? unit.replace(/s$/, "") : unit} before the appointment`,
  config: { mode: "event_time", anchor: "appointment", direction: "before", amount, unit },
});
const ifReplied = (yes, no) => ({
  id: newId("stp"), kind: "if_else", name: "Did they reply?",
  branches: [{ id: newId("brn"), name: "Replied", match: "all", conditions: [{ field: "workflow.last_wait_result", operator: "equals", value: "replied" }], steps: yes }],
  else_steps: no,
});

/**
 * "Qualify prospects": email, then a call with a voicemail, then a text; anyone who replies moves on in the pipeline
 * and the team books the call. Every message is written already (edit it in the builder).
 * `pipeline` (made by the Workflows page when the recipe is used, see createWorkflow there) fills in pipeline_id;
 * without it the step asks for one.
 */
const QUALIFY_STAGES = [["New prospect", "#3b82f6"], ["Contacted", "#0ea5e9"], ["Replied", "#8b5cf6"], ["Call booked", "#f59e0b"], ["Qualified", "#10b981"], ["Not a fit", "#64748b"]]
  .map(([name, color], order) => ({ name, color, order }));
const qualify = ({ tagName, subject, emailBody, voicemail, text }) => (pipelineId = "") => {
  const stage = (name) => action("create_update_opportunity", { v: 2, pipeline_id: pipelineId, stage_id: "", stage: pipelineId ? name : "", title: "", value: "", status: "", lost_reason: "", source: "", owner: "", allow_backward: false, allow_duplicate: false }, `Pipeline: ${name}`);
  const replied = () => [
    stage("Replied"),
    notify("{{full_name}} replied", "{{full_name}} replied ({{phone}} · {{email}}). Answer them and book the call."),
    task("Book a call with {{first_name}}", "They replied. Ask your qualifying questions and put the call on your calendar.", 1),
  ];
  const next = (steps) => [waitForReply(1, "days"), ifReplied(replied(), steps)];
  return {
    triggers: [trigger("tag_added", { tag: tagName })],
    steps: [
      stage("New prospect"),
      action("send_email", { mode: "inline", subject, body: emailBody, body_format: "text", template_id: "", attachments: [] }, "1. Email: first hello"),
      stage("Contacted"),
      ...next([
        action("create_task", { title: "Call {{first_name}} and leave a voicemail", description: voicemail, task_type: "call", assignee: "", due_amount: 0, due_unit: "days" }, "2. Voicemail: personal follow-up"),
        ...next([
          action("send_sms", { mode: "inline", body: text, template_id: "", from: "", attachments: [] }, "3. Text: quick reply"),
          ...next([tag("no-reply")]),
        ]),
      ]),
    ],
  };
};

export const RECIPE_CATEGORIES = ["Lead nurture", "Appointments", "Sales", "Conversations", "Customer care", "Marketing", "Payments", "Integrations"];

export const WORKFLOW_TEMPLATES = [
  {
    id: "speed-to-lead",
    category: "Lead nurture",
    name: "Fast 5-minute lead response",
    desc: "New contact → assign an owner, alert your team, create a call task and text the lead right away.",
    build: () => ({
      triggers: [trigger("contact_created")],
      steps: [
        tag("new-lead"),
        action("assign_user", { user: "" }),
        notify("New lead: {{full_name}}", "{{full_name}} just came in ({{phone}} · {{email}}). Call them within 5 minutes."),
        task("Call {{first_name}} {{last_name}}", "New lead - call within 5 minutes.", 1),
        sms("Instant hello text"),
      ],
    }),
  },
  {
    id: "new-lead-nurture",
    category: "Lead nurture",
    name: "New lead nurture",
    desc: "Form submitted → text and email them, wait a day for a reply. Replied: tag and task. No reply: follow up by text and email.",
    build: () => ({
      triggers: [trigger("form_submitted", { form_id: "" })],
      steps: [
        tag("new-lead"),
        sms("Thanks-for-reaching-out text"),
        email("Welcome email"),
        waitForReply(1, "days"),
        ifReplied(
          [tag("engaged"), task("Follow up with {{first_name}} - they replied", "", 1)],
          [sms("Follow-up text"), wait(2, "days"), email("Follow-up email")],
        ),
      ],
    }),
  },
  {
    id: "qualify-prospects",
    category: "Lead nurture",
    name: "Qualify prospects (email, voicemail, text, booking)",
    desc: "Tag “qualify” added → email, then a call with a voicemail, then a text, a day apart. Whoever replies moves on in the pipeline and your team books the call. All the words are written; a pipeline is added for you.",
    pipeline: { name: "Prospect qualification", stages: QUALIFY_STAGES },
    build: qualify({
      tagName: "qualify",
      subject: "{{first_name}}, a quick question",
      emailBody: "Hi {{first_name}},\n\nThanks for your interest. I'd like to find out if we're a good fit before taking up your time.\n\nCould you reply with two things?\n1. What are you hoping to get done?\n2. When would you like to start?\n\nI'll answer with the next step.\n\nTalk soon",
      voicemail: "Voicemail: Hi {{first_name}}, I sent you an email yesterday about your request. I'd like to hear what you need and tell you how we can help. Call me back at this number, or just reply to my email. Thanks!",
      text: "Hi {{first_name}}, I emailed and called about your request. Is now still a good time to talk? Reply with a day that suits you and I'll set up a short call.",
    }),
  },
  {
    id: "qualify-franchise-prospects",
    category: "Lead nurture",
    name: "Qualify franchise prospects (email, voicemail, text, booking)",
    desc: "For franchise consultants. Tag “franchise-prospect” added → email, then a call with a voicemail, then a text, a day apart. Whoever replies moves on in the pipeline and you book the call. All the words are written; a pipeline is added for you.",
    pipeline: { name: "Franchise prospects", stages: QUALIFY_STAGES },
    build: qualify({
      tagName: "franchise-prospect",
      subject: "{{first_name}}, your franchise search",
      emailBody: "Hi {{first_name}},\n\nThanks for looking into owning a franchise. A few questions first, so I only show you brands that fit.\n\nCould you reply with:\n1. How much you could put in (a rough range is fine)\n2. The area where you'd like to open\n3. When you'd like to start\n\nThen we'll set up a short call.\n\nTalk soon",
      voicemail: "Voicemail: Hi {{first_name}}, this is about your interest in owning a franchise. I sent you an email with three short questions. Once I know your budget and area, I can show you brands that fit. Call me back at this number, or just reply to the email. Thanks!",
      text: "Hi {{first_name}}, are you still thinking about owning a franchise? Reply with a day that suits you and I'll set up a 20-minute call.",
    }),
  },
  {
    id: "nurture-with-reply-check",
    category: "Lead nurture",
    name: "Lead nurture with reply check",
    desc: "Tagged contact → text, wait 2 days, then branch: customers get a thank-you task, everyone else a second text. Stops if they reply.",
    settings: { allow_reenrollment: false, stop_on_response: true },
    build: () => {
      const branchId = newId("brn");
      return {
        triggers: [trigger("tag_added", { tag: "nurture" })],
        steps: [
          sms("First nurture text"),
          wait(2, "days"),
          {
            id: newId("stp"), kind: "if_else", name: "Already a customer?",
            branches: [{ id: branchId, name: "Customer", match: "all", conditions: [{ field: "contact.status", operator: "equals", value: "customer" }], steps: [
              task("Thank {{first_name}} for their business", "", 1),
            ] }],
            else_steps: [sms("Second nurture text")],
          },
        ],
      };
    },
  },
  {
    id: "re-engage-cold-leads",
    category: "Lead nurture",
    name: "Re-engage cold leads",
    desc: "Tag “cold-lead” added → a 1-week drip of email, text and email. Anyone who replies leaves the drip.",
    settings: { allow_reenrollment: true, stop_on_response: true },
    build: () => ({
      triggers: [trigger("tag_added", { tag: "cold-lead" })],
      steps: [
        email("Checking-in email"),
        wait(3, "days"),
        sms("Quick question text"),
        wait(4, "days"),
        email("Last-chance email"),
        untag("cold-lead"),
      ],
    }),
  },
  {
    id: "appointment-confirmation-reminders",
    category: "Appointments",
    name: "Appointment confirmation + reminders",
    desc: "Appointment booked → confirm by text and email, then remind them 24 hours and 1 hour before it starts.",
    build: () => ({
      triggers: [trigger("appointment_created")],
      steps: [
        sms("Booking confirmation text"),
        email("Booking confirmation email"),
        beforeAppointment(24, "hours"),
        sms("24-hour reminder text"),
        beforeAppointment(1, "hours"),
        sms("1-hour reminder text"),
      ],
    }),
  },
  {
    id: "no-show-follow-up",
    category: "Appointments",
    name: "Appointment no-show follow-up",
    desc: "Appointment marked no-show → tag them, text an hour later to rebook, email the next day and create a call task.",
    build: () => ({
      triggers: [trigger("appointment_status_changed", { status: "no_show" })],
      steps: [
        tag("no-show"),
        wait(1, "hours"),
        sms("Sorry-we-missed-you text"),
        wait(1, "days"),
        email("Rebook email"),
        task("Call {{first_name}} to rebook their appointment", "", 1),
      ],
    }),
  },
  {
    id: "review-request-after-visit",
    category: "Customer care",
    name: "Review request after appointment",
    desc: "Appointment completed → wait 2 hours, ask for a review by text, and tag them.",
    build: () => ({
      triggers: [trigger("appointment_status_changed", { status: "completed" })],
      steps: [
        wait(2, "hours"),
        action("send_review_request", { channel: "sms" }),
        tag("review-requested"),
      ],
    }),
  },
  {
    id: "birthday-wishes",
    category: "Customer care",
    name: "Birthday greeting",
    desc: "On a contact's birthday → send them a birthday email and text. Runs every year.",
    settings: { allow_reenrollment: true },
    build: () => ({
      triggers: [trigger("birthday_reminder")],
      steps: [email("Birthday email"), sms("Birthday text")],
    }),
  },
  {
    id: "missed-call-text-back",
    category: "Conversations",
    name: "Missed-call text back",
    desc: "Inbound call missed → text them straight back and create a call-back task.",
    settings: { allow_reenrollment: true },
    build: () => ({
      triggers: [trigger("call_missed", { direction: "inbound" })],
      steps: [
        sms("Sorry-we-missed-your-call text"),
        task("Call back {{first_name}} {{last_name}}", "Missed call from {{phone}}.", 1),
      ],
    }),
  },
  {
    id: "customer-replied-notify",
    category: "Conversations",
    name: "Customer replied → notify the team",
    desc: "A contact sends an SMS, WhatsApp or email → email the team members you pick and log a note.",
    settings: { allow_reenrollment: true },
    build: () => ({
      triggers: [trigger("inbound_message_received", { channel: "" })],
      steps: [
        notify("{{full_name}} replied", "{{full_name}} just sent a message. Open Conversations to answer them."),
        note("Customer replied - team notified."),
      ],
    }),
  },
  {
    id: "opportunity-stage-follow-up",
    category: "Sales",
    name: "Opportunity stage follow-up",
    desc: "A deal moves to another stage → create a follow-up task and log a note. Pick the pipeline and stage in the trigger.",
    settings: { allow_reenrollment: true },
    build: () => ({
      triggers: [trigger("opportunity_stage_changed", { pipeline_id: "", stage: "" })],
      steps: [
        task("Follow up: {{opportunity.name}} is now in {{opportunity.stage}}", "Deal value {{opportunity.value}}.", 1),
        note("Deal moved to {{opportunity.stage}}."),
      ],
    }),
  },
  {
    id: "stale-opportunity-nudge",
    category: "Sales",
    name: "Stale opportunity nudge",
    desc: "A deal sits in the same stage for 7 days → create a task, alert the team and send the contact a check-in text.",
    settings: { allow_reenrollment: true },
    build: () => ({
      triggers: [trigger("opportunity_stale", { days: 7, pipeline_id: "", stage: "" })],
      steps: [
        task("Unstick {{opportunity.name}}", "This deal has been in {{opportunity.stage}} for a week.", 1),
        notify("Stuck deal: {{opportunity.name}}", "{{opportunity.name}} ({{full_name}}) has not moved from {{opportunity.stage}} in 7 days."),
        sms("Check-in text"),
      ],
    }),
  },
  {
    id: "won-deal-onboarding",
    category: "Sales",
    name: "Won deal onboarding",
    desc: "Deal marked won → make them a customer, send a welcome email, book a kick-off task and follow up after 3 days.",
    settings: { allow_reenrollment: true },
    build: () => ({
      triggers: [trigger("opportunity_status_changed", { pipeline_id: "", status: "won" })],
      steps: [
        action("update_contact_field", { field: "status", value: "customer" }),
        tag("customer"),
        email("Welcome aboard email"),
        task("Kick-off call with {{first_name}}", "Won: {{opportunity.name}}.", 1),
        wait(3, "days"),
        email("Getting-started tips email"),
      ],
    }),
  },
  {
    id: "lost-deal-re-engagement",
    category: "Sales",
    name: "Lost deal re-engagement",
    desc: "Deal marked lost → tag them, wait 30 days, then reach out again by email and text.",
    settings: { allow_reenrollment: true, stop_on_response: true },
    build: () => ({
      triggers: [trigger("opportunity_status_changed", { pipeline_id: "", status: "lost" })],
      steps: [
        tag("lost-deal"),
        wait(30, "days"),
        email("Still-interested email"),
        wait(2, "days"),
        sms("Still-interested text"),
      ],
    }),
  },
  {
    id: "trigger-link-clicked",
    category: "Marketing",
    name: "Trigger link clicked → tag + notify",
    desc: "A contact clicks one of your Trigger Links → tag them as interested and email your team.",
    build: () => ({
      triggers: [trigger("trigger_link_clicked", { link_id: "" })],
      steps: [
        tag("clicked-link"),
        notify("{{full_name}} clicked your link", "{{full_name}} ({{email}}) just clicked a trigger link. Reach out while they're interested."),
      ],
    }),
  },
  {
    id: "invoice-paid-thank-you",
    category: "Payments",
    name: "Invoice paid thank-you",
    desc: "Invoice paid → send a thank-you email, tag them as a paying customer and ask for a review 3 days later.",
    settings: { allow_reenrollment: true },
    build: () => ({
      triggers: [trigger("invoice_paid")],
      steps: [
        email("Thank-you email"),
        tag("paid-customer"),
        wait(3, "days"),
        action("send_review_request", { channel: "email" }),
      ],
    }),
  },
  {
    id: "inbound-webhook-lead",
    category: "Integrations",
    name: "Inbound webhook → new contact",
    desc: "Another app posts a lead to this workflow's webhook URL → the contact is created or matched, tagged and given a call task.",
    build: () => ({
      triggers: [{ ...trigger("inbound_webhook"), config: { webhook_secret: newWebhookSecret() } }],
      steps: [
        tag("webhook-lead"),
        action("update_contact_field", { field: "source", value: "Webhook" }),
        task("New lead from webhook: {{full_name}}", "", 1),
      ],
    }),
  },
];

export const RECIPE_BY_ID = Object.fromEntries(WORKFLOW_TEMPLATES.map((r) => [r.id, r]));

localizeTexts(WORKFLOW_TEMPLATES);
