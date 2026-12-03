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
  const current = STATUS_FILTERS.find((s) => s.key === value) || STATUS_FILTERS[0];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Status: ${current.label}. Change status filter`}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-2 bg-surface-1 px-2.5 text-[13px] text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink data-[state=open]:bg-surface-3"
        >
          <span className="text-ink-4">Status</span>
          <span className="font-medium text-ink">{current.label.replace(" statuses", "")}</span>
          <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-44">
        {STATUS_FILTERS.map((s) => (
          <DropdownMenuItem key={s.key} onClick={() => onChange(s.key)} className="justify-between">
            {s.label}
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

function CheckList({ options, selected, onToggle, empty = "Nothing to pick yet." }) {
  if (!options.length) return <p className="text-[12px] text-ink-4">{empty}</p>;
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
  return (
    <div className="grid grid-cols-2 gap-2">
      <input type={type} value={from} onChange={(e) => onFrom(e.target.value)} aria-label={labels[0]} placeholder={type === "number" ? "Min" : undefined} className={inputCls} />
      <input type={type} value={to} onChange={(e) => onTo(e.target.value)} aria-label={labels[1]} placeholder={type === "number" ? "Max" : undefined} className={inputCls} />
    </div>
  );
}

function CustomFieldInput({ field, value, onChange }) {
  const type = field.field_type || "text";
  const label = field.field_name || "Custom field";
  if (type === "checkbox") {
    return (
      <select value={value || ""} onChange={(e) => onChange(e.target.value)} aria-label={label} className={inputCls}>
        <option value="">Any</option>
        <option value="yes">Checked</option>
        <option value="no">Not checked</option>
      </select>
    );
  }
  if (type === "dropdown" && Array.isArray(field.options) && field.options.length) {
    return (
      <select value={value || ""} onChange={(e) => onChange(e.target.value)} aria-label={label} className={inputCls}>
        <option value="">Any</option>
        {field.options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    );
  }
  if (type === "number") {
    const v = value && typeof value === "object" ? value : {};
    return <RangeInputs from={v.min ?? ""} to={v.max ?? ""} onFrom={(min) => onChange({ ...v, min })} onTo={(max) => onChange({ ...v, max })} labels={[`${label} minimum`, `${label} maximum`]} />;
  }
  if (type === "date") {
    const v = value && typeof value === "object" ? value : {};
    return <RangeInputs type="date" from={v.from ?? ""} to={v.to ?? ""} onFrom={(from) => onChange({ ...v, from })} onTo={(to) => onChange({ ...v, to })} labels={[`${label} from`, `${label} to`]} />;
  }
  return <input type="text" value={value || ""} onChange={(e) => onChange(e.target.value)} placeholder="Contains…" aria-label={label} className={inputCls} />;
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

  const people = useMemo(() => assignees.filter((a) => a.id && a.id !== uid).map((a) => ({ value: a.id, label: a.name || a.email || "Team member" })), [assignees, uid]);
  const ownerOptions = [{ value: ME, label: "Me" }, { value: UNASSIGNED, label: "Unassigned" }, ...people];
  const followerOptions = [{ value: ME, label: "Me" }, ...people];
  const known = (list, extra) => [...new Set([...list, ...extra])].map((v) => ({ value: v, label: v }));

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline" aria-label={active ? `Filters, ${active} active` : "Filters"} className={cn(active > 0 && "border-primary/40 text-ink")}>
          <Filter aria-hidden="true" />
          Filters
          {active > 0 && <span className="rounded-full bg-primary/20 px-1.5 text-[11px] leading-4 text-blue-300 tabular-nums">{active}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[340px] max-w-[calc(100vw-24px)] border-line-2 bg-surface-1 p-0">
        <div className="flex items-center justify-between border-b border-line px-3 py-2.5">
          <p className="text-[13px] font-semibold text-ink">Filter opportunities</p>
          <button
            type="button"
            onClick={() => onChange({ ...DEFAULT_FILTERS, status: f.status, custom: {} })}
            disabled={active === 0}
            className="text-[12px] text-ink-3 hover:text-ink disabled:opacity-40"
          >
            Clear all
          </button>
        </div>
        <div className="max-h-[min(70vh,560px)] overflow-y-auto">
          {stages.length > 0 && (
            <Group title="Stage">
              <CheckList options={stages.map((st) => ({ value: st.id, label: st.name || "Stage" }))} selected={f.stages} onToggle={(v) => set({ stages: toggle(f.stages, v) })} />
            </Group>
          )}
          <Group title="Owner">
            <CheckList options={ownerOptions} selected={f.owners} onToggle={(v) => set({ owners: toggle(f.owners, v) })} />
          </Group>
          <Group title="Followers">
            <CheckList options={followerOptions} selected={f.followers} onToggle={(v) => set({ followers: toggle(f.followers, v) })} />
          </Group>
          <Group title="Tags">
            <CheckList options={known(tagOptions, f.tags)} selected={f.tags} onToggle={(v) => set({ tags: toggle(f.tags, v) })} empty="No opportunity in this pipeline has a tag yet." />
          </Group>
          <Group title="Source">
            <CheckList options={known(sourceOptions, f.sources)} selected={f.sources} onToggle={(v) => set({ sources: toggle(f.sources, v) })} empty="No opportunity in this pipeline has a source yet." />
          </Group>
          <Group title={`Value (${currency})`}>
            <RangeInputs from={f.valueMin} to={f.valueMax} onFrom={(valueMin) => set({ valueMin })} onTo={(valueMax) => set({ valueMax })} labels={["Minimum value", "Maximum value"]} />
          </Group>
          <Group title="Created">
            <RangeInputs type="date" from={f.createdFrom} to={f.createdTo} onFrom={(createdFrom) => set({ createdFrom })} onTo={(createdTo) => set({ createdTo })} labels={["Created from", "Created to"]} />
          </Group>
          <Group title="Last stage change">
            <RangeInputs type="date" from={f.stageChangedFrom} to={f.stageChangedTo} onFrom={(stageChangedFrom) => set({ stageChangedFrom })} onTo={(stageChangedTo) => set({ stageChangedTo })} labels={["Stage changed from", "Stage changed to"]} />
          </Group>
          <Group title="Expected close date">
            <RangeInputs type="date" from={f.expectedCloseFrom} to={f.expectedCloseTo} onFrom={(expectedCloseFrom) => set({ expectedCloseFrom })} onTo={(expectedCloseTo) => set({ expectedCloseTo })} labels={["Expected close from", "Expected close to"]} />
          </Group>
          <Group title="Stale">
            <label className="flex cursor-pointer items-start gap-2 text-[12.5px] text-ink-2">
              <input type="checkbox" checked={f.staleOnly} onChange={(e) => set({ staleOnly: e.target.checked })} className="mt-0.5 h-3.5 w-3.5 accent-primary" />
              <span>
                Only stale opportunities
                <span className="block text-[11.5px] text-ink-4">Open deals that sat in their stage longer than the stage allows (set per stage under Edit Pipeline).</span>
              </span>
            </label>
          </Group>
          {customFields.length > 0 && (
            <Group title="Custom fields">
              <div className="space-y-2.5">
                {customFields.map((field) => (
                  <div key={field.id} className="space-y-1">
                    <p className="text-[11.5px] text-ink-3">{field.field_name || "Custom field"}</p>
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
  const assigneesById = useMemo(() => new Map(assignees.map((a) => [a.id, a])), [assignees]);
  const chips = filterChips(filters, { assigneesById, customFields, stages });
  if (!chips.length && !extra) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5" aria-label="Active filters">
      {extra}
      {chips.map((c) => (
        <span key={c.id} className="inline-flex h-7 max-w-[320px] items-center gap-1 rounded-full border border-line-2 bg-surface-2 pl-2.5 pr-1 text-[12px] text-ink-2">
          <span className="truncate">{c.label}</span>
          <button
            type="button"
            aria-label={`Remove filter ${c.label}`}
            onClick={() => onChange(c.clear(filters))}
            className="grid h-5 w-5 shrink-0 place-items-center rounded-full text-ink-4 hover:bg-surface-4 hover:text-ink"
          >
            <X aria-hidden="true" className="h-3 w-3" />
          </button>
        </span>
      ))}
      {chips.length > 0 && (
        <button type="button" onClick={() => onChange({ ...DEFAULT_FILTERS, custom: {} })} className="h-7 rounded-full px-2 text-[12px] text-ink-3 hover:text-ink">
          Clear all
        </button>
      )}
    </div>
  );
}
