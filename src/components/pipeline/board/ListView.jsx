import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ChevronsUpDown } from "lucide-react";
import { StatusPill } from "@/components/app/kit";
import { STATUS_CONFIG } from "../pipelineConstants";
import { daysInStage, findStage, formatMoney, isDealStale } from "@/lib/pipelineOps";
import { normalizeSort } from "./boardModel";
import { cn } from "@/lib/utils";

const PAGE = 100;

const COLUMNS = [
  { key: "name", label: "Opportunity", className: "pl-3 pr-3 min-w-[200px]" },
  { key: "contact", label: "Contact", className: "px-3 min-w-[160px]" },
  { key: "stage", label: "Stage", className: "px-3" },
  { key: "status", label: "Status", className: "px-3" },
  { key: "value", label: "Value", className: "px-3 text-right", numeric: true },
  { key: "owner", label: "Owner", className: "px-3" },
  { key: "source", label: "Source", className: "px-3" },
  { key: "created", label: "Created", className: "px-3", numeric: true },
  { key: "days_in_stage", label: "Days in Stage", className: "px-5 text-right", numeric: true }
];

function HeaderCheckbox({ checked, indeterminate, onChange, label }) {
  const ref = useRef(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = Boolean(indeterminate); }, [indeterminate]);
  return <input ref={ref} type="checkbox" checked={checked} onChange={onChange} aria-label={label} className="h-3.5 w-3.5 accent-primary" />;
}

/** Table of the filtered opportunities: sortable headers, row checkboxes, click a row to open it. */
export default function ListView({
  deals,
  stages,
  currency,
  sort,
  onSortChange,
  selectedIds,
  onToggleSelect,
  onSelectAll,
  canSelect = true,
  onOpen,
  assigneesById = new Map(),
  now = Date.now()
}) {
  const [limit, setLimit] = useState(PAGE);
  const s = normalizeSort(sort);
  const shown = deals.slice(0, limit);
  const selectedCount = deals.reduce((n, d) => n + (selectedIds.has(d.id) ? 1 : 0), 0);
  const allSelected = deals.length > 0 && selectedCount === deals.length;

  const headerClick = (col) => {
    if (s.key === col.key) onSortChange({ key: col.key, dir: s.dir === "asc" ? "desc" : "asc" });
    else onSortChange({ key: col.key, dir: col.numeric ? "desc" : "asc" });
  };

  return (
    <div className="panel overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-left text-[13px]">
          <thead className="border-b border-line text-[12px] text-ink-3">
            <tr className="h-9 whitespace-nowrap">
              {canSelect && (
                <th scope="col" className="w-10 pl-4">
                  <HeaderCheckbox
                    checked={allSelected}
                    indeterminate={selectedCount > 0 && !allSelected}
                    onChange={() => onSelectAll(deals.map((d) => d.id), !allSelected)}
                    label={allSelected ? "Clear selection" : `Select all ${deals.length}`}
                  />
                </th>
              )}
              {COLUMNS.map((col) => {
                const on = s.key === col.key;
                const Icon = on ? (s.dir === "asc" ? ArrowUp : ArrowDown) : ChevronsUpDown;
                return (
                  <th
                    key={col.key}
                    scope="col"
                    aria-sort={on ? (s.dir === "asc" ? "ascending" : "descending") : "none"}
                    className={cn("font-medium", col.className, !canSelect && col.key === "name" && "pl-5")}
                  >
                    <button
                      type="button"
                      onClick={() => headerClick(col)}
                      className={cn("inline-flex items-center gap-1 rounded hover:text-ink", on && "text-ink")}
                    >
                      {col.label}
                      <Icon aria-hidden="true" className={cn("h-3 w-3", on ? "text-ink-2" : "text-ink-4")} />
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {shown.map((deal) => {
              const statusKey = String(deal.status || "open").toLowerCase();
              const statusInfo = STATUS_CONFIG[statusKey] || STATUS_CONFIG.open;
              const stage = findStage(deal, stages);
              const selected = selectedIds.has(deal.id);
              const created = deal.created_at || deal.created_date;
              const stale = isDealStale(deal, stages, now);
              return (
                <tr
                  key={deal.id}
                  onClick={() => onOpen(deal)}
                  aria-selected={canSelect ? selected : undefined}
                  className={cn("group h-11 cursor-pointer transition-colors hover:bg-surface-2", selected && "bg-primary/[0.06]")}
                >
                  {canSelect && (
                    <td className="w-10 pl-4" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        checked={selected}
                        onChange={() => onToggleSelect(deal.id)}
                        aria-label={`Select ${deal.title || "opportunity"}`}
                        className="h-3.5 w-3.5 accent-primary"
                      />
                    </td>
                  )}
                  <td className={cn("pr-3 font-medium text-ink", canSelect ? "pl-3" : "pl-5")}>
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); onOpen(deal); }}
                      className="block max-w-[260px] truncate text-left hover:text-blue-300"
                    >
                      {deal.title || "Untitled opportunity"}
                    </button>
                    {(deal.tags || []).length > 0 && (
                      <p className="max-w-[260px] truncate text-[11.5px] font-normal text-ink-4">{deal.tags.join(", ")}</p>
                    )}
                  </td>
                  <td className="px-3">
                    <p className="max-w-[200px] truncate text-ink-2">{deal.contact_name || "—"}</p>
                    {(deal.contact_company || deal.contact_email) && (
                      <p className="max-w-[200px] truncate text-[12px] text-ink-4">{deal.contact_company || deal.contact_email}</p>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3 text-ink-2">
                    <span className="inline-flex items-center gap-1.5">
                      <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ background: stage?.color || "#64748b" }} />
                      {stage?.name || deal.stage || "—"}
                    </span>
                  </td>
                  <td className="px-3">
                    <StatusPill tone={statusInfo.tone}>{statusInfo.label}</StatusPill>
                    {statusKey === "lost" && deal.lost_reason && (
                      <p className="mt-0.5 max-w-[160px] truncate text-[11.5px] text-ink-4" title={`Lost reason: ${deal.lost_reason}`}>{deal.lost_reason}</p>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3 text-right font-medium text-ink tabular-nums">{formatMoney(deal.value, deal.currency || currency)}</td>
                  <td className="px-3 text-ink-2">
                    <span className="block max-w-[140px] truncate">{deal.owner_name || assigneesById.get(deal.owner_id)?.name || <span className="text-ink-4">Unassigned</span>}</span>
                  </td>
                  <td className="px-3 text-ink-3"><span className="block max-w-[140px] truncate">{deal.source || "—"}</span></td>
                  <td className="whitespace-nowrap px-3 text-ink-3 tabular-nums">
                    {created ? new Date(created).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }) : "—"}
                  </td>
                  <td className={cn("whitespace-nowrap px-5 text-right tabular-nums", stale ? "text-amber-300" : "text-ink-3")} title={stale ? "Stale: in this stage longer than the stage allows" : undefined}>
                    {daysInStage(deal, now)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {deals.length > shown.length && (
        <div className="flex items-center justify-between gap-3 border-t border-line px-4 py-2.5 text-[12.5px] text-ink-3">
          <span className="tabular-nums">Showing {shown.length} of {deals.length}</span>
          <button type="button" onClick={() => setLimit((n) => n + PAGE)} className="rounded-md px-2 py-1 text-ink-2 hover:bg-surface-3 hover:text-ink">
            Show {Math.min(PAGE, deals.length - shown.length)} more
          </button>
        </div>
      )}
    </div>
  );
}
