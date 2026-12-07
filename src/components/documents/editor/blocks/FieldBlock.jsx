/**
 * A fillable field placed in the document flow (signature, initials, date signed, text, date, checkbox). On the paper
 * it shows a placeholder tinted with its role's colour; selected, the settings bar sets kind, label, role and required.
 */
import { useId } from "react";
import { Calendar, PenLine } from "lucide-react";
import { Field, NativeSelect, fieldClass } from "@/components/app/kit";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { FIELD_KINDS } from "../../documentModel";
import { fieldKindLabel, hexAlpha, patchField } from "../editorModel";
import { PaperRoleChip, RoleDot, SettingsBar } from "../editorUi";

function FieldPlaceholder({ field, color }) {
  const { t } = useTranslation("documents");
  const tint = { borderColor: hexAlpha(color, 0.7), backgroundColor: hexAlpha(color, 0.06) };
  switch (field.kind) {
    case "signature":
      return (
        <div className="flex h-20 w-full max-w-[320px] items-end gap-2 rounded-md border-2 border-dashed px-3 pb-2 text-[13px] text-zinc-500" style={tint}>
          <PenLine aria-hidden="true" className="mb-0.5 h-4 w-4" style={{ color }} /> {t("editor.field.signHere")}
        </div>
      );
    case "initials":
      return (
        <div className="flex h-16 w-28 items-end justify-center rounded-md border-2 border-dashed pb-2 text-[12.5px] text-zinc-500" style={tint}>
          {t("editor.model.field.initials")}
        </div>
      );
    case "date_signed":
      return (
        <div className="w-56 border-b-2 pb-1 text-[13px] text-zinc-400" style={{ borderColor: hexAlpha(color, 0.7) }}>
          {t("editor.field.autoDate")}
        </div>
      );
    case "date":
      return (
        <div className="flex h-9 w-56 items-center justify-between rounded-md border px-2.5 text-[13px] text-zinc-400" style={tint}>
          {field.placeholder || t("editor.field.pickDate")} <Calendar aria-hidden="true" className="h-4 w-4" />
        </div>
      );
    case "checkbox":
      return null; // drawn with its label, see below
    default:
      return (
        <div className="flex h-9 w-full max-w-[420px] items-center rounded-md border px-2.5 text-[13px] text-zinc-400" style={tint}>
          {field.placeholder || t("editor.field.typeHere")}
        </div>
      );
  }
}

export default function FieldBlock({ block, selected, readOnly, onChange, roles }) {
  const { t } = useTranslation("documents");
  const field = block.field || {};
  const role = (roles || []).find((r) => r.id === field.role_id) || null;
  const color = role?.color || "#71717a";
  const label = String(field.label || "").trim() || fieldKindLabel(field.kind);
  const editing = selected && !readOnly;
  const roleGroupId = useId();
  const set = (patch, typing = false) => onChange((b) => patchField(b, patch), { typing });

  return (
    <>
      <div data-block-content className="py-1">
        {field.kind === "checkbox" ? (
          <div className="flex flex-wrap items-start gap-2.5">
            <span aria-hidden="true" className="mt-0.5 h-[18px] w-[18px] shrink-0 rounded border-2" style={{ borderColor: hexAlpha(color, 0.8), backgroundColor: hexAlpha(color, 0.06) }} />
            <span className="text-[14px] text-zinc-800">
              {label}
              {field.required ? <><span aria-hidden="true" className="ml-0.5 text-red-500">*</span><span className="sr-only"> {t("editor.field.requiredSr")}</span></> : null}
            </span>
            <PaperRoleChip role={role} className="ml-1" />
          </div>
        ) : (
          <>
            <div className="mb-1.5 flex flex-wrap items-center gap-2">
              <span className="text-[13px] font-medium text-zinc-700">
                {label}
                {field.required ? <><span aria-hidden="true" className="ml-0.5 text-red-500">*</span><span className="sr-only"> {t("editor.field.requiredSr")}</span></> : null}
              </span>
              <PaperRoleChip role={role} />
            </div>
            <FieldPlaceholder field={field} color={color} />
          </>
        )}
      </div>

      {editing ? (
        <SettingsBar label={t("editor.field.options")} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("editor.field.type")}>
              <NativeSelect value={field.kind || "text"} onChange={(e) => set({ kind: e.target.value })}>
                {FIELD_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
              </NativeSelect>
            </Field>
            <Field label={t("editor.field.label")} hint={field.kind === "checkbox" ? t("editor.field.labelCheckbox") : t("editor.field.labelHint")}>
              <input type="text" autoComplete="off" className={cn(fieldClass, "h-9")} value={field.label || ""} onChange={(e) => set({ label: e.target.value }, true)} />
            </Field>
            {field.kind === "text" || field.kind === "date" ? (
              <Field label={t("editor.field.placeholder")} hint={t("editor.field.placeholderHint")}>
                <input type="text" autoComplete="off" className={cn(fieldClass, "h-9")} value={field.placeholder || ""} onChange={(e) => set({ placeholder: e.target.value }, true)} />
              </Field>
            ) : null}
            <div className="flex items-end pb-2">
              <label className="flex items-center gap-2 text-[12.5px] font-medium text-ink-2">
                <Switch checked={Boolean(field.required)} onCheckedChange={(v) => set({ required: Boolean(v) })} disabled={field.kind === "date_signed"} />
                {t("editor.side.requiredTag")}
              </label>
            </div>
          </div>
          <div>
            <p id={roleGroupId} className="mb-1.5 text-[12.5px] font-medium text-ink-2">{t("editor.field.who")}</p>
            {(roles || []).length ? (
              <div role="group" aria-labelledby={roleGroupId} className="flex flex-wrap gap-1.5">
                {roles.map((r) => {
                  const on = r.id === field.role_id;
                  return (
                    <button
                      key={r.id}
                      type="button"
                      aria-pressed={on}
                      onClick={() => set({ role_id: r.id })}
                      className={cn(
                        "inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[12.5px] font-medium transition-colors",
                        on ? "border-transparent text-ink" : "border-line-2 text-ink-3 hover:text-ink"
                      )}
                      style={on ? { backgroundColor: hexAlpha(r.color, 0.25), boxShadow: `inset 0 0 0 1px ${hexAlpha(r.color, 0.7)}` } : undefined}
                    >
                      <RoleDot color={r.color} className="h-2 w-2" />
                      {r.label || t("editor.unnamedRole")}
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="text-[12.5px] text-ink-3">{t("editor.field.addRoleFirst")}</p>
            )}
            {!role && (roles || []).length ? <p className="mt-1.5 text-[12px] text-amber-300">{t("editor.field.roleGone")}</p> : null}
          </div>
        </SettingsBar>
      ) : null}
    </>
  );
}
