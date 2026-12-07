import { useMemo, useState } from "react";
import { ChevronDown, Filter, X, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import { fieldClass } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { formatDate } from "@/i18n/format";
import {
  ME,
  UNASSIGNED,
  STATUS_FILTERS,
  DEFAULT_FILTERS,
  normalizeFilters,
  countActiveFilters,
  filterChips
} from "./boardModel";

const toggle = (list, value) => (list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);
const inputCls = cn(fieldClass, "h-8 text-[13px]");

/** Status picker (Open by default, like GoHighLevel). */
export function StatusFilterMenu({ value = "open", onChange }) {
  const { t } = useTranslation("pipeline");
  const current = STATUS_FILTERS.find((s) => s.key === value) || STATUS_FILTERS[0];
  const labelOf = (s) => t(`board.status.${s.key}`, { defaultValue: s.label });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t("board.filters.status_button", { label: labelOf(current) })}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-2 bg-surface-1 px-2.5 text-[13px] text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink data-[state=open]:bg-surface-3"
        >
          <span className="text-ink-4">{t("board.filters.status")}</span>
          <span className="font-medium text-ink">{current.key === "all" ? t("board.filters.status_all") : labelOf(current)}</span>
          <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-44">
        {STATUS_FILTERS.map((s) => (
          <DropdownMenuItem key={s.key} onClick={() => onChange(s.key)} className="justify-between">
            {labelOf(s)}
            {s.key === value && <Check aria-hidden="true" className="h-3.5 w-3.5 text-blue-400" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Group({ title, children, action }) {
  return (
    <fieldset className="space-y-1.5 border-t border-line px-3 py-3 first:border-t-0">
      <div className="flex items-center justify-between">
        <legend className="text-[12px] font-medium text-ink-2">{title}</legend>
        {action}
      </div>
      {children}
    </fieldset>
  );
}

function CheckList({ options, selected, onToggle, empty }) {
  const { t } = useTranslation("pipeline");
  if (!options.length) return <p className="text-[12px] text-ink-4">{empty ?? t("board.filters.nothing")}</p>;
  return (
    <div className="max-h-36 space-y-0.5 overflow-y-auto pr-1">
      {options.map((o) => (
        <label key={o.value} className="flex h-7 cursor-pointer items-center gap-2 rounded-md px-1.5 text-[12.5px] text-ink-2 hover:bg-surface-2">
          <input
            type="checkbox"
            checked={selected.includes(o.value)}
            onChange={() => onToggle(o.value)}
            className="h-3.5 w-3.5 accent-primary"
          />
          <span className="truncate">{o.label}</span>
        </label>
      ))}
    </div>
  );
}

function RangeInputs({ type = "number", from, to, onFrom, onTo, labels }) {
  const { t } = useTranslation("pipeline");
  return (
    <div className="grid grid-cols-2 gap-2">
      <input type={type} value={from} onChange={(e) => onFrom(e.target.value)} aria-label={labels[0]} placeholder={type === "number" ? t("board.filters.min") : undefined} className={inputCls} />
      <input type={type} value={to} onChange={(e) => onTo(e.target.value)} aria-label={labels[1]} placeholder={type === "number" ? t("board.filters.max") : undefined} className={inputCls} />
    </div>
  );
}

function CustomFieldInput({ field, value, onChange }) {
  const { t } = useTranslation("pipeline");
  const type = field.field_type || "text";
  const label = field.field_name || t("board.filters.custom_field");
  if (type === "checkbox") {
    return (
      <select value={value || ""} onChange={(e) => onChange(e.target.value)} aria-label={label} className={inputCls}>
        <option value="">{t("board.filters.any")}</option>
        <option value="yes">{t("board.filters.checked")}</option>
        <option value="no">{t("board.filters.not_checked")}</option>
      </select>
    );
  }
  if (type === "dropdown" && Array.isArray(field.options) && field.options.length) {
    return (
      <select value={value || ""} onChange={(e) => onChange(e.target.value)} aria-label={label} className={inputCls}>
        <option value="">{t("board.filters.any")}</option>
        {field.options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    );
  }
  if (type === "number") {
    const v = value && typeof value === "object" ? value : {};
    return <RangeInputs from={v.min ?? ""} to={v.max ?? ""} onFrom={(min) => onChange({ ...v, min })} onTo={(max) => onChange({ ...v, max })} labels={[t("board.filters.min_label", { label }), t("board.filters.max_label", { label })]} />;
  }
  if (type === "date") {
    const v = value && typeof value === "object" ? value : {};
    return <RangeInputs type="date" from={v.from ?? ""} to={v.to ?? ""} onFrom={(from) => onChange({ ...v, from })} onTo={(to) => onChange({ ...v, to })} labels={[t("board.filters.from_label", { label }), t("board.filters.to_label", { label })]} />;
  }
  return <input type="text" value={value || ""} onChange={(e) => onChange(e.target.value)} placeholder={t("board.filters.contains")} aria-label={label} className={inputCls} />;
}

/**
 * "Filters" button + panel: stage, owner, followers, tags, source, value, created, last stage change, stale, custom fields.
 * Changes apply immediately. `filters` is the full filter object; onChange receives the next one.
 */
export default function FilterBar({
  filters,
  onChange,
  uid,
  assignees = [],
  tagOptions = [],
  sourceOptions = [],
  customFields = [],
  stages = [],
  currency = "USD"
}) {
  const { t } = useTranslation("pipeline");
  const f = normalizeFilters(filters);
  const [open, setOpen] = useState(false);
  const active = countActiveFilters(f) - (f.status !== "open" ? 1 : 0);
  const set = (patch) => onChange({ ...f, ...patch });
  const setCustom = (id, v) => {
    const custom = { ...f.custom };
    if (v === "" || v === null || (typeof v === "object" && !Object.values(v).some((x) => String(x ?? "").trim() !== ""))) delete custom[id];
    else custom[id] = v;
    set({ custom });
  };

  const people = useMemo(() => assignees.filter((a) => a.id && a.id !== uid).map((a) => ({ value: a.id, label: a.name || a.email || t("board.filters.team_member") })), [assignees, uid, t]);
  const ownerOptions = [{ value: ME, label: t("board.filters.me") }, { value: UNASSIGNED, label: t("board.filters.unassigned") }, ...people];
  const followerOptions = [{ value: ME, label: t("board.filters.me") }, ...people];
  const known = (list, extra) => [...new Set([...list, ...extra])].map((v) => ({ value: v, label: v }));

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline" aria-label={active ? t("board.filters.button_active", { n: active }) : t("board.filters.button")} className={cn(active > 0 && "border-primary/40 text-ink")}>
          <Filter aria-hidden="true" />
          {t("board.filters.button")}
          {active > 0 && <span className="rounded-full bg-primary/20 px-1.5 text-[11px] leading-4 text-blue-300 tabular-nums">{active}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[340px] max-w-[calc(100vw-24px)] border-line-2 bg-surface-1 p-0">
        <div className="flex items-center justify-between border-b border-line px-3 py-2.5">
          <p className="text-[13px] font-semibold text-ink">{t("board.filters.title")}</p>
          <button
            type="button"
            onClick={() => onChange({ ...DEFAULT_FILTERS, status: f.status, custom: {} })}
            disabled={active === 0}
            className="text-[12px] text-ink-3 hover:text-ink disabled:opacity-40"
          >
            {t("board.filters.clear_all")}
          </button>
        </div>
        <div className="max-h-[min(70vh,560px)] overflow-y-auto">
          {stages.length > 0 && (
            <Group title={t("board.filters.stage")}>
              <CheckList options={stages.map((st) => ({ value: st.id, label: st.name || t("board.filters.stage") }))} selected={f.stages} onToggle={(v) => set({ stages: toggle(f.stages, v) })} />
            </Group>
          )}
          <Group title={t("board.filters.owner")}>
            <CheckList options={ownerOptions} selected={f.owners} onToggle={(v) => set({ owners: toggle(f.owners, v) })} />
          </Group>
          <Group title={t("board.filters.followers")}>
            <CheckList options={followerOptions} selected={f.followers} onToggle={(v) => set({ followers: toggle(f.followers, v) })} />
          </Group>
          <Group title={t("board.filters.tags")}>
            <CheckList options={known(tagOptions, f.tags)} selected={f.tags} onToggle={(v) => set({ tags: toggle(f.tags, v) })} empty={t("board.filters.no_tags")} />
          </Group>
          <Group title={t("board.filters.source")}>
            <CheckList options={known(sourceOptions, f.sources)} selected={f.sources} onToggle={(v) => set({ sources: toggle(f.sources, v) })} empty={t("board.filters.no_sources")} />
          </Group>
          <Group title={t("board.filters.value", { currency })}>
            <RangeInputs from={f.valueMin} to={f.valueMax} onFrom={(valueMin) => set({ valueMin })} onTo={(valueMax) => set({ valueMax })} labels={[t("board.filters.value_min"), t("board.filters.value_max")]} />
          </Group>
          <Group title={t("board.filters.created")}>
            <RangeInputs type="date" from={f.createdFrom} to={f.createdTo} onFrom={(createdFrom) => set({ createdFrom })} onTo={(createdTo) => set({ createdTo })} labels={[t("board.filters.created_from"), t("board.filters.created_to")]} />
          </Group>
          <Group title={t("board.filters.stage_change")}>
            <RangeInputs type="date" from={f.stageChangedFrom} to={f.stageChangedTo} onFrom={(stageChangedFrom) => set({ stageChangedFrom })} onTo={(stageChangedTo) => set({ stageChangedTo })} labels={[t("board.filters.stage_change_from"), t("board.filters.stage_change_to")]} />
          </Group>
          <Group title={t("board.filters.close")}>
            <RangeInputs type="date" from={f.expectedCloseFrom} to={f.expectedCloseTo} onFrom={(expectedCloseFrom) => set({ expectedCloseFrom })} onTo={(expectedCloseTo) => set({ expectedCloseTo })} labels={[t("board.filters.close_from"), t("board.filters.close_to")]} />
          </Group>
          <Group title={t("board.filters.stale")}>
            <label className="flex cursor-pointer items-start gap-2 text-[12.5px] text-ink-2">
              <input type="checkbox" checked={f.staleOnly} onChange={(e) => set({ staleOnly: e.target.checked })} className="mt-0.5 h-3.5 w-3.5 accent-primary" />
              <span>
                {t("board.filters.stale_only")}
                <span className="block text-[11.5px] text-ink-4">{t("board.filters.stale_hint")}</span>
              </span>
            </label>
          </Group>
          {customFields.length > 0 && (
            <Group title={t("board.filters.custom_fields")}>
              <div className="space-y-2.5">
                {customFields.map((field) => (
                  <div key={field.id} className="space-y-1">
                    <p className="text-[11.5px] text-ink-3">{field.field_name || t("board.filters.custom_field")}</p>
                    <CustomFieldInput field={field} value={f.custom[field.id]} onChange={(v) => setCustom(field.id, v)} />
                  </div>
                ))}
              </div>
            </Group>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Removable chips for every active filter, plus "Clear all". Renders nothing when no filter is on. */
export function ActiveFilterChips({ filters, onChange, assignees = [], customFields = [], stages = [], extra = null }) {
  const { t } = useTranslation("pipeline");
  const assigneesById = useMemo(() => new Map(assignees.map((a) => [a.id, a])), [assignees]);
  const chips = filterChips(filters, { assigneesById, customFields, stages, t, formatDay: (ms) => formatDate(ms, { month: "short", day: "numeric", year: "numeric" }) });
  if (!chips.length && !extra) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5" aria-label={t("board.filters.active")}>
      {extra}
      {chips.map((c) => (
        <span key={c.id} className="inline-flex h-7 max-w-[320px] items-center gap-1 rounded-full border border-line-2 bg-surface-2 pl-2.5 pr-1 text-[12px] text-ink-2">
          <span className="truncate">{c.label}</span>
          <button
            type="button"
            aria-label={t("board.filters.remove", { label: c.label })}
            onClick={() => onChange(c.clear(filters))}
            className="grid h-5 w-5 shrink-0 place-items-center rounded-full text-ink-4 hover:bg-surface-4 hover:text-ink"
          >
            <X aria-hidden="true" className="h-3 w-3" />
          </button>
        </span>
      ))}
      {chips.length > 0 && (
        <button type="button" onClick={() => onChange({ ...DEFAULT_FILTERS, custom: {} })} className="h-7 rounded-full px-2 text-[12px] text-ink-3 hover:text-ink">
          {t("board.filters.clear_all")}
        </button>
      )}
    </div>
  );
}
