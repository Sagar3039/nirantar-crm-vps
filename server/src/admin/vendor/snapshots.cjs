/* Vendored unchanged from functions/src/snapshots.js (only require paths differ). Re-copy when the Firebase file changes. */
/**
 * Account Snapshots & Industry Templates.
 *
 * Agencies can:
 *   1. Browse the platform's pre-built industry templates.
 *   2. Capture a snapshot of a sub-account's setup: workflows (+ folders), email/SMS templates, snippets,
 *      pipelines, booking calendars (+ groups), custom fields/values, tags, trigger links, forms,
 *      smart lists and sites. Per-contact data, counters, secrets and connections are never copied.
 *   3. Deploy a snapshot into one or many sub-accounts. Every internal reference (a workflow step
 *      pointing at a template, pipeline, custom field, trigger link, calendar, form, folder, another
 *      workflow...) is rewritten to the id of the copy in the target sub-account (see remapRefs).
 *      Items that already exist by name are skipped or overwritten (onConflict). Custom fields, custom values and
 *      custom field folders never get a second copy (customSchema/service.js): fields match per object, and by key too.
 *   4. Share a snapshot with another agency through a secret link (token), which imports a copy.
 *
 * Snapshots require a plan with the "snapshots" feature (billing assertFeature).
 */

const crypto = require("node:crypto");
const { onCall, HttpsError } = require("../../apps/fb/https.cjs") /* VPS: was firebase-functions/v2/https */;
const guard = require("../../apps/fb/guard.cjs") /* VPS: was ./lib/guard */;
const { db } = require("../../apps/fb/admin.cjs") /* VPS: was ./lib/admin */;
const { billingService } = require("../../apps/fb/billingHooks.cjs") /* VPS: was ./billing/hooks */;
const { enforceRateLimit } = require("../../apps/fb/rateLimit.cjs") /* VPS: was ./lib/rateLimit */;
const { writeAudit } = require("../../apps/fb/audit.cjs") /* VPS: was ./lib/audit */;
const { normalizeStages, findStage, dealWriteFields } = require("./fbDealModel.cjs") /* VPS: was ./lib/dealModel */;
const customNames = require("./customFieldNames.cjs") /* VPS: was ./lib/customFieldNames */;
const { createCustomSchemaService } = require("./customSchemaService.cjs") /* VPS: was ./customSchema/service */;

// ---------------------------------------------------------------- components ----

/**
 * Every snapshot component: the collection it lives in, how its "name" is read (conflict matching),
 * how many are captured at most, and fields that must never be copied.
 * The order is the deploy order (ids are allocated for everything before anything is written,
 * so the order only matters for readability).
 */
const COMPONENTS = [
  { key: "folders", coll: "Folder", label: "Folders", cap: 200 },
  { key: "custom_fields", coll: "CustomField", label: "Custom fields", cap: 300, nameOf: (d) => d.field_name || d.name },
  { key: "custom_values", coll: "CustomValue", label: "Custom values", cap: 300, nameOf: (d) => d.name || d.key },
  { key: "pipelines", coll: "Pipeline", label: "Pipelines", cap: 50 },
  { key: "email_templates", coll: "EmailTemplate", label: "Email templates", cap: 200, strip: ["last_sent_at", "stats", "sent_count"] },
  { key: "sms_templates", coll: "SmsTemplate", label: "SMS templates", cap: 200, strip: ["migrated_to_snippet"] },
  { key: "snippets", coll: "Snippet", label: "Snippets", cap: 200, strip: ["usage_count"] },
  { key: "trigger_links", coll: "TriggerLink", label: "Trigger links", cap: 200, strip: ["click_count", "unique_click_count", "last_clicked_at", "key"] },
  { key: "calendar_groups", coll: "CalendarGroup", label: "Calendar groups", cap: 50 },
  {
    key: "calendars", coll: "BookingCalendar", label: "Calendars", cap: 100, nameOf: (d) => d.name || d.title,
    strip: ["booking_count", "team_members", "staff", "staff_ids", "user_ids", "assigned_user_ids", "assigned_users", "connection_id"],
    stripPattern: /^(google|outlook|external|sync|calendar_connection)/i,
  },
  { key: "forms", coll: "Form", label: "Forms", cap: 100, strip: ["submission_count", "last_submission_at"] },
  { key: "smart_lists", coll: "SmartList", label: "Smart lists", cap: 100, strip: ["contact_ids", "contact_count", "count", "member_ids"] },
  {
    key: "sites", coll: "Site", label: "Sites & funnels", cap: 20,
    strip: ["published_at", "published_slug", "published_version", "published_pages", "domain", "view_count"],
  },
  {
    key: "workflows", coll: "Automation", label: "Workflows", cap: 200,
    // Run counters belong to the source workflow (the list showed its Completed / Goal / Failed numbers on the copy).
    strip: ["enrolled_total", "enrolled_active", "run_count", "completed_count", "failed_count", "stopped_count", "goal_count", "last_run_at", "last_run_status", "last_enrolled_at", "published_at", "published_by", "current_version_id", "version"],
  },
];
const COMPONENT_BY_KEY = Object.fromEntries(COMPONENTS.map((c) => [c.key, c]));

/** What the UI offers as checkboxes, and which components each choice captures. */
const COMPONENT_GROUPS = {
  workflows: ["workflows", "folders"],
  templates: ["email_templates", "sms_templates", "snippets"],
  pipelines: ["pipelines"],
  calendars: ["calendars", "calendar_groups"],
  custom_fields: ["custom_fields", "custom_values", "folders"],
  tags: ["tags"],
  trigger_links: ["trigger_links"],
  forms: ["forms"],
  smart_lists: ["smart_lists"],
  sites: ["sites"],
};

/** Never copied from any document (tenant stamps, audit fields). */
const COMMON_STRIP = new Set([
  "id", "sub_account_id", "agency_id", "created_at", "created_date", "updated_at", "updated_date", "created_by",
  "updated_by", "owner_uid", "owner_email", "deleted_at", "snapshot_id", "created_via", "imported_at",
]);
/** Secret-looking keys are dropped at any depth (e.g. an inbound-webhook trigger's webhook_secret). */
const SECRET_KEY = /(secret|password|token|api_key|apikey|credential|key_hash)/i;

const MAX_SNAPSHOT_BYTES = 900 * 1024; // Firestore documents max out at 1 MiB
const MAX_DEPLOY_TARGETS = 50;

function expandInclude(include) {
  const list = Array.isArray(include) && include.length ? include : Object.keys(COMPONENT_GROUPS);
  const keys = new Set();
  for (const item of list) {
    if (COMPONENT_GROUPS[item]) COMPONENT_GROUPS[item].forEach((k) => keys.add(k));
    else if (COMPONENT_BY_KEY[item] || item === "tags") keys.add(item);
  }
  return keys;
}

function deepClean(value, depth = 0) {
  if (Array.isArray(value)) return value.map((v) => deepClean(v, depth + 1));
  if (!value || typeof value !== "object") return value;
  if (depth > 12) return null;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined || SECRET_KEY.test(k)) continue;
    out[k] = deepClean(v, depth + 1);
  }
  return out;
}

/** Pure: turns a source document into a portable snapshot item (`_sid` = its source id). */
function captureItem(def, id, data) {
  const out = {};
  const extra = new Set(def.strip || []);
  for (const [k, v] of Object.entries(data || {})) {
    if (COMMON_STRIP.has(k) || extra.has(k)) continue;
    if (def.stripPattern && def.stripPattern.test(k)) continue;
    out[k] = v;
  }
  const item = deepClean(out);
  if (def.key === "workflows") item.status = "draft";
  if (def.key === "sites") item.status = "draft";
  if (def.key === "forms" && item.settings && typeof item.settings === "object") item.settings = { ...item.settings, notify_emails: [] };
  item._sid = id;
  return item;
}

/**
 * Pure: rewrites every reference to a copied document. `idMap` maps source ids to target ids.
 *  - any string equal to a source id ("template_id", "pipeline_id", "folder_id", "link_id", "workflow_id",
 *    "calendar_id", "group_id", "form_id" ... whatever the key is called)
 *  - custom-field references embedded in strings: "custom_fields.<id>", "contact.custom_fields.<id>", "cf:<id>"
 *  - object keys equal to a source id (e.g. { custom_fields: { <id>: value } })
 * Stage ids are copied unchanged, except where a deploy keeps the target's own stage ids (see mergePipelineStages /
 * remapStageRefs).
 */
function remapRefs(value, idMap) {
  const map = idMap instanceof Map ? idMap : new Map(Object.entries(idMap || {}));
  const walk = (v) => {
    if (typeof v === "string") {
      if (map.has(v)) return map.get(v);
      if (v.includes("custom_fields.") || v.includes("cf:")) {
        return v.replace(/(custom_fields\.|cf:)([A-Za-z0-9_-]+)/g, (m, prefix, id) => (map.has(id) ? prefix + map.get(id) : m));
      }
      return v;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      const out = {};
      for (const [k, val] of Object.entries(v)) out[map.has(k) ? map.get(k) : k] = walk(val);
      return out;
    }
    return v;
  };
  return walk(value);
}

const lowerName = (s) => String((s && typeof s === "object" ? s.name : s) || "").trim().toLowerCase();

/**
 * Pure: the stages a deployed pipeline gets (dealModel.normalizeStages: ids, order, probability ...). When it
 * overwrites (or is skipped in favour of) an existing pipeline, a stage whose name matches an existing stage keeps the
 * existing id, so the deals in it stay where they are; an incoming id that belongs to an existing stage of another
 * name gets a fresh id (otherwise that stage's deals would silently move). `idMap`: snapshot stage id -> final id,
 * only for ids that changed.
 */
function mergePipelineStages(incoming, existing = null) {
  const current = (Array.isArray(existing) ? existing : []).filter((s) => s && typeof s === "object" && s.id);
  const keepByName = new Map();
  for (const s of current) if (lowerName(s) && !keepByName.has(lowerName(s))) keepByName.set(lowerName(s), String(s.id));
  const takenIds = new Set(current.map((s) => String(s.id)));
  const prepared = (Array.isArray(incoming) ? incoming : []).filter(Boolean).map((s) => {
    const raw = typeof s === "string" ? { name: s } : { ...s };
    const from = raw.id ? String(raw.id) : null;
    const keep = keepByName.get(lowerName(raw));
    if (keep) raw.id = keep;
    else if (from && takenIds.has(from)) delete raw.id;
    return { ...raw, _from: from };
  });
  const idMap = new Map();
  const stages = normalizeStages(prepared).map(({ _from, ...s }) => {
    if (_from && _from !== s.id) idMap.set(_from, s.id);
    return s;
  });
  return { stages, idMap };
}

/**
 * Pure: points stage references at the stage ids a deploy kept. In any object that names a pipeline (`pipeline_id`,
 * already remapped to the target) found in `stageMaps` (target pipeline id -> Map(old stage id -> new)), every key
 * ending in "stage_id" (stage_id, from_stage_id ...) or "stage_ids" is rewritten. Stage names need no change.
 */
function remapStageRefs(value, stageMaps) {
  if (!stageMaps || !stageMaps.size) return value;
  const walk = (v) => {
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== "object") return v;
    const map = typeof v.pipeline_id === "string" ? stageMaps.get(v.pipeline_id) : null;
    const swap = (x) => (typeof x === "string" && map.has(x) ? map.get(x) : x);
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      if (map && /stage_id$/.test(k)) out[k] = swap(val);
      else if (map && /stage_ids$/.test(k) && Array.isArray(val)) out[k] = val.map(swap);
      else out[k] = walk(val);
    }
    return out;
  };
  return walk(value);
}

function itemName(def, item) {
  const fn = def.nameOf || ((d) => d.name);
  return String(fn(item) || "").trim();
}

/** The customSchema kind of an item (records that must stay unique), or null. Workflow folders are not one. */
function uniqueKind(def, item) {
  if (def.key === "custom_fields") return "field";
  if (def.key === "custom_values") return "value";
  return def.key === "folders" && customNames.isFieldFolder(item) ? "folder" : null;
}

/**
 * What an item is matched on in the target, best first: its name (lower-cased), or for custom fields, custom values and
 * custom field folders what customFieldNames.js compares (per object, and the key).
 */
function matchKeys(def, item) {
  const name = itemName(def, item);
  const normal = customNames.normalizeName(name);
  switch (uniqueKind(def, item)) {
    case "field": {
      const object = customNames.objectOf(item);
      const key = customNames.fieldKeyOf(item);
      return [normal && `name|${object}|${normal}`, key && `key|${object}|${key}`].filter(Boolean);
    }
    case "value": {
      const key = customNames.valueKeyOf(item);
      return [normal && `name|${normal}`, key && `key|${key}`].filter(Boolean);
    }
    case "folder":
      return normal ? [`field folder|${customNames.objectOf(item)}|${normal}`] : [];
    default:
      return name ? [name.toLowerCase()] : [];
  }
}

function randomHex(bytes) {
  return crypto.randomBytes(bytes).toString("hex");
}

function hashToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

/**
 * Pure: brings snapshots stored in the old format (components.templates / old calendar shape / tags as
 * strings / workflows without ids) into the current shape so they still deploy.
 */
function normalizeComponents(comps) {
  const c = { ...(comps || {}) };
  if (Array.isArray(c.templates)) {
    c.email_templates = [...(c.email_templates || [])];
    c.sms_templates = [...(c.sms_templates || [])];
    for (const t of c.templates) {
      const { type, ...rest } = t || {};
      if (type === "sms") c.sms_templates.push(rest);
      else c.email_templates.push(rest);
    }
    delete c.templates;
  }
  if (Array.isArray(c.calendars)) {
    c.calendars = c.calendars.map((cal) => {
      if (!cal || cal.duration_minutes || !cal.slot_duration) return cal;
      const { slot_duration: d, ...rest } = cal;
      return { title: rest.name, duration_minutes: d, active: true, ...rest };
    });
  }
  if (Array.isArray(c.tags)) c.tags = c.tags.map((t) => (typeof t === "string" ? { name: t } : t)).filter((t) => t && t.name);
  for (const def of COMPONENTS) {
    if (!Array.isArray(c[def.key])) continue;
    c[def.key] = c[def.key].filter(Boolean).map((item, i) => (item._sid ? item : { ...item, _sid: `legacy_${def.key}_${i}` }));
  }
  return c;
}

function statsOf(components) {
  const c = normalizeComponents(components);
  const stats = {};
  for (const def of COMPONENTS) stats[`${def.key}_count`] = (c[def.key] || []).length;
  stats.tags_count = (c.tags || []).length;
  // Legacy summary keys the UI still shows.
  stats.templates_count = stats.email_templates_count + stats.sms_templates_count + stats.snippets_count;
  return stats;
}

/** Names only (no bodies) so lists stay small. */
function summaryOf(components) {
  const c = normalizeComponents(components);
  const out = {};
  for (const def of COMPONENTS) {
    const names = (c[def.key] || []).map((i) => itemName(def, i)).filter(Boolean);
    if (names.length) out[def.key] = names.slice(0, 50);
  }
  if ((c.tags || []).length) out.tags = c.tags.map((t) => t.name).slice(0, 50);
  return out;
}

// ---------------------------------------------------------------- pre-built ----

const DEFAULT_SETTINGS = {
  allow_reenrollment: false,
  stop_on_response: false,
  time_window: { enabled: false, days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00", timezone: "UTC" },
};

function smsWorkflow(sid, name, trigger, smsSid) {
  return {
    _sid: sid,
    name,
    status: "draft",
    triggers: [{ id: `trg_${sid}`, type: trigger.type, config: trigger.config || {}, conditions: [], condition_match: "all" }],
    trigger_types: [trigger.type],
    steps: [{ id: `stp_${sid}`, kind: "action", type: "send_sms", config: { template_id: smsSid } }],
    settings: DEFAULT_SETTINGS,
  };
}

function calendar(sid, name, description, minutes) {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return { _sid: sid, name, title: name, slug, description, duration_minutes: minutes, appointment_type: "one_on_one", type: "Personal", active: true };
}

function prebuilt(id, name, description, components) {
  return { id, name, description, category: "industry", agency_id: null, is_prebuilt: true, components, stats: statsOf(components) };
}

const PREBUILT_SNAPSHOTS = {
  "franchise-consultant": prebuilt(
    "franchise-consultant",
    "Franchise Consultant",
    "Candidate pipeline from first call to placement, FDD and placement-fee fields, follow-up texts, a discovery-call calendar and candidate tags for franchise consultants and brokers.",
    {
      pipelines: [{
        _sid: "pl_fc",
        name: "Franchise Candidates",
        stages: [
          { id: "s1", name: "New Candidate", order: 0, color: "#3b82f6" },
          { id: "s2", name: "Intro Call Done", order: 1, color: "#0ea5e9" },
          { id: "s3", name: "Profile & Funding Review", order: 2, color: "#06b6d4" },
          { id: "s4", name: "Brands Presented", order: 3, color: "#8b5cf6" },
          { id: "s5", name: "Franchisor Intro", order: 4, color: "#a855f7" },
          { id: "s6", name: "FDD Received", order: 5, color: "#f59e0b" },
          { id: "s7", name: "Discovery Day", order: 6, color: "#eab308" },
          { id: "s8", name: "Signed / Placed", order: 7, color: "#10b981" },
          { id: "s9", name: "Not a Fit", order: 8, color: "#64748b" },
        ],
      }],
      custom_fields: [
        { _sid: "cf_fc_brand", field_name: "Franchise Brand", field_type: "text", object_type: "opportunity", folder: "Franchise" },
        { _sid: "cf_fc_fdd", field_name: "FDD Received Date", field_type: "date", object_type: "opportunity", folder: "Franchise" },
        { _sid: "cf_fc_discovery", field_name: "Discovery Day Date", field_type: "date", object_type: "opportunity", folder: "Franchise" },
        { _sid: "cf_fc_fee", field_name: "Placement Fee", field_type: "number", object_type: "opportunity", folder: "Franchise" },
        { _sid: "cf_fc_liquid", field_name: "Liquid Capital", field_type: "number", object_type: "contact", folder: "Franchise" },
        { _sid: "cf_fc_territory", field_name: "Preferred Territory", field_type: "text", object_type: "contact", folder: "Franchise" },
      ],
      sms_templates: [
        { _sid: "sms_fc_welcome", name: "New Candidate Welcome", body: "Hi {{first_name}}, thanks for reaching out about franchise ownership! When is a good time for a 20-minute intro call?" },
        { _sid: "sms_fc_fdd", name: "FDD Follow-Up", body: "Hi {{first_name}}, you should now have the FDD. Any questions before your discovery day? Happy to walk through it." },
      ],
      email_templates: [
        { _sid: "em_fc_next", name: "Your Next Steps", subject: "Your franchise search: next steps", body: "<h1>Great talking with you, {{first_name}}</h1><p>Next, I will review your goals and funding and send a short list of brands that fit.</p>" },
      ],
      workflows: [
        smsWorkflow("wf_fc_welcome", "New Candidate Welcome", { type: "contact_created" }, "sms_fc_welcome"),
        smsWorkflow("wf_fc_fdd", "FDD Received Follow-Up", { type: "opportunity_stage_changed", config: { pipeline_id: "pl_fc", stage: "FDD Received" } }, "sms_fc_fdd"),
      ],
      calendars: [calendar("cal_fc", "Franchise Intro Call", "20-minute call about goals, budget and timeline.", 20)],
      tags: [{ name: "Candidate" }, { name: "Funding Pending" }, { name: "Franchisor Contact" }, { name: "Placed" }],
    }
  ),
  "dental-starter": prebuilt(
    "dental-starter",
    "Dental Practice Starter",
    "Patient pipeline, welcome and review-request texts, a check-up calendar and patient tags for dental clinics.",
    {
      pipelines: [{
        _sid: "pl_dental",
        name: "Patient Consultations",
        stages: [
          { id: "s1", name: "New Patient Inquiry", order: 0, color: "#3b82f6" },
          { id: "s2", name: "Consultation Booked", order: 1, color: "#0ea5e9" },
          { id: "s3", name: "Treatment Proposed", order: 2, color: "#f59e0b" },
          { id: "s4", name: "Treatment Accepted", order: 3, color: "#10b981" },
          { id: "s5", name: "Recall Due", order: 4, color: "#64748b" },
        ],
      }],
      sms_templates: [
        { _sid: "sms_dental_welcome", name: "New Patient Welcome", body: "Hi {{first_name}}, thank you for contacting our dental clinic! We look forward to meeting you." },
        { _sid: "sms_dental_review", name: "Review Request", body: "Hi {{first_name}}, we hope your visit went smoothly today! Would you mind leaving us a quick Google review?" },
        { _sid: "sms_dental_reminder", name: "Appointment Reminder", body: "Reminder: your dental appointment is tomorrow. Reply C to confirm or R to reschedule." },
      ],
      email_templates: [
        { _sid: "em_dental_welcome", name: "Welcome to Our Clinic", subject: "Welcome to our dental family", body: "<h1>Welcome {{first_name}}!</h1><p>We are delighted to care for your smile. Please arrive 10 minutes early to fill out your medical history.</p>" },
      ],
      workflows: [
        smsWorkflow("wf_dental_welcome", "New Patient Welcome", { type: "contact_created" }, "sms_dental_welcome"),
        smsWorkflow("wf_dental_review", "Post-Treatment Review Request", { type: "opportunity_stage_changed", config: { pipeline_id: "pl_dental", stage: "Treatment Accepted" } }, "sms_dental_review"),
      ],
      calendars: [calendar("cal_dental", "Dental Examination & Cleaning", "Standard 45-minute check-up and hygiene visit.", 45)],
      tags: [{ name: "New Patient" }, { name: "Recall Patient" }, { name: "Insurance Pending" }],
    }
  ),
  "real-estate-pro": prebuilt(
    "real-estate-pro",
    "Real Estate Pro",
    "Buyer and seller deal pipeline, instant lead follow-up, showing calendar and open-house templates.",
    {
      pipelines: [{
        _sid: "pl_re",
        name: "Buyer & Seller Deals",
        stages: [
          { id: "s1", name: "New Inbound Lead", order: 0, color: "#3b82f6" },
          { id: "s2", name: "Pre-Qualified", order: 1, color: "#0ea5e9" },
          { id: "s3", name: "Property Tour Scheduled", order: 2, color: "#06b6d4" },
          { id: "s4", name: "Offer Submitted", order: 3, color: "#f59e0b" },
          { id: "s5", name: "Under Contract", order: 4, color: "#eab308" },
          { id: "s6", name: "Closed Won", order: 5, color: "#10b981" },
        ],
      }],
      sms_templates: [
        { _sid: "sms_re_followup", name: "Instant Buyer Follow-Up", body: "Hi {{first_name}}, this is your local real estate advisor. Which neighborhoods are you exploring?" },
        { _sid: "sms_re_openhouse", name: "Open House Invite", body: "Our featured property is open for viewing this Saturday at 2 PM. Reply YES to reserve your slot." },
      ],
      email_templates: [
        { _sid: "em_re_criteria", name: "Dream Home Criteria", subject: "Your custom property match", body: "<h1>Let's find your dream home, {{first_name}}</h1><p>Tell us your preferred bedrooms, bathrooms and budget and we will send matching listings.</p>" },
      ],
      workflows: [smsWorkflow("wf_re_followup", "Instant Buyer Follow-Up", { type: "contact_created" }, "sms_re_followup")],
      calendars: [calendar("cal_re", "Property Showing", "60-minute private home showing or investment consultation.", 60)],
      tags: [{ name: "Buyer" }, { name: "Seller" }, { name: "Investor" }, { name: "Pre-Approved" }],
    }
  ),
  "home-services": prebuilt(
    "home-services",
    "Home Services & Contractors",
    "Estimate and dispatch pipeline, request auto-responder and an on-site estimate calendar for trades.",
    {
      pipelines: [{
        _sid: "pl_hs",
        name: "Estimate & Dispatch Pipeline",
        stages: [
          { id: "s1", name: "Service Request", order: 0, color: "#3b82f6" },
          { id: "s2", name: "Estimate Scheduled", order: 1, color: "#0ea5e9" },
          { id: "s3", name: "Estimate Sent", order: 2, color: "#f59e0b" },
          { id: "s4", name: "Job Approved", order: 3, color: "#10b981" },
          { id: "s5", name: "In Progress", order: 4, color: "#06b6d4" },
          { id: "s6", name: "Job Completed", order: 5, color: "#64748b" },
        ],
      }],
      sms_templates: [
        { _sid: "sms_hs_ack", name: "Service Request Received", body: "Hi {{first_name}}, we received your service request! A technician is reviewing it and will call shortly." },
      ],
      email_templates: [
        { _sid: "em_hs_estimate", name: "Estimate Details", subject: "Your service estimate is ready", body: "<h1>Estimate summary for {{first_name}}</h1><p>Please review your work order and approve it to secure your service date.</p>" },
      ],
      workflows: [smsWorkflow("wf_hs_ack", "Service Request Auto-Responder", { type: "contact_created" }, "sms_hs_ack")],
      calendars: [calendar("cal_hs", "On-Site Estimate", "30-minute diagnostic and repair estimate visit.", 30)],
      tags: [{ name: "HVAC" }, { name: "Plumbing" }, { name: "Urgent" }, { name: "Warranty" }],
    }
  ),
  "agency-client": prebuilt(
    "agency-client",
    "Digital Marketing Agency",
    "Client acquisition pipeline, discovery-call follow-up, audit email and a strategy-call calendar.",
    {
      pipelines: [{
        _sid: "pl_ag",
        name: "Client Acquisition Pipeline",
        stages: [
          { id: "s1", name: "Discovery Lead", order: 0, color: "#3b82f6" },
          { id: "s2", name: "Discovery Call Booked", order: 1, color: "#0ea5e9" },
          { id: "s3", name: "Audit & Proposal Sent", order: 2, color: "#f59e0b" },
          { id: "s4", name: "Contract Signed", order: 3, color: "#10b981" },
          { id: "s5", name: "Onboarding", order: 4, color: "#06b6d4" },
          { id: "s6", name: "Active Retainer", order: 5, color: "#22c55e" },
        ],
      }],
      sms_templates: [
        { _sid: "sms_ag_discovery", name: "Discovery Call Follow-Up", body: "Hi {{first_name}}, thanks for requesting a growth audit! Let's book your 30-minute strategy session." },
      ],
      email_templates: [
        { _sid: "em_ag_audit", name: "Growth Strategy Audit", subject: "Your marketing performance audit", body: "<h1>Growth opportunities for {{company}}</h1><p>We reviewed your current marketing and prepared 3 key recommendations.</p>" },
      ],
      workflows: [smsWorkflow("wf_ag_discovery", "Discovery Call Follow-Up", { type: "contact_created" }, "sms_ag_discovery")],
      calendars: [calendar("cal_ag", "30-Min Strategy Call", "Initial discovery call to assess growth goals.", 30)],
      tags: [{ name: "Prospect" }, { name: "Proposal Sent" }, { name: "Active Client" }],
    }
  ),
};

// ------------------------------------------------------------------ service ----

function createSnapshotsService({ db, billingService: bSvc = billingService(), clock = () => Date.now(), audit } = {}) {
  const col = (n) => db.collection(n);
  const iso = (ms) => new Date(ms).toISOString();
  const logAudit = audit || ((entry) => writeAudit(entry, { db }));

  async function assertSnapshotsFeature(agencyId) {
    if (bSvc && bSvc.assertFeature) await bSvc.assertFeature(agencyId, "snapshots", "Account Snapshots");
  }

  /** List entry without the (possibly large) component bodies and without share secrets. */
  function publicView(s) {
    const { components, share_token_hash: _hash, ...rest } = s;
    return { ...rest, stats: { ...statsOf(components), deployments_count: s.stats?.deployments_count || 0 }, summary: summaryOf(components) };
  }

  async function listSnapshots(agencyId) {
    const prebuiltList = Object.values(PREBUILT_SNAPSHOTS).map((s) => {
      const v = publicView(s);
      delete v.stats.deployments_count;
      return v;
    });
    let custom = [];
    if (agencyId) {
      const snap = await col("AccountSnapshot").where("agency_id", "==", agencyId).limit(200).get();
      custom = snap.docs.map((d) => publicView({ id: d.id, is_prebuilt: false, ...d.data() }));
    }
    return [...custom.sort((a, b) => (a.created_date < b.created_date ? 1 : -1)), ...prebuiltList];
  }

  async function getSnapshot(agencyId, snapshotId) {
    if (PREBUILT_SNAPSHOTS[snapshotId]) return PREBUILT_SNAPSHOTS[snapshotId];
    if (!snapshotId) throw new Error("Choose a snapshot.");
    const snap = await col("AccountSnapshot").doc(snapshotId).get();
    if (!snap.exists) throw new Error("Snapshot not found.");
    const data = { id: snap.id, is_prebuilt: false, ...snap.data() };
    if (data.agency_id !== agencyId) {
      throw new Error("You do not have access to this snapshot.");
    }
    return data;
  }

  async function loadTargetSub(agencyId, subAccountId) {
    const targetSub = subAccountId ? await col("SubAccount").doc(subAccountId).get() : null;
    if (!targetSub || !targetSub.exists || targetSub.data().agency_id !== agencyId) {
      throw new Error("Target sub-account not found or not in your agency.");
    }
    return targetSub;
  }

  async function captureComponents(sourceSubAccountId, subData, keys) {
    const components = {};
    for (const def of COMPONENTS) {
      if (!keys.has(def.key)) continue;
      const snap = await col(def.coll).where("sub_account_id", "==", sourceSubAccountId).limit(def.cap).get();
      components[def.key] = snap.docs
        .filter((d) => !d.data().deleted_at)
        .map((d) => captureItem(def, d.id, d.data()));
    }
    if (keys.has("tags")) {
      const byName = new Map();
      const add = (name, extra = {}) => {
        const n = String(name || "").trim();
        if (n && !byName.has(n.toLowerCase())) byName.set(n.toLowerCase(), { name: n, ...extra });
      };
      for (const m of subData.tags_meta || []) add(m?.name, m?.color ? { color: m.color } : {});
      for (const t of subData.tags || []) add(t);
      const tagSnap = await col("Tag").where("sub_account_id", "==", sourceSubAccountId).limit(500).get();
      for (const d of tagSnap.docs) add(d.data().name, d.data().color ? { color: d.data().color } : {});
      if (byName.size === 0) {
        // Older sub-accounts only kept tags on contacts.
        const contSnap = await col("Contact").where("sub_account_id", "==", sourceSubAccountId).limit(500).get();
        for (const d of contSnap.docs) for (const t of d.data().tags || []) add(t);
      }
      components.tags = Array.from(byName.values()).slice(0, 500);
      if (Array.isArray(subData.tag_categories) && subData.tag_categories.length) {
        components.tag_categories = deepClean(subData.tag_categories).slice(0, 100);
      }
    }
    return components;
  }

  async function createSnapshot(agencyId, data, createdBy = null, { actor = null } = {}) {
    await assertSnapshotsFeature(agencyId);
    const name = String(data?.name || "").trim();
    if (!name) throw new Error("Snapshot name is required.");
    const sourceSubAccountId = String(data?.sourceSubAccountId || "").trim();
    if (!sourceSubAccountId) throw new Error("Source sub-account is required.");

    const sub = await col("SubAccount").doc(sourceSubAccountId).get();
    if (!sub.exists || sub.data().agency_id !== agencyId) {
      throw new Error("Source sub-account not found or not in your agency.");
    }

    const keys = expandInclude(data?.includeComponents);
    const components = await captureComponents(sourceSubAccountId, sub.data(), keys);
    const size = Buffer.byteLength(JSON.stringify(components), "utf8");
    if (size > MAX_SNAPSHOT_BYTES) {
      throw new Error(`This snapshot is too large (${Math.round(size / 1024)} KB, the limit is ${Math.round(MAX_SNAPSHOT_BYTES / 1024)} KB). Leave out Sites or Workflows and try again.`);
    }

    const now = clock();
    const docData = {
      name: name.slice(0, 120),
      description: String(data?.description || "").trim().slice(0, 500) || `Snapshot of ${sub.data().name || "a sub-account"}`,
      category: "custom",
      agency_id: agencyId,
      source_sub_account_id: sourceSubAccountId,
      source_sub_account_name: sub.data().name || "",
      included: Array.from(keys),
      created_by: createdBy,
      created_date: iso(now),
      components,
      stats: { ...statsOf(components), deployments_count: 0 },
      share_enabled: false,
      share_token_hash: null,
    };

    const ref = await col("AccountSnapshot").add(docData);
    await logAudit({
      agencyId, subAccountId: sourceSubAccountId, actor, action: "snapshot.create", targetType: "snapshot", targetId: ref.id,
      summary: `Created snapshot "${docData.name}" from ${docData.source_sub_account_name || sourceSubAccountId}`,
    });
    return publicView({ id: ref.id, is_prebuilt: false, ...docData });
  }

  /** Existing docs of one component in the target, by match key (matchKeys) -> id. */
  async function existingByKey(def, targetSubAccountId) {
    const snap = await col(def.coll).where("sub_account_id", "==", targetSubAccountId).limit(1000).get();
    const out = new Map();
    for (const d of snap.docs) {
      if (d.data().deleted_at) continue;
      for (const k of matchKeys(def, d.data())) if (!out.has(k)) out.set(k, d.id);
    }
    return out;
  }

  /** After a pipeline was overwritten: its deals whose stage is gone move to its first stage. Returns how many moved. */
  async function rehomeStrandedDeals(targetSubAccountId, pipelineId, stages, nowIso) {
    if (!stages.length) return 0;
    const pipeline = { id: pipelineId, stages };
    const snap = await col("Deal").where("sub_account_id", "==", targetSubAccountId).where("pipeline_id", "==", pipelineId).limit(5000).get();
    let moved = 0;
    for (const d of snap.docs) {
      const deal = d.data();
      if (findStage(deal, stages)) continue;
      await col("Deal").doc(d.id).set(dealWriteFields(deal, { stage_id: stages[0].id }, pipeline, { now: nowIso }), { merge: true });
      moved++;
    }
    return moved;
  }

  async function deploySnapshot(agencyId, snapshotId, targetSubAccountId, { callerUid = null, actor = null, onConflict = "skip", skipFeatureCheck = false } = {}) {
    if (!skipFeatureCheck) await assertSnapshotsFeature(agencyId);
    const policy = onConflict === "overwrite" ? "overwrite" : "skip";
    const targetSub = await loadTargetSub(agencyId, targetSubAccountId);
    const snapshot = await getSnapshot(agencyId, snapshotId);
    const comps = normalizeComponents(snapshot.components);
    const nowIso = iso(clock());
    const stamp = { sub_account_id: targetSubAccountId, agency_id: agencyId, created_via: "snapshot", snapshot_id: snapshot.id || snapshotId };

    // The target's pipelines: an overwrite keeps their stage ids, and only one pipeline may be the default.
    const targetPipelines = new Map();
    if ((comps.pipelines || []).length) {
      const ps = await col("Pipeline").where("sub_account_id", "==", targetSubAccountId).limit(1000).get();
      for (const d of ps.docs) if (!d.data().deleted_at) targetPipelines.set(d.id, d.data());
    }
    let hasDefault = [...targetPipelines.values()].some((p) => p.is_default === true);
    const stageMaps = new Map(); // target pipeline id -> Map(snapshot stage id -> target stage id)
    let dealsMoved = 0;

    // Phase 1: decide the target id of every item (existing doc on a name clash, or a new doc id),
    // so references between items (in any direction) can be rewritten before anything is written.
    const idMap = new Map();
    const plan = [];
    const result = {};
    for (const def of COMPONENTS) {
      const items = comps[def.key] || [];
      result[def.key] = { created: 0, overwritten: 0, skipped: 0 };
      if (!items.length) continue;
      const existing = await existingByKey(def, targetSubAccountId);
      for (const item of items) {
        const keys = matchKeys(def, item);
        const kind = uniqueKind(def, item);
        const existingId = keys.map((k) => existing.get(k)).find(Boolean) || null;
        if (existingId) {
          idMap.set(item._sid, existingId);
          if (policy === "skip") {
            // Workflows from the snapshot then point at the existing pipeline's stages of the same name.
            if (def.key === "pipelines") {
              const { idMap: m } = mergePipelineStages(item.stages, targetPipelines.get(existingId)?.stages);
              if (m.size) stageMaps.set(existingId, m);
            }
            result[def.key].skipped++;
            continue;
          }
          plan.push({ def, kind, item, id: existingId, mode: "overwrite" });
        } else {
          const id = col(def.coll).doc().id;
          idMap.set(item._sid, id);
          for (const k of keys) if (!existing.has(k)) existing.set(k, id); // two items with one name in the snapshot become one doc
          plan.push({ def, kind, item, id, mode: "create" });
        }
      }
    }

    // Phase 2: write. Custom field folders, custom fields and custom values first, each kind in one transaction that
    // skips what someone created in the meantime; everything written after that points at the record that is there.
    const schema = createCustomSchemaService({ db, clock });
    for (const kind of ["folder", "field", "value"]) {
      const entries = plan.filter((p) => p.kind === kind);
      const items = entries.map(({ item, id, mode }) => {
        const { _sid, ...body } = item;
        const data = { ...remapRefs(body, idMap), ...stamp, updated_at: nowIso };
        return { id, mode, data: mode === "create" ? { ...data, created_at: nowIso, created_date: nowIso } : data };
      });
      const outcomes = await schema.applyCopies(kind, { accountId: targetSubAccountId, items });
      outcomes.forEach(({ id, outcome }, i) => {
        idMap.set(entries[i].item._sid, id);
        result[entries[i].def.key][outcome]++;
      });
    }

    for (const { def, kind, item, id, mode } of plan) {
      if (kind) continue; // written above
      const { _sid, ...body } = item;
      let data = { ...remapRefs(body, idMap), ...stamp };
      const current = def.key === "pipelines" && mode === "overwrite" ? targetPipelines.get(id) || null : null;
      if (def.key === "pipelines") {
        const { stages, idMap: m } = mergePipelineStages(data.stages, current?.stages);
        data.stages = stages;
        if (m.size) stageMaps.set(id, m);
        if (current?.is_default) delete data.is_default; // the target's default stays its default
        else if (data.is_default === true && hasDefault) data.is_default = false;
        else if (data.is_default === true) hasDefault = true;
      } else {
        data = remapStageRefs(data, stageMaps); // pipelines are written first, so their maps are complete here
      }
      if (def.key === "workflows") {
        // A deployed workflow always starts unpublished, so nothing sends before someone reviews it.
        data.status = "draft";
        if (mode === "create") {
          data.enrolled_total = 0;
          data.enrolled_active = 0;
          data.run_count = 0;
          // Snapshots captured before these were stripped still carry the source's counters.
          for (const k of ["completed_count", "failed_count", "stopped_count", "goal_count"]) delete data[k];
          delete data.last_run_status;
          data.owner_uid = callerUid || null;
        }
        data.triggers = (data.triggers || []).map((t) => (t?.type === "inbound_webhook" ? { ...t, config: { ...(t.config || {}), webhook_secret: randomHex(16) } } : t));
        data.trigger_types = Array.from(new Set((data.triggers || []).map((t) => t?.type).filter(Boolean)));
      }
      if (def.key === "trigger_links" && mode === "create") {
        data.click_count = 0;
        data.unique_click_count = 0;
        data.key = randomHex(6); // keys are global: never reuse the source's
      }
      if (def.key === "forms" && mode === "create") data.submission_count = 0;
      if (def.key === "sites") data.status = "draft";
      if (mode === "create") {
        await col(def.coll).doc(id).set({ ...data, created_at: nowIso, created_date: nowIso, updated_at: nowIso });
        result[def.key].created++;
      } else {
        await col(def.coll).doc(id).set({ ...data, updated_at: nowIso }, { merge: true });
        result[def.key].overwritten++;
        if (current) dealsMoved += await rehomeStrandedDeals(targetSubAccountId, id, data.stages, nowIso);
      }
    }

    // Tags: Tag docs (the workflow builder reads them) + the SubAccount's tag list (Tags settings reads it).
    result.tags = { created: 0, overwritten: 0, skipped: 0 };
    if ((comps.tags || []).length) {
      const subData = targetSub.data();
      const known = new Set((subData.tags || []).map((t) => String(t).toLowerCase()));
      const tagSnap = await col("Tag").where("sub_account_id", "==", targetSubAccountId).limit(1000).get();
      tagSnap.docs.forEach((d) => d.data().name && known.add(String(d.data().name).toLowerCase()));
      const meta = Array.isArray(subData.tags_meta) ? [...subData.tags_meta] : [];
      const names = Array.isArray(subData.tags) ? [...subData.tags] : [];
      for (const t of comps.tags) {
        const lower = t.name.toLowerCase();
        if (known.has(lower)) {
          result.tags.skipped++;
          continue;
        }
        known.add(lower);
        await col("Tag").add({ name: t.name, ...(t.color ? { color: t.color } : {}), ...stamp, created_at: nowIso });
        names.push(t.name);
        meta.push({ id: `tag_${randomHex(4)}`, name: t.name, ...(t.color ? { color: t.color } : {}), category_id: null, created_at: nowIso });
        result.tags.created++;
      }
      const patch = {};
      if (result.tags.created) Object.assign(patch, { tags: names, tags_meta: meta });
      if (Array.isArray(comps.tag_categories) && comps.tag_categories.length) {
        const cats = Array.isArray(subData.tag_categories) ? [...subData.tag_categories] : [];
        const catNames = new Set(cats.map((c) => String(c?.name || "").toLowerCase()));
        let added = 0;
        for (const c of comps.tag_categories) {
          if (c?.name && !catNames.has(String(c.name).toLowerCase())) {
            cats.push(c);
            added++;
          }
        }
        if (added) patch.tag_categories = cats;
      }
      if (Object.keys(patch).length) await col("SubAccount").doc(targetSubAccountId).set(patch, { merge: true });
    }

    if (!snapshot.is_prebuilt && snapshot.id) {
      try {
        const snapDoc = await col("AccountSnapshot").doc(snapshot.id).get();
        if (snapDoc.exists) {
          const cur = snapDoc.data().stats || {};
          await col("AccountSnapshot").doc(snapshot.id).set(
            { stats: { ...cur, deployments_count: (cur.deployments_count || 0) + 1 }, last_deployed_at: nowIso },
            { merge: true }
          );
        }
      } catch {
        // the counter is cosmetic: never fail a finished deploy over it
      }
    }

    const sum = (keys, field) => keys.reduce((n, k) => n + (result[k]?.[field] || 0), 0);
    const written = (keys) => sum(keys, "created") + sum(keys, "overwritten");
    const totals = { created: 0, overwritten: 0, skipped: 0 };
    for (const r of Object.values(result)) {
      totals.created += r.created;
      totals.overwritten += r.overwritten;
      totals.skipped += r.skipped;
    }

    await logAudit({
      agencyId, subAccountId: targetSubAccountId, actor, action: "snapshot.deploy", targetType: "snapshot", targetId: snapshot.id || snapshotId,
      summary: `Deployed "${snapshot.name}" to ${targetSub.data().name || targetSubAccountId} (${totals.created} created, ${totals.overwritten} overwritten, ${totals.skipped} skipped)`,
      metadata: { on_conflict: policy, ...totals, deals_moved: dealsMoved },
    });

    return {
      ok: true,
      snapshot_id: snapshot.id || snapshotId,
      snapshot_name: snapshot.name,
      target_sub_account_id: targetSubAccountId,
      target_sub_account_name: targetSub.data().name,
      on_conflict: policy,
      results: result,
      totals,
      deals_moved: dealsMoved, // deals of removed stages moved to the first stage (overwrite)
      deployed: {
        pipelines: written(["pipelines"]),
        workflows: written(["workflows"]),
        templates: written(["email_templates", "sms_templates", "snippets"]),
        calendars: written(["calendars"]),
        custom_fields: written(["custom_fields"]),
        tags: result.tags.created,
      },
    };
  }

  async function deployMany(agencyId, snapshotId, targetSubAccountIds, opts = {}) {
    const ids = Array.from(new Set((Array.isArray(targetSubAccountIds) ? targetSubAccountIds : []).map(String).filter(Boolean)));
    if (!ids.length) throw new Error("Choose at least one sub-account.");
    if (ids.length > MAX_DEPLOY_TARGETS) throw new Error(`Deploy to at most ${MAX_DEPLOY_TARGETS} sub-accounts at a time.`);
    await assertSnapshotsFeature(agencyId);
    await getSnapshot(agencyId, snapshotId);
    const results = [];
    for (const id of ids) {
      try {
        results.push(await deploySnapshot(agencyId, snapshotId, id, { ...opts, skipFeatureCheck: true }));
      } catch (err) {
        if (err.name === "BillingError") throw err;
        results.push({ ok: false, target_sub_account_id: id, error: err.message });
      }
    }
    return { ok: results.every((r) => r.ok), results, succeeded: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length };
  }

  async function deleteSnapshot(agencyId, snapshotId, { actor = null } = {}) {
    if (PREBUILT_SNAPSHOTS[snapshotId]) {
      throw new Error("Pre-built platform templates cannot be deleted.");
    }
    const snap = await col("AccountSnapshot").doc(snapshotId).get();
    if (!snap.exists || snap.data().agency_id !== agencyId) {
      throw new Error("Snapshot not found.");
    }
    await col("AccountSnapshot").doc(snapshotId).delete();
    await logAudit({ agencyId, actor, action: "snapshot.delete", targetType: "snapshot", targetId: snapshotId, summary: `Deleted snapshot "${snap.data().name}"` });
    return { ok: true, id: snapshotId };
  }

  // ---- sharing ----

  async function ownCustomSnapshot(agencyId, snapshotId) {
    if (PREBUILT_SNAPSHOTS[snapshotId]) throw new Error("Pre-built templates are already available to every agency.");
    const snap = await col("AccountSnapshot").doc(String(snapshotId || "")).get();
    if (!snap.exists || snap.data().agency_id !== agencyId) throw new Error("Snapshot not found.");
    return snap;
  }

  async function createShareLink(agencyId, snapshotId, { actor = null } = {}) {
    const snap = await ownCustomSnapshot(agencyId, snapshotId);
    const token = crypto.randomBytes(24).toString("base64url");
    await col("AccountSnapshot").doc(snap.id).set({ share_enabled: true, share_token_hash: hashToken(token), share_created_at: iso(clock()) }, { merge: true });
    await logAudit({ agencyId, actor, action: "snapshot.share", targetType: "snapshot", targetId: snap.id, summary: `Created a share link for "${snap.data().name}"` });
    return { ok: true, token, snapshot_id: snap.id };
  }

  async function revokeShareLink(agencyId, snapshotId, { actor = null } = {}) {
    const snap = await ownCustomSnapshot(agencyId, snapshotId);
    await col("AccountSnapshot").doc(snap.id).set({ share_enabled: false, share_token_hash: null }, { merge: true });
    await logAudit({ agencyId, actor, action: "snapshot.share_revoke", targetType: "snapshot", targetId: snap.id, summary: `Turned off the share link for "${snap.data().name}"` });
    return { ok: true };
  }

  async function findShared(token) {
    const t = String(token || "").trim();
    if (t.length < 20 || t.length > 100) throw new Error("This share link is not valid.");
    const snap = await col("AccountSnapshot").where("share_token_hash", "==", hashToken(t)).limit(1).get();
    const d = snap.docs[0];
    if (!d || d.data().share_enabled !== true) throw new Error("This share link is not valid or was turned off.");
    return d;
  }

  async function sharePreview(token) {
    const d = await findShared(token);
    const data = d.data();
    let agencyName = "";
    if (data.agency_id) {
      const ag = await col("Agency").doc(data.agency_id).get();
      agencyName = ag.exists ? ag.data().name || "" : "";
    }
    return { name: data.name, description: data.description || "", from_agency_name: agencyName, stats: statsOf(data.components), summary: summaryOf(data.components) };
  }

  async function importShared(agencyId, token, createdBy = null, { actor = null } = {}) {
    await assertSnapshotsFeature(agencyId);
    const d = await findShared(token);
    const src = d.data();
    const now = iso(clock());
    const docData = {
      name: src.name,
      description: src.description || "",
      category: "custom",
      agency_id: agencyId,
      source_sub_account_id: null,
      source_sub_account_name: "",
      included: src.included || [],
      imported_from: { snapshot_id: d.id, agency_id: src.agency_id || null, imported_at: now },
      created_by: createdBy,
      created_date: now,
      components: src.components || {},
      stats: { ...statsOf(src.components), deployments_count: 0 },
      share_enabled: false,
      share_token_hash: null,
    };
    const ref = await col("AccountSnapshot").add(docData);
    await logAudit({ agencyId, actor, action: "snapshot.import", targetType: "snapshot", targetId: ref.id, summary: `Imported shared snapshot "${src.name}"`, metadata: { from_agency_id: src.agency_id || null } });
    return publicView({ id: ref.id, is_prebuilt: false, ...docData });
  }

  return {
    PREBUILT_SNAPSHOTS,
    listSnapshots,
    getSnapshot,
    createSnapshot,
    deploySnapshot,
    deployMany,
    deleteSnapshot,
    createShareLink,
    revokeShareLink,
    sharePreview,
    importShared,
  };
}

let _svc = null;
function getSnapshotsService() {
  if (!_svc) {
    _svc = createSnapshotsService({ db, billingService: billingService() });
  }
  return _svc;
}

const snapshots = onCall(async (request) => {
  const data = request.data || {};
  const action = String(data.action || "");
  const caller = await guard.requireActiveUser(request);
  const p = caller.profile;
  const agencyId = guard.isPlatformAdmin(p) ? String(data.agencyId || p.agency_id || "") : p.agency_id;
  if (!agencyId) throw new HttpsError("failed-precondition", "No agency is linked to your account.");
  await guard.requireAgencyOwner(request, agencyId);
  await enforceRateLimit("snapshots", agencyId, 60);

  const actor = { uid: caller.uid, email: caller.token?.email || p.email || null };
  const onConflict = data.onConflict === "overwrite" ? "overwrite" : "skip";
  const svc = getSnapshotsService();
  try {
    switch (action) {
      case "list":
        return { snapshots: await svc.listSnapshots(agencyId) };
      case "create":
        return await svc.createSnapshot(agencyId, data.snapshot || {}, caller.uid, { actor });
      case "deploy":
        return await svc.deploySnapshot(agencyId, String(data.snapshotId || ""), String(data.targetSubAccountId || ""), { callerUid: caller.uid, actor, onConflict });
      case "deploy_many":
        return await svc.deployMany(agencyId, String(data.snapshotId || ""), data.targetSubAccountIds, { callerUid: caller.uid, actor, onConflict });
      case "delete":
        return await svc.deleteSnapshot(agencyId, String(data.snapshotId || ""), { actor });
      case "share_link_create":
        return await svc.createShareLink(agencyId, String(data.snapshotId || ""), { actor });
      case "share_link_revoke":
        return await svc.revokeShareLink(agencyId, String(data.snapshotId || ""), { actor });
      case "share_preview":
        return await svc.sharePreview(String(data.token || ""));
      case "share_import":
        return await svc.importShared(agencyId, String(data.token || ""), caller.uid, { actor });
      default:
        throw new HttpsError("invalid-argument", `Unknown snapshot action "${action}".`);
    }
  } catch (err) {
    if (err instanceof HttpsError) throw err;
    if (err.name === "BillingError") {
      throw new HttpsError(err.code, err.message);
    }
    throw new HttpsError("failed-precondition", err.message);
  }
});

module.exports = {
  PREBUILT_SNAPSHOTS,
  COMPONENTS,
  COMPONENT_GROUPS,
  createSnapshotsService,
  getSnapshotsService,
  remapRefs,
  mergePipelineStages,
  remapStageRefs,
  captureItem,
  normalizeComponents,
  snapshots,
};
