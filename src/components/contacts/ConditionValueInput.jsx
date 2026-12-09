/**
 * The value box of one filter condition, by field type and operator (src/lib/smartListFilter.js OPERATORS):
 * text, a choice of options (single, or several for "is any of" / multi-select fields), tags, numbers, dates,
 * day counts, ranges ("is between"), a team member for "Owner is". No box for operators without a value.
 */
import { NativeSelect, fieldClass } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { operatorsFor } from "@/lib/smartListFilter";
import { assigneeUid, resolveAssignee } from "@/lib/assignees";
import { useTranslation } from "@/i18n/react";

const input = cn(fieldClass, "h-8 text-[13px]");
const asArray = (v) => (Array.isArray(v) ? v : String(v ?? "").trim() ? String(v).split(",").map((s) => s.trim()).filter(Boolean) : []);

/** Several options ticked (is any of / has any of ...). */
function OptionChecklist({ options, value, onChange, label, labels = {} }) {
  const chosen = new Set(asArray(value).map((v) => v.toLowerCase()));
  return (
    <div role="group" aria-label={label} className="max-h-36 overflow-y-auto rounded-lg border border-line-2 bg-surface-1 px-2 py-1">
      {options.map((o) => {
        const on = chosen.has(o.toLowerCase());
        return (
          <label key={o} className="flex cursor-pointer items-center gap-2 py-0.5 text-[12.5px] text-ink-2">
            <input
              type="checkbox"
              className="h-3.5 w-3.5 accent-primary"
              checked={on}
              onChange={() => onChange(on ? asArray(value).filter((v) => v.toLowerCase() !== o.toLowerCase()) : [...asArray(value), o])}
            />
            <span className="truncate">{labels[o] ?? o}</span>
          </label>
        );
      })}
    </div>
  );
}

export default function ConditionValueInput({ def, cond, onChange, tagsList = [], idPrefix = "cond" }) {
  const { t } = useTranslation("contacts");
  const op = operatorsFor(def.type).find((o) => o.key === cond.operator);
  if (!op || op.noValue) return null;
  const id = `${idPrefix}-value`;
  const options = Array.isArray(def.options) ? def.options : [];

  if (op.range) {
    const v = cond.value && typeof cond.value === "object" && !Array.isArray(cond.value) ? cond.value : { from: "", to: "" };
    const type = def.type === "date" ? "date" : "number";
    return (
      <div className="grid grid-cols-2 gap-1.5">
        <input id={id} aria-label={t("filters.value.from")} type={type} className={cn(input, "tabular-nums")} value={v.from ?? ""} onChange={(e) => onChange({ ...v, from: e.target.value })} />
        <input aria-label={t("filters.value.to")} type={type} className={cn(input, "tabular-nums")} value={v.to ?? ""} onChange={(e) => onChange({ ...v, to: e.target.value })} />
      </div>
    );
  }
  if (op.days) {
    return <input id={id} aria-label={t("filters.value.days")} type="number" min="0" step="1" inputMode="numeric" className={cn(input, "tabular-nums")} placeholder="30" value={cond.value ?? ""} onChange={(e) => onChange(e.target.value)} />;
  }
  if ((op.list || def.type === "multi") && options.length) {
    return <OptionChecklist options={options} labels={def.optionLabels || {}} value={cond.value} onChange={onChange} label={t("filters.value.values")} />;
  }
  if (def.type === "wildcard") {
    return <input id={id} aria-label={t("filters.value.value")} autoComplete="off" className={input} placeholder={t("filters.value.wildcard_example")} value={cond.value ?? ""} onChange={(e) => onChange(e.target.value)} />;
  }
  if (def.type === "tags" || op.list || def.type === "multi") {
    const value = Array.isArray(cond.value) ? cond.value.join(", ") : cond.value || "";
    const suggestions = def.type === "tags" ? tagsList : [];
    return (
      <>
        <input
          id={id}
          aria-label={def.type === "tags" ? t("filters.value.tags_csv") : t("filters.value.values_csv")}
          list={suggestions.length ? `${idPrefix}-tags` : undefined}
          className={input}
          placeholder={def.type === "tags" ? t("filters.value.tags_example") : t("filters.value.values_example")}
          value={value}
          onChange={(e) => onChange(e.target.value.split(",").map((x) => x.trimStart()))}
          onBlur={(e) => onChange(e.target.value.split(",").map((x) => x.trim()).filter(Boolean))}
        />
        {suggestions.length > 0 && (
          <datalist id={`${idPrefix}-tags`}>
            {suggestions.map((tag) => <option key={tag} value={tag} />)}
          </datalist>
        )}
      </>
    );
  }
  // "Owner is / is not": pick a team member (stored as the uid). A legacy email / name value shows as the member it
  // resolves to; an unresolvable one stays listed so it is not lost. Text operators keep the free-text box.
  const members = Array.isArray(def.members) ? def.members.filter((m) => m?.id || m?.uid) : [];
  if (def.assignee && members.length > 0 && (cond.operator === "is" || cond.operator === "is_not")) {
    const raw = typeof cond.value === "string" ? cond.value : String(cond.value ?? "");
    const legacy = raw.trim() && !resolveAssignee(raw, members) ? raw : "";
    return (
      <NativeSelect id={id} size="sm" aria-label={t("filters.value.team_member")} value={assigneeUid(raw, members)} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t("filters.value.choose_member")}</option>
        {members.map((m) => {
          const uid = m.id || m.uid;
          return <option key={uid} value={uid}>{m.name || m.full_name || m.email || uid}</option>;
        })}
        {legacy && <option value={legacy}>{legacy}</option>}
      </NativeSelect>
    );
  }
  if (def.type === "select" && options.length) {
    return (
      <NativeSelect id={id} size="sm" aria-label={t("filters.value.value")} value={cond.value || ""} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t("filters.value.choose")}</option>
        {options.map((o) => <option key={o} value={o} className="capitalize">{def.key === "status" ? t(`list.contact_types.${o}`, { defaultValue: o }) : def.optionLabels?.[o] ?? o}</option>)}
      </NativeSelect>
    );
  }
  if (def.type === "date") {
    return <input id={id} aria-label={t("filters.value.date")} type="date" className={cn(input, "tabular-nums")} value={cond.value || ""} onChange={(e) => onChange(e.target.value)} />;
  }
  if (def.type === "number") {
    return <input id={id} aria-label={t("filters.value.value")} type="number" inputMode="decimal" className={cn(input, "tabular-nums")} value={cond.value ?? ""} onChange={(e) => onChange(e.target.value)} />;
  }
  return <input id={id} aria-label={t("filters.value.value")} autoComplete="off" className={input} value={cond.value ?? ""} onChange={(e) => onChange(e.target.value)} />;
}
