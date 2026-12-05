import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/app/kit";
import { catalogSections, emptyCondition, fieldDef, operatorsFor, valueForOperator } from "@/lib/smartListFilter";
import ConditionValueInput from "./ConditionValueInput";
import { useTranslation } from "@/i18n/react";
import { useFilterLabels } from "./filterLabels";

/**
 * Condition-group editor for a smart list. `value` = { match, groups: [{ match, conditions }] }.
 */
export default function SmartListConditions({ value, onChange, catalog, tagsList = [] }) {
  const { t } = useTranslation("contacts");
  const { fieldLabel, sectionLabel, operatorLabel } = useFilterLabels();
  const filters = value || { match: "all", groups: [{ match: "all", conditions: [] }] };
  const setGroups = (groups) => onChange({ ...filters, groups });
  const updateGroup = (gi, patch) => setGroups(filters.groups.map((g, i) => (i === gi ? { ...g, ...patch } : g)));
  const updateCond = (gi, ci, patch) =>
    updateGroup(gi, { conditions: filters.groups[gi].conditions.map((c, i) => (i === ci ? { ...c, ...patch } : c)) });

  return (
    <div className="space-y-3">
      {filters.groups.length > 1 && (
        <label className="flex items-center gap-2 text-[12.5px] text-ink-3">
          {t("filters.conditions.show_match")}
          <NativeSelect size="sm" className="w-24" value={filters.match} onChange={(e) => onChange({ ...filters, match: e.target.value })} aria-label={t("filters.conditions.match_groups")}>
            <option value="all">{t("filters.conditions.all")}</option>
            <option value="any">{t("filters.conditions.any")}</option>
          </NativeSelect>
          {t("filters.conditions.of_groups")}
        </label>
      )}

      {filters.groups.map((group, gi) => (
        <div key={gi} className="rounded-xl border border-line bg-surface-1">
          <div className="flex items-center gap-2 border-b border-line px-3 py-2 text-[12.5px] text-ink-3">
            <span className="font-medium text-ink-2">{t("filters.conditions.group", { n: gi + 1 })}</span>
            <span>{t("filters.conditions.match")}</span>
            <NativeSelect size="sm" className="w-20" value={group.match} onChange={(e) => updateGroup(gi, { match: e.target.value })} aria-label={t("filters.conditions.group_match", { n: gi + 1 })}>
              <option value="all">{t("filters.conditions.all")}</option>
              <option value="any">{t("filters.conditions.any")}</option>
            </NativeSelect>
            <span>{t("filters.conditions.conditions")}</span>
            {filters.groups.length > 1 && (
              <button
                type="button"
                aria-label={t("filters.conditions.remove_group", { n: gi + 1 })}
                onClick={() => setGroups(filters.groups.filter((_, i) => i !== gi))}
                className="ml-auto grid h-7 w-7 place-items-center rounded-md text-ink-4 transition-colors hover:bg-surface-3 hover:text-ink"
              >
                <X aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="space-y-2 p-3">
            {group.conditions.length === 0 && (
              <p className="text-[12.5px] text-ink-4">{t("filters.conditions.no_conditions")}</p>
            )}
            {group.conditions.map((cond, ci) => {
              const def = fieldDef(catalog, cond.field);
              const ops = operatorsFor(def.type);
              const idPrefix = `sl-${gi}-${ci}`;
              return (
                <div key={ci} className="grid grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1.1fr)_28px] items-center gap-1.5">
                  <NativeSelect
                    size="sm"
                    aria-label={t("filters.conditions.field")}
                    value={cond.field}
                    onChange={(e) => {
                      const nd = fieldDef(catalog, e.target.value);
                      const first = operatorsFor(nd.type)[0].key;
                      updateCond(gi, ci, { field: nd.key, operator: first, value: valueForOperator(nd, first, null) });
                    }}
                  >
                    {catalogSections(catalog).map(({ section, fields }) => (
                      <optgroup key={section} label={sectionLabel(section)}>
                        {fields.map((f) => <option key={f.key} value={f.key}>{fieldLabel(f)}</option>)}
                      </optgroup>
                    ))}
                  </NativeSelect>
                  <NativeSelect size="sm" aria-label={t("filters.conditions.operator")} value={cond.operator} onChange={(e) => updateCond(gi, ci, { operator: e.target.value, value: valueForOperator(def, e.target.value, cond.value) })}>
                    {ops.map((o) => <option key={o.key} value={o.key}>{operatorLabel(def.type, o)}</option>)}
                  </NativeSelect>
                  <div className="min-w-0">
                    <ConditionValueInput def={def} cond={cond} tagsList={tagsList} idPrefix={idPrefix} onChange={(v) => updateCond(gi, ci, { value: v })} />
                  </div>
                  <button
                    type="button"
                    aria-label={t("filters.conditions.remove_condition")}
                    onClick={() => updateGroup(gi, { conditions: group.conditions.filter((_, i) => i !== ci) })}
                    className="grid h-7 w-7 place-items-center rounded-md text-ink-4 transition-colors hover:bg-surface-3 hover:text-ink"
                  >
                    <X aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
            <Button type="button" variant="ghost" size="sm" onClick={() => updateGroup(gi, { conditions: [...group.conditions, emptyCondition(catalog)] })}>
              <Plus aria-hidden="true" /> {t("filters.conditions.add_condition")}
            </Button>
          </div>
        </div>
      ))}

      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => setGroups([...filters.groups, { match: "all", conditions: [emptyCondition(catalog)] }])}
      >
        <Plus aria-hidden="true" /> {t("filters.conditions.add_group")}
      </Button>
    </div>
  );
}
