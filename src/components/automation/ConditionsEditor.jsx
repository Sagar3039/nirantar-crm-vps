import { useId } from "react";
import { Plus, Trash2 } from "lucide-react";
import { CONDITION_FIELDS, operatorsForField, operatorNeedsValue, resolveStaffMember } from "./workflowModel";
import { NativeSelect, TextInput } from "./ui";

/** Choices for a condition value: static `options`, or the account's pipelines / stage names / team members. */
function valueOptions(fieldDef, { pipelines, staff }) {
  if (!fieldDef) return null;
  if (fieldDef.options) return fieldDef.options.map((o) => ({ value: o, label: o }));
  if (fieldDef.optionsFrom === "pipelines") return pipelines.map((p) => ({ value: p.id, label: p.name }));
  if (fieldDef.optionsFrom === "stages") {
    const names = Array.from(new Set(pipelines.flatMap((p) => (p.stages || []).map((s) => s.name)).filter(Boolean)));
    return names.map((n) => ({ value: n, label: n }));
  }
  if (fieldDef.optionsFrom === "staff") return staff.map((m) => ({ value: m.id, label: m.label || m.name }));
  return null;
}

/** Editable list of "field / operator / value" rows with an All / Any switch. */
export default function ConditionsEditor({ conditions, match, onChange, onMatchChange, customFields = [], tags = [], pipelines = [], staff = [], addLabel = "Add condition", scope = "trigger" }) {
  const builtIn = CONDITION_FIELDS.filter((f) => scope === "ifelse" || !f.ifElseOnly);
  const groups = [
    { label: "Contact", fields: [...builtIn.filter((f) => !f.group), ...customFields.map((f) => ({ value: `contact.custom_fields.${f.id}`, label: `Custom: ${f.name}` }))] },
    { label: "Opportunity", fields: builtIn.filter((f) => f.group === "Opportunity") },
    { label: "Workflow", fields: builtIn.filter((f) => f.group === "Workflow") },
  ].filter((g) => g.fields.length);

  const update = (i, patch) => onChange(conditions.map((c, idx) => (idx === i ? { ...c, ...patch } : c)));
  // Unique per editor: several editors (one per If / Else branch) are on screen at once.
  const uid = useId();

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
        const choices = valueOptions(fieldDef, { pipelines, staff });
        const isTags = c.field === "contact.tags" || c.field === "opportunity.tags";
        const listId = `${uid}-tags-${i}`;
        // Team member values are uids; older conditions may hold an email or a name - show (and keep) them as that member.
        const shown = fieldDef?.optionsFrom === "staff" ? resolveStaffMember(c.value, staff)?.id || c.value || "" : c.value || "";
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
                {groups.map((g) => (
                  <optgroup key={g.label} label={g.label}>
                    {g.fields.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
                  </optgroup>
                ))}
              </NativeSelect>
              <div className="flex gap-2">
                <NativeSelect aria-label="Operator" value={c.operator} onChange={(e) => update(i, { operator: e.target.value })}>
                  {ops.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </NativeSelect>
                <button type="button" aria-label="Remove condition" onClick={() => onChange(conditions.filter((_, idx) => idx !== i))} className="shrink-0 rounded-md p-2 text-ink-3 hover:bg-red-500/10 hover:text-red-400">
                  <Trash2 aria-hidden="true" className="h-4 w-4" />
                </button>
              </div>
              {needsValue && (choices ? (
                <NativeSelect aria-label="Value" value={shown} onChange={(e) => update(i, { value: e.target.value })}>
                  <option value="">Select…</option>
                  {shown && !choices.some((o) => o.value === shown) && <option value={shown}>{fieldDef?.optionsFrom === "staff" ? "Former team member" : `${shown} (no longer exists)`}</option>}
                  {choices.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </NativeSelect>
              ) : (
                <>
                  <TextInput
                    aria-label="Value"
                    type={fieldDef?.inputType === "number" ? "number" : "text"}
                    inputMode={fieldDef?.inputType === "number" ? "decimal" : undefined}
                    list={isTags ? listId : undefined}
                    placeholder={isTags ? "Tag name" : fieldDef?.inputType === "number" ? "Amount" : "Value"}
                    value={c.value || ""}
                    onChange={(e) => update(i, { value: e.target.value })}
                  />
                  {isTags && <datalist id={listId}>{tags.map((t) => <option key={t} value={t} />)}</datalist>}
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
