import { Plus, Check } from "lucide-react";
import OpportunityCard from "../OpportunityCard";
import { formatMoney } from "@/lib/pipelineOps";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { useCardSignals } from "./useCardSignals";

export const COLUMN_PAGE = 50;

/**
 * Wraps a card so it can be picked in "Select" mode without changing the card: clicks, taps and keyboard presses
 * on the card toggle the selection instead of opening it, and dragging is off.
 */
function SelectableCard({ selectMode, selected, onToggle, title, children }) {
  const { t } = useTranslation("pipeline");
  if (!selectMode) return children;
  const stop = (e) => { e.stopPropagation(); };
  return (
    <div
      className={cn("relative cursor-pointer rounded-lg transition-shadow", selected ? "ring-2 ring-primary/70" : "hover:ring-1 hover:ring-line-2")}
      onClickCapture={(e) => { e.preventDefault(); e.stopPropagation(); onToggle(); }}
      onPointerDownCapture={stop}
      onDragStartCapture={(e) => { e.preventDefault(); e.stopPropagation(); }}
      onKeyDownCapture={(e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); onToggle(); }
      }}
    >
      <span
        role="checkbox"
        aria-checked={selected}
        aria-label={t("board.kanban.select", { title: title || t("board.kanban.opportunity") })}
        tabIndex={0}
        className={cn(
          "absolute right-2 top-2 z-10 grid h-5 w-5 place-items-center rounded border shadow-sm",
          selected ? "border-primary bg-primary text-white" : "border-line-2 bg-surface-1"
        )}
      >
        {selected && <Check aria-hidden="true" className="h-3.5 w-3.5" />}
      </span>
      <div className="pointer-events-none">{children}</div>
    </div>
  );
}

/** The board: one column per stage, cards in the global sort order, first 50 per column with "Show more". */
export default function KanbanView({
  stages,
  columns,
  currency,
  cardConfig,
  accountId,
  pipelineName = "",
  canEdit,
  canDelete,
  canCreate,
  openContactId = null,
  selectMode,
  selectedIds,
  onToggleSelect,
  onToggleColumn,
  draggingId,
  dragOverStageId,
  onDragStart,
  onDragEnd,
  onStageDragOver,
  onStageDragLeave,
  onDropOnStage,
  onEdit,
  onStatusChange,
  onMoveToStage,
  onDelete,
  onAdd,
  limits = {},
  onShowMore,
  emptyHint
}) {
  const { t } = useTranslation("pipeline");
  // Tasks, notes, appointments and unread messages for every card on screen: one batched read, not one per card.
  const visibleDeals = stages.flatMap((st) => (columns.get(st.id)?.deals || []).slice(0, limits[st.id] || COLUMN_PAGE));
  const signals = useCardSignals(accountId, visibleDeals, { openContactId });

  return (
    <div className="-mx-5 overflow-x-auto overscroll-x-contain px-5 pb-2 lg:-mx-8 lg:px-8">
      <div className="flex min-h-[calc(100vh-300px)] items-stretch gap-3">
        {stages.map((st) => {
          const col = columns.get(st.id) || { deals: [], count: 0, total: 0, weighted: 0 };
          const isDragOver = dragOverStageId === st.id;
          const limit = limits[st.id] || COLUMN_PAGE;
          const shown = col.deals.slice(0, limit);
          const hidden = col.deals.length - shown.length;
          const allSelected = col.deals.length > 0 && col.deals.every((d) => selectedIds.has(d.id));
          const money = (n) => formatMoney(n, currency, { compact: true });

          return (
            <section
              key={st.id}
              aria-label={`${st.name}: ${col.count} ${col.count === 1 ? "opportunity" : "opportunities"}, ${formatMoney(col.total, currency)}`}
              onDragOver={canEdit ? (e) => onStageDragOver(e, st.id) : undefined}
              onDragLeave={canEdit ? (e) => onStageDragLeave(e, st.id) : undefined}
              onDrop={canEdit ? (e) => onDropOnStage(e, st) : undefined}
              className={cn(
                "group/lane flex w-[284px] shrink-0 flex-col overflow-hidden rounded-xl border bg-surface-1 transition-colors duration-150",
                isDragOver ? "border-primary/50 bg-primary/[0.04]" : "border-line"
              )}
            >
              <div aria-hidden="true" className="h-[3px] shrink-0" style={{ background: st.color || "hsl(var(--line-2))" }} />
              <header className="px-3 pb-2 pt-2">
                <div className="flex h-7 items-center gap-2">
                  {selectMode && col.deals.length > 0 && (
                    <input
                      type="checkbox"
                      checked={allSelected}
                      onChange={() => onToggleColumn(col.deals.map((d) => d.id), !allSelected)}
                      aria-label={t("board.kanban.select_all", { n: col.count, stage: st.name })}
                      className="h-3.5 w-3.5 shrink-0 accent-primary"
                    />
                  )}
                  <h3 className="truncate text-[13px] font-medium text-ink" title={st.name}>{st.name}</h3>
                  <span className="rounded-full bg-surface-3 px-1.5 text-[11px] leading-4 text-ink-3 tabular-nums">{col.count}</span>
                  {canCreate && (
                    <button
                      type="button"
                      onClick={() => onAdd(st)}
                      aria-label={t("board.kanban.add_to", { stage: st.name })}
                      title={t("board.kanban.add_to", { stage: st.name })}
                      className="ml-auto grid h-6 w-6 shrink-0 place-items-center rounded-md text-ink-4 transition-colors hover:bg-surface-3 hover:text-ink"
                    >
                      <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                <p className="mt-0.5 flex items-center gap-1.5 text-[12px] tabular-nums">
                  <span className="font-medium text-ink-2" title={t("board.kanban.total", { value: formatMoney(col.total, currency) })}>{money(col.total)}</span>
                  <span className="text-ink-4" aria-hidden="true">·</span>
                  <span className="text-ink-4" title={t("board.kanban.weighted_title", { value: formatMoney(col.weighted, currency) })}>
                    {t("board.kanban.weighted", { value: money(col.weighted) })}
                  </span>
                </p>
              </header>

              <div className="flex flex-1 flex-col gap-2 px-2 pb-2">
                {shown.map((deal) => (
                  <SelectableCard
                    key={deal.id}
                    selectMode={selectMode}
                    selected={selectedIds.has(deal.id)}
                    onToggle={() => onToggleSelect(deal.id)}
                    title={deal.title}
                  >
                    <OpportunityCard
                      deal={deal}
                      stages={stages}
                      cardConfig={cardConfig}
                      isBeingDragged={draggingId === deal.id}
                      onDragStart={onDragStart}
                      onDragEnd={onDragEnd}
                      onEdit={onEdit}
                      accountId={accountId}
                      currency={currency}
                      pipelineName={pipelineName}
                      signals={deal.contact_id ? signals.get(String(deal.contact_id)) : null}
                      canEdit={Boolean(canEdit)}
                      canDelete={Boolean(canDelete)}
                      onStatusChange={onStatusChange}
                      onMoveToStage={onMoveToStage}
                      onDelete={() => onDelete(deal)}
                    />
                  </SelectableCard>
                ))}

                {hidden > 0 && (
                  <button
                    type="button"
                    onClick={() => onShowMore(st.id)}
                    className="h-8 rounded-lg border border-dashed border-line-2 text-[12.5px] text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink"
                  >
                    {t("board.kanban.show_more", { n: Math.min(hidden, COLUMN_PAGE), hidden })}
                  </button>
                )}

                {col.deals.length === 0 ? (
                  <div
                    className={cn(
                      "grid min-h-[96px] flex-1 place-items-center rounded-lg border border-dashed px-3 text-center text-[12px] transition-colors",
                      isDragOver ? "border-primary/50 text-blue-300" : "border-line text-ink-4"
                    )}
                  >
                    {draggingId ? t("board.kanban.drop_here") : emptyHint ?? t("board.kanban.empty")}
                  </div>
                ) : (
                  canCreate && !selectMode && (
                    <button
                      type="button"
                      onClick={() => onAdd(st)}
                      className="flex h-8 items-center gap-1.5 rounded-lg px-2 text-[12.5px] text-ink-4 opacity-0 transition-[opacity,background-color,color] hover:bg-surface-2 hover:text-ink-2 focus-visible:opacity-100 group-hover/lane:opacity-100 [@media(hover:none)]:opacity-100"
                    >
                      <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                      {t("board.kanban.add")}
                    </button>
                  )
                )}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
