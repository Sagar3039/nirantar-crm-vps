/**
 * Pure helpers for the pipeline stage editor (no Firebase and no "@/" imports, so Node tests can load them).
 * Saving goes through normalizeStages / validateStages in src/lib/pipelineOps.js; these only shape the draft.
 */
import {
  STAGE_COLOR_PALETTE,
  COLD_OPPORTUNITIES_STAGES,
  HOT_OPPORTUNITIES_STAGES,
  WARM_OPPORTUNITIES_STAGES,
  DEFAULT_ONBOARDING_STAGES
} from "../pipelineConstants.js";

/** Starting points offered when creating a pipeline. Stage ids are replaced with fresh ones on use. */
export const PIPELINE_TEMPLATES = [
  { key: "simple", label: "Simple sales (4 stages)", stages: COLD_OPPORTUNITIES_STAGES }, // i18n-ignore: English; shown via t(`manage.templates.${key}`)
  { key: "detailed", label: "Detailed sales (6 stages)", stages: HOT_OPPORTUNITIES_STAGES }, // i18n-ignore: English; shown via t(`manage.templates.${key}`)
  { key: "follow_up", label: "Follow-up (5 stages)", stages: WARM_OPPORTUNITIES_STAGES }, // i18n-ignore: English; shown via t(`manage.templates.${key}`)
  { key: "onboarding", label: "Client onboarding (5 stages)", stages: DEFAULT_ONBOARDING_STAGES }, // i18n-ignore: English; shown via t(`manage.templates.${key}`)
  { key: "blank", label: "Start empty (1 stage)", stages: [{ name: "New", color: STAGE_COLOR_PALETTE[0].value, probability: 10, rot_days: null }] } // i18n-ignore: stage name "New" is stored data
];

export function colorForIndex(i) {
  return STAGE_COLOR_PALETTE[Math.abs(i) % STAGE_COLOR_PALETTE.length].value;
}

/** Stages sorted by their saved order (older docs may be out of order), each with a colour. */
export function stagesForEditing(stages = []) {
  const list = (Array.isArray(stages) ? stages : []).filter(Boolean).map((s, i) => (typeof s === "string" ? { name: s, order: i } : s));
  return list
    .map((s, i) => ({ s, i }))
    .sort((a, b) => (Number.isFinite(a.s.order) ? a.s.order : a.i) - (Number.isFinite(b.s.order) ? b.s.order : b.i) || a.i - b.i)
    .map(({ s }, i) => ({ ...s, color: s.color || colorForIndex(i) }));
}

/** The list with the item at `from` moved to `to` (indexes clamp to the list). */
export function moveStage(list = [], from, to) {
  const next = [...list];
  if (from < 0 || from >= next.length) return next;
  const target = Math.max(0, Math.min(next.length - 1, to));
  if (target === from) return next;
  const [item] = next.splice(from, 1);
  next.splice(target, 0, item);
  return next;
}

/**
 * Draft stages -> the shape normalizeStages expects: an empty win-chance box means "use the default for its
 * position" (left undefined) and an empty stale box means "never" (null).
 */
export function stagesForSave(stages = []) {
  return stages.map((s) => {
    const p = s.probability === "" || s.probability === null || s.probability === undefined ? undefined : Number(s.probability);
    const rot = s.rot_days === "" || s.rot_days === null || s.rot_days === undefined ? null : Number(s.rot_days);
    const out = { ...s, name: String(s.name || "").trim(), rot_days: Number.isFinite(rot) && rot > 0 ? Math.round(rot) : null };
    if (p === undefined || !Number.isFinite(p)) delete out.probability;
    else out.probability = Math.min(100, Math.max(0, Math.round(p)));
    return out;
  });
}

/**
 * What changed between the saved stages and the edited ones, matched by id:
 *   renamed: [{ before, after }]  (same id, different name)
 *   removed: [stage]              (saved stage no longer in the list)
 */
export function stageChanges(before = [], after = []) {
  const afterById = new Map((after || []).filter((s) => s && s.id).map((s) => [String(s.id), s]));
  const renamed = [];
  const removed = [];
  for (const s of before || []) {
    if (!s || !s.id) continue;
    const next = afterById.get(String(s.id));
    if (!next) removed.push(s);
    else if (String(next.name || "").trim() !== String(s.name || "").trim()) renamed.push({ before: s, after: next });
  }
  return { renamed, removed };
}

/**
 * Pending "move the deals of a deleted stage" requests. When a stage that is itself a destination is deleted
 * too, its incoming moves follow it to the new destination.
 *   moves: [{ from: savedStage, toId, count }]
 * `removedId` is the deleted stage's id; `from` is its saved version (null for a stage added in this edit, which
 * has no deals of its own).
 */
export function addStageMove(moves = [], { removedId, from = null, toId, count = null }) {
  const redirected = moves.map((m) => (m.toId === removedId ? { ...m, toId } : m));
  if (!from) return redirected;
  return [...redirected.filter((m) => m.from.id !== from.id), { from, toId, count }];
}

/** True when the stage is a destination of a pending move (so deleting it needs a new destination). */
export function isMoveTarget(moves = [], stageId) {
  return moves.some((m) => m.toId === stageId);
}
