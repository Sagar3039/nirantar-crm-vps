/**
 * Export / import of workflows as JSON, and "Copy to another sub-account" (which is an export straight into an
 * import). Pure: no React, no Firestore. Tested in tests/workflow-list.test.js.
 *
 * An export never carries anything that only makes sense in (or is secret to) the sub-account it came from:
 *   - no ids of the workflow, sub-account, folder, owner, versions or runs, no counters / stats, no status;
 *   - no secrets: the inbound-webhook secret, webhook header values, secret-looking config values and URL
 *     credentials are removed;
 *   - every reference to something in the sub-account (email / SMS template, pipeline + stage, form, trigger link,
 *     campaign, workflow, team member, custom field) is written as a portable token { $ref, name } instead of an id.
 * Import re-links each token by name in the target sub-account. What cannot be found is left for the person to
 * choose again: a required choice is emptied (the builder says "choose a ..."), an optional filter gets a
 * "missing:<kind>:<name>" marker so it never silently widens (a trigger for pipeline "Sales" must not become "any
 * pipeline") - "Needs review" lists both (workflowListModel.referenceIssues). Imports are always drafts.
 */
import {
  CONTACT_OWNER, cloneSteps, cloneTriggers, defaultSettings, emptyWorkflow, flattenSteps, resolveStaffMember, triggerTypesOf,
} from "../workflowModel.js";
import { editableConfig, MISSING_PREFIX } from "./workflowListModel.js";

export const EXPORT_FORMAT = "nirantar.workflows";
export const EXPORT_VERSION = 1;
export const MAX_IMPORT_WORKFLOWS = 50;
export const MAX_IMPORT_BYTES = 2_000_000;

const SECRET_KEY = /(secret|token|password|passwd|api[-_]?key|authori[sz]ation|bearer|credential|signature)/i;
const SPECIAL_VALUES = new Set(["", "all", CONTACT_OWNER]);

export const REF_KIND_LABELS = {
  email_template: "Email template", sms_template: "SMS message", pipeline: "Pipeline", stage: "Pipeline stage",
  trigger_link: "Trigger link", campaign: "Campaign", form: "Form", workflow: "Workflow", staff: "Team member",
  custom_field: "Custom field", course: "Course", lesson: "Lesson",
};

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isToken = (v) => isObj(v) && typeof v.$ref === "string";
const norm = (v) => String(v ?? "").trim().toLowerCase();
const clone = (v) => JSON.parse(JSON.stringify(v ?? null));

// ---- where references live --------------------------------------------------------
//
// A slot: { holder, key, kind, required, many?, object?, prefix?, nameKey?, pipelineId? }
// kind "staff" + email: true -> the value is an email address (internal notification recipients), else a user id
// (older Assign to user steps / contacts hold a name or an email - resolveStaffMember matches those too).

/** A custom field reference: "custom_fields.<id>" (or with another prefix), or its export token. */
const cfRef = (v, prefix) => (typeof v === "string" && v.startsWith(prefix)) || (isToken(v) && v.$ref === "custom_field");

function conditionSlots(conditions, out) {
  for (const c of Array.isArray(conditions) ? conditions : []) {
    if (!isObj(c)) continue;
    // Nested AND/OR groups hold their own conditions.
    if (c.kind === "group") { conditionSlots(c.conditions, out); continue; }
    if (c.field === "contact.workflows" && c.value) out.push({ holder: c, key: "value", kind: "workflow", required: false });
    else if (c.field === "appointment.calendar" && c.value) out.push({ holder: c, key: "value", kind: "calendar", required: false });
    if (c.field === "opportunity.pipeline") out.push({ holder: c, key: "value", kind: "pipeline", required: false });
    else if (c.field === "opportunity.owner" || c.field === "contact.assigned_to") out.push({ holder: c, key: "value", kind: "staff", required: false });
    if (cfRef(c.field, "contact.custom_fields.")) out.push({ holder: c, key: "field", kind: "custom_field", required: false, prefix: "contact.custom_fields.", object: "Contact" });
  }
}

/** Every reference slot of a workflow ({ triggers, steps }), in an order where a pipeline comes before its stage. */
export function refSlots(wf) {
  const out = [];
  for (const t of Array.isArray(wf?.triggers) ? wf.triggers : []) {
    const c = isObj(t?.config) ? t.config : null;
    if (c) {
      const pipelineId = c.pipeline_id;
      if (c.pipeline_id) out.push({ holder: c, key: "pipeline_id", kind: "pipeline", required: false });
      if (c.stage_id) out.push({ holder: c, key: "stage_id", kind: "stage", required: false, nameKey: "stage", pipelineId });
      if (c.from_stage_id) out.push({ holder: c, key: "from_stage_id", kind: "stage", required: false, nameKey: "from_stage", pipelineId });
      if (c.link_id) out.push({ holder: c, key: "link_id", kind: "trigger_link", required: true });
      if (c.campaign_id) out.push({ holder: c, key: "campaign_id", kind: "campaign", required: false });
      if (c.form_id) out.push({ holder: c, key: "form_id", kind: "form", required: false });
      if (c.owner_id) out.push({ holder: c, key: "owner_id", kind: "staff", required: false });
      // Newer trigger filters. Kinds this importer can't match by name (smart lists, offers, products) come back as
      // "missing" references, which Needs review lists for the user to pick again.
      if (c.calendar_id) out.push({ holder: c, key: "calendar_id", kind: "calendar", required: false });
      if (c.workflow_id) out.push({ holder: c, key: "workflow_id", kind: "workflow", required: false });
      if (c.smart_list_id) out.push({ holder: c, key: "smart_list_id", kind: "smart_list", required: false });
      if (c.offer_id) out.push({ holder: c, key: "offer_id", kind: "offer", required: false });
      // Membership lesson / course completed: the course before its lesson (a lesson is re-linked inside its course).
      if (c.course_id) out.push({ holder: c, key: "course_id", kind: "course", required: false });
      if (c.lesson_id) out.push({ holder: c, key: "lesson_id", kind: "lesson", required: false, courseId: c.course_id });
      if (c.product_id) out.push({ holder: c, key: "product_id", kind: "product", required: false });
      if (cfRef(c.date_field, "custom_fields.")) out.push({ holder: c, key: "date_field", kind: "custom_field", required: true, prefix: "custom_fields.", object: "Contact" });
      if (Array.isArray(c.conditions)) conditionSlots(c.conditions, out);
      if (cfRef(c.field, "custom_fields.")) {
        const opp = t.type === "opportunity_changed";
        out.push({ holder: c, key: "field", kind: "custom_field", required: !opp, prefix: "custom_fields.", object: opp ? "Opportunity" : "Contact" });
      }
    }
    conditionSlots(t?.conditions, out);
  }
  for (const s of flattenSteps(Array.isArray(wf?.steps) ? wf.steps : [])) {
    if (!isObj(s)) continue;
    const c = isObj(s.config) ? s.config : {};
    if (s.kind === "wait") {
      if (c.mode === "click" && c.link_id) out.push({ holder: c, key: "link_id", kind: "trigger_link", required: true });
      if (c.mode === "event_time" && cfRef(c.field, "custom_fields.")) out.push({ holder: c, key: "field", kind: "custom_field", required: true, prefix: "custom_fields.", object: "Contact" });
      continue;
    }
    if (s.kind === "if_else") {
      for (const b of Array.isArray(s.branches) ? s.branches : []) conditionSlots(b?.conditions, out);
      continue;
    }
    switch (s.type) {
      case "send_sms": if (c.template_id) out.push({ holder: c, key: "template_id", kind: "sms_template", required: true }); break;
      case "send_email": if (c.template_id) out.push({ holder: c, key: "template_id", kind: "email_template", required: true }); break;
      case "assign_user":
        if (c.user) out.push({ holder: c, key: "user", kind: "staff", required: true });
        if (Array.isArray(c.users) && c.users.length) out.push({ holder: c, key: "users", kind: "staff", many: true, required: true });
        break;
      case "add_task":
      case "create_task":
        if (c.assignee && c.assignee !== "contact_owner") out.push({ holder: c, key: "assignee", kind: "staff", required: false });
        break;
      // Sub-account specific choices that can't be matched by name in another sub-account are re-picked there
      // (Needs review lists them).
      case "update_custom_value": if (c.custom_value_id) out.push({ holder: c, key: "custom_value_id", kind: "custom_value", required: true }); break;
      case "membership_access": if (c.offer_id && c.offer_id !== "all") out.push({ holder: c, key: "offer_id", kind: "offer", required: true }); break;
      case "copy_contact": if (c.sub_account_id) out.push({ holder: c, key: "sub_account_id", kind: "sub_account", required: true }); break;
      case "internal_notification": if (Array.isArray(c.recipients)) out.push({ holder: c, key: "recipients", kind: "staff", email: true, many: true, required: true }); break;
      case "create_update_opportunity": {
        const pipelineId = c.pipeline_id;
        if (c.pipeline_id) out.push({ holder: c, key: "pipeline_id", kind: "pipeline", required: true });
        if (c.stage_id) out.push({ holder: c, key: "stage_id", kind: "stage", required: true, nameKey: "stage", pipelineId });
        if (c.owner) out.push({ holder: c, key: "owner", kind: "staff", required: false });
        break;
      }
      case "remove_opportunity": if (c.pipeline_id) out.push({ holder: c, key: "pipeline_id", kind: "pipeline", required: true }); break;
      case "assign_opportunity_user":
        if (c.user) out.push({ holder: c, key: "user", kind: "staff", required: true });
        if (c.pipeline_id) out.push({ holder: c, key: "pipeline_id", kind: "pipeline", required: false });
        break;
      case "add_opportunity_followers":
      case "remove_opportunity_followers":
        if (Array.isArray(c.users)) out.push({ holder: c, key: "users", kind: "staff", many: true, required: true });
        if (c.pipeline_id) out.push({ holder: c, key: "pipeline_id", kind: "pipeline", required: false });
        break;
      case "add_to_workflow":
      case "remove_from_workflow": if (c.workflow_id) out.push({ holder: c, key: "workflow_id", kind: "workflow", required: true }); break;
      case "add_to_campaign": if (c.campaign_id) out.push({ holder: c, key: "campaign_id", kind: "campaign", required: true }); break;
      case "update_contact_field": if (cfRef(c.field, "custom_fields.")) out.push({ holder: c, key: "field", kind: "custom_field", required: true, prefix: "custom_fields.", object: "Contact" }); break;
      case "formatter": if (cfRef(c.output_field, "custom_fields.")) out.push({ holder: c, key: "output_field", kind: "custom_field", required: true, prefix: "custom_fields.", object: "Contact" }); break;
      case "goal_event": conditionSlots(c.conditions, out); break;
      default: break;
    }
  }
  return out;
}

// ---- lookups ----------------------------------------------------------------------

/**
 * Index of what a sub-account has, by id and by name. `lookups` is the useWorkflowLookups() shape (or the same
 * shape from loadTransferLookups): emailTemplates, smsTemplates, pipelines [{ id, name, stages }], triggerLinks,
 * campaigns, forms, workflows, staff [{ id, name, label, email }], customFields, opportunityCustomFields, and when
 * loaded courses [{ id, name | title }] / lessons [{ id, name | title, course_id }].
 */
export function indexLookups(lookups = {}) {
  const list = (k) => (Array.isArray(lookups[k]) ? lookups[k] : []);
  const byKind = {
    email_template: list("emailTemplates"), sms_template: list("smsTemplates"), pipeline: list("pipelines"),
    trigger_link: list("triggerLinks"), campaign: list("campaigns"), form: list("forms"), workflow: list("workflows"),
    calendar: list("calendars"), course: list("courses"), lesson: list("lessons"),
  };
  return {
    byKind,
    pipelines: list("pipelines"),
    staff: list("staff").map((m) => ({ id: m.id, name: m.name || m.label || m.email || "", label: m.label || m.name || "", email: norm(m.email) })),
    customFields: { Contact: list("customFields"), Opportunity: list("opportunityCustomFields") },
  };
}

const nameOf = (item) => (item ? String(item.name || item.title || item.key || "").trim() : "");
const findById = (items, id) => items.find((x) => x.id === id) || null;
const findByName = (items, name) => {
  const n = norm(name);
  return n ? items.find((x) => norm(nameOf(x)) === n) || null : null;
};

// ---- export ---------------------------------------------------------------------------

function stripUrlSecrets(url) {
  try {
    const u = new URL(url);
    if (u.username || u.password) { u.username = ""; u.password = ""; }
    for (const key of [...u.searchParams.keys()]) if (SECRET_KEY.test(key) || /^(key|sig|auth)$/i.test(key)) u.searchParams.set(key, "");
    return u.toString();
  } catch {
    return url;
  }
}

/** Remove secrets anywhere in a config tree (mutates). */
function stripSecrets(value) {
  if (Array.isArray(value)) { value.forEach(stripSecrets); return value; }
  if (!isObj(value)) return value;
  for (const key of Object.keys(value)) {
    const v = value[key];
    if (key === "webhook_secret") delete value[key];
    else if (key === "headers" && Array.isArray(v)) value[key] = v.filter(isObj).map((h) => ({ ...h, value: "" }));
    else if (key === "url" && typeof v === "string") value[key] = stripUrlSecrets(v);
    else if (SECRET_KEY.test(key) && (typeof v === "string" || typeof v === "number")) value[key] = "";
    else stripSecrets(v);
  }
  return value;
}

function exportToken(slot, value, idx) {
  const { kind } = slot;
  if (kind === "staff") {
    const m = resolveStaffMember(value, idx.staff);
    const looksLikeEmail = /@/.test(String(value));
    return { $ref: "staff", name: m?.label || m?.name || (looksLikeEmail || slot.email ? String(value) : null), email: m?.email || (looksLikeEmail ? norm(value) : null) };
  }
  if (kind === "stage") {
    const pipelines = idx.pipelines;
    const pipeline = findById(pipelines, slot.pipelineId);
    const owner = pipeline || pipelines.find((p) => (p.stages || []).some((st) => st.id === value)) || null;
    const stage = owner ? (owner.stages || []).find((st) => st.id === value) : null;
    return { $ref: "stage", name: stage?.name || (slot.nameKey ? slot.holder[slot.nameKey] || null : null), pipeline: owner?.name || null };
  }
  if (kind === "custom_field") {
    const id = String(value).slice(slot.prefix.length);
    const field = findById(idx.customFields[slot.object] || [], id);
    return { $ref: "custom_field", name: field?.name || null, object: slot.object, prefix: slot.prefix };
  }
  if (kind === "lesson") {
    const lesson = findById(idx.byKind.lesson, value);
    return { $ref: "lesson", name: nameOf(lesson) || null, course: nameOf(findById(idx.byKind.course, lesson?.course_id || slot.courseId)) || null };
  }
  return { $ref: kind, name: nameOf(findById(idx.byKind[kind] || [], value)) || null };
}

/** One workflow, made portable (see the file comment). `sourceLookups` names the ids. */
export function exportWorkflow(w, sourceLookups = {}) {
  const src = editableConfig(w);
  const out = clone({
    name: String(src.name || "Untitled workflow"),
    description: String(src.description || ""),
    settings: isObj(src.settings) ? src.settings : {},
    triggers: Array.isArray(src.triggers) ? src.triggers : [],
    steps: Array.isArray(src.steps) ? src.steps : [],
  });
  const idx = indexLookups(sourceLookups);
  for (const slot of refSlots(out)) {
    const value = slot.holder[slot.key];
    if (slot.many) slot.holder[slot.key] = (value || []).filter((v) => !SPECIAL_VALUES.has(v)).map((v) => exportToken(slot, v, idx));
    else if (!SPECIAL_VALUES.has(value) && !isToken(value)) slot.holder[slot.key] = exportToken(slot, value, idx);
  }
  stripSecrets(out.triggers);
  stripSecrets(out.steps);
  stripSecrets(out.settings);
  return out;
}

export function exportBundle(workflows, sourceLookups = {}, now = new Date().toISOString()) {
  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exported_at: now,
    workflows: (workflows || []).map((w) => exportWorkflow(w, sourceLookups)),
  };
}

/** "workflow-lead-nurture.json" / "workflows-2026-11-17.json" */
export function exportFileName(workflows, now = new Date()) {
  if ((workflows || []).length === 1) {
    const slug = String(workflows[0].name || "workflow").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "workflow";
    return `workflow-${slug}.json`;
  }
  return `workflows-${new Date(now).toISOString().slice(0, 10)}.json`;
}

// ---- parse (untrusted file) ---------------------------------------------------------------

const BAD_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Plain JSON data only, no prototype keys, bounded depth. */
function cleanJson(value, depth = 0) {
  if (depth > 40) return null;
  if (Array.isArray(value)) return value.slice(0, 1000).map((v) => cleanJson(v, depth + 1));
  if (isObj(value)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) if (!BAD_KEYS.has(k) && k.length <= 200) out[k] = cleanJson(v, depth + 1);
    return out;
  }
  if (typeof value === "string") return value.slice(0, 20000);
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean" || value === null) return value;
  return null;
}

const STEP_KINDS = new Set(["action", "wait", "if_else", "go_to"]);

function cleanSteps(list) {
  return (Array.isArray(list) ? list : []).filter((s) => isObj(s) && STEP_KINDS.has(s.kind)).map((s) => {
    const step = { ...s, id: typeof s.id === "string" && s.id ? s.id : `imp_${Math.random().toString(36).slice(2, 10)}`, config: isObj(s.config) ? s.config : {} };
    if (s.kind === "if_else") {
      step.branches = (Array.isArray(s.branches) ? s.branches : []).filter(isObj).map((b) => ({ ...b, conditions: Array.isArray(b.conditions) ? b.conditions.filter(isObj) : [], steps: cleanSteps(b.steps) }));
      if (!step.branches.length) step.branches = [{ id: "b1", name: "Branch 1", match: "all", conditions: [], steps: [] }];
      step.else_steps = cleanSteps(s.else_steps);
    }
    return step;
  });
}

/**
 * Read an export file. Returns { workflows } or { error } (a sentence for the person).
 */
export function parseBundle(text) {
  if (typeof text !== "string" || !text.trim()) return { error: "The file is empty." };
  if (text.length > MAX_IMPORT_BYTES) return { error: "The file is too large (2 MB at most)." };
  let data;
  try { data = JSON.parse(text); } catch { return { error: "This file isn't valid JSON." }; }
  if (!isObj(data) || data.format !== EXPORT_FORMAT || !Array.isArray(data.workflows)) return { error: "This isn't a workflow export file. Export workflows from the Workflows list first." };
  if (Number(data.version) > EXPORT_VERSION) return { error: "This file was made by a newer version of the app." };
  if (!data.workflows.length) return { error: "The file has no workflows in it." };
  if (data.workflows.length > MAX_IMPORT_WORKFLOWS) return { error: `Import at most ${MAX_IMPORT_WORKFLOWS} workflows at a time.` };
  const workflows = data.workflows.filter(isObj).map((raw) => {
    const w = cleanJson(raw);
    return {
      name: (typeof w.name === "string" && w.name.trim() ? w.name.trim() : "Imported workflow").slice(0, 150),
      description: typeof w.description === "string" ? w.description.slice(0, 2000) : "",
      settings: isObj(w.settings) ? w.settings : {},
      triggers: (Array.isArray(w.triggers) ? w.triggers : []).filter((t) => isObj(t) && typeof t.type === "string").map((t) => ({
        ...t, config: isObj(t.config) ? t.config : {}, conditions: Array.isArray(t.conditions) ? t.conditions.filter(isObj) : [], condition_match: t.condition_match === "any" ? "any" : "all",
      })),
      steps: cleanSteps(w.steps),
    };
  });
  if (!workflows.length) return { error: "The file has no workflows in it." };
  return { workflows };
}

// ---- import ---------------------------------------------------------------------------------

function resolveToken(slot, token, idx, batch) {
  const kind = token?.$ref || slot.kind;
  const name = token?.name ?? null;
  if (kind === "workflow") {
    const hit = (name && batch.get(norm(name))) || findByName(idx.byKind.workflow, name)?.id;
    return hit || null;
  }
  if (kind === "staff") {
    const email = norm(token?.email);
    const m = (email && idx.staff.find((p) => p.email === email)) || (name ? resolveStaffMember(name, idx.staff) : null);
    if (!m) return null;
    return slot.email ? m.email || null : m.id;
  }
  if (kind === "stage") {
    const current = slot.holder.pipeline_id;
    const pipeline = typeof current === "string" && current && !current.startsWith(MISSING_PREFIX) ? findById(idx.pipelines, current) : null;
    const candidates = pipeline ? [pipeline] : idx.pipelines.filter((p) => !token?.pipeline || norm(p.name) === norm(token.pipeline));
    for (const p of candidates) {
      const st = findByName(p.stages || [], name);
      if (st) return st.id;
    }
    return null;
  }
  if (kind === "custom_field") {
    const field = findByName(idx.customFields[token?.object || slot.object] || [], name);
    return field ? `${token?.prefix || slot.prefix}${field.id}` : null;
  }
  if (kind === "lesson") {
    // Inside the re-linked course; lesson names repeat across courses, so never guess without one.
    const course = slot.holder.course_id;
    const courseId = typeof course === "string" && course && !course.startsWith(MISSING_PREFIX)
      ? course
      : findByName(idx.byKind.course, token?.course)?.id || null;
    return courseId ? findByName(idx.byKind.lesson.filter((l) => l.course_id === courseId), name)?.id || null : null;
  }
  return findByName(idx.byKind[kind] || [], name)?.id || null;
}

/** A raw (non-token) value - a hand-edited file - is kept only when it is an id that exists in the target. */
function resolveRaw(slot, value, idx) {
  if (slot.kind === "staff") {
    const m = resolveStaffMember(value, idx.staff);
    return m ? (slot.email ? m.email || null : m.id) : null;
  }
  if (slot.kind === "stage") return idx.pipelines.some((p) => (p.stages || []).some((st) => st.id === value)) ? value : null;
  if (slot.kind === "custom_field") return (idx.customFields[slot.object] || []).some((f) => `${slot.prefix}${f.id}` === value) ? value : null;
  return findById(idx.byKind[slot.kind] || [], value) ? value : null;
}

const markerKind = (kind) => (kind === "staff" ? "staff" : kind);

/**
 * Re-link one portable workflow in the target sub-account (mutates `wf`). batch: Map(lower-case name -> new id) of
 * the workflows imported together, so they can point at each other. Returns [{ kind, name }] not found.
 */
export function relinkWorkflow(wf, targetLookups, batch = new Map()) {
  const idx = indexLookups(targetLookups);
  const unresolved = [];
  const miss = (slot, token) => {
    const name = token?.name || null;
    unresolved.push({ kind: slot.kind, name });
    return slot.required ? "" : `${MISSING_PREFIX}${markerKind(slot.kind)}:${name || ""}`;
  };
  for (const slot of refSlots(wf)) {
    const value = slot.holder[slot.key];
    if (slot.many) {
      const next = [];
      for (const v of Array.isArray(value) ? value : []) {
        if (SPECIAL_VALUES.has(v)) continue;
        const hit = isToken(v) ? resolveToken(slot, v, idx, batch) : typeof v === "string" ? resolveRaw(slot, v, idx) : null;
        if (hit) next.push(hit);
        else unresolved.push({ kind: slot.kind, name: isToken(v) ? v.name || null : null });
      }
      slot.holder[slot.key] = Array.from(new Set(next));
      continue;
    }
    if (typeof value === "string" && (SPECIAL_VALUES.has(value) || value.startsWith(MISSING_PREFIX))) continue;
    const hit = isToken(value) ? resolveToken(slot, value, idx, batch) : typeof value === "string" ? resolveRaw(slot, value, idx) : null;
    slot.holder[slot.key] = hit || miss(slot, isToken(value) ? value : null);
  }
  // A token the walker did not visit (unknown place, or a file from a newer version) must never be saved.
  const scrub = (v) => {
    if (Array.isArray(v)) return v.map(scrub);
    if (isToken(v)) { unresolved.push({ kind: v.$ref, name: v.name || null }); return ""; }
    if (isObj(v)) { for (const k of Object.keys(v)) v[k] = scrub(v[k]); return v; }
    return v;
  };
  wf.triggers = scrub(wf.triggers);
  wf.steps = scrub(wf.steps);
  return unresolved;
}

/**
 * Turn portable workflows into Automation documents for `subAccountId`.
 *   newId(i) -> the Firestore id the i-th document will get (so workflows imported together can link each other).
 * Returns [{ id, data, name, unresolved }]. Every document is a draft owned by `ownerUid`.
 */
export function buildImportDocs(portables, targetLookups, { subAccountId, ownerUid, folderId = null, newId, now = new Date().toISOString() }) {
  const ids = portables.map((_, i) => newId(i));
  const batch = new Map();
  portables.forEach((p, i) => { const k = norm(p.name); if (k && !batch.has(k)) batch.set(k, ids[i]); });
  return portables.map((p, i) => {
    const wf = clone(p);
    const unresolved = relinkWorkflow(wf, targetLookups, batch);
    const triggers = cloneTriggers(wf.triggers).map((t) => {
      if (t.type !== "inbound_webhook" && t.config) delete t.config.webhook_secret;
      return t;
    });
    const timezone = targetLookups?.timezone || undefined;
    const data = {
      ...emptyWorkflow({ name: wf.name || "Imported workflow", subAccountId, ownerUid, folderId, timezone }),
      description: wf.description || "",
      settings: { ...defaultSettings(timezone), ...(isObj(wf.settings) ? wf.settings : {}) },
      triggers,
      steps: cloneSteps(wf.steps),
      status: "draft",
      imported_at: now,
      created_at: now,
      updated_at: now,
    };
    data.trigger_types = triggerTypesOf(data);
    return { id: ids[i], data, name: data.name, unresolved };
  });
}

/** "2 email templates, 1 pipeline" for a summary line. */
export function describeUnresolved(unresolved = []) {
  const counts = new Map();
  for (const u of unresolved) counts.set(u.kind, (counts.get(u.kind) || 0) + 1);
  return Array.from(counts.entries()).map(([kind, n]) => {
    const label = (REF_KIND_LABELS[kind] || "item").toLowerCase();
    return `${n} ${label}${n === 1 ? "" : "s"}`;
  }).join(", ");
}
