import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect, fieldClass } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { emptyCondition, fieldDef, operatorsFor } from "@/lib/smartListFilter";
import { assigneeUid, resolveAssignee } from "@/lib/assignees";

const input = cn(fieldClass, "h-8 text-[13px]");

function ValueInput({ def, cond, onChange, tagsList, idPrefix }) {
  const op = operatorsFor(def.type).find((o) => o.key === cond.operator);
  if (op?.noValue) return null;
  const id = `${idPrefix}-value`;
  if (def.type === "tags") {
    const value = Array.isArray(cond.value) ? cond.value.join(", ") : cond.value || "";
    return (
      <>
        <input
          id={id}
          aria-label="Tags (comma separated)"
          list={`${idPrefix}-tags`}
          className={input}
          placeholder="vip, follow-up"
          value={value}
          onChange={(e) => onChange(e.target.value.split(",").map((t) => t.trimStart()))}
          onBlur={(e) => onChange(e.target.value.split(",").map((t) => t.trim()).filter(Boolean))}
        />
        <datalist id={`${idPrefix}-tags`}>
          {tagsList.map((t) => <option key={t} value={t} />)}
        </datalist>
      </>
    );
  }
  // "Assigned To" is / is not: pick a team member (stored as the uid). A legacy email / name value
  // shows as the member it resolves to; an unresolvable one stays listed so it is not lost.
  // The text operators (contains, starts with) keep the free-text box.
  const members = Array.isArray(def.members) ? def.members.filter((m) => m?.id || m?.uid) : [];
  if (def.assignee && members.length > 0 && (cond.operator === "is" || cond.operator === "is_not")) {
    const raw = typeof cond.value === "string" ? cond.value : String(cond.value ?? "");
    const legacy = raw.trim() && !resolveAssignee(raw, members) ? raw : "";
    return (
      <NativeSelect id={id} size="sm" aria-label="Team member" value={assigneeUid(raw, members)} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose a team member…</option>
        {members.map((m) => {
          const uid = m.id || m.uid;
          return <option key={uid} value={uid}>{m.name || m.full_name || m.email || uid}</option>;
        })}
        {legacy && <option value={legacy}>{legacy}</option>}
      </NativeSelect>
    );
  }
  if (def.type === "select") {
    return (
      <NativeSelect size="sm" aria-label="Value" value={cond.value || ""} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose…</option>
        {(def.options || []).map((o) => <option key={o} value={o} className="capitalize">{o}</option>)}
      </NativeSelect>
    );
  }
  if (def.type === "date") {
    const days = cond.operator === "within_last" || cond.operator === "more_than_days_ago";
    return days ? (
      <input id={id} aria-label="Number of days" type="number" min="0" inputMode="numeric" className={cn(input, "tabular-nums")} placeholder="30" value={cond.value ?? ""} onChange={(e) => onChange(e.target.value)} />
    ) : (
      <input id={id} aria-label="Date" type="date" className={cn(input, "tabular-nums [color-scheme:dark]")} value={cond.value || ""} onChange={(e) => onChange(e.target.value)} />
    );
  }
  if (def.type === "number") {
    return <input id={id} aria-label="Value" type="number" inputMode="decimal" className={cn(input, "tabular-nums")} value={cond.value ?? ""} onChange={(e) => onChange(e.target.value)} />;
  }
  return <input id={id} aria-label="Value" autoComplete="off" className={input} value={cond.value ?? ""} onChange={(e) => onChange(e.target.value)} />;
}

/**
 * Condition-group editor for a smart list. `value` = { match, groups: [{ match, conditions }] }.
 */
export default function SmartListConditions({ value, onChange, catalog, tagsList = [] }) {
  const filters = value || { match: "all", groups: [{ match: "all", conditions: [] }] };
  const setGroups = (groups) => onChange({ ...filters, groups });
  const updateGroup = (gi, patch) => setGroups(filters.groups.map((g, i) => (i === gi ? { ...g, ...patch } : g)));
  const updateCond = (gi, ci, patch) =>
    updateGroup(gi, { conditions: filters.groups[gi].conditions.map((c, i) => (i === ci ? { ...c, ...patch } : c)) });

  return (
    <div className="space-y-3">
      {filters.groups.length > 1 && (
        <label className="flex items-center gap-2 text-[12.5px] text-ink-3">
          Show contacts that match
          <NativeSelect size="sm" className="w-24" value={filters.match} onChange={(e) => onChange({ ...filters, match: e.target.value })} aria-label="Match groups">
            <option value="all">all</option>
            <option value="any">any</option>
          </NativeSelect>
          of these groups
        </label>
      )}

      {filters.groups.map((group, gi) => (
        <div key={gi} className="rounded-xl border border-line bg-surface-1">
          <div className="flex items-center gap-2 border-b border-line px-3 py-2 text-[12.5px] text-ink-3">
            <span className="font-medium text-ink-2">Group {gi + 1}</span>
            <span>· match</span>
            <NativeSelect size="sm" className="w-20" value={group.match} onChange={(e) => updateGroup(gi, { match: e.target.value })} aria-label={`Group ${gi + 1} match`}>
              <option value="all">all</option>
              <option value="any">any</option>
            </NativeSelect>
            <span>conditions</span>
            {filters.groups.length > 1 && (
              <button
                type="button"
                aria-label={`Remove group ${gi + 1}`}
                onClick={() => setGroups(filters.groups.filter((_, i) => i !== gi))}
                className="ml-auto grid h-7 w-7 place-items-center rounded-md text-ink-4 transition-colors hover:bg-surface-3 hover:text-ink"
              >
                <X aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="space-y-2 p-3">
            {group.conditions.length === 0 && (
              <p className="text-[12.5px] text-ink-4">No conditions: every contact matches this group.</p>
            )}
            {group.conditions.map((cond, ci) => {
              const def = fieldDef(catalog, cond.field);
              const ops = operatorsFor(def.type);
              const idPrefix = `sl-${gi}-${ci}`;
              return (
                <div key={ci} className="grid grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1.1fr)_28px] items-center gap-1.5">
                  <NativeSelect
                    size="sm"
                    aria-label="Field"
                    value={cond.field}
                    onChange={(e) => {
                      const nd = fieldDef(catalog, e.target.value);
                      updateCond(gi, ci, { field: nd.key, operator: operatorsFor(nd.type)[0].key, value: nd.type === "tags" ? [] : "" });
                    }}
                  >
                    <optgroup label="Contact">
                      {catalog.filter((f) => !f.custom).map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
                    </optgroup>
                    {catalog.some((f) => f.custom) && (
                      <optgroup label="Custom Fields">
                        {catalog.filter((f) => f.custom).map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
                      </optgroup>
                    )}
                  </NativeSelect>
                  <NativeSelect size="sm" aria-label="Operator" value={cond.operator} onChange={(e) => updateCond(gi, ci, { operator: e.target.value })}>
                    {ops.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                  </NativeSelect>
                  <div className="min-w-0">
                    <ValueInput def={def} cond={cond} tagsList={tagsList} idPrefix={idPrefix} onChange={(v) => updateCond(gi, ci, { value: v })} />
                  </div>
                  <button
                    type="button"
                    aria-label="Remove condition"
                    onClick={() => updateGroup(gi, { conditions: group.conditions.filter((_, i) => i !== ci) })}
                    className="grid h-7 w-7 place-items-center rounded-md text-ink-4 transition-colors hover:bg-surface-3 hover:text-ink"
                  >
                    <X aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
            <Button type="button" variant="ghost" size="sm" onClick={() => updateGroup(gi, { conditions: [...group.conditions, emptyCondition(catalog)] })}>
              <Plus aria-hidden="true" /> Add Condition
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
        <Plus aria-hidden="true" /> Add Group
      </Button>
    </div>
  );
}
