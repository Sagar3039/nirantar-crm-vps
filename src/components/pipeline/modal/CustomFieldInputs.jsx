import { Input } from "@/components/ui/input";
import { Field, NativeSelect, fieldClass } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { customFieldValue, normalizeCustomValue } from "./opportunityForm";
import { fddHint, fddStatus, isFddDateField } from "./fddWaiting";
import CustomFieldControl from "@/components/customFields/CustomFieldControl";
import { controlKindOf } from "@/lib/customFieldTypes";
import { useTranslation } from "@/i18n/react";

/**
 * Inputs for the opportunity custom fields (definitions from Settings > Custom Fields, object "Opportunity").
 * Values live in deal.custom_fields keyed by field id. onChange(fieldDef, storedValue).
 */
export default function CustomFieldInputs({ idBase, defs = [], values = {}, onChange }) {
  const { t } = useTranslation("pipeline");
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      {defs.map((cf) => {
        const id = `${idBase}-cf-${cf.id}`;
        const value = customFieldValue(values, cf);
        const label = cf.field_name || "Custom field";
        const wide = cf.field_type === "textarea";
        if (controlKindOf(cf) === "checkbox") {
          return (
            <div key={cf.id} className="flex items-center gap-2.5 self-end pb-2">
              <input id={id} type="checkbox" checked={Boolean(value)} onChange={(e) => onChange(cf, normalizeCustomValue(cf, e.target.checked))} className="h-4 w-4 accent-[#2563eb]" />
              <label htmlFor={id} className="text-[13px] font-medium text-ink-2">{label}</label>
            </div>
          );
        }
        let control;
        const kind = controlKindOf(cf);
        if (!["text", "textarea", "select", "number", "date", "checkbox"].includes(kind) || (kind === "select" && cf.field_type !== "dropdown")) {
          // Every other type (multi-select, radio, text box list, monetary, date & time, file, signature, user...).
          control = <CustomFieldControl id={id} cf={cf} value={value} inputClassName={fieldClass} onCommit={(v) => onChange(cf, normalizeCustomValue(cf, v))} />;
        } else if (cf.field_type === "textarea") {
          control = <textarea id={id} rows={3} value={value} onChange={(e) => onChange(cf, normalizeCustomValue(cf, e.target.value))} className={cn(fieldClass, "resize-y py-2 leading-5")} />;
        } else if (cf.field_type === "dropdown") {
          const options = Array.isArray(cf.options) ? cf.options.filter(Boolean) : [];
          control = (
            <NativeSelect id={id} value={value} onChange={(e) => onChange(cf, normalizeCustomValue(cf, e.target.value))}>
              <option value="">{t("modal.fields.not_set")}</option>
              {value && !options.includes(value) && <option value={value}>{value}</option>}
              {options.map((o) => <option key={o} value={o}>{o}</option>)}
            </NativeSelect>
          );
        } else {
          const type = cf.field_type === "number" ? "number" : cf.field_type === "date" ? "date" : "text";
          control = (
            <Input
              id={id}
              type={type}
              inputMode={type === "number" ? "decimal" : undefined}
              autoComplete="off"
              value={value ?? ""}
              // Numbers are kept as typed ("1." while typing 1.5) and stored as numbers on save.
              onChange={(e) => onChange(cf, type === "number" ? e.target.value : normalizeCustomValue(cf, e.target.value))}
              className={type === "date" || type === "number" ? "tabular-nums" : undefined}
            />
          );
        }
        return (
          <Field key={cf.id} label={label} className={wide ? "sm:col-span-2" : undefined}>
            {control}
            {isFddDateField(cf) && value && (
              <p className={cn("mt-1 text-[12px]", fddStatus(value)?.ok ? "text-emerald-400" : "text-amber-400")}>{fddHint(value)}</p>
            )}
          </Field>
        );
      })}
    </div>
  );
}
