import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { FormDialog } from "@/components/app/kit";
import { pgPreviewTagFromField } from "@/lib/contactsApi";
import { startContactsJob } from "@/lib/contactsWrite";
import { customFieldLabel, customFieldObject } from "@/lib/customFieldValues";
import { tagFromValue } from "@/lib/tagNames";
import { useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";

/**
 * Contacts > Bulk Actions > "Tag by Field Value": each selected contact gets a tag made from its OWN value of a field
 * (State "Florida" -> tag "Florida", or "State: Florida" with a prefix). "florida" and "Florida " become one tag.
 * A dry run shows the tags and how many contacts get each before anything is written; the work is a server job
 * (server/src/jobs/tagFieldHandlers.js) followed under Bulk Actions. Tags are only added, never removed.
 * `selection.spec` (from "Select all"): the job goes by the list's filter, so every match is tagged.
 */
// `label` is the English name (data); the screen shows contacts:bulk.tag_by_field.fields.<key>.
export const TAG_BY_FIELD_STANDARD = [
  { key: "state", label: "State" }, // i18n-ignore
  { key: "city", label: "City" }, // i18n-ignore
  { key: "country", label: "Country" }, // i18n-ignore
  { key: "postal_code", label: "Postal Code" }, // i18n-ignore
  { key: "timezone", label: "Time Zone" }, // i18n-ignore
  { key: "source", label: "Contact Source" }, // i18n-ignore
  { key: "status", label: "Contact Type" }, // i18n-ignore
  { key: "company", label: "Business Name" }, // i18n-ignore
  { key: "job_title", label: "Job Title" }, // i18n-ignore
];

const PREVIEW_SHOWN = 12;

export default function TagByFieldModal({ open, onClose, accountId, contactIds = [], selection = null, selectedCount = 0, customFields = [], onStarted }) {
  const { t } = useTranslation("contacts");
  const standard = useMemo(() => TAG_BY_FIELD_STANDARD.map((f) => ({ key: f.key, label: t(`bulk.tag_by_field.fields.${f.key}`) })), [t]);
  const [field, setField] = useState("state");
  const [prefix, setPrefix] = useState("");
  const [split, setSplit] = useState(false);
  const [preview, setPreview] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const custom = useMemo(() => (customFields || [])
    .filter((cf) => cf?.id && customFieldObject(cf) === "Contact")
    .map((cf) => ({ key: `cf:${cf.id}`, label: customFieldLabel(cf) }))
    .sort((a, b) => a.label.localeCompare(b.label)), [customFields]);
  const fieldLabel = [...standard, ...custom].find((f) => f.key === field)?.label || t("bulk.tag_by_field.field");
  const spec = selection?.spec || null;
  const who = useMemo(() => (spec ? { spec } : { ids: contactIds }), [spec, contactIds]);

  useEffect(() => {
    if (!open) return;
    setField("state");
    setPrefix("");
    setSplit(false);
  }, [open]);

  // The dry run: again a moment after the field, prefix or "split" changes.
  useEffect(() => {
    if (!open || !accountId) return undefined;
    let live = true;
    setLoading(true);
    setError("");
    const timer = setTimeout(() => {
      pgPreviewTagFromField(accountId, { field, prefix, split, ...who })
        .then((r) => { if (live) setPreview(r); })
        .catch((err) => { if (live) { setPreview(null); setError(err?.message || t("bulk.tag_by_field.preview_failed")); } })
        .finally(() => { if (live) setLoading(false); });
    }, 350);
    return () => { live = false; clearTimeout(timer); };
  }, [open, accountId, field, prefix, split, who, t]);

  const handleSubmit = async () => {
    setSaving(true);
    try {
      const res = await startContactsJob({ accountId, op: "tag_from_field", contactIds, spec, params: { field, prefix, split } });
      toast.success(t("bulk.tag_by_field.started", { count: Number(res.total), formatted: formatNumber(Number(res.total)), field: fieldLabel }));
      onStarted?.(res);
      onClose();
    } catch (err) {
      toast.error(err?.message || t("bulk.tag_by_field.start_failed"));
    } finally {
      setSaving(false);
    }
  };

  const tags = preview?.tags || [];
  const nothing = preview && !preview.too_many && tags.length === 0;
  const example = tagFromValue("Florida", prefix);

  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { if (!v && !saving) onClose(); }}
      title={t("bulk.tag_by_field.title")}
      description={t("bulk.tag_by_field.description", { count: Number(selectedCount), formatted: formatNumber(Number(selectedCount)), field: fieldLabel })}
      onSubmit={handleSubmit}
      submitText={saving ? t("bulk.tag_by_field.starting") : t("bulk.tag.submit")}
      submitting={saving}
      submitDisabled={loading || !preview || preview.too_many || nothing}
    >
      <div className="space-y-4">
        <div className="space-y-1.5">
          <label htmlFor="tag-by-field-field" className="block text-[12.5px] font-medium text-ink-2">{t("bulk.tag_by_field.field")}</label>
          <select
            id="tag-by-field-field"
            value={field}
            onChange={(e) => setField(e.target.value)}
            className="h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-2.5 text-[13px] text-ink outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
          >
            <optgroup label={t("bulk.tag_by_field.standard_fields")}>
              {standard.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
            </optgroup>
            {custom.length > 0 && (
              <optgroup label={t("bulk.tag_by_field.custom_fields")}>
                {custom.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
              </optgroup>
            )}
          </select>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label htmlFor="tag-by-field-prefix" className="block text-[12.5px] font-medium text-ink-2">{t("bulk.tag_by_field.prefix")}</label>
            <Input id="tag-by-field-prefix" value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder={t("bulk.tag_by_field.prefix_placeholder", { field: fieldLabel })} maxLength={60} aria-describedby="tag-by-field-example" />
            <p id="tag-by-field-example" className="text-[12px] text-ink-3">{t("bulk.tag_by_field.example", { value: "Florida", tag: example })}</p>
          </div>
          <label className="flex cursor-pointer select-none items-start gap-2 pt-6 text-[12.5px] text-ink-2">
            <input type="checkbox" checked={split} onChange={(e) => setSplit(e.target.checked)} className="mt-0.5 h-3.5 w-3.5 accent-[#2563eb]" />
            <span>{t("bulk.tag_by_field.split")}</span>
          </label>
        </div>

        <div className="rounded-lg border border-line bg-surface-2 p-3" aria-live="polite" data-testid="tag-by-field-preview">
          {loading ? (
            <SkeletonGroup label={t("bulk.tag_by_field.working")}>
              <Skeleton className="my-1 h-3 w-3/5" />
              <div className="mt-2.5 flex flex-wrap gap-1.5">{["w-20", "w-28", "w-16", "w-24"].map((width) => <Skeleton key={width} className={`h-[22px] rounded-full ${width}`} />)}</div>
            </SkeletonGroup>
          ) : error ? (
            <p className="text-[12.5px] text-red-300">{error}</p>
          ) : preview?.too_many ? (
            <p className="text-[12.5px] text-amber-300">{t("bulk.tag_by_field.too_many_values", { field: fieldLabel })}</p>
          ) : nothing ? (
            <p className="text-[12.5px] text-ink-3">{t("bulk.tag_by_field.nothing", { field: fieldLabel })}</p>
          ) : preview ? (
            <>
              <p className="text-[12.5px] text-ink-2">
                {t("bulk.tag_by_field.summary", { withValue: formatNumber(preview.with_value), total: formatNumber(preview.total), field: fieldLabel, count: preview.distinct, distinct: formatNumber(preview.distinct) })}
              </p>
              <ul className="mt-2 flex flex-wrap gap-1.5">
                {tags.slice(0, PREVIEW_SHOWN).map((tag) => (
                  <li key={tag.name} className="rounded-full border border-line bg-surface-1 px-2 py-0.5 text-[12px] text-ink">
                    {tag.name} <span className="tabular-nums text-ink-3">({formatNumber(tag.count)})</span>
                    {tag.existing && <span className="ml-1 text-ink-4">{t("bulk.tag_by_field.existing")}</span>}
                  </li>
                ))}
                {tags.length > PREVIEW_SHOWN && <li className="px-1 text-[12px] text-ink-3">{t("bulk.tag_by_field.and_more", { n: formatNumber(preview.distinct - PREVIEW_SHOWN) })}</li>}
              </ul>
            </>
          ) : null}
        </div>
      </div>
    </FormDialog>
  );
}
