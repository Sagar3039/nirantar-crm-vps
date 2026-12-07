import { AlertTriangle, Copy, GripVertical, Hourglass, Plus, Trash2, UserCheck } from "lucide-react";
import { dropKey } from "./useStepDrag";
import { cn } from "@/lib/utils";
import { STEP_BY_TYPE, TRIGGER_BY_TYPE, describeStep, describeTrigger, flattenSteps, stepLabel } from "./workflowModel";
import { StepIcon } from "./ui";
import { useScopedList } from "./catalog/useScopedLookups";
import { useTranslation } from "@/i18n/react";

const KIND_TONE = {
  trigger: "text-emerald-300",
  action: "text-blue-300",
  wait: "text-amber-300",
  if_else: "text-blue-300",
  go_to: "text-ink-2",
};

function Line({ className }) {
  return <div className={cn("mx-auto w-px bg-line-2", className)} />;
}

function AddButton({ onClick, label, loc, ctx }) {
  const { t } = useTranslation("automation");
  if (ctx.readOnly) return <Line className="h-10" />;
  const dragging = Boolean(ctx.drag);
  const valid = dragging && loc && ctx.isValidTarget(loc);
  const target = valid && ctx.drag.targetKey === dropKey(loc);
  // The box never changes size while dragging (only colour / transform / an overlay label), so the layout
  // under the pointer stays put and drop targets do not jump around.
  return (
    <div className="group relative flex flex-col items-center">
      <Line className="h-5" />
      <button
        type="button"
        onClick={onClick}
        aria-label={label || t("builder.canvas.addAction")}
        title={label}
        data-drop-parent={loc?.parentId || ""}
        data-drop-slot={loc?.slot || "root"}
        data-drop-index={loc?.index ?? ""}
        className={cn(
          "relative z-10 flex h-6 w-6 items-center justify-center rounded-full border transition-[transform,background-color,border-color,opacity] focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60",
          !dragging && "border-line-2 bg-surface-1 text-ink-3 hover:border-primary hover:bg-primary hover:text-white",
          dragging && !valid && "border-line bg-surface-3 text-ink-3 opacity-40",
          valid && !target && "scale-110 border-2 border-dashed border-blue-400 bg-blue-500/10 text-blue-500",
          target && "scale-125 border-2 border-primary bg-primary text-white"
        )}
      >
        <Plus aria-hidden="true" className="h-3.5 w-3.5" />
        {target && <span className="pointer-events-none absolute left-full top-1/2 ml-2 -translate-y-1/2 whitespace-nowrap rounded-full bg-primary px-2.5 py-0.5 text-[11px] font-medium text-white">{t("builder.canvas.dropHere")}</span>}
      </button>
      <Line className="h-5" />
    </div>
  );
}

/** "3 waiting · 120 passed" on a step card (from the workflow's runs). */
function CountBadges({ counts }) {
  const { t } = useTranslation("automation");
  if (!counts || (!counts.waiting && !counts.passed)) return null;
  const fmt = (n) => (n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
  return (
    <span className="pointer-events-none absolute -top-2.5 left-3 z-10 flex gap-1">
      {counts.waiting > 0 && (
        <span title={t("builder.canvas.waitingTitle", { count: counts.waiting })} className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-[hsl(var(--warn-ground))] px-1.5 py-px text-[10.5px] font-medium tabular-nums text-amber-300">
          <Hourglass aria-hidden="true" className="h-2.5 w-2.5" /> {fmt(counts.waiting)}<span className="sr-only"> {t("builder.canvas.waiting")}</span>
        </span>
      )}
      {counts.passed > 0 && (
        <span title={t("builder.canvas.passedTitle", { count: counts.passed })} className="inline-flex items-center gap-1 rounded-full border border-line-2 bg-surface-2 px-1.5 py-px text-[10.5px] font-medium tabular-nums text-ink-2">
          <UserCheck aria-hidden="true" className="h-2.5 w-2.5" /> {fmt(counts.passed)}<span className="sr-only"> {t("builder.canvas.passed")}</span>
        </span>
      )}
    </span>
  );
}

function NodeCard({ tone, icon, title, subtitle, selected, hasIssue, highlight, onClick, onDuplicate, onDelete, nodeId, triggerId, onPointerDown, dragging, kind, counts, onFocusVisible }) {
  const { t } = useTranslation("automation");
  return (
    <div
      data-node-id={nodeId || undefined}
      data-trigger-id={triggerId || undefined}
      data-node-kind={kind}
      onPointerDown={onPointerDown}
      className={cn("group relative w-[300px] rounded-xl border bg-surface-1 transition-[border-color,background-color,opacity]", dragging && "opacity-40", onPointerDown && "cursor-grab active:cursor-grabbing", selected ? "border-primary ring-2 ring-primary/25" : highlight ? "border-amber-400/70 ring-2 ring-amber-400/25" : "border-line-2 hover:border-line-3 hover:bg-surface-2")}>
      <CountBadges counts={counts} />
      <button
        type="button"
        onClick={onClick}
        // Tabbing to a card that is off screen scrolls the canvas to it.
        onFocus={(e) => { if (onFocusVisible && e.currentTarget.matches?.(":focus-visible")) onFocusVisible(); }}
        className="flex w-full items-center gap-3 rounded-xl px-3.5 py-3 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
      >
        {onPointerDown && <GripVertical className="-ml-1.5 h-4 w-4 shrink-0 text-ink-3 group-hover:text-ink-3" aria-hidden />}
        <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-surface-3", KIND_TONE[tone])}>
          <StepIcon name={icon} className="h-4 w-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13.5px] font-medium text-ink">{title}</span>
          <span className="block truncate text-[12px] text-ink-3">{subtitle}</span>
        </span>
        {hasIssue && <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" aria-label={t("builder.canvas.needsAttention")} />}
      </button>
      {(onDuplicate || onDelete) && (
        <div data-nodrag className="absolute -right-2 -top-2 hidden gap-1 group-hover:flex group-focus-within:flex">
          {onDuplicate && (
            <button type="button" aria-label={t("builder.canvas.duplicateNamed", { name: title })} title={t("builder.canvas.duplicate")} onClick={onDuplicate} className="rounded-full border border-line-2 bg-surface-2 p-1.5 text-ink-3 transition-colors hover:text-ink"><Copy aria-hidden="true" className="h-3 w-3" /></button>
          )}
          {onDelete && (
            <button type="button" aria-label={t("builder.canvas.deleteNamed", { name: title })} title={t("builder.canvas.delete")} onClick={onDelete} className="rounded-full border border-line-2 bg-surface-2 p-1.5 text-ink-3 transition-colors hover:text-red-300"><Trash2 aria-hidden="true" className="h-3 w-3" /></button>
          )}
        </div>
      )}
    </div>
  );
}

function StepList({ steps, parentId, slot, ctx }) {
  return (
    <div className="flex flex-col items-center">
      {steps.map((step, i) => (
        <div key={step.id} className="flex flex-col items-center">
          <AddButton onClick={() => ctx.onAddStep({ parentId, slot, index: i })} loc={{ parentId, slot, index: i }} ctx={ctx} />
          <StepNode step={step} ctx={ctx} />
        </div>
      ))}
      <AddButton onClick={() => ctx.onAddStep({ parentId, slot, index: steps.length })} loc={{ parentId, slot, index: steps.length }} ctx={ctx} />
    </div>
  );
}

function StepNode({ step, ctx }) {
  const { t } = useTranslation("automation");
  const def = STEP_BY_TYPE[step.type || step.kind];
  const selected = ctx.selected?.kind === "step" && ctx.selected.id === step.id;
  const hasIssue = ctx.issueIds.has(step.id);
  const card = (
    <NodeCard
      highlight={ctx.highlightIds.has(step.id)}
      tone={step.kind === "action" ? "action" : step.kind}
      icon={def?.icon || "Zap"}
      title={stepLabel(step)}
      subtitle={describeStep(step, ctx.lookupNames)}
      selected={selected}
      hasIssue={hasIssue}
      nodeId={step.id}
      kind={step.kind}
      dragging={ctx.drag?.kind === "move" && ctx.drag.id === step.id}
      counts={ctx.counts?.[step.id]}
      onFocusVisible={() => ctx.onFocusNode?.(step.id)}
      onPointerDown={ctx.readOnly ? undefined : (e) => { if (ctx.panMode || e.target.closest("[data-nodrag]")) return; ctx.startMove(e, step, stepLabel(step), def?.icon); }}
      onClick={() => { if (!ctx.wasDragged()) ctx.onSelect({ kind: "step", id: step.id }); }}
      onDuplicate={ctx.readOnly ? undefined : () => ctx.onDuplicate(step.id)}
      onDelete={ctx.readOnly ? undefined : () => ctx.onDelete(step.id)}
    />
  );
  if (step.kind !== "if_else") return card;

  const columns = [
    ...(step.branches || []).map((b) => ({ key: b.id, slot: b.id, title: step.split ? `${b.name} · ${Number(b.percent) || 0}%` : b.name, steps: b.steps || [] })),
    { key: "else", slot: "else", title: step.split ? t("builder.canvas.remainder") : t("builder.canvas.else"), steps: step.else_steps || [] },
  ];
  return (
    <div className="flex flex-col items-center">
      {card}
      <Line className="h-5" />
      <div className="flex items-start">
        {columns.map((col, i) => (
          <div key={col.key} className="relative flex min-w-[320px] flex-col items-center px-2">
            {/* horizontal rail that joins the branch columns */}
            <div className={cn("absolute top-0 h-px bg-line-2", i === 0 ? "left-1/2 right-0" : i === columns.length - 1 ? "left-0 right-1/2" : "left-0 right-0")} />
            <Line className="h-4" />
            <button
              type="button"
              onClick={() => ctx.onSelect({ kind: "step", id: step.id })}
              className={cn("rounded-full border px-3 py-1 text-xs font-medium", col.slot === "else" ? "border-line-2 bg-surface-2 text-ink-2" : "border-blue-500/30 bg-blue-500/10 text-blue-300")}
            >
              {col.title}
            </button>
            <StepList steps={col.steps} parentId={step.id} slot={col.slot} ctx={ctx} />
            <div className={cn("absolute bottom-0 h-px bg-line-2", i === 0 ? "left-1/2 right-0" : i === columns.length - 1 ? "left-0 right-1/2" : "left-0 right-0")} />
          </div>
        ))}
      </div>
    </div>
  );
}

export default function Canvas({ workflow, selected, issues, lookups, highlightIds, drag, startMove, wasDragged, isValidTarget, panMode, onSelect, onAddTrigger, onAddStep, onDuplicate, onDelete, onDeleteTrigger, readOnly = false, counts = null, onFocusNode }) {
  const { t } = useTranslation("automation");
  const triggers = workflow.triggers || [];
  // Membership course / lesson names for the trigger cards, loaded only when a trigger filters on one.
  const courses = useScopedList("courses", { enabled: triggers.some((trg) => trg?.config?.course_id) });
  const lessons = useScopedList("lessons", { enabled: triggers.some((trg) => trg?.config?.lesson_id) });
  const issueIds = new Set(issues.filter((i) => i.id).map((i) => i.id));
  const lookupNames = {
    sms: Object.fromEntries(lookups.smsTemplates.map((trg) => [trg.id, trg.name])),
    email: Object.fromEntries(lookups.emailTemplates.map((trg) => [trg.id, trg.name])),
    workflows: Object.fromEntries((lookups.workflows || []).map((w) => [w.id, w.name])),
    triggerLinks: Object.fromEntries((lookups.triggerLinks || []).map((l) => [l.id, l.name])),
    campaigns: Object.fromEntries((lookups.campaigns || []).map((c) => [c.id, c.name])),
    stepNames: Object.fromEntries(flattenSteps(workflow.steps || []).map((x) => [x.id, stepLabel(x)])),
    pipelines: Object.fromEntries((lookups.pipelines || []).map((p) => [p.id, p.name])),
    staff: Object.fromEntries((lookups.staff || []).map((m) => [m.id, m.label || m.name || m.email])),
    // older "Assign to user" steps saved a name or an email instead of the uid
    staffAlias: Object.fromEntries((lookups.staff || []).flatMap((m) => [m.name, m.label, m.email].filter(Boolean).map((k) => [String(k).trim().toLowerCase(), m.label || m.name || m.email]))),
    timezone: lookups.timezone || "",
    forms: Object.fromEntries((lookups.forms || []).map((f) => [f.id, f.name])),
    calendars: Object.fromEntries((lookups.calendars || []).map((c) => [c.id, c.name])),
    customFields: Object.fromEntries((lookups.customFields || []).map((f) => [f.id, f.name])),
    courses: Object.fromEntries(courses.items.map((c) => [c.id, c.name])),
    lessons: Object.fromEntries(lessons.items.map((l) => [l.id, l.name])),
  };
  const ctx = { selected, issueIds, drag, startMove, wasDragged, isValidTarget, panMode, readOnly, counts, onFocusNode, highlightIds: highlightIds || new Set(), lookupNames, onSelect, onAddStep, onDuplicate, onDelete };

  return (
    <div className="flex flex-col items-center px-24 pb-24 pt-14">
      <div className="flex flex-wrap items-start justify-center gap-4">
        {triggers.map((trg) => {
          const def = TRIGGER_BY_TYPE[trg.type];
          return (
            <NodeCard
              key={trg.id}
              tone="trigger"
              icon={def?.icon || "Zap"}
              title={def?.label || trg.type}
              subtitle={describeTrigger(trg, lookupNames)}
              triggerId={trg.id}
              kind="trigger"
              selected={selected?.kind === "trigger" && selected.id === trg.id}
              hasIssue={issueIds.has(trg.id)}
              onFocusVisible={() => onFocusNode?.(trg.id)}
              onClick={() => onSelect({ kind: "trigger", id: trg.id })}
              onDelete={readOnly ? undefined : () => onDeleteTrigger(trg.id)}
            />
          );
        })}
        {!readOnly && <button
          type="button"
          onClick={onAddTrigger}
          className={cn(
            "flex h-[58px] items-center justify-center gap-2 rounded-xl border border-dashed text-[13px] font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60",
            triggers.length ? "w-[180px] border-line-2 text-ink-3 hover:border-line-3 hover:text-ink" : "w-[300px] border-primary/40 bg-primary/5 text-blue-300 hover:bg-primary/10"
          )}
        >
          <Plus aria-hidden="true" className="h-4 w-4" /> {triggers.length ? t("builder.canvas.addTrigger") : t("builder.canvas.addNewTrigger")}
        </button>}
      </div>

      {triggers.length > 0 && (
        <>
          <StepList steps={workflow.steps || []} parentId={null} slot="root" ctx={ctx} />
          <span className="rounded-full bg-surface-4 px-3 py-1 text-xs font-medium text-ink-2">{t("builder.canvas.end")}</span>
        </>
      )}
      {triggers.length === 0 && <p className="mt-4 max-w-xs text-center text-sm text-ink-3">{readOnly ? t("builder.canvas.noTrigger") : t("builder.canvas.startWithTrigger")}</p>}
    </div>
  );
}
