import { Trophy, XCircle, Archive } from "lucide-react";
import { cn } from "@/lib/utils";

export default function BottomStatusDropDock({
  isDragging = false,
  dragOverStatusTarget = null,
  onDragOverTarget,
  onDragLeaveTarget,
  onDropTarget
}) {
  return (
    <aside
      aria-label="Drag status targets"
      className={cn(
        "fixed bottom-6 left-1/2 -translate-x-1/2 z-50 transition-all duration-300 ease-out",
        "flex items-center gap-3 md:gap-4 bg-background/95 dark:bg-slate-900/95 backdrop-blur-md",
        "border border-border/80 dark:border-slate-800 px-4 md:px-6 py-3 rounded-2xl shadow-2xl",
        isDragging
          ? "translate-y-0 opacity-100 pointer-events-auto scale-100 ring-2 ring-primary/20"
          : "translate-y-28 opacity-0 pointer-events-none scale-95"
      )}
    >
      {/* 1. WON TARGET */}
      <div
        onDragOver={(e) => onDragOverTarget?.(e, "won")}
        onDragLeave={(e) => onDragLeaveTarget?.(e, "won")}
        onDrop={(e) => onDropTarget?.(e, "won")}
        className={cn(
          "flex items-center gap-2.5 px-4 md:px-6 py-2.5 rounded-xl border-2 transition-all duration-150 cursor-pointer select-none",
          dragOverStatusTarget === "won"
            ? "bg-emerald-600 border-emerald-400 text-white scale-105 shadow-lg shadow-emerald-500/30 ring-4 ring-emerald-500/20"
            : "bg-emerald-500/10 border-dashed border-emerald-500/30 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20"
        )}
      >
        <Trophy
          className={cn(
            "w-5 h-5 pointer-events-none transition-transform",
            dragOverStatusTarget === "won" ? "animate-bounce scale-110" : ""
          )}
        />
        <div className="pointer-events-none text-left">
          <p className="text-xs font-bold uppercase tracking-wider">Won</p>
          <p className="text-[11px] opacity-80 hidden sm:block">Drop to Mark Won</p>
        </div>
      </div>

      {/* 2. LOST TARGET */}
      <div
        onDragOver={(e) => onDragOverTarget?.(e, "lost")}
        onDragLeave={(e) => onDragLeaveTarget?.(e, "lost")}
        onDrop={(e) => onDropTarget?.(e, "lost")}
        className={cn(
          "flex items-center gap-2.5 px-4 md:px-6 py-2.5 rounded-xl border-2 transition-all duration-150 cursor-pointer select-none",
          dragOverStatusTarget === "lost"
            ? "bg-rose-600 border-rose-400 text-white scale-105 shadow-lg shadow-rose-500/30 ring-4 ring-rose-500/20"
            : "bg-rose-500/10 border-dashed border-rose-500/30 text-rose-600 dark:text-rose-400 hover:bg-rose-500/20"
        )}
      >
        <XCircle
          className={cn(
            "w-5 h-5 pointer-events-none transition-transform",
            dragOverStatusTarget === "lost" ? "scale-110" : ""
          )}
        />
        <div className="pointer-events-none text-left">
          <p className="text-xs font-bold uppercase tracking-wider">Lost</p>
          <p className="text-[11px] opacity-80 hidden sm:block">Drop to Mark Lost</p>
        </div>
      </div>

      {/* 3. ABANDONED TARGET */}
      <div
        onDragOver={(e) => onDragOverTarget?.(e, "abandoned")}
        onDragLeave={(e) => onDragLeaveTarget?.(e, "abandoned")}
        onDrop={(e) => onDropTarget?.(e, "abandoned")}
        className={cn(
          "flex items-center gap-2.5 px-4 md:px-6 py-2.5 rounded-xl border-2 transition-all duration-150 cursor-pointer select-none",
          dragOverStatusTarget === "abandoned"
            ? "bg-slate-700 border-slate-500 text-white scale-105 shadow-lg shadow-slate-600/30 ring-4 ring-slate-500/20"
            : "bg-slate-500/10 border-dashed border-slate-500/30 text-slate-600 dark:text-slate-400 hover:bg-slate-500/20"
        )}
      >
        <Archive
          className={cn(
            "w-5 h-5 pointer-events-none transition-transform",
            dragOverStatusTarget === "abandoned" ? "scale-110" : ""
          )}
        />
        <div className="pointer-events-none text-left">
          <p className="text-xs font-bold uppercase tracking-wider">Abandoned</p>
          <p className="text-[11px] opacity-80 hidden sm:block">Drop to Abandon</p>
        </div>
      </div>
    </aside>
  );
}
