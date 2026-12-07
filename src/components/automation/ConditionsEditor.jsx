import { useId } from "react";
import { FolderPlus, Plus, Trash2 } from "lucide-react";
import {
  CONDITION_FIELDS, MAX_CONDITION_DEPTH, conditionFieldDef, isConditionGroup, newConditionGroup, operatorNeedsValue, operatorValueKind,
  operatorsForField, resolveStaffMember,
} from "./workflowModel";
import { NativeSelect, TextInput } from "./ui";
import { useScopedList } from "./catalog/useScopedLookups";
import { useTranslation } from "@/i18n/react";

const NEW_ROW = () => ({ field: "contact.tags", operator: "has_tag", value: "" });

/** Choices for a condition value: static `options`, or the account's pipelines / stages / team / workflows / calendars. */
function valueOptions(fieldDef, { pipelines, staff, workflows, calendars }, t) {
  if (!fieldDef) return null;
  if (fieldDef.options) return fieldDef.options.map((o) => ({ value: o, label: String(o).replace(/_/g, " ") }));
  if (fieldDef.optionsFrom === "pipelines") return pipelines.map((p) => ({ value: p.id, label: p.name }));
  if (fieldDef.optionsFrom === "stages") {
    const names = Array.from(new Set(pipelines.flatMap((p) => (p.stages || []).map((s) => s.name)).filter(Boolean)));
    return names.map((n) => ({ value: n, label: n }));
  }
  if (fieldDef.optionsFrom === "staff") return staff.map((m) => ({ value: m.id, label: m.label || m.name }));
  if (fieldDef.optionsFrom === "workflows") return [{ value: "any", label: t("builder.cond.anyWorkflow") }, ...workflows.map((w) => ({ value: w.id, label: w.name }))];
  if (fieldDef.optionsFrom === "calendars") return calendars.map((c) => ({ value: c.id, label: c.name }));
  return null;
}

/** Contact custom fields with their type: the `customFields` prop when it carries types, else loaded once. */
function useTypedCustomFields(customFields) {
  const typed = customFields.length > 0 && customFields.every((f) => f.type);
  const loaded = useScopedList("customFieldTypes", { enabled: customFields.length > 0 && !typed });
  if (typed || !loaded.items.length) return customFields;
  const types = new Map(loaded.items.map((f) => [f.id, f.type]));
  return customFields.map((f) => ({ ...f, type: types.get(f.id) || "text" }));
}

/** One "field / operator / value" row. */
function ConditionRow({ c, onChange, onRemove, groups, ctx, listId }) {
  const { t } = useTranslation("automation");
  const fieldDef = conditionFieldDef(c.field, ctx.customFields);
  const ops = operatorsForField(c.field, ctx.customFields);
  const needsValue = operatorNeedsValue(c.operator);
  const kind = operatorValueKind(c.operator);
  const choices = kind ? null : valueOptions(fieldDef, ctx, t);
  const isTags = c.field === "contact.tags" || c.field === "opportunity.tags";
  // Team member values are uids; older conditions may hold an email or a name - show (and keep) them as that member.
  const shown = fieldDef?.optionsFrom === "staff" ? resolveStaffMember(c.value, ctx.staff)?.id || c.value || "" : c.value || "";
  const inputType = kind === "date" ? "date" : kind === "number" || kind === "days" || fieldDef?.inputType === "number" ? "number" : "text";
  const placeholder = kind === "days" ? t("builder.cond.days") : isTags ? t("builder.cond.tagName") : inputType === "number" ? t("builder.cond.amount") : t("builder.cond.value");
  return (
    <div className="rounded-lg border border-line bg-surface-2/60 p-3">
      <div className="grid grid-cols-1 gap-2">
        <NativeSelect
          aria-label={t("builder.cond.field")}
          value={c.field}
          onChange={(e) => {
            const next = operatorsForField(e.target.value, ctx.customFields);
            onChange({ field: e.target.value, operator: next.some((o) => o.value === c.operator) ? c.operator : next[0]?.value, value: "" });
          }}
        >
          {c.field && !groups.some((g) => g.fields.some((f) => f.value === c.field)) && <option value={c.field}>{fieldDef?.label || t("builder.cond.deletedField")}</option>}
          {groups.map((g) => (
            <optgroup key={g.label} label={g.label}>
              {g.fields.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
            </optgroup>
          ))}
        </NativeSelect>
        <div className="flex gap-2">
          <NativeSelect aria-label={t("builder.cond.operator")} value={c.operator} onChange={(e) => onChange({ operator: e.target.value, ...(operatorValueKind(e.target.value) !== kind ? { value: "" } : {}) })}>
            {ops.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </NativeSelect>
          <button type="button" aria-label={t("builder.cond.remove")} onClick={onRemove} className="shrink-0 rounded-md p-2 text-ink-3 hover:bg-red-500/10 hover:text-red-400">
            <Trash2 aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>
        {needsValue && (choices ? (
          <NativeSelect aria-label={t("builder.cond.value")} value={shown} onChange={(e) => onChange({ value: e.target.value })}>
            <option value="">{t("builder.extra.select")}</option>
            {shown && !choices.some((o) => o.value === shown) && <option value={shown}>{fieldDef?.optionsFrom === "staff" ? t("builder.cond.formerMember") : t("builder.cond.gone", { value: shown })}</option>}
            {choices.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </NativeSelect>
        ) : (
          <>
            <TextInput
              aria-label={t("builder.cond.value")}
              type={inputType}
              min={kind === "days" ? 0 : undefined}
              inputMode={inputType === "number" ? "decimal" : undefined}
              list={isTags ? listId : undefined}
              placeholder={placeholder}
              value={c.value || ""}
              onChange={(e) => onChange({ value: e.target.value })}
            />
            {isTags && <datalist id={listId}>{ctx.tags.map((tag) => <option key={tag} value={tag} />)}</datalist>}
            {kind === "date" && <span className="text-xs text-ink-3">{t("builder.cond.dateHint")}</span>}
          </>
        ))}
      </div>
    </div>
  );
}

/** A list of rows and groups with its All / Any switch. depth: 1 = the top list. */
function ConditionList({ conditions, match, onChange, onMatchChange, depth, groups, ctx, uid, path, addLabel }) {
  const { t } = useTranslation("automation");
  const list = Array.isArray(conditions) ? conditions : [];
  const set = (i, next) => onChange(list.map((c, idx) => (idx === i ? next : c)));
  const remove = (i) => onChange(list.filter((_, idx) => idx !== i));
  const canGroup = depth < MAX_CONDITION_DEPTH;
  return (
    <div className="space-y-3">
      {list.length > 1 && (
        <div className="flex items-center gap-2 text-sm text-ink-2">
          {depth === 1 ? t("builder.cond.mustMatch") : t("builder.cond.match")}
          <NativeSelect className="!w-auto py-1" value={match || "all"} onChange={(e) => onMatchChange(e.target.value)} aria-label={depth === 1 ? t("builder.cond.matchAllAny") : t("builder.cond.groupMatchAllAny")}>
            <option value="all">{t("builder.cond.allConditions")}</option>
            <option value="any">{t("builder.cond.anyCondition")}</option>
          </NativeSelect>
        </div>
      )}
      {list.map((c, i) => (isConditionGroup(c) ? (
        <div key={`${path}-${i}`} className="rounded-lg border border-dashed border-line-2 p-3" role="group" aria-label={t("builder.cond.group")}>
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wide text-ink-3">{c.match === "all" ? t("builder.cond.allOfThese") : t("builder.cond.anyOfThese")}</span>
            <button type="button" aria-label={t("builder.cond.removeGroup")} onClick={() => remove(i)} className="rounded-md p-1.5 text-ink-3 hover:bg-red-500/10 hover:text-red-400">
              <Trash2 aria-hidden="true" className="h-4 w-4" />
            </button>
          </div>
          <ConditionList
            conditions={c.conditions || []}
            match={c.match}
            onChange={(next) => set(i, { ...c, conditions: next })}
            onMatchChange={(m) => set(i, { ...c, match: m })}
            depth={depth + 1}
            groups={groups}
            ctx={ctx}
            uid={uid}
            path={`${path}-${i}`}
            addLabel={t("builder.cond.add")}
          />
        </div>
      ) : (
        <ConditionRow key={`${path}-${i}`} c={c} onChange={(patch) => set(i, { ...c, ...patch })} onRemove={() => remove(i)} groups={groups} ctx={ctx} listId={`${uid}-tags-${path}-${i}`} />
      )))}
      <div className="flex flex-wrap gap-4">
        <button type="button" onClick={() => onChange([...list, NEW_ROW()])} className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-400 hover:text-blue-300">
          <Plus aria-hidden="true" className="h-4 w-4" /> {addLabel || t("builder.cond.add")}
        </button>
        {canGroup && (
          <button type="button" onClick={() => onChange([...list, newConditionGroup()])} className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-400 hover:text-blue-300" title={t("builder.cond.groupHint")}>
            <FolderPlus aria-hidden="true" className="h-4 w-4" /> {t("builder.cond.addGroup")}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * Editable list of "field / operator / value" rows and nested AND / OR groups ({ kind: "group", match, conditions },
 * up to MAX_CONDITION_DEPTH levels) with an All / Any switch. Old flat lists edit exactly as before.
 * workflows / calendars: optional choices for "Is in workflow" and the appointment calendar (loaded when missing).
 */
export default function ConditionsEditor({
  conditions, match, onChange, onMatchChange, customFields = [], tags = [], pipelines = [], staff = [], workflows, calendars,
  addLabel, scope = "trigger",
}) {
  const { t } = useTranslation("automation");
  const typedCustom = useTypedCustomFields(customFields);
  const builtIn = CONDITION_FIELDS.filter((f) => scope === "ifelse" || !f.ifElseOnly);
  const groups = [
    { label: t("builder.cond.gContact"), fields: [...builtIn.filter((f) => !f.group), ...typedCustom.map((f) => ({ value: `contact.custom_fields.${f.id}`, label: t("builder.cond.custom", { name: f.name }) }))] },
    { label: t("builder.cond.gOpportunity"), fields: builtIn.filter((f) => f.group === "Opportunity") },
    { label: t("builder.cond.gAppointment"), fields: builtIn.filter((f) => f.group === "Appointment") },
    { label: t("builder.cond.gWorkflow"), fields: builtIn.filter((f) => f.group === "Workflow") },
  ].filter((g) => g.fields.length);
  const used = JSON.stringify(conditions || []);
  const loadedWorkflows = useScopedList("workflows", { enabled: !workflows && used.includes("contact.workflows") });
  const loadedCalendars = useScopedList("calendars", { enabled: !calendars && used.includes("appointment.calendar") });
  const ctx = {
    customFields: typedCustom, tags, pipelines, staff,
    workflows: workflows || loadedWorkflows.items, calendars: calendars || loadedCalendars.items,
  };
  // Unique per editor: several editors (one per If / Else branch) are on screen at once.
  const uid = useId();
  return (
    <ConditionList
      conditions={conditions || []}
      match={match}
      onChange={onChange}
      onMatchChange={onMatchChange}
      depth={1}
      groups={groups}
      ctx={ctx}
      uid={uid}
      path="c"
      addLabel={addLabel}
    />
  );
}
