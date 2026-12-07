/** Small pieces of the Workflows list: sortable headers, keyboard-accessible row menus, loading skeleton. */
import { ChevronDown, ChevronUp, Lock, MoreVertical } from "lucide-react";
import { useTranslation } from "@/i18n/react";
import { cn } from "@/lib/utils";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export const thClass = "h-9 whitespace-nowrap px-3 text-left text-[12px] font-medium text-ink-3";

export function SortTh({ label, k, sort, onSort, className, align, title }) {
  const active = sort.key === k;
  return (
    <th scope="col" className={cn(thClass, align === "right" && "text-right", className)} aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
      <button type="button" title={title} onClick={() => onSort(k)} className={cn("inline-flex items-center gap-1 rounded transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40", active && "text-ink-2")}>
        {label}
        {active ? (sort.dir === "asc" ? <ChevronUp aria-hidden="true" className="h-3.5 w-3.5" /> : <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />) : null}
      </button>
    </th>
  );
}

/**
 * Row "…" menu. Radix menu: opens with Enter / Space / ArrowDown, arrow keys move, Esc closes and returns focus, and
 * it renders in a portal so the scrolling table never clips it.
 * items: [{ label, icon?, onSelect, disabled?, danger?, hidden?, separator?, locked? }]
 *   locked - what the person's role lacks ("Publish workflows"): the item stays visible, disabled, with a lock and a
 *            "Locked - ask an admin for ..." tooltip, so people know the action exists and how to get it.
 */
export function RowMenu({ label, items }) {
  const { t } = useTranslation("automation");
  const visible = items.filter((i) => i && !i.hidden);
  // modal={false}: several items open a dialog; a modal menu closing in the same tick can leave the page unclickable.
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={label} className="rounded-md p-1.5 text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 data-[state=open]:bg-surface-3 data-[state=open]:text-ink">
          <MoreVertical aria-hidden="true" className="h-4 w-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {visible.map((item, i) => (item.separator ? <DropdownMenuSeparator key={`sep-${i}`} /> : (
          <DropdownMenuItem
            key={item.label}
            disabled={item.disabled || Boolean(item.locked)}
            onSelect={() => item.onSelect?.()}
            title={item.locked ? t("list.ui.locked", { perm: item.locked }) : undefined}
            className={cn("text-[13px]", item.danger && "text-red-300 focus:text-red-200", item.locked && "cursor-not-allowed data-[disabled]:pointer-events-auto")}
          >
            {item.icon ? <item.icon aria-hidden="true" className="h-4 w-4 opacity-80" /> : null}
            {item.label}
            {item.locked ? <><Lock aria-hidden="true" className="ml-auto !size-3 text-ink-4" /><span className="sr-only">{t("list.ui.lockedSr")}</span></> : null}
          </DropdownMenuItem>
        )))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Loading placeholder shaped like the table. */
export function TableSkeleton({ rows = 6, cols = 8 }) {
  const { t } = useTranslation("automation");
  return (
    <div className="divide-y divide-line" aria-busy="true" aria-label={t("list.ui.loading")}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex h-12 items-center gap-6 px-5">
          <div className="h-3.5 w-3.5 rounded bg-surface-3" />
          <div className="h-3 w-56 animate-pulse rounded bg-surface-3" />
          {Array.from({ length: Math.max(0, cols - 2) }, (__, j) => (
            <div key={j} className="hidden h-3 w-14 animate-pulse rounded bg-surface-3 md:block" />
          ))}
        </div>
      ))}
    </div>
  );
}

/** Number cell: tabular, dims zero. */
export function NumCell({ value, tone }) {
  const n = Number(value) || 0;
  return (
    <td className={cn("whitespace-nowrap px-3 py-2.5 text-right tabular-nums", n === 0 ? "text-ink-4" : tone === "red" ? "text-red-300" : tone === "green" ? "text-emerald-300" : "text-ink-2")}>
      {n.toLocaleString()}
    </td>
  );
}
