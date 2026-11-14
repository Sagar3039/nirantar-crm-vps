import { Plus, Trash2 } from "lucide-react";
import { CONDITION_FIELDS, operatorsForField, operatorNeedsValue } from "./workflowModel";
import { NativeSelect, TextInput } from "./ui";

/** Editable list of "field / operator / value" rows with an All / Any switch. */
export default function ConditionsEditor({ conditions, match, onChange, onMatchChange, customFields = [], tags = [], addLabel = "Add condition", scope = "trigger" }) {
  const fieldOptions = [
    ...CONDITION_FIELDS.filter((f) => scope === "ifelse" || !f.ifElseOnly),
    ...customFields.map((f) => ({ value: `contact.custom_fields.${f.id}`, label: `Custom: ${f.name}` })),
  ];

  const update = (i, patch) => onChange(conditions.map((c, idx) => (idx === i ? { ...c, ...patch } : c)));

  return (
    <div className="space-y-3">
      {conditions.length > 1 && (
        <div className="flex items-center gap-2 text-sm text-ink-2">
          Contact must match
          <NativeSelect className="!w-auto py-1" value={match || "all"} onChange={(e) => onMatchChange(e.target.value)}>
            <option value="all">all conditions</option>
            <option value="any">any condition</option>
          </NativeSelect>
        </div>
      )}
      {conditions.map((c, i) => {
        const fieldDef = CONDITION_FIELDS.find((f) => f.value === c.field);
        const ops = operatorsForField(c.field);
        const needsValue = operatorNeedsValue(c.operator);
        return (
          <div key={i} className="rounded-lg border border-line bg-surface-2/60 p-3">
            <div className="grid grid-cols-1 gap-2">
              <NativeSelect
                aria-label="Field"
                value={c.field}
                onChange={(e) => {
                  const next = operatorsForField(e.target.value);
                  update(i, { field: e.target.value, operator: next.some((o) => o.value === c.operator) ? c.operator : next[0]?.value, value: "" });
                }}
              >
                {fieldOptions.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
              </NativeSelect>
              <div className="flex gap-2">
                <NativeSelect aria-label="Operator" value={c.operator} onChange={(e) => update(i, { operator: e.target.value })}>
                  {ops.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </NativeSelect>
                <button type="button" aria-label="Remove condition" onClick={() => onChange(conditions.filter((_, idx) => idx !== i))} className="shrink-0 rounded-md p-2 text-ink-3 hover:bg-red-500/10 hover:text-red-400">
                  <Trash2 aria-hidden="true" className="h-4 w-4" />
                </button>
              </div>
              {needsValue && (fieldDef?.options ? (
                <NativeSelect aria-label="Value" value={c.value || ""} onChange={(e) => update(i, { value: e.target.value })}>
                  <option value="">Select…</option>
                  {fieldDef.options.map((o) => <option key={o} value={o}>{o}</option>)}
                </NativeSelect>
              ) : (
                <>
                  <TextInput aria-label="Value" list={c.field === "contact.tags" ? "wf-tag-options" : undefined} placeholder={c.field === "contact.tags" ? "Tag name" : "Value"} value={c.value || ""} onChange={(e) => update(i, { value: e.target.value })} />
                  {c.field === "contact.tags" && <datalist id="wf-tag-options">{tags.map((t) => <option key={t} value={t} />)}</datalist>}
                </>
              ))}
            </div>
          </div>
        );
      })}
      <button type="button" onClick={() => onChange([...conditions, { field: "contact.tags", operator: "has_tag", value: "" }])} className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-400 hover:text-blue-300">
        <Plus aria-hidden="true" className="h-4 w-4" /> {addLabel}
      </button>
    </div>
  );
}
