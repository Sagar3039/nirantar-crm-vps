/**
 * Build with AI / Change with AI (Workflows): the plain-language preview of an AI draft and its notices, as
 * translation keys + values (namespace "automation", section "ai"), so the dialog stays a thin view.
 * The draft comes from POST /workflows/ai-draft (server/src/workflows/aiDraft.js): ids are already this sub-account's.
 */
import { STEP_BY_TYPE, TRIGGER_BY_TYPE, defaultSettings, emptyWorkflow, triggerTypesOf } from "./workflowModel";

export const MAX_PROMPT_CHARS = 2000;
/** Example chips (keys under ai.examples). */
export const EXAMPLE_KEYS = ["newLead", "booking", "wonDeal", "reply"];

const nameIn = (list, id) => (id ? (list || []).find((x) => x.id === id)?.name || "" : "");
const clip = (s, n = 140) => { const v = String(s || "").replace(/\s+/g, " ").trim(); return v.length > n ? `${v.slice(0, n - 1)}…` : v; };

/** One detail row: { label: key, value } | { label, valueKey } (a translated value) ; warn = needs a choice in the builder. */
const d = (label, value, extra = {}) => ({ label, value: value ?? "", ...extra });
const missing = (label) => ({ label, valueKey: "ai.detail.notSet", warn: true });

function triggerDetails(t, look) {
  const c = t.config || {};
  const out = [];
  if (t.type === "tag_added" || t.type === "tag_removed") out.push(c.tag ? d("ai.detail.tag", c.tag) : { label: "ai.detail.tag", valueKey: "ai.detail.any" });
  if (t.type === "form_submitted") out.push(c.form_id ? d("ai.detail.form", nameIn(look.forms, c.form_id) || c.form_id) : { label: "ai.detail.form", valueKey: "ai.detail.any" });
  if (t.type.startsWith("opportunity_")) out.push(c.pipeline_id ? d("ai.detail.pipeline", nameIn(look.pipelines, c.pipeline_id) || c.pipeline_id) : { label: "ai.detail.pipeline", valueKey: "ai.detail.any" });
  if (c.stage) out.push(d("ai.detail.stage", c.stage));
  if (c.status) out.push(d("ai.detail.status", c.status));
  if (t.type.startsWith("appointment_")) out.push(c.calendar_id ? d("ai.detail.calendar", nameIn(look.calendars, c.calendar_id) || c.calendar_id) : { label: "ai.detail.calendar", valueKey: "ai.detail.any" });
  if (c.channel) out.push(d("ai.detail.channel", c.channel));
  if (c.keywords) out.push(d("ai.detail.keywords", Array.isArray(c.keywords) ? c.keywords.join(", ") : c.keywords));
  return out;
}

function userLabel(id, look) {
  if (id === "contact_owner") return { valueKey: "ai.detail.contactOwner" };
  const u = (look.staff || []).find((s) => s.id === id);
  return u ? { value: u.label || u.name } : { value: id };
}

function stepDetails(s, look) {
  const c = s.config || {};
  switch (s.type) {
    case "add_tag": case "remove_tag": return [d("ai.detail.tag", c.tag)];
    case "send_sms": return [d("ai.detail.message", clip(c.body))];
    case "send_email": return c.template_id ? [d("ai.detail.template", nameIn(look.emailTemplates, c.template_id) || c.template_id)] : [d("ai.detail.subject", clip(c.subject, 80)), d("ai.detail.message", clip(c.body))];
    case "create_task": return [d("ai.detail.title", clip(c.title, 80)), c.assignee ? { label: "ai.detail.assignee", ...userLabel(c.assignee, look) } : { label: "ai.detail.assignee", valueKey: "ai.detail.nobody" }, { label: "ai.detail.due", valueKey: `ai.due.${c.due_unit || "days"}`, count: Number(c.due_amount) || 0 }];
    case "add_note": return [d("ai.detail.note", clip(c.body))];
    case "assign_user": return [c.user ? { label: "ai.detail.assignee", ...userLabel(c.user, look) } : missing("ai.detail.assignee")];
    case "internal_notification": return [
      d("ai.detail.recipients", [...(c.recipients || []).map((e) => (look.staff || []).find((x) => x.email === e)?.label || e)].join(", ")),
      ...(c.include_assigned_user ? [d("ai.detail.alsoNotify", "", { valueKey: "ai.detail.contactOwner" })] : []),
      d("ai.detail.message", clip(c.body)),
    ].filter((x) => x.value !== "" || x.valueKey);
    case "create_update_opportunity": return [c.pipeline_id ? d("ai.detail.pipeline", nameIn(look.pipelines, c.pipeline_id) || c.pipeline_id) : missing("ai.detail.pipeline"), ...(c.stage ? [d("ai.detail.stage", c.stage)] : []), ...(c.status ? [d("ai.detail.status", c.status)] : []), ...(c.value ? [d("ai.detail.value", c.value)] : [])];
    case "update_contact_field": return [d("ai.detail.field", String(c.field || "").startsWith("custom_fields.") ? nameIn(look.customFields, String(c.field).slice(14)) || c.field : c.field), d("ai.detail.value", c.value)];
    case "set_dnd": return [d("ai.detail.channel", c.channel), { label: "ai.detail.dnd", valueKey: c.enabled === false ? "ai.detail.off" : "ai.detail.on" }];
    case "add_to_workflow": case "remove_from_workflow": return [c.workflow_id ? d("ai.detail.workflow", nameIn(look.workflows, c.workflow_id) || c.workflow_id) : missing("ai.detail.workflow")];
    default: return [];
  }
}

/**
 * The draft as preview rows: { id, depth, titleKey, titleValues, fallback, details: [...] }. fallback = the
 * builder's own (English) label, used when a type has no AI preview text of its own.
 */
export function previewRows(workflow, look = {}) {
  const rows = [];
  const triggers = workflow?.triggers || [];
  if (!triggers.length) rows.push({ id: "no-trigger", depth: 0, kind: "trigger", titleKey: "ai.preview.noTrigger", details: [], warn: true });
  for (const t of triggers) rows.push({ id: t.id, depth: 0, kind: "trigger", titleKey: `ai.trigger.${t.type}`, fallback: TRIGGER_BY_TYPE[t.type]?.label || t.type, details: triggerDetails(t, look) });
  const walk = (steps, depth) => {
    for (const s of steps || []) {
      if (s.kind === "wait") {
        const unit = s.config?.unit || "minutes";
        rows.push({ id: s.id, depth, kind: "wait", titleKey: `ai.wait.${unit}`, titleValues: { count: Number(s.config?.amount) || 0 }, fallback: `Wait ${s.config?.amount} ${unit}`, details: [] });
      } else if (s.kind === "if_else") {
        const cond = s.branches?.[0]?.conditions?.[0];
        const has = cond?.operator !== "not_has_tag";
        rows.push({ id: s.id, depth, kind: "if", titleKey: cond?.field === "contact.tags" ? (has ? "ai.preview.ifHasTag" : "ai.preview.ifNotHasTag") : "ai.preview.ifElse", titleValues: { tag: cond?.value || "" }, fallback: s.name || "If / Else", details: [] });
        walk(s.branches?.[0]?.steps, depth + 1);
        if ((s.else_steps || []).length) {
          rows.push({ id: `${s.id}-else`, depth, kind: "else", titleKey: "ai.preview.otherwise", details: [] });
          walk(s.else_steps, depth + 1);
        }
      } else if (s.kind === "action") {
        rows.push({ id: s.id, depth, kind: "action", titleKey: `ai.step.${s.type}`, fallback: STEP_BY_TYPE[s.type]?.label || s.type, details: stepDetails(s, look) });
      } else {
        rows.push({ id: s.id, depth, kind: "other", titleKey: "ai.preview.otherStep", fallback: STEP_BY_TYPE[s.type]?.label || s.kind, details: [] });
      }
    }
  };
  walk(workflow?.steps, 0);
  return rows;
}

/** Server notices -> { key, values, tone } (tone: warn = needs the user; info = for their knowledge). */
export function issueRows(issues = []) {
  return issues.map((i) => {
    switch (i.code) {
      case "dropped": return { key: "ai.issue.dropped", values: { what: STEP_BY_TYPE[i.type]?.label || TRIGGER_BY_TYPE[i.type]?.label || i.type }, tone: "warn" };
      case "missing": return { key: i.name ? "ai.issue.missing" : "ai.issue.missingUnnamed", values: { kind: i.kind, name: i.name }, kindKey: `ai.kind.${i.kind}`, tone: "warn" };
      case "new_tag": return { key: "ai.issue.newTag", values: { name: i.name }, tone: "info" };
      case "trigger_missing": return { key: "ai.issue.triggerMissing", values: {}, tone: "warn" };
      case "truncated": return { key: "ai.issue.truncated", values: {}, tone: "warn" };
      case "note": return { key: "ai.issue.note", values: { text: i.text }, tone: "info" };
      default: return null;
    }
  }).filter(Boolean);
}

/** A new workflow document for createWorkflowDoc from an AI draft (always a draft). */
export function workflowFromDraft(draft, { accountId, uid, folderId = null, timezone, prompt = "" }) {
  const base = emptyWorkflow({ name: draft.name || "AI workflow", subAccountId: accountId, ownerUid: uid, folderId, timezone });
  const doc = { ...base, triggers: draft.triggers || [], steps: draft.steps || [], settings: defaultSettings(timezone), description: String(prompt).slice(0, 500), created_via: "ai", status: "draft" };
  doc.trigger_types = triggerTypesOf(doc);
  return doc;
}

/** The fields the builder replaces when a "Change with AI" result is applied (one undo step). */
export function applyAiDraft(current, draft) {
  const next = { ...current, triggers: draft.triggers || [], steps: draft.steps || [] };
  next.trigger_types = triggerTypesOf(next);
  return next;
}

/** What the server is sent as the current draft: the parts the AI can change, never runs, stats or settings. */
export const currentForAi = (w) => ({ id: w?.id || null, name: w?.name || "", triggers: w?.triggers || [], steps: w?.steps || [] });
