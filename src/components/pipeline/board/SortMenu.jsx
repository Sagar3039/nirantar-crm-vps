import { ArrowUpDown, Check } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import { useTranslation } from "@/i18n/react";
import { SORT_PRESETS, normalizeSort, sortLabel } from "./boardModel";

/** Sort order for the board columns and the list. */
export default function SortMenu({ sort, onChange }) {
  const { t } = useTranslation("pipeline");
  const s = normalizeSort(sort);
  const label = sortLabel(s, t);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t("board.sort_button", { label })}
          className="inline-flex h-8 max-w-[220px] items-center gap-1.5 rounded-lg border border-line-2 bg-surface-1 px-2.5 text-[13px] text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink data-[state=open]:bg-surface-3"
        >
          <ArrowUpDown aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-4" />
          <span className="truncate">{label}</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <p className="eyebrow px-2 pb-1 pt-1.5">{t("board.sort_by")}</p>
        {SORT_PRESETS.map((p) => {
          const on = p.sort.key === s.key && p.sort.dir === s.dir;
          return (
            <DropdownMenuItem key={p.id} onClick={() => onChange(p.sort)} className="justify-between">
              {t(`board.sort.${p.id}`, { defaultValue: p.label })}
              {on && <Check aria-hidden="true" className="h-3.5 w-3.5 text-blue-400" />}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
