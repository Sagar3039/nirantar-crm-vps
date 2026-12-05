import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Check } from "lucide-react";
import { FormDialog, StatusPill } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import * as contactsApi from "@/lib/contactsApi";
import { pgWriter } from "@/lib/contactsWriteModel";

import { MERGE_FIELD_LABELS, defaultFieldChoices } from "@/lib/crmModel";
import { useTranslation } from "@/i18n/react";
import { formatDate } from "@/i18n/format";

// Merge runs on the VPS (POST /contacts/merge, server/src/repo/merge.js); Firebase is used for sign-in only.
const { mergeContacts } = pgWriter(contactsApi);

const nameOf = (c, unnamed) => `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.email || c.phone || unnamed;
const has = (v) => !(v === undefined || v === null || (typeof v === "string" && !v.trim()));
const show = (v) => (Array.isArray(v) ? v.join(", ") : typeof v === "object" && v !== null ? JSON.stringify(v) : String(v));

/**
 * Side-by-side merge: pick the record to keep, then which contact's value wins for each field.
 * Tags are combined; activity, opportunities, appointments, tasks, documents and payments move to
 * the kept contact (mergeContacts callable). The other records are deleted.
 */
export default function MergeContactsDialog({ open, onOpenChange, accountId, contacts = [], customFields = [], onMerged }) {
  const { t } = useTranslation("contacts");
  const [primaryId, setPrimaryId] = useState("");
  const [choices, setChoices] = useState({});
  const [saving, setSaving] = useState(false);

  const customKeys = useMemo(() => {
    const keys = new Set();
    contacts.forEach((c) => Object.keys(c.custom_fields || {}).forEach((k) => keys.add(k)));
    return Array.from(keys);
  }, [contacts]);

  useEffect(() => {
    if (!open || !contacts.length) return;
    const first = contacts[0].id;
    setPrimaryId(first);
    setChoices(defaultFieldChoices(contacts, first, customKeys));
    setSaving(false);
  }, [open, contacts, customKeys]);

  const changePrimary = (id) => {
    setPrimaryId(id);
    setChoices(defaultFieldChoices(contacts, id, customKeys));
  };

  const cfLabel = (key) => {
    const cf = customFields.find((f) => f.id === key || f.field_name === key);
    return cf?.field_name || cf?.name || key;
  };

  // Rows worth showing: some contact has a value.
  const rows = useMemo(() => {
    const standard = MERGE_FIELD_LABELS
      .filter(([f]) => contacts.some((c) => has(c[f])))
      .map(([f, label]) => ({ key: f, label: t(`detail.merge.fields.${f}`, { defaultValue: label }), get: (c) => c[f] }));
    const custom = customKeys
      .filter((k) => contacts.some((c) => has(c.custom_fields?.[k])))
      .map((k) => ({ key: `custom_fields.${k}`, label: cfLabel(k), get: (c) => c.custom_fields?.[k] }));
    return [...standard, ...custom];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contacts, customKeys, customFields, t]);

  const combinedTags = useMemo(() => {
    const seen = new Set();
    const out = [];
    contacts.forEach((c) => (c.tags || []).forEach((t) => {
      const k = String(t).toLowerCase();
      if (!seen.has(k)) { seen.add(k); out.push(t); }
    }));
    return out;
  }, [contacts]);

  const duplicates = contacts.filter((c) => c.id !== primaryId);

  const submit = async () => {
    if (!primaryId || !duplicates.length) return;
    setSaving(true);
    try {
      const res = await mergeContacts({ accountId, primaryId, duplicateIds: duplicates.map((d) => d.id), fieldChoices: choices });
      const moved = Object.values(res?.moved || {}).reduce((a, b) => a + b, 0);
      const vars = { total: duplicates.length + 1, name: nameOf(contacts.find((c) => c.id === primaryId) || {}, t("detail.merge.unnamed")), moved };
      toast.success(moved ? t("detail.merge.toast_merged_moved", vars) : t("detail.merge.toast_merged", vars));
      onMerged?.(res);
      onOpenChange(false);
    } catch (err) {
      console.error("Merge failed:", err);
      toast.error(err?.message || t("detail.merge.failed"));
    } finally {
      setSaving(false);
    }
  };

  const cols = contacts.length;

  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { if (!saving) onOpenChange(v); }}
      size="xl"
      title={t("detail.merge.title", { total: contacts.length })}
      description={t("detail.merge.description")}
      submitText={saving ? t("detail.merge.merging") : t("detail.merge.submit")}
      submitting={saving}
      submitDisabled={!primaryId || !duplicates.length}
      onSubmit={submit}
    >
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] border-separate border-spacing-0 text-left text-[13px]">
          <thead>
            <tr>
              <th scope="col" className="w-36 border-b border-line pb-2 pr-3 text-[12px] font-medium text-ink-3">{t("detail.merge.field")}</th>
              {contacts.map((c) => {
                const isPrimary = c.id === primaryId;
                return (
                  <th key={c.id} scope="col" className="border-b border-line px-1.5 pb-2 align-bottom font-normal" style={{ width: `${Math.floor(100 / cols)}%` }}>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={isPrimary}
                      onClick={() => changePrimary(c.id)}
                      className={cn(
                        "w-full rounded-lg border px-2.5 py-2 text-left transition-colors",
                        isPrimary ? "border-primary/50 bg-primary/[0.07]" : "border-line hover:border-line-2 hover:bg-surface-2"
                      )}
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="truncate text-[13px] font-medium text-ink">{nameOf(c, t("detail.merge.unnamed"))}</span>
                        {isPrimary ? <StatusPill tone="blue" dot={false}>{t("detail.merge.keep")}</StatusPill> : <span className="text-[11.5px] text-ink-4">{t("detail.merge.merge_in")}</span>}
                      </span>
                      <span className="mt-0.5 block truncate text-[11.5px] text-ink-4 tabular-nums">
                        {c.created_date ? t("detail.merge.added_on", { date: formatDate(c.created_date, { year: "numeric", month: "numeric", day: "numeric" }) }) : c.id}
                      </span>
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key}>
                <th scope="row" className="border-b border-line py-1.5 pr-3 text-[12.5px] font-medium text-ink-3">{row.label}</th>
                {contacts.map((c) => {
                  const v = row.get(c);
                  const chosen = choices[row.key] === c.id;
                  if (!has(v)) {
                    return <td key={c.id} className="border-b border-line px-1.5 py-1.5 text-[12.5px] text-ink-4">—</td>;
                  }
                  return (
                    <td key={c.id} className="border-b border-line px-1.5 py-1.5">
                      <label className={cn(
                        "flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 transition-colors",
                        chosen ? "bg-surface-3 text-ink" : "text-ink-2 hover:bg-surface-2"
                      )}>
                        <input
                          type="radio"
                          name={`merge-${row.key}`}
                          checked={chosen}
                          onChange={() => setChoices((p) => ({ ...p, [row.key]: c.id }))}
                          className="h-3.5 w-3.5 accent-[#2563eb]"
                        />
                        <span className="min-w-0 truncate" title={show(v)}>{show(v)}</span>
                        {chosen && <Check aria-hidden="true" className="ml-auto h-3.5 w-3.5 shrink-0 text-blue-400" />}
                      </label>
                    </td>
                  );
                })}
              </tr>
            ))}
            <tr>
              <th scope="row" className="py-2 pr-3 text-[12.5px] font-medium text-ink-3">{t("detail.merge.tags")}</th>
              <td colSpan={cols} className="px-1.5 py-2 text-[12.5px] text-ink-2">
                {combinedTags.length ? t("detail.merge.combined_tags", { tags: combinedTags.join(", ") }) : t("detail.merge.no_tags")}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </FormDialog>
  );
}
