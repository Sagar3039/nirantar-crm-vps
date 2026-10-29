import { AlertTriangle, Copy, GripVertical, Plus, Trash2 } from "lucide-react";
import { dropKey } from "./useStepDrag";
import { cn } from "@/lib/utils";
import { STEP_BY_TYPE, TRIGGER_BY_TYPE, describeStep, describeTrigger, flattenSteps, stepLabel } from "./workflowModel";
import { StepIcon } from "./ui";

const KIND_TONE = {
  trigger: "bg-emerald-50 text-emerald-600",
  action: "bg-blue-50 text-blue-600",
  wait: "bg-amber-50 text-amber-600",
  if_else: "bg-violet-50 text-violet-600",
  go_to: "bg-slate-100 text-slate-600",
};

function Line({ className }) {
  return <div className={cn("mx-auto w-px bg-slate-300", className)} />;
}

function AddButton({ onClick, label = "Add action", loc, ctx }) {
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
        aria-label={label}
        title={label}
        data-drop-parent={loc?.parentId || ""}
        data-drop-slot={loc?.slot || "root"}
        data-drop-index={loc?.index ?? ""}
        className={cn(
          "relative z-10 flex h-6 w-6 items-center justify-center rounded-full border shadow-sm transition-[transform,background-color,border-color,opacity] focus:outline-none focus:ring-2 focus:ring-blue-500/40",
          !dragging && "border-slate-300 bg-white text-slate-500 hover:border-blue-500 hover:bg-blue-500 hover:text-white",
          dragging && !valid && "border-slate-200 bg-slate-100 text-slate-300 opacity-40",
          valid && !target && "scale-110 border-2 border-dashed border-blue-400 bg-blue-50 text-blue-500",
          target && "scale-125 border-2 border-blue-600 bg-blue-600 text-white shadow-lg"
        )}
      >
        <Plus className="h-3.5 w-3.5" />
        {target && <span className="pointer-events-none absolute left-full top-1/2 ml-2 -translate-y-1/2 whitespace-nowrap rounded-full bg-blue-600 px-2.5 py-0.5 text-[11px] font-semibold text-white shadow-lg">Drop here</span>}
      </button>
      <Line className="h-5" />
    </div>
  );
}

function NodeCard({ tone, icon, title, subtitle, selected, hasIssue, highlight, onClick, onDuplicate, onDelete, nodeId, triggerId, onPointerDown, dragging, kind }) {
  return (
    <div
      data-node-id={nodeId || undefined}
      data-trigger-id={triggerId || undefined}
      data-node-kind={kind}
      onPointerDown={onPointerDown}
      className={cn("group relative w-[300px] rounded-xl border bg-white shadow-sm transition", dragging && "opacity-40", onPointerDown && "cursor-grab active:cursor-grabbing", selected ? "border-blue-500 ring-2 ring-blue-500/25" : highlight ? "border-amber-400 ring-2 ring-amber-300/50" : "border-slate-200 hover:border-slate-300 hover:shadow")}>
      <button type="button" onClick={onClick} className="flex w-full items-center gap-3 rounded-xl px-3.5 py-3 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40">
        {onPointerDown && <GripVertical className="-ml-1.5 h-4 w-4 shrink-0 text-slate-300 group-hover:text-slate-500" aria-hidden />}
        <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-lg", KIND_TONE[tone])}>
          <StepIcon name={icon} className="h-[18px] w-[18px]" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold text-slate-900">{title}</span>
          <span className="block truncate text-xs text-slate-500">{subtitle}</span>
        </span>
        {hasIssue && <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" aria-label="Needs attention" />}
      </button>
      <div data-nodrag className="absolute -right-2 -top-2 hidden gap-1 group-hover:flex group-focus-within:flex">
        {onDuplicate && (
          <button type="button" aria-label="Duplicate" title="Duplicate" onClick={onDuplicate} className="rounded-full border border-slate-200 bg-white p-1.5 text-slate-500 shadow-sm hover:text-blue-600"><Copy className="h-3 w-3" /></button>
        )}
        <button type="button" aria-label="Delete" title="Delete" onClick={onDelete} className="rounded-full border border-slate-200 bg-white p-1.5 text-slate-500 shadow-sm hover:text-rose-600"><Trash2 className="h-3 w-3" /></button>
      </div>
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
      onPointerDown={(e) => { if (ctx.panMode || e.target.closest("[data-nodrag]")) return; ctx.startMove(e, step, stepLabel(step), def?.icon); }}
      onClick={() => { if (!ctx.wasDragged()) ctx.onSelect({ kind: "step", id: step.id }); }}
      onDuplicate={() => ctx.onDuplicate(step.id)}
      onDelete={() => ctx.onDelete(step.id)}
    />
  );
  if (step.kind !== "if_else") return card;

  const columns = [
    ...step.branches.map((b) => ({ key: b.id, slot: b.id, title: b.name, steps: b.steps })),
    { key: "else", slot: "else", title: "Else", steps: step.else_steps || [] },
  ];
  return (
    <div className="flex flex-col items-center">
      {card}
      <Line className="h-5" />
      <div className="flex items-start">
        {columns.map((col, i) => (
          <div key={col.key} className="relative flex min-w-[320px] flex-col items-center px-2">
            {/* horizontal rail that joins the branch columns */}
            <div className={cn("absolute top-0 h-px bg-slate-300", i === 0 ? "left-1/2 right-0" : i === columns.length - 1 ? "left-0 right-1/2" : "left-0 right-0")} />
            <Line className="h-4" />
            <button
              type="button"
              onClick={() => ctx.onSelect({ kind: "step", id: step.id })}
              className={cn("rounded-full border px-3 py-1 text-xs font-medium", col.slot === "else" ? "border-slate-300 bg-slate-50 text-slate-600" : "border-violet-200 bg-violet-50 text-violet-700")}
            >
              {col.title}
            </button>
            <StepList steps={col.steps} parentId={step.id} slot={col.slot} ctx={ctx} />
            <div className={cn("absolute bottom-0 h-px bg-slate-300", i === 0 ? "left-1/2 right-0" : i === columns.length - 1 ? "left-0 right-1/2" : "left-0 right-0")} />
          </div>
        ))}
      </div>
    </div>
  );
}

export default function Canvas({ workflow, selected, issues, lookups, highlightIds, drag, startMove, wasDragged, isValidTarget, panMode, onSelect, onAddTrigger, onAddStep, onDuplicate, onDelete, onDeleteTrigger }) {
  const triggers = workflow.triggers || [];
  const issueIds = new Set(issues.filter((i) => i.id).map((i) => i.id));
  const lookupNames = {
    sms: Object.fromEntries(lookups.smsTemplates.map((t) => [t.id, t.name])),
    email: Object.fromEntries(lookups.emailTemplates.map((t) => [t.id, t.name])),
    workflows: Object.fromEntries((lookups.workflows || []).map((w) => [w.id, w.name])),
    triggerLinks: Object.fromEntries((lookups.triggerLinks || []).map((l) => [l.id, l.name])),
    stepNames: Object.fromEntries(flattenSteps(workflow.steps || []).map((x) => [x.id, stepLabel(x)])),
  };
  const ctx = { selected, issueIds, drag, startMove, wasDragged, isValidTarget, panMode, highlightIds: highlightIds || new Set(), lookupNames, onSelect, onAddStep, onDuplicate, onDelete };

  return (
    <div className="flex flex-col items-center px-24 pb-24 pt-14">
      <div className="flex flex-wrap items-start justify-center gap-4">
        {triggers.map((t) => {
          const def = TRIGGER_BY_TYPE[t.type];
          return (
            <NodeCard
              key={t.id}
              tone="trigger"
              icon={def?.icon || "Zap"}
              title={def?.label || t.type}
              subtitle={describeTrigger(t, { triggerLinks: lookupNames.triggerLinks })}
              triggerId={t.id}
              kind="trigger"
              selected={selected?.kind === "trigger" && selected.id === t.id}
              hasIssue={issueIds.has(t.id)}
              onClick={() => onSelect({ kind: "trigger", id: t.id })}
              onDelete={() => onDeleteTrigger(t.id)}
            />
          );
        })}
        <button
          type="button"
          onClick={onAddTrigger}
          className={cn(
            "flex h-[62px] items-center justify-center gap-2 rounded-xl border-2 border-dashed text-sm font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40",
            triggers.length ? "w-[180px] border-slate-300 text-slate-500 hover:border-blue-400 hover:text-blue-600" : "w-[300px] border-blue-300 bg-blue-50/40 text-blue-600 hover:bg-blue-50"
          )}
        >
          <Plus className="h-4 w-4" /> {triggers.length ? "Add trigger" : "Add new trigger"}
        </button>
      </div>

      {triggers.length > 0 && (
        <>
          <StepList steps={workflow.steps || []} parentId={null} slot="root" ctx={ctx} />
          <span className="rounded-full bg-slate-200 px-3 py-1 text-xs font-medium text-slate-600">END</span>
        </>
      )}
      {triggers.length === 0 && <p className="mt-4 max-w-xs text-center text-sm text-slate-500">Start with a trigger. It decides when a contact enters this workflow.</p>}
    </div>
  );
}
