import { Trophy, XCircle, Archive, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";

const TARGETS = [
  { key: "won", label: "Won", hint: "Drop to mark won" /* i18n-ignore: English fallback, shown via board.dock */, icon: Trophy, active: "border-emerald-500/60 bg-emerald-500/15 text-emerald-300", iconCls: "text-emerald-400" },
  { key: "lost", label: "Lost", hint: "Drop to mark lost" /* i18n-ignore: English fallback, shown via board.dock */, icon: XCircle, active: "border-red-500/60 bg-red-500/15 text-red-300", iconCls: "text-red-400" },
  { key: "abandoned", label: "Abandoned", hint: "Drop to abandon" /* i18n-ignore: English fallback, shown via board.dock */, icon: Archive, active: "border-line-2 bg-surface-4 text-ink", iconCls: "text-ink-3" }
];

const DELETE_TARGET = {
  key: "delete",
  label: "Delete", // i18n-ignore: English fallback, shown via board.dock
  hint: "Drop to delete (asks first)", // i18n-ignore
  icon: Trash2,
  active: "border-red-500/70 bg-red-500/20 text-red-200",
  iconCls: "text-red-400"
};

/**
 * Status drop targets shown while a card is dragged. Accepts both the board's prop names
 * (isVisible/onDragOver/onDragLeave/onDrop) and the original ones (isDragging/on…Target).
 * `showDelete` adds a Delete zone (the board confirms before deleting).
 */
export default function BottomStatusDropDock({
  isDragging = false,
  isVisible,
  showDelete = false,
  dragOverStatusTarget = null,
  onDragOverTarget,
  onDragLeaveTarget,
  onDropTarget,
  onDragOver,
  onDragLeave,
  onDrop
}) {
  const { t } = useTranslation("pipeline");
  const shown = Boolean(isVisible ?? isDragging);
  const over = onDragOverTarget || onDragOver;
  const leave = onDragLeaveTarget || onDragLeave;
  const drop = onDropTarget || onDrop;
  const targets = showDelete ? [...TARGETS, DELETE_TARGET] : TARGETS;

  return (
    <aside
      aria-label={t("board.dock.label")}
      aria-hidden={!shown}
      className={cn(
        "fixed inset-x-3 bottom-4 z-50 mx-auto max-w-max transition-[transform,opacity] duration-200 ease-out sm:bottom-6",
        "flex flex-wrap items-center justify-center gap-2 rounded-xl border border-line-2 bg-surface-2 p-2 shadow-2xl",
        shown ? "translate-y-0 opacity-100 pointer-events-auto" : "translate-y-24 opacity-0 pointer-events-none"
      )}
    >
      {targets.map(({ key, label, hint, icon: Icon, active, iconCls }) => {
        const isOver = dragOverStatusTarget === key;
        return (
          <div
            key={key}
            onDragOver={(e) => over?.(e, key)}
            onDragLeave={(e) => leave?.(e, key)}
            onDrop={(e) => drop?.(e, key)}
            className={cn(
              "flex min-w-[112px] select-none items-center gap-2.5 rounded-lg border border-dashed px-3 py-2.5 transition-colors duration-150 sm:min-w-[140px] sm:px-4",
              isOver ? cn("border-solid", active) : key === "delete" ? "border-red-500/30 text-red-300/90" : "border-line-2 text-ink-2"
            )}
          >
            <Icon aria-hidden="true" className={cn("pointer-events-none h-4 w-4", iconCls)} />
            <div className="pointer-events-none text-left">
              <p className="text-[13px] font-medium">{t(`board.dock.${key}`, { defaultValue: label })}</p>
              <p className="hidden text-[11.5px] text-ink-3 sm:block">{t(`board.dock.${key}_hint`, { defaultValue: hint })}</p>
            </div>
          </div>
        );
      })}
    </aside>
  );
}
