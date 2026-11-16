import { useState } from "react";
import { GripVertical, ArrowUp, ArrowDown, Trash2, Plus, Check, Loader2 } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { STAGE_COLOR_PALETTE } from "../pipelineConstants";
import { moveStage } from "./stageModel";

const iconBtn = "h-7 w-7 rounded-md text-ink-4 hover:bg-surface-3 hover:text-ink";
const smallInput = "h-7 w-[68px] px-2 text-right text-[12.5px] tabular-nums";

/**
 * Editable list of pipeline stages: name, colour, win chance %, "stale after N days", funnel / pie chart toggles,
 * drag (or arrow buttons) to reorder. Controlled: `stages` in, `onChange(next)` out. Adding and deleting are left
 * to the parent (`onAdd`, `onDelete(index)`) because deleting a saved stage may need its deals moved first.
 *   defaultProbability(index, count) -> the win chance shown as a placeholder when the box is empty.
 *   busyStageId: the stage whose delete is being checked (shows a spinner).
 */
export default function StageEditor({ stages = [], onChange, onAdd, onDelete, defaultProbability, busyStageId = null, disabled = false }) {
  const [armed, setArmed] = useState(null); // index whose grip is pressed (only then is the row draggable)
  const [dragIndex, setDragIndex] = useState(null);
  const [overIndex, setOverIndex] = useState(null);

  const update = (index, patch) => onChange(stages.map((s, i) => (i === index ? { ...s, ...patch } : s)));
  const move = (from, to) => onChange(moveStage(stages, from, to));

  const endDrag = () => {
    setArmed(null);
    setDragIndex(null);
    setOverIndex(null);
  };

  return (
    <div className="space-y-2">
      <ol className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface-1">
        {stages.map((stage, idx) => {
          const label = stage.name?.trim() || `stage ${idx + 1}`;
          const placeholderProb = defaultProbability ? defaultProbability(idx, stages.length) : "";
          const isOver = dragIndex !== null && overIndex === idx && dragIndex !== idx;
          return (
            <li
              key={stage.id || idx}
              draggable={!disabled && armed === idx}
              onDragStart={(e) => {
                setDragIndex(idx);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", String(idx));
              }}
              onDragOver={(e) => {
                if (dragIndex === null) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                if (overIndex !== idx) setOverIndex(idx);
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragIndex !== null && dragIndex !== idx) move(dragIndex, idx);
                endDrag();
              }}
              onDragEnd={endDrag}
              className={cn(
                "px-2.5 py-2 transition-colors",
                dragIndex === idx && "opacity-50",
                isOver && (dragIndex < idx ? "shadow-[inset_0_-2px_0_0_rgb(59,130,246)]" : "shadow-[inset_0_2px_0_0_rgb(59,130,246)]")
              )}
            >
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  aria-label={`Drag to reorder ${label}`}
                  title="Drag to reorder"
                  disabled={disabled}
                  onMouseDown={() => setArmed(idx)}
                  onMouseUp={() => setArmed(null)}
                  onTouchStart={() => setArmed(idx)}
                  className="grid h-7 w-5 shrink-0 cursor-grab place-items-center rounded text-ink-4 hover:text-ink-2 active:cursor-grabbing"
                >
                  <GripVertical aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
                <span className="w-4 shrink-0 text-center text-[12px] tabular-nums text-ink-4">{idx + 1}</span>

                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={`Change colour for ${label}`}
                      title="Change stage colour"
                      className="grid h-7 w-7 shrink-0 place-items-center rounded-md border border-line-2 transition-colors hover:border-ink-4"
                    >
                      <span aria-hidden="true" className="h-3 w-3 rounded-full" style={{ backgroundColor: stage.color }} />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="grid w-44 grid-cols-4 gap-1 p-2">
                    {STAGE_COLOR_PALETTE.map((c) => (
                      <button
                        key={c.value}
                        type="button"
                        aria-label={c.name}
                        aria-pressed={stage.color === c.value}
                        title={c.name}
                        onClick={() => update(idx, { color: c.value })}
                        className="grid h-8 w-8 place-items-center rounded-lg border border-line transition-colors hover:border-line-2 hover:bg-surface-3"
                      >
                        <span aria-hidden="true" className="grid h-4 w-4 place-items-center rounded-full" style={{ backgroundColor: c.value }}>
                          {stage.color === c.value && <Check aria-hidden="true" className="h-3 w-3 text-white" />}
                        </span>
                      </button>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>

                <Input
                  aria-label={`Stage ${idx + 1} name`}
                  autoComplete="off"
                  maxLength={60}
                  disabled={disabled}
                  value={stage.name}
                  onChange={(e) => update(idx, { name: e.target.value })}
                  placeholder="Stage name"
                  className="h-8 min-w-0 flex-1"
                />

                <div className="flex shrink-0 items-center gap-0.5">
                  <Button type="button" variant="ghost" size="icon" aria-label={`Move ${label} up`} title="Move up" disabled={disabled || idx === 0} onClick={() => move(idx, idx - 1)} className={iconBtn}>
                    <ArrowUp aria-hidden="true" className="h-3.5 w-3.5" />
                  </Button>
                  <Button type="button" variant="ghost" size="icon" aria-label={`Move ${label} down`} title="Move down" disabled={disabled || idx === stages.length - 1} onClick={() => move(idx, idx + 1)} className={iconBtn}>
                    <ArrowDown aria-hidden="true" className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`Delete ${label}`}
                    title={stages.length <= 1 ? "A pipeline needs at least one stage" : "Delete stage"}
                    disabled={disabled || stages.length <= 1 || busyStageId === stage.id}
                    onClick={() => onDelete?.(idx)}
                    className="h-7 w-7 rounded-md text-ink-4 hover:bg-red-500/10 hover:text-red-300"
                  >
                    {busyStageId === stage.id ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />}
                  </Button>
                </div>
              </div>

              <div className="mt-1.5 flex flex-wrap items-center gap-x-5 gap-y-1.5 pl-[66px] text-[12px] text-ink-3">
                <label className="flex items-center gap-1.5" title="How likely a deal in this stage is to be won. Used by the forecast.">
                  Win chance
                  <Input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={100}
                    step={1}
                    disabled={disabled}
                    value={stage.probability ?? ""}
                    placeholder={placeholderProb === "" ? "" : String(placeholderProb)}
                    onChange={(e) => update(idx, { probability: e.target.value })}
                    className={smallInput}
                  />
                  %
                </label>
                <label className="flex items-center gap-1.5" title="Open deals that sit in this stage longer than this are flagged as stale. Leave empty for never.">
                  Stale after
                  <Input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    step={1}
                    disabled={disabled}
                    value={stage.rot_days ?? ""}
                    placeholder="Never"
                    onChange={(e) => update(idx, { rot_days: e.target.value })}
                    className={smallInput}
                  />
                  days
                </label>
                <span className="flex items-center gap-1.5">
                  <Switch
                    id={`stage-funnel-${stage.id || idx}`}
                    disabled={disabled}
                    checked={stage.show_in_funnel !== false}
                    onCheckedChange={(v) => update(idx, { show_in_funnel: v })}
                    className="scale-90"
                  />
                  <label htmlFor={`stage-funnel-${stage.id || idx}`}>Funnel chart</label>
                </span>
                <span className="flex items-center gap-1.5">
                  <Switch
                    id={`stage-pie-${stage.id || idx}`}
                    disabled={disabled}
                    checked={stage.show_in_pie !== false}
                    onCheckedChange={(v) => update(idx, { show_in_pie: v })}
                    className="scale-90"
                  />
                  <label htmlFor={`stage-pie-${stage.id || idx}`}>Pie chart</label>
                </span>
              </div>
            </li>
          );
        })}
      </ol>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onAdd} disabled={disabled || stages.length >= 50} className="text-ink-2">
          <Plus aria-hidden="true" />
          Add Stage
        </Button>
        <p className="text-[12px] text-ink-4">Drag the handle or use the arrows to change the order.</p>
      </div>
    </div>
  );
}
