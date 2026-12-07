/**
 * Workflows list page - pure logic (no React, no Firestore): counts, search, sorting, nested folders, "Needs review"
 * and bulk-action summaries. Tested in tests/workflow-list.test.js.
 */
import {
  TRIGGER_BY_TYPE, activeEnrolled, applyDraft, flattenSteps, hasSavedDraft, isPublished, totalEnrolled, upgradeLegacyWorkflow, validateWorkflow,
} from "../workflowModel.js";

// ---- workflow facts ---------------------------------------------------------

/** Triggers of new-shape and legacy (single `trigger`) workflows. */
export function triggersOf(w) {
  if (Array.isArray(w?.triggers) && w.triggers.length) return w.triggers;
  return w?.trigger?.type ? [w.trigger] : [];
}

/** "Contact created, Tag added" - or "No trigger yet". */
export function triggerSummary(w) {
  const list = triggersOf(w);
  if (!list.length) return "No trigger yet";
  return list.map((t) => TRIGGER_BY_TYPE[t.type]?.label || t.type || "Unknown trigger").join(", ");
}

/** The builder keeps edits to a published workflow in `draft` until "Publish changes". */
export const hasUnpublishedChanges = (w) => hasSavedDraft(w);

/**
 * The version of a workflow a person sees in the builder: the saved `draft` edits over the live fields. Duplicate,
 * export and copy take this, so they copy what is on screen.
 */
export function editableConfig(w) {
  return applyDraft(upgradeLegacyWorkflow({ ...w }));
}

const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Math.max(0, Number(v)));

/**
 * Runs that reached the end of the workflow. The engine counts them in `completed_count` (runner.finishCounters:
 * success, partial, skipped). `run_count` counts EVERY finished run - failed ones too - so it is only an estimate for
 * workflows from before completed_count existed, minus the failures counted since.
 */
function completedCount(w) {
  const completed = num(w?.completed_count);
  if (completed !== null) return completed;
  return Math.max(0, (num(w?.run_count) ?? 0) - (num(w?.failed_count) ?? 0));
}

/**
 * Counters shown in the list. enrolled / active / completed / goal come from the counters the engine keeps on the
 * workflow; failed uses a `failed_count` counter when the engine keeps one, else the failed runs found in the recent
 * runs the page loaded (failedRecent: { [workflowId]: n }).
 */
export function workflowCounts(w, failedRecent = {}) {
  return {
    enrolled: totalEnrolled(w),
    active: activeEnrolled(w),
    completed: completedCount(w),
    goal: num(w?.goal_count) ?? 0,
    failed: num(w?.failed_count) ?? num(w?.stats?.failed) ?? (failedRecent[w?.id] || 0),
  };
}

/** Name of the person who created the workflow (owner_uid), from a team list [{ id, name, email }]. */
export function ownerName(w, team = []) {
  const uid = w?.owner_uid;
  if (!uid) return "";
  const m = team.find((p) => p.id === uid || p.uid === uid);
  if (m) return m.label || m.name || m.email || "Team member";
  // Not on this sub-account's team (an agency or platform admin): the server names the owner on the workflow.
  return w.owner_name || "Former team member";
}

// ---- search & sort -------------------------------------------------------------

/** Search across the name, the trigger names and the folder path. */
export function matchesSearch(w, needle, { folderLabel = "" } = {}) {
  const q = String(needle || "").trim().toLowerCase();
  if (!q) return true;
  return [w?.name, triggerSummary(w), folderLabel, w?.description].some((v) => String(v || "").toLowerCase().includes(q));
}

export const SORT_KEYS = ["name", "status", "trigger", "enrolled", "active", "completed", "goal", "failed", "updated_at", "created_at", "owner", "folder"];

/**
 * Sort a copy of the list. ctx: { failedRecent, team, folderLabel(w) }. Ties fall back to the name so the order
 * never jumps between refreshes.
 */
export function sortWorkflows(list, sort, ctx = {}) {
  const { key = "updated_at", dir = "desc" } = sort || {};
  const value = (w) => {
    switch (key) {
      case "name": return String(w.name || "").toLowerCase();
      case "status": return (isPublished(w) ? 2 : 0) + (hasUnpublishedChanges(w) ? 1 : 0);
      case "trigger": return triggerSummary(w).toLowerCase();
      case "enrolled": case "active": case "completed": case "goal": case "failed": return workflowCounts(w, ctx.failedRecent)[key];
      case "owner": return ownerName(w, ctx.team).toLowerCase();
      case "folder": return String(ctx.folderLabel ? ctx.folderLabel(w) : "").toLowerCase();
      default: return String(w[key] || "");
    }
  };
  const sign = dir === "asc" ? 1 : -1;
  return [...(list || [])].sort((a, b) => {
    const va = value(a); const vb = value(b);
    if (va < vb) return -1 * sign;
    if (va > vb) return 1 * sign;
    return String(a.name || "").localeCompare(String(b.name || ""));
  });
}

// ---- nested folders ----------------------------------------------------------------

/**
 * Folders whose parent is missing (deleted) or that sit in a loop are shown at the top level, so a broken parent
 * link can never hide a folder (or the workflows inside it).
 */
export function normalizeFolders(folders = []) {
  const byId = new Map(folders.map((f) => [f.id, f]));
  return folders.map((f) => {
    let parent = f.parent_id || null;
    if (parent && !byId.has(parent)) parent = null;
    // walk up; a loop resets this folder to the top level
    const seen = new Set([f.id]);
    let cur = parent;
    while (cur) {
      if (seen.has(cur)) { parent = null; break; }
      seen.add(cur);
      cur = byId.get(cur)?.parent_id || null;
      if (cur && !byId.has(cur)) break;
    }
    return parent === (f.parent_id || null) ? f : { ...f, parent_id: parent };
  });
}

export const childFolders = (folders, parentId) =>
  folders.filter((f) => (f.parent_id || null) === (parentId || null)).sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));

/** Root → ... → folder, for the breadcrumb. Empty for Home or an unknown id. */
export function folderPath(folders, id) {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const path = [];
  const seen = new Set();
  let cur = id ? byId.get(id) : null;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    path.unshift(cur);
    cur = cur.parent_id ? byId.get(cur.parent_id) : null;
  }
  return path;
}

/** "Sales / Follow-ups" (empty for Home). */
export const folderLabel = (folders, id) => folderPath(folders, id).map((f) => f.name || "Untitled folder").join(" / ");

/** Every folder nested anywhere below `id` (not `id` itself). */
export function descendantFolderIds(folders, id) {
  const out = new Set();
  const stack = [id];
  while (stack.length) {
    const cur = stack.pop();
    for (const f of folders) {
      if ((f.parent_id || null) === cur && !out.has(f.id) && f.id !== id) { out.add(f.id); stack.push(f.id); }
    }
  }
  return out;
}

/** Can folder `id` move into `targetId` (null = Home)? Not into itself, one of its own sub-folders, or where it is. */
export function canMoveFolder(folders, id, targetId) {
  const f = folders.find((x) => x.id === id);
  if (!f) return false;
  if ((f.parent_id || null) === (targetId || null)) return false;
  if (!targetId) return true;
  if (targetId === id) return false;
  if (!folders.some((x) => x.id === targetId)) return false;
  return !descendantFolderIds(folders, id).has(targetId);
}

/** Flat, indented list of the folder tree for pickers: [{ id, name, depth }], minus `excludeIds` and their sub-folders. */
export function folderTreeOptions(folders, excludeIds = []) {
  const skip = new Set(excludeIds);
  for (const id of excludeIds) descendantFolderIds(folders, id).forEach((d) => skip.add(d));
  const out = [];
  const walk = (parentId, depth) => {
    for (const f of childFolders(folders, parentId)) {
      if (skip.has(f.id)) continue;
      out.push({ id: f.id, name: f.name || "Untitled folder", depth });
      if (depth < 20) walk(f.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

/** Workflows (not deleted) directly inside a folder, and in it or any of its sub-folders. */
export function folderStats(folders, workflows, id) {
  const nested = descendantFolderIds(folders, id);
  const live = workflows.filter((w) => !w.deleted_at);
  return {
    direct: live.filter((w) => w.folder_id === id).length,
    total: live.filter((w) => w.folder_id === id || nested.has(w.folder_id)).length,
    subfolders: folders.filter((f) => (f.parent_id || null) === id).length,
  };
}

/**
 * What deleting folder `id` involves.
 *   mode "move":   its workflows and sub-folders move up to its parent, then the folder is deleted.
 *   mode "delete": every workflow in it and its sub-folders moves to Deleted (restorable, back to Home), the
 *                  sub-folders are deleted deepest first, then the folder.
 * Returns { empty, parentId, workflowPatches: [{ id, patch }], folderPatches: [{ id, patch }], folderDeletes: [ids, folder last] }.
 * The caller must apply the patches first and delete folders only when every patch succeeded, so a failure never
 * leaves workflows pointing at a folder that is gone.
 */
export function folderDeletePlan(folders, workflows, id, mode = "move", now = new Date().toISOString()) {
  const folder = folders.find((f) => f.id === id);
  const parentId = folder?.parent_id || null;
  const nested = descendantFolderIds(folders, id);
  const inside = workflows.filter((w) => w.folder_id === id || nested.has(w.folder_id));
  // Deleted workflows don't count: restoring one whose folder is gone puts it at Home.
  const empty = !inside.some((w) => !w.deleted_at) && !nested.size;
  if (mode === "delete") {
    // depth-first order: children before parents
    const order = [];
    const walk = (pid) => childFolders(folders, pid).forEach((f) => { walk(f.id); order.push(f.id); });
    walk(id);
    return {
      empty, parentId,
      workflowPatches: inside.map((w) => ({
        id: w.id,
        patch: w.deleted_at ? { folder_id: null } : { folder_id: null, deleted_at: now, status: "draft", updated_at: now },
      })),
      folderPatches: [],
      folderDeletes: [...order, id],
    };
  }
  return {
    empty, parentId,
    workflowPatches: workflows.filter((w) => w.folder_id === id).map((w) => ({ id: w.id, patch: { folder_id: parentId, updated_at: now } })),
    folderPatches: folders.filter((f) => (f.parent_id || null) === id).map((f) => ({ id: f.id, patch: { parent_id: parentId, updated_at: now } })),
    folderDeletes: [id],
  };
}

// ---- Needs review ------------------------------------------------------------------

/** Values an import / copy could not re-link in this sub-account (see workflowTransfer.js). */
export const MISSING_PREFIX = "missing:";
export const isMissingRef = (v) => typeof v === "string" && v.startsWith(MISSING_PREFIX);

const MISSING_KIND_LABELS = {
  pipeline: "Pipeline", stage: "Pipeline stage", form: "Form", campaign: "Campaign", staff: "Team member",
  custom_field: "Custom field", trigger_link: "Trigger link", workflow: "Workflow", email_template: "Email template", sms_template: "SMS message",
  course: "Course", lesson: "Lesson",
};

/** missing:<kind>:<name> -> "Pipeline “Sales”" */
export function describeMissingRef(v) {
  const [, kind = "", ...rest] = String(v).split(":");
  const name = rest.join(":");
  return `${MISSING_KIND_LABELS[kind] || "Item"}${name ? ` “${name}”` : ""}`;
}

/**
 * Problems validateWorkflow() does not look for: references an import / copy could not re-link, and trigger filters
 * that point at a pipeline, form or campaign that no longer exists (a trigger like that silently never fires).
 * refs: { pipelineIds?, formIds?, campaignIds? } (Sets) - each check is skipped when its set is missing.
 */
export function referenceIssues(w, refs = {}) {
  const issues = [];
  const seen = new Set();
  const walk = (value, scope, id) => {
    if (isMissingRef(value)) {
      const message = `${describeMissingRef(value)} was not found in this sub-account - choose it again.`;
      const key = `${id}|${message}`;
      if (!seen.has(key)) { seen.add(key); issues.push({ scope, id, message }); }
      return;
    }
    if (Array.isArray(value)) value.forEach((v) => walk(v, scope, id));
    else if (value && typeof value === "object") Object.values(value).forEach((v) => walk(v, scope, id));
  };
  for (const t of triggersOf(w)) {
    walk(t.config, "trigger", t.id);
    walk(t.conditions, "trigger", t.id);
    const c = t.config || {};
    const label = TRIGGER_BY_TYPE[t.type]?.label || "Trigger";
    if (c.pipeline_id && !isMissingRef(c.pipeline_id) && refs.pipelineIds && !refs.pipelineIds.has(c.pipeline_id)) issues.push({ scope: "trigger", id: t.id, message: `${label}: the selected pipeline no longer exists.` });
    if (c.form_id && !isMissingRef(c.form_id) && refs.formIds && !refs.formIds.has(c.form_id)) issues.push({ scope: "trigger", id: t.id, message: `${label}: the selected form no longer exists.` });
    if (c.campaign_id && !isMissingRef(c.campaign_id) && refs.campaignIds && !refs.campaignIds.has(c.campaign_id)) issues.push({ scope: "trigger", id: t.id, message: `${label}: the selected campaign no longer exists.` });
  }
  const steps = Array.isArray(w?.steps) ? w.steps : [];
  for (const s of flattenSteps(steps)) {
    walk(s.config, "step", s.id);
    if (s.kind === "if_else") (s.branches || []).forEach((b) => walk(b.conditions, "step", s.id));
  }
  return issues;
}

/**
 * Everything that stops a workflow from doing what it says, or null while the lookups are still loading (judging
 * then would call every template "missing"). ctx = validationContext(lookups); refs as in referenceIssues().
 */
export function reviewIssues(w, ctx, refs = {}) {
  if (!ctx) return null;
  const up = upgradeLegacyWorkflow({ ...w });
  // validateWorkflow now reports missing references too; keep each message once.
  const seen = new Set();
  return [...validateWorkflow(up, ctx), ...referenceIssues(up, refs)].filter((i) => {
    const key = `${i.id || ""}|${i.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Shown under "Needs review": published workflows with a problem, and drafts that were started (have a trigger or a
 * step) and still need choices - e.g. a recipe or an import whose templates are not picked yet. A brand-new empty
 * draft is not "broken", just not started.
 */
export function needsReview(w, issues) {
  if (!issues || !issues.length || w?.deleted_at) return false;
  return isPublished(w) || triggersOf(w).length > 0 || (Array.isArray(w?.steps) && w.steps.length > 0) || (Array.isArray(w?.actions) && w.actions.length > 0);
}

// ---- duplicate ------------------------------------------------------------------------

/** "Name (Copy)", "Name (Copy 2)", ... - unique among `existingNames`. */
export function copyName(name, existingNames = []) {
  const base = `${String(name || "Workflow").replace(/ \(Copy(?: \d+)?\)$/, "")} (Copy)`;
  const taken = new Set(existingNames.map((n) => String(n || "").toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; i < 1000; i++) {
    const next = base.replace(/\(Copy\)$/, `(Copy ${i})`);
    if (!taken.has(next.toLowerCase())) return next;
  }
  return base;
}

// ---- bulk actions ------------------------------------------------------------------------

/**
 * results: [{ name, status: "ok" | "skipped" | "failed", reason? }] -> a summary for a toast or a dialog.
 * verb: past tense, e.g. "Published".
 */
export function summarizeBulk(verb, results) {
  const ok = results.filter((r) => r.status === "ok");
  const skipped = results.filter((r) => r.status === "skipped");
  const failed = results.filter((r) => r.status === "failed");
  const n = (k) => `${k} workflow${k === 1 ? "" : "s"}`;
  const parts = [];
  if (ok.length) parts.push(`${verb} ${n(ok.length)}`);
  if (skipped.length) parts.push(`${skipped.length} skipped`);
  if (failed.length) parts.push(`${failed.length} failed`);
  return { ok, skipped, failed, title: parts.join(" · ") || "Nothing to do", clean: !skipped.length && !failed.length }; // i18n-ignore: English fallback; node-tested model
}

/** Friendly text for a Firestore / callable error. */
export function friendlyError(err) {
  const code = String(err?.code || "");
  if (code.includes("permission-denied")) return "You don't have permission to do that.";
  if (code.includes("unavailable") || code.includes("deadline")) return "Connection problem - please try again.";
  if (code.includes("not-found")) return "It no longer exists.";
  return err?.message && !/^\w+\/[\w-]+$/.test(err.message) && err.message.length < 160 ? err.message : "Something went wrong. Please try again.";
}
