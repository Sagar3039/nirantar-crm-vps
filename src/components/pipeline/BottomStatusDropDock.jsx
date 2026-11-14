import { Trophy, XCircle, Archive } from "lucide-react";
import { cn } from "@/lib/utils";

const TARGETS = [
  { key: "won", label: "Won", hint: "Drop to mark won", icon: Trophy, active: "border-emerald-500/60 bg-emerald-500/15 text-emerald-300", iconCls: "text-emerald-400" },
  { key: "lost", label: "Lost", hint: "Drop to mark lost", icon: XCircle, active: "border-red-500/60 bg-red-500/15 text-red-300", iconCls: "text-red-400" },
  { key: "abandoned", label: "Abandoned", hint: "Drop to abandon", icon: Archive, active: "border-line-2 bg-surface-4 text-ink", iconCls: "text-ink-3" }
];

/**
 * Status drop targets shown while a card is dragged. Accepts both the board's prop names
 * (isVisible/onDragOver/onDragLeave/onDrop) and the original ones (isDragging/on…Target).
 */
export default function BottomStatusDropDock({
  isDragging = false,
  isVisible,
  dragOverStatusTarget = null,
  onDragOverTarget,
  onDragLeaveTarget,
  onDropTarget,
  onDragOver,
  onDragLeave,
  onDrop
}) {
  const shown = Boolean(isVisible ?? isDragging);
  const over = onDragOverTarget || onDragOver;
  const leave = onDragLeaveTarget || onDragLeave;
  const drop = onDropTarget || onDrop;

  return (
    <aside
      aria-label="Drop a card here to change its status"
      aria-hidden={!shown}
      className={cn(
        "fixed bottom-6 left-1/2 z-50 -translate-x-1/2 transition-[transform,opacity] duration-200 ease-out",
        "flex items-center gap-2 rounded-xl border border-line-2 bg-surface-2 p-2 shadow-2xl",
        shown ? "translate-y-0 opacity-100 pointer-events-auto" : "translate-y-24 opacity-0 pointer-events-none"
      )}
    >
      {TARGETS.map(({ key, label, hint, icon: Icon, active, iconCls }) => {
        const isOver = dragOverStatusTarget === key;
        return (
          <div
            key={key}
            onDragOver={(e) => over?.(e, key)}
            onDragLeave={(e) => leave?.(e, key)}
            onDrop={(e) => drop?.(e, key)}
            className={cn(
              "flex min-w-[148px] select-none items-center gap-2.5 rounded-lg border border-dashed px-4 py-2.5 transition-colors duration-150",
              isOver ? cn("border-solid", active) : "border-line-2 text-ink-2"
            )}
          >
            <Icon aria-hidden="true" className={cn("pointer-events-none h-4 w-4", iconCls)} />
            <div className="pointer-events-none text-left">
              <p className="text-[13px] font-medium">{label}</p>
              <p className="hidden text-[11.5px] text-ink-3 sm:block">{hint}</p>
            </div>
          </div>
        );
      })}
    </aside>
  );
}
