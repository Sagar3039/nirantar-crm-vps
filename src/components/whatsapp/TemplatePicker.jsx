import { useState } from "react";
import { Link } from "react-router-dom";
import { Images } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Field, NativeSelect } from "@/components/app/kit";
import { SkeletonForm } from "@/components/ui/skeleton";
import MediaPicker from "@/components/marketing/MediaPicker";
import { categoryLabel, sendableTemplates, templatePreview } from "@/lib/whatsappModel";
import { useTranslation, Trans } from "@/i18n/react";

/**
 * Pick an approved WhatsApp template and fill in its variables, with a live preview. Used by the inbox ("Send
 * template"), bulk WhatsApp and the "Send WhatsApp template" workflow step.
 *
 *   templates   the `whatsapp` callable's `templates` list (server computes variables / sendable / preview)
 *   value       { template_id, values: { "body.1": "..." }, header_media_url }
 *   onChange    (next value) => void
 *   mergeHint   say that merge tags like {{contact.first_name}} are filled in per contact
 */
export default function TemplatePicker({ accountId, templates = [], loading = false, value, onChange, mergeHint = true, disabled = false, idPrefix = "wa-tpl" }) {
  const { t } = useTranslation("whatsapp");
  const [picking, setPicking] = useState(false);
  const list = sendableTemplates(templates);
  const selected = list.find((tpl) => tpl.id === value?.template_id) || null;
  const values = value?.values || {};
  const set = (patch) => onChange?.({ template_id: value?.template_id || "", values, header_media_url: value?.header_media_url || "", ...patch });
  const headerKind = selected?.header_format ? String(selected.header_format).toLowerCase() : "file";
  const kindLabel = ["image", "video", "document", "file"].includes(headerKind) ? t(`template.kind.${headerKind}`) : headerKind;

  if (loading) return <SkeletonForm fields={1} button={false} label={t("template.loading")} />;
  if (!list.length) {
    return (
      <div className="rounded-lg border border-line bg-surface-2 px-3 py-3 text-[13px] text-ink-2">
        {accountId
          ? <Trans t={t} i18nKey="template.noneLink" components={{ a: <Link className="text-blue-300 underline-offset-2 hover:underline" to={`/account/${accountId}/settings-account?tab=whatsapp`} /> }} />
          : t("template.none")}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <Field label={t("template.label")} id={`${idPrefix}-select`}>
        <NativeSelect
          id={`${idPrefix}-select`}
          value={selected ? selected.id : ""}
          disabled={disabled}
          onChange={(e) => {
            const tpl = list.find((x) => x.id === e.target.value);
            onChange?.({ template_id: e.target.value, template_name: tpl?.name || "", template_language: tpl?.language || "", values: {}, header_media_url: "" });
          }}
        >
          <option value="">{t("template.choose")}</option>
          {list.map((tpl) => <option key={tpl.id} value={tpl.id}>{tpl.name} · {tpl.language} · {categoryLabel(tpl.category)}</option>)}
        </NativeSelect>
      </Field>

      {selected && (
        <>
          {selected.needs_header_media && (
            <Field label={t("template.headerLink", { kind: kindLabel })} hint={t(accountId ? "template.headerHintMedia" : "template.headerHint", { kind: kindLabel })} id={`${idPrefix}-media`}>
              <div className="flex items-center gap-2">
                <Input id={`${idPrefix}-media`} type="url" inputMode="url" placeholder="https://" value={value?.header_media_url || ""} disabled={disabled} onChange={(e) => set({ header_media_url: e.target.value })} />
                {accountId ? (
                  <Button type="button" variant="outline" size="sm" className="h-9 shrink-0" disabled={disabled} onClick={() => setPicking(true)}>
                    <Images aria-hidden="true" />
                    {t("template.media")}
                  </Button>
                ) : null}
              </div>
            </Field>
          )}
          {picking ? (
            <MediaPicker open={picking} onOpenChange={setPicking} accountId={accountId} accept={["image", "video", "document"].includes(headerKind) ? headerKind : "any"} onSelect={(f) => set({ header_media_url: f.url })} />
          ) : null}
          {selected.variables.length > 0 && (
            <div className="space-y-3">
              {selected.variables.map((v) => (
                <Field key={v.key} label={v.label} id={`${idPrefix}-${v.key}`}>
                  <Input
                    id={`${idPrefix}-${v.key}`}
                    value={values[v.key] || ""}
                    disabled={disabled}
                    maxLength={1000}
                    placeholder={v.component === "button" ? t("template.buttonPlaceholder") : t("template.value")}
                    onChange={(e) => set({ values: { ...values, [v.key]: e.target.value } })}
                  />
                </Field>
              ))}
              {mergeHint && <p className="text-[12px] text-ink-3">{t("template.mergeHint", { tag: "{{contact.first_name}}" })}</p>}
            </div>
          )}
          <div>
            <p className="mb-1 text-[12.5px] font-medium text-ink-2">{t("template.preview")}</p>
            <div className="whitespace-pre-wrap rounded-lg border border-emerald-500/20 bg-emerald-500/[0.06] px-3 py-2 text-[13px] leading-relaxed text-ink">
              {templatePreview(selected, values) || t("template.empty")}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
