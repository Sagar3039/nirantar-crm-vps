/**
 * Contacts > Filters: the right-side drawer, laid out like GoHighLevel's.
 *   "Search field" box and the fields in collapsible sections (Contact information, DND, Contact activity, then one
 *   section per custom field folder). Picking a field adds a row: field (pencil to change it), operator, value, trash.
 *   "+ Add nested filter" adds a row to the same group (AND); "+ Add Filter" starts a new group (OR).
 *   Footer: Clear all filters, Cancel, Apply.
 * The edits are a draft until Apply: onApply(filters | null) with { match: "any", groups: [{ match: "all", ... }] }.
 * Older saved lists that combine groups with "all" keep their AND / OR words (the draft shows what they do).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { catalogSections, cleanDrawerFilters, emptyDrawerFilters, fieldDef, operatorsFor, valueForOperator } from "@/lib/smartListFilter";
import ConditionValueInput from "./ConditionValueInput";
import { useTranslation } from "@/i18n/react";
import { useFilterLabels } from "./filterLabels";

const clone = (v) => JSON.parse(JSON.stringify(v));

/** The field list: search box + collapsible sections. onPick(fieldDef). */
export function FieldPicker({ catalog, onPick, onCancel, autoFocus = true }) {
  const { t } = useTranslation("contacts");
  const { fieldLabel, sectionLabel } = useFilterLabels();
  const [query, setQuery] = useState("");
  const [closed, setClosed] = useState(() => new Set());
  const ref = useRef(null);
  useEffect(() => { if (autoFocus) ref.current?.focus(); }, [autoFocus]);
  const sections = useMemo(() => catalogSections(catalog, query), [catalog, query]);
  const toggle = (s) => setClosed((prev) => { const n = new Set(prev); if (n.has(s)) n.delete(s); else n.add(s); return n; });
  return (
    <div className="space-y-2" data-testid="field-picker">
      <div className="relative">
        <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
        <input
          ref={ref}
          type="search"
          aria-label={t("filters.picker.search")}
          placeholder={t("filters.picker.search")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="h-8 w-full rounded-lg border border-line-2 bg-surface-1 pl-8 pr-2 text-[13px] text-ink placeholder:text-ink-4 focus-visible:border-primary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25"
        />
      </div>
      {sections.length === 0 && <p className="px-1 py-3 text-[12.5px] text-ink-4">{t("filters.picker.no_match", { query })}</p>}
      <div className="space-y-1">
        {sections.map(({ section, fields }) => {
          const open = Boolean(query) || !closed.has(section);
          return (
            <div key={section} className="rounded-lg border border-line">
              <button
                type="button"
                aria-expanded={open}
                onClick={() => toggle(section)}
                className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-[12.5px] font-semibold text-ink-2 hover:bg-surface-3"
              >
                {open ? <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" /> : <ChevronRight aria-hidden="true" className="h-3.5 w-3.5" />}
                {sectionLabel(section)}
                <span className="ml-auto text-[11px] font-normal tabular-nums text-ink-4">{fields.length}</span>
              </button>
              {open && (
                <ul className="border-t border-line py-1">
                  {fields.map((f) => (
                    <li key={f.key}>
                      <button type="button" onClick={() => onPick(f)} className="w-full px-3 py-1 text-left text-[13px] text-ink hover:bg-surface-3">
                        {fieldLabel(f)}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </div>
      {onCancel && (
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>{t("filters.picker.back")}</Button>
      )}
    </div>
  );
}

function ConditionRow({ cond, catalog, tagsList, idPrefix, onChange, onRemove, onChangeField }) {
  const { t } = useTranslation("contacts");
  const { fieldLabel, operatorLabel } = useFilterLabels();
  const def = fieldDef(catalog, cond.field);
  const ops = operatorsFor(def.type);
  const label = fieldLabel(def);
  return (
    <div className="space-y-1.5 rounded-lg border border-line bg-surface-1 p-2" data-testid="filter-row">
      <div className="flex items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">{label}</span>
        <button type="button" aria-label={t("filters.row.change_field", { field: label })} onClick={onChangeField} className="grid h-7 w-7 place-items-center rounded-md text-ink-4 hover:bg-surface-3 hover:text-ink">
          <Pencil aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
        <button type="button" aria-label={t("filters.row.remove", { field: label })} onClick={onRemove} className="grid h-7 w-7 place-items-center rounded-md text-ink-4 hover:bg-surface-3 hover:text-red-500">
          <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
      </div>
      <NativeSelect size="sm" aria-label={t("filters.row.operator", { field: label })} value={cond.operator} onChange={(e) => onChange({ operator: e.target.value, value: valueForOperator(def, e.target.value, cond.value) })}>
        {ops.map((o) => <option key={o.key} value={o.key}>{operatorLabel(def.type, o)}</option>)}
      </NativeSelect>
      <ConditionValueInput def={def} cond={cond} tagsList={tagsList} idPrefix={idPrefix} onChange={(v) => onChange({ value: v })} />
    </div>
  );
}

export default function FilterDrawer({ open, onOpenChange, value, onApply, catalog, tagsList = [] }) {
  const { t } = useTranslation("contacts");
  const [draft, setDraft] = useState(emptyDrawerFilters);
  // null | { mode: "group" } (a new OR group) | { mode: "add", gi } (nested, AND) | { mode: "change", gi, ci }
  const [picker, setPicker] = useState(null);

  useEffect(() => {
    if (!open) return;
    const start = value && Array.isArray(value.groups) ? clone(value) : emptyDrawerFilters();
    start.groups = (start.groups || []).filter((g) => (g?.conditions || []).some((c) => c?.field));
    setDraft(start);
    setPicker(start.groups.length ? null : { mode: "group" });
  }, [open, value]);

  const groups = draft.groups || [];
  const setGroups = (next) => setDraft((d) => ({ ...d, groups: next }));
  const conditionFor = (f) => { const op = operatorsFor(f.type)[0].key; return { field: f.key, operator: op, value: valueForOperator(f, op, null) }; };

  const pick = (f) => {
    if (!picker) return;
    if (picker.mode === "group") setGroups([...groups, { match: "all", conditions: [conditionFor(f)] }]);
    else if (picker.mode === "add") setGroups(groups.map((g, i) => (i === picker.gi ? { ...g, conditions: [...g.conditions, conditionFor(f)] } : g)));
    else setGroups(groups.map((g, i) => (i === picker.gi ? { ...g, conditions: g.conditions.map((c, j) => (j === picker.ci ? conditionFor(f) : c)) } : g)));
    setPicker(null);
  };
  const updateCond = (gi, ci, patch) => setGroups(groups.map((g, i) => (i === gi ? { ...g, conditions: g.conditions.map((c, j) => (j === ci ? { ...c, ...patch } : c)) } : g)));
  const removeCond = (gi, ci) => {
    const next = groups.map((g, i) => (i === gi ? { ...g, conditions: g.conditions.filter((_, j) => j !== ci) } : g)).filter((g) => g.conditions.length);
    setGroups(next);
    if (!next.length) setPicker({ mode: "group" });
  };
  const apply = () => { onApply(cleanDrawerFilters(draft, catalog)); onOpenChange(false); };
  const clearAll = () => { setDraft(emptyDrawerFilters()); setPicker({ mode: "group" }); };
  const groupWord = draft.match === "all" ? t("filters.drawer.and") : t("filters.drawer.or");

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 border-line bg-surface-1 p-0 text-ink sm:max-w-md" aria-describedby="contact-filters-desc">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <SheetTitle className="text-[15px] font-semibold text-ink">{t("filters.drawer.title")}</SheetTitle>
          <button type="button" aria-label={t("filters.drawer.close")} onClick={() => onOpenChange(false)} className="grid h-7 w-7 place-items-center rounded-md text-ink-3 hover:bg-surface-3 hover:text-ink">
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>
        <SheetDescription id="contact-filters-desc" className="sr-only">
          {t("filters.drawer.description")}
        </SheetDescription>

        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {picker ? (
            <FieldPicker catalog={catalog} onPick={pick} onCancel={groups.length ? () => setPicker(null) : null} />
          ) : (
            <>
              {groups.map((g, gi) => (
                <div key={gi}>
                  {gi > 0 && (
                    <div className="my-2 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wide text-ink-4" aria-hidden="true">
                      <span className="h-px flex-1 bg-line" /> {groupWord} <span className="h-px flex-1 bg-line" />
                    </div>
                  )}
                  <section aria-label={t("filters.drawer.group", { n: gi + 1 })} className="space-y-1.5 rounded-xl border border-line bg-surface-2/50 p-2">
                    {g.conditions.map((c, ci) => (
                      <div key={ci}>
                        {ci > 0 && <div className="py-0.5 text-center text-[11px] font-semibold text-ink-4">{g.match === "any" ? t("filters.drawer.or") : t("filters.drawer.and")}</div>}
                        <ConditionRow
                          cond={c}
                          catalog={catalog}
                          tagsList={tagsList}
                          idPrefix={`flt-${gi}-${ci}`}
                          onChange={(patch) => updateCond(gi, ci, patch)}
                          onRemove={() => removeCond(gi, ci)}
                          onChangeField={() => setPicker({ mode: "change", gi, ci })}
                        />
                      </div>
                    ))}
                    <button type="button" onClick={() => setPicker({ mode: "add", gi })} className="inline-flex items-center gap-1 px-1 py-1 text-[12.5px] font-medium text-primary hover:underline">
                      <Plus aria-hidden="true" className="h-3.5 w-3.5" /> {t("filters.drawer.add_nested")}
                    </button>
                  </section>
                </div>
              ))}
              <Button type="button" variant="outline" size="sm" onClick={() => setPicker({ mode: "group" })}>
                <Plus aria-hidden="true" /> {t("filters.drawer.add_filter")}
              </Button>
            </>
          )}
        </div>

        <div className={cn("flex items-center gap-2 border-t border-line px-4 py-3")}>
          <Button type="button" variant="ghost" size="sm" onClick={clearAll} disabled={!groups.length}>{t("filters.drawer.clear_all")}</Button>
          <div className="ml-auto flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>{t("common:actions.cancel")}</Button>
            <Button type="button" size="sm" onClick={apply}>{t("common:actions.apply")}</Button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
