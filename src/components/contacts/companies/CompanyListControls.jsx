import { ArrowDownUp, Columns3, Filter, Plus, Trash2, Check } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/i18n/react";
import {
  COMPANY_COLUMNS, DEFAULT_COLUMNS, FILTER_FIELDS, activeRuleCount, opNeedsValue, opsFor, normalizeColumns,
} from "@/lib/companyListModel";

const SELECT = "h-8 rounded-md border border-line-2 bg-surface-1 px-2 text-[12.5px] text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25";
const INPUT = "h-8 min-w-0 flex-1 rounded-md border border-line-2 bg-surface-1 px-2 text-[12.5px] text-ink placeholder:text-ink-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25";

/** Filters: rules { field, op, value } matched all / any. Changes apply as they are made. */
export function CompanyFilters({ rules, match, onChange }) {
  const { t } = useTranslation("contacts");
  const count = activeRuleCount(rules);
  const set = (next, nextMatch = match) => onChange(next, nextMatch);
  const update = (i, patch) => set(rules.map((r, j) => {
    if (j !== i) return r;
    const merged = { ...r, ...patch };
    if (patch.field && !opsFor(patch.field).includes(merged.op)) merged.op = opsFor(patch.field)[0];
    return merged;
  }));
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" aria-label={t("companies.list.filters")}>
          <Filter aria-hidden="true" className="!h-3.5 !w-3.5" /> {t("companies.list.filters")}
          {count > 0 && <span className="ml-1 rounded bg-primary/15 px-1.5 text-[11px] tabular-nums text-primary">{count}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(560px,92vw)] p-3">
        <div className="mb-2 flex items-center gap-2 text-[12.5px] text-ink-3">
          <span>{t("companies.list.match_label")}</span>
          <select aria-label={t("companies.list.match_label")} className={SELECT} value={match} onChange={(e) => set(rules, e.target.value)}>
            <option value="all">{t("companies.list.match_all")}</option>
            <option value="any">{t("companies.list.match_any")}</option>
          </select>
        </div>
        {rules.length === 0 && <p className="py-2 text-[12.5px] text-ink-3">{t("companies.list.no_filters")}</p>}
        <div className="flex flex-col gap-2">
          {rules.map((r, i) => (
            <div key={i} className="flex items-center gap-2">
              <select aria-label={t("companies.list.field")} className={SELECT} value={r.field} onChange={(e) => update(i, { field: e.target.value })}>
                {FILTER_FIELDS.map((f) => <option key={f.key} value={f.key}>{t(f.labelKey)}</option>)}
              </select>
              <select aria-label={t("companies.list.operator")} className={SELECT} value={r.op} onChange={(e) => update(i, { op: e.target.value })}>
                {opsFor(r.field).map((op) => <option key={op} value={op}>{t(`companies.list.ops.${op}`)}</option>)}
              </select>
              {opNeedsValue(r.op) ? (
                <input
                  aria-label={t("companies.list.value")}
                  className={INPUT}
                  type={FILTER_FIELDS.find((f) => f.key === r.field)?.type === "number" ? "number" : "text"}
                  value={r.value ?? ""}
                  placeholder={t("companies.list.value")}
                  onChange={(e) => update(i, { value: e.target.value })}
                />
              ) : <span className="flex-1" />}
              <button type="button" aria-label={t("companies.list.remove_filter")} onClick={() => set(rules.filter((_, j) => j !== i))} className="grid h-7 w-7 place-items-center rounded-md text-ink-3 hover:bg-surface-3 hover:text-ink">
                <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
        <div className="mt-3 flex items-center justify-between">
          <Button variant="ghost" size="sm" onClick={() => set([...rules, { field: "name", op: "contains", value: "" }])}>
            <Plus aria-hidden="true" className="!h-3.5 !w-3.5" /> {t("companies.list.add_filter")}
          </Button>
          {rules.length > 0 && <Button variant="ghost" size="sm" onClick={() => set([], "all")}>{t("companies.list.clear_filters")}</Button>}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Sort by any column, ascending or descending. sort = { key, dir } or null (most contacts first). */
export function CompanySort({ sort, onChange }) {
  const { t } = useTranslation("contacts");
  const label = (key) => t(COMPANY_COLUMNS.find((c) => c.key === key)?.labelKey || "companies.view.cols.company");
  return (
    <label className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-2 bg-surface-1 pl-2.5 pr-1 text-[12.5px]">
      <ArrowDownUp aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
      <span className="text-ink-3">{t("companies.list.sort")}</span>
      <select
        aria-label={t("companies.list.sort")}
        className="h-7 cursor-pointer rounded-md bg-transparent pr-1 font-medium text-ink focus-visible:outline-none"
        value={sort ? `${sort.key}:${sort.dir}` : ""}
        onChange={(e) => {
          if (!e.target.value) return onChange(null);
          const [key, dir] = e.target.value.split(":");
          onChange({ key, dir });
        }}
      >
        <option value="">{t("companies.list.sort_default")}</option>
        {COMPANY_COLUMNS.flatMap((c) => [
          <option key={`${c.key}:asc`} value={`${c.key}:asc`}>{t("companies.list.sort_asc", { field: label(c.key) })}</option>,
          <option key={`${c.key}:desc`} value={`${c.key}:desc`}>{t("companies.list.sort_desc", { field: label(c.key) })}</option>,
        ])}
      </select>
    </label>
  );
}

/** Column chooser: tick the columns to show; Company stays on. */
export function CompanyColumns({ columns, onChange }) {
  const { t } = useTranslation("contacts");
  const visible = normalizeColumns(columns);
  const toggle = (key) => onChange(normalizeColumns(visible.includes(key) ? visible.filter((k) => k !== key) : [...visible, key]));
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm">
          <Columns3 aria-hidden="true" className="!h-3.5 !w-3.5" /> {t("companies.list.columns")}
          <span className="ml-1 text-[11px] tabular-nums text-ink-3">{visible.length}/{COMPANY_COLUMNS.length}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-2">
        <div className="mb-1 flex items-center justify-between px-1">
          <span className="text-[12.5px] font-medium text-ink">{t("companies.list.visible_columns")}</span>
          <button type="button" className="text-[12px] text-primary hover:underline" onClick={() => onChange([...DEFAULT_COLUMNS])}>{t("companies.list.reset_columns")}</button>
        </div>
        <ul className="max-h-72 overflow-y-auto">
          {COMPANY_COLUMNS.map((c) => {
            const on = visible.includes(c.key);
            return (
              <li key={c.key}>
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={on}
                  disabled={c.locked}
                  onClick={() => toggle(c.key)}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] text-ink hover:bg-surface-3 disabled:opacity-60"
                >
                  <span className={`grid h-4 w-4 place-items-center rounded border ${on ? "border-primary bg-primary text-white" : "border-line-3"}`}>
                    {on && <Check aria-hidden="true" className="h-3 w-3" />}
                  </span>
                  {t(c.labelKey)}
                </button>
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
