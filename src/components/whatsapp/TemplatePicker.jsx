import { useState } from "react";
import { Link } from "react-router-dom";
import { Images } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Field, NativeSelect } from "@/components/app/kit";
import MediaPicker from "@/components/marketing/MediaPicker";
import { categoryLabel, sendableTemplates, templatePreview } from "@/lib/whatsappModel";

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
  const [picking, setPicking] = useState(false);
  const list = sendableTemplates(templates);
  const selected = list.find((t) => t.id === value?.template_id) || null;
  const values = value?.values || {};
  const set = (patch) => onChange?.({ template_id: value?.template_id || "", values, header_media_url: value?.header_media_url || "", ...patch });
  const headerKind = selected?.header_format ? String(selected.header_format).toLowerCase() : "file";

  if (loading) return <p className="text-[13px] text-ink-3">Loading templates…</p>;
  if (!list.length) {
    return (
      <div className="rounded-lg border border-line bg-surface-2 px-3 py-3 text-[13px] text-ink-2">
        No approved WhatsApp templates yet. Create one or sync the ones in your WhatsApp Business account
        {accountId ? <> in <Link className="text-blue-300 underline-offset-2 hover:underline" to={`/account/${accountId}/settings-account?tab=whatsapp`}>Settings → WhatsApp</Link></> : " in Settings → WhatsApp"}.
        Meta reviews new templates, usually within minutes.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <Field label="Template" id={`${idPrefix}-select`}>
        <NativeSelect
          id={`${idPrefix}-select`}
          value={selected ? selected.id : ""}
          disabled={disabled}
          onChange={(e) => {
            const t = list.find((x) => x.id === e.target.value);
            onChange?.({ template_id: e.target.value, template_name: t?.name || "", template_language: t?.language || "", values: {}, header_media_url: "" });
          }}
        >
          <option value="">Choose an approved template…</option>
          {list.map((t) => <option key={t.id} value={t.id}>{t.name} · {t.language} · {categoryLabel(t.category)}</option>)}
        </NativeSelect>
      </Field>

      {selected && (
        <>
          {selected.needs_header_media && (
            <Field label={`Header ${headerKind} link`} hint={`A public https link to the ${headerKind} shown at the top of the message${accountId ? ", or one from Media Storage" : ""}.`} id={`${idPrefix}-media`}>
              <div className="flex items-center gap-2">
                <Input id={`${idPrefix}-media`} type="url" inputMode="url" placeholder="https://" value={value?.header_media_url || ""} disabled={disabled} onChange={(e) => set({ header_media_url: e.target.value })} />
                {accountId ? (
                  <Button type="button" variant="outline" size="sm" className="h-9 shrink-0" disabled={disabled} onClick={() => setPicking(true)}>
                    <Images aria-hidden="true" />
                    Media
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
                    placeholder={v.component === "button" ? "End of the link, e.g. an order number" : "Value"}
                    onChange={(e) => set({ values: { ...values, [v.key]: e.target.value } })}
                  />
                </Field>
              ))}
              {mergeHint && <p className="text-[12px] text-ink-3">Merge tags such as {"{{contact.first_name}}"} are filled in for each contact.</p>}
            </div>
          )}
          <div>
            <p className="mb-1 text-[12.5px] font-medium text-ink-2">Preview</p>
            <div className="whitespace-pre-wrap rounded-lg border border-emerald-500/20 bg-emerald-500/[0.06] px-3 py-2 text-[13px] leading-relaxed text-ink">
              {templatePreview(selected, values) || "(empty)"}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
