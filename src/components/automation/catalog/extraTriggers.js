// i18n-ignore-file: English source labels; workflowModel.js runs localizeTexts() over these lists (see modelText.js)
/**
 * Extra workflow triggers, merged into TRIGGER_CATALOG (workflowModel.js). Same shape as the built-in catalog:
 *   [{ group: "Contact", items: [{ type, label, icon, desc, fields: [{ key, label, kind, options? }], special?, defaults? }] }]
 * Items for an existing group name are appended to that group; new group names become new groups (in order).
 * Field kinds not handled by panels.jsx TriggerField are rendered through catalog/extraTriggerFields.jsx.
 * `defaults` is copied into a new trigger's config (createTrigger).
 * Pure JS (no JSX): node tests import workflowModel.js.
 *
 * Every type here is a backend trigger (functions/src/automation/engine.js TRIGGER_TYPES): the detectors / sweeps
 * that fire it and the config keys its filters read are listed next to each item.
 */

const any = { value: "", label: "Any" };
const amountFields = [
  { key: "min_amount", kind: "number", label: "Minimum amount (optional)" },
  { key: "max_amount", kind: "number", label: "Maximum amount (optional)", placeholder: "No maximum" },
];
const RATINGS = [1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: `${n} star${n > 1 ? "s" : ""}` }));
/**
 * Documents & Contracts trigger filters. "document_template" is rendered by DocumentTemplateField
 * (actionFields/ActionExtras.jsx) once registered in catalog/extraTriggerFields.jsx EXTRA_FIELD_KINDS; until then the
 * builder shows a plain text box for the template id.
 */
export const DOCUMENT_KIND_OPTIONS = [
  { value: "", label: "Any type" },
  { value: "contract", label: "Contract" },
  { value: "proposal", label: "Proposal" },
  { value: "agreement", label: "Agreement" },
  { value: "other", label: "Other" },
];
const DOCUMENT_FILTERS = [
  { key: "template_id", kind: "document_template", label: "Template (leave empty for any)" },
  { key: "kind", kind: "select", label: "Document type", options: DOCUMENT_KIND_OPTIONS },
];

export const SCHEDULE_FREQUENCY_OPTIONS = [
  { value: "daily", label: "Every day" },
  { value: "weekly", label: "Every week" },
  { value: "monthly", label: "Every month" },
];
export const WEEKDAY_OPTIONS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((label, value) => ({ value, label }));
export const SCHEDULE_AUDIENCES = [
  { value: "tag", label: "Contacts with a tag" },
  { value: "smart_list", label: "A saved smart list" },
];
/** Most contacts one scheduled run enrolls (the engine's cap is the same). */
export const MAX_SCHEDULE_CONTACTS = 5000;
export const REPLY_INTENTS = [
  { value: "", label: "Any reply" },
  { value: "yes", label: "Yes-like (yes, ok, sure, 👍)" },
  { value: "no", label: "No-like (no, nope, not now)" },
  { value: "stop", label: "Stop-like (STOP, unsubscribe, remove me)" },
];

export const EXTRA_TRIGGER_GROUPS = [
  {
    group: "Contact",
    items: [
      // engine.detectContactEvents (assigned_to changed) - config.user_id / from_user_id
      {
        type: "contact_assigned", label: "Assigned user changed", icon: "UserCog",
        desc: "Runs when a contact gets a new assigned user (or the assigned user is removed).",
        fields: [
          { key: "user_id", kind: "staff", label: "Now assigned to" },
          { key: "from_user_id", kind: "staff", label: "Previously assigned to" },
        ],
      },
      // triggers.runBirthdayReminders (daily) - config.field / offset_days / direction / time / every_year
      {
        type: "custom_date_reminder", label: "Custom date reminder", icon: "CalendarCheck",
        desc: "Runs a number of days before or after a date saved on the contact (date of birth or a date custom field), at the time you pick in your sub-account's time zone.",
        fields: [
          { key: "field", kind: "date_field", label: "Date field", required: true },
          { key: "offset_days", kind: "number", label: "Days before / after (0 = on the date)", placeholder: "0", min: 0 },
          { key: "direction", kind: "select", label: "When", options: [{ value: "before", label: "Before the date" }, { value: "after", label: "After the date" }] },
          { key: "time", kind: "time", label: "Time of day" },
          { key: "every_year", kind: "select", label: "Repeat every year", options: [{ value: "", label: "Automatic (yes for date of birth)" }, { value: "yes", label: "Yes - ignore the year" }, { value: "no", label: "No - only that exact date" }] },
        ],
        defaults: { offset_days: 0, direction: "before", time: "09:00" },
      },
      // engine.detectActivityEvents (type note) - config.keywords
      {
        type: "note_added", label: "Note added", icon: "StickyNote",
        desc: "Runs when someone adds a note to a contact. Notes written by workflows don't trigger workflows.",
        fields: [{ key: "keywords", kind: "keywords", label: "Only when the note mentions (optional)" }],
      },
      {
        type: "note_changed", label: "Note changed", icon: "PenLine",
        desc: "Runs when someone edits the text of a contact's note.",
        fields: [{ key: "keywords", kind: "keywords", label: "Only when the note mentions (optional)" }],
      },
    ],
  },
  {
    group: "Tasks",
    items: [
      // sweeps.syncTaskReminders + fireTaskReminders (per minute) - config.amount / unit
      {
        type: "task_due_reminder", label: "Task due reminder", icon: "Bell",
        desc: "Runs a set time before a contact's task is due. Tasks with only a date are due at 9:00 in your sub-account's time zone; completed tasks are skipped.",
        fields: [
          { key: "amount", kind: "number", label: "How long before it is due (0 = at the due time)", placeholder: "1", min: 0 },
          { key: "unit", kind: "select", label: "Unit", options: [{ value: "minutes", label: "Minutes" }, { value: "hours", label: "Hours" }, { value: "days", label: "Days" }] },
        ],
        defaults: { amount: 1, unit: "hours" },
      },
    ],
  },
  {
    group: "Forms",
    items: [
      // functions/src/leadAds/process.js -> emit.emitEvents - config.page_id / form_id / platform (engine.triggerMatches);
      // page_name / form_name are saved next to the ids for the canvas (catalog/leadAdsTriggerFields.jsx)
      {
        type: "facebook_lead_form_submitted", label: "Facebook lead form submitted", icon: "Megaphone",
        desc: "Runs when someone fills in one of your Facebook or Instagram lead ad forms (Settings → Integrations → Facebook & Instagram Lead Ads). Answers are in {{trigger.answers.<question key>}}, the ad in {{trigger.ad_name}} and {{trigger.campaign_name}}.",
        fields: [
          { key: "page_id", kind: "lead_ads_page", label: "Facebook Page (leave empty for any)" },
          { key: "form_id", kind: "lead_ads_form", label: "Lead form (leave empty for any)" },
          { key: "platform", kind: "select", label: "Where the ad ran", options: [any, { value: "facebook", label: "Facebook" }, { value: "instagram", label: "Instagram" }] },
        ],
      },
      // engine.detectFormSubmissionEvents (FormSubmission.form_kind "survey") - config.form_id + answer filter
      {
        type: "survey_submitted", label: "Survey submitted", icon: "FileText",
        desc: "Runs when a contact submits a survey (a form with more than one step, Sites → Forms).",
        fields: [
          { key: "form_id", kind: "form", label: "Survey (leave empty for any survey)" },
          { key: "answer_field", kind: "form_answer", label: "Only when an answer is (optional)" },
        ],
      },
    ],
  },
  {
    group: "Payments",
    items: [
      // engine.detectInvoiceEvents
      { type: "invoice_sent", label: "Invoice sent", icon: "Receipt", desc: "Runs when an invoice is sent to the contact (also text-to-pay).", fields: [...amountFields] },
      // sweeps.sweepOverdueInvoices (daily) - config.days
      {
        type: "invoice_overdue", label: "Invoice overdue", icon: "Receipt",
        desc: "Runs once when one of the contact's sent invoices is the number of days past its due date you set (checked daily).",
        fields: [{ key: "days", kind: "number", label: "Days past the due date", placeholder: "1", min: 1 }, ...amountFields],
        defaults: { days: 1 },
      },
      // engine.detectPaymentEvents (succeeded, source link / checkout)
      { type: "order_submitted", label: "Order submitted", icon: "CreditCard", desc: "Runs when the contact pays through a payment link or checkout.", fields: [...amountFields] },
      // engine.detectPaymentEvents (refunded_cents grew) - config.refund_type
      {
        type: "payment_refunded", label: "Refund issued", icon: "Undo", desc: "Runs when a payment from the contact is refunded, fully or in part.",
        fields: [{ key: "refund_type", kind: "select", label: "Refund", options: [{ value: "", label: "Full or partial" }, { value: "full", label: "Full refunds only" }, { value: "partial", label: "Partial refunds only" }] }, ...amountFields],
      },
      // payments.js -> emit.emitDocChange("PaySubscription") - config.product_id
      { type: "subscription_created", label: "Subscription started", icon: "Redo", desc: "Runs when the contact starts a subscription (also a free trial).", fields: [{ key: "product_id", kind: "pay_product", label: "Product (leave empty for any)" }, ...amountFields] },
      { type: "subscription_cancelled", label: "Subscription cancelled", icon: "Delete", desc: "Runs when one of the contact's subscriptions ends: cancelled by you or the customer, or after failed renewals.", fields: [{ key: "product_id", kind: "pay_product", label: "Product (leave empty for any)" }, ...amountFields] },
    ],
  },
  {
    group: "Memberships",
    items: [
      // memberships.js -> emit.emitMembership - config.offer_id
      { type: "membership_access_granted", label: "Membership access granted", icon: "UserCheck", desc: "Runs when the contact gets access to a membership offer (purchase, free offer or added by your team).", fields: [{ key: "offer_id", kind: "offer", label: "Offer (leave empty for any)" }] },
      { type: "membership_access_revoked", label: "Membership access revoked", icon: "UserMinus", desc: "Runs when the contact's access to a membership offer is removed.", fields: [{ key: "offer_id", kind: "offer", label: "Offer (leave empty for any)" }] },
      // memberships.js (member portal progress) -> emit.emitMembership - config.course_id / lesson_id
      // (engine.triggerMatches); the contact is the member's contact.
      {
        type: "membership_lesson_completed", label: "Lesson completed", icon: "CheckCircle2",
        desc: "Runs when a member marks a lesson complete in your member portal. Their course progress is in {{trigger.progress_pct}}.",
        fields: [
          { key: "course_id", kind: "course", label: "Course (leave empty for any)" },
          { key: "lesson_id", kind: "lesson", label: "Lesson (leave empty for any)" },
        ],
      },
      {
        type: "membership_course_completed", label: "Course completed", icon: "GraduationCap",
        desc: "Runs when a member has completed every lesson of a course in your member portal.",
        fields: [{ key: "course_id", kind: "course", label: "Course (leave empty for any)" }],
      },
    ],
  },
  {
    group: "Reputation",
    items: [
      // sweeps.sweepNewReviews (per minute) - config.min_rating / max_rating / platform
      {
        type: "review_received", label: "Review received", icon: "Star",
        desc: "Runs when a review is recorded under Reputation → Reviews for one of your contacts (matched by the reviewer's contact or email).",
        fields: [
          { key: "min_rating", kind: "select", label: "Lowest rating", options: [any, ...RATINGS] },
          { key: "max_rating", kind: "select", label: "Highest rating", options: [any, ...RATINGS] },
          { key: "platform", kind: "select", label: "Platform", options: [any, { value: "google", label: "Google" }, { value: "facebook", label: "Facebook" }, { value: "yelp", label: "Yelp" }, { value: "other", label: "Other" }] },
        ],
      },
    ],
  },
  {
    group: "Documents & Contracts",
    // functions/src/documents -> emit.emitEvents - config.template_id / kind (engine.triggerMatches). The contact is
    // the recipient's contact for viewed / signed / declined (else the document's contact).
    items: [
      { type: "document_sent", label: "Document sent", icon: "FileText", desc: "Runs when a document or contract is sent to the contact for signature (also by a workflow).", fields: DOCUMENT_FILTERS },
      { type: "document_viewed", label: "Document viewed", icon: "MailOpen", desc: "Runs the first time a recipient opens their signing link.", fields: DOCUMENT_FILTERS },
      { type: "document_signed", label: "Document signed", icon: "PenLine", desc: "Runs each time a recipient signs - for a document with several signers, once per signer.", fields: DOCUMENT_FILTERS },
      { type: "document_completed", label: "Document completed", icon: "CheckCircle2", desc: "Runs when everyone has signed and the document is complete.", fields: DOCUMENT_FILTERS },
      { type: "document_declined", label: "Document declined", icon: "OctagonX", desc: "Runs when a recipient declines to sign. The reason is in {{trigger.decline_reason}}.", fields: DOCUMENT_FILTERS },
    ],
  },
  {
    group: "Schedule",
    items: [
      // sweeps.runSchedulers (per minute) - config.frequency / weekdays / month_day / time / audience / tag /
      // smart_list_id / max_contacts
      {
        type: "scheduler", label: "Scheduler (recurring)", icon: "Clock",
        desc: "Runs every day, week or month at the time you pick (your sub-account's time zone) for every contact with a tag or in a saved smart list.",
        fields: [
          { key: "frequency", kind: "schedule", label: "Repeats", required: true },
          { key: "audience", kind: "audience", label: "Contacts", required: true },
        ],
        defaults: { frequency: "daily", time: "09:00", audience: "tag", tag: "", max_contacts: 500 },
      },
    ],
  },
];
