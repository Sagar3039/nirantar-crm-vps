import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { FormDialog } from "@/components/app/kit";
import { pgPreviewTagFromField } from "@/lib/contactsApi";
import { startContactsJob } from "@/lib/contactsWrite";
import { customFieldLabel, customFieldObject } from "@/lib/customFieldValues";
import { tagFromValue } from "@/lib/tagNames";

/**
 * Contacts > Bulk Actions > "Tag by Field Value": each selected contact gets a tag made from its OWN value of a field
 * (State "Florida" -> tag "Florida", or "State: Florida" with a prefix). "florida" and "Florida " become one tag.
 * A dry run shows the tags and how many contacts get each before anything is written; the work is a server job
 * (server/src/jobs/tagFieldHandlers.js) followed under Bulk Actions. Tags are only added, never removed.
 * `selection.spec` (from "Select all"): the job goes by the list's filter, so every match is tagged.
 */
export const TAG_BY_FIELD_STANDARD = [
  { key: "state", label: "State" },
  { key: "city", label: "City" },
  { key: "country", label: "Country" },
  { key: "postal_code", label: "Postal Code" },
  { key: "timezone", label: "Time Zone" },
  { key: "source", label: "Contact Source" },
  { key: "status", label: "Contact Type" },
  { key: "company", label: "Business Name" },
  { key: "job_title", label: "Job Title" },
];

const PREVIEW_SHOWN = 12;

export default function TagByFieldModal({ open, onClose, accountId, contactIds = [], selection = null, selectedCount = 0, customFields = [], onStarted }) {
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
  const fieldLabel = [...TAG_BY_FIELD_STANDARD, ...custom].find((f) => f.key === field)?.label || "Field";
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
    const t = setTimeout(() => {
      pgPreviewTagFromField(accountId, { field, prefix, split, ...who })
        .then((r) => { if (live) setPreview(r); })
        .catch((err) => { if (live) { setPreview(null); setError(err?.message || "The preview could not be loaded."); } })
        .finally(() => { if (live) setLoading(false); });
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [open, accountId, field, prefix, split, who]);

  const handleSubmit = async () => {
    setSaving(true);
    try {
      const res = await startContactsJob({ accountId, op: "tag_from_field", contactIds, spec, params: { field, prefix, split } });
      toast.success(`Tagging ${Number(res.total).toLocaleString()} contact${res.total === 1 ? "" : "s"} by ${fieldLabel} in the background. Follow it under Bulk Actions.`);
      onStarted?.(res);
      onClose();
    } catch (err) {
      toast.error(err?.message || "Tag by field value could not be started.");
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
      title="Tag by Field Value"
      description={`Each of the ${Number(selectedCount).toLocaleString()} selected contact${selectedCount === 1 ? "" : "s"} gets a tag from its own ${fieldLabel} value. Existing tags are kept.`}
      onSubmit={handleSubmit}
      submitText={saving ? "Starting…" : "Add Tags"}
      submitting={saving}
      submitDisabled={loading || !preview || preview.too_many || nothing}
    >
      <div className="space-y-4">
        <div className="space-y-1.5">
          <label htmlFor="tag-by-field-field" className="block text-[12.5px] font-medium text-ink-2">Field</label>
          <select
            id="tag-by-field-field"
            value={field}
            onChange={(e) => setField(e.target.value)}
            className="h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-2.5 text-[13px] text-ink outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
          >
            <optgroup label="Standard fields">
              {TAG_BY_FIELD_STANDARD.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
            </optgroup>
            {custom.length > 0 && (
              <optgroup label="Custom fields">
                {custom.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
              </optgroup>
            )}
          </select>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label htmlFor="tag-by-field-prefix" className="block text-[12.5px] font-medium text-ink-2">Tag prefix (optional)</label>
            <Input id="tag-by-field-prefix" value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder={`e.g. ${fieldLabel}:`} maxLength={60} aria-describedby="tag-by-field-example" />
            <p id="tag-by-field-example" className="text-[12px] text-ink-3">A value of Florida becomes the tag “{example}”.</p>
          </div>
          <label className="flex cursor-pointer select-none items-start gap-2 pt-6 text-[12.5px] text-ink-2">
            <input type="checkbox" checked={split} onChange={(e) => setSplit(e.target.checked)} className="mt-0.5 h-3.5 w-3.5 accent-[#2563eb]" />
            <span>Split values on commas (one tag per value in “Food, Retail”)</span>
          </label>
        </div>

        <div className="rounded-lg border border-line bg-surface-2 p-3" aria-live="polite" data-testid="tag-by-field-preview">
          {loading ? (
            <p className="flex items-center gap-2 text-[12.5px] text-ink-3"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> Working out the tags…</p>
          ) : error ? (
            <p className="text-[12.5px] text-red-300">{error}</p>
          ) : preview?.too_many ? (
            <p className="text-[12.5px] text-amber-300">{fieldLabel} has too many different values to make tags from. Pick a field like State or Contact Source.</p>
          ) : nothing ? (
            <p className="text-[12.5px] text-ink-3">None of these contacts has a {fieldLabel} value: no tags would be added.</p>
          ) : preview ? (
            <>
              <p className="text-[12.5px] text-ink-2">
                {preview.with_value.toLocaleString()} of {preview.total.toLocaleString()} contacts have a {fieldLabel}. Will create {preview.distinct.toLocaleString()} tag{preview.distinct === 1 ? "" : "s"}:
              </p>
              <ul className="mt-2 flex flex-wrap gap-1.5">
                {tags.slice(0, PREVIEW_SHOWN).map((t) => (
                  <li key={t.name} className="rounded-full border border-line bg-surface-1 px-2 py-0.5 text-[12px] text-ink">
                    {t.name} <span className="tabular-nums text-ink-3">({t.count.toLocaleString()})</span>
                    {t.existing && <span className="ml-1 text-ink-4">existing</span>}
                  </li>
                ))}
                {tags.length > PREVIEW_SHOWN && <li className="px-1 text-[12px] text-ink-3">and {(preview.distinct - PREVIEW_SHOWN).toLocaleString()} more</li>}
              </ul>
            </>
          ) : null}
        </div>
      </div>
    </FormDialog>
  );
}
